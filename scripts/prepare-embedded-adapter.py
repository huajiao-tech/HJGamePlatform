#!/usr/bin/env python3
"""Generate a narrowly scoped adapter copy; never modify the installed engine."""
from pathlib import Path
import hashlib, json, tempfile

from public_license_metadata import strip_cocos_file_header

def write_generated(path, value):
    data=value.encode()
    if path.exists() and path.read_bytes()==data:return
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name, delete=False) as f:
        f.write(data);temporary=Path(f.name)
    temporary.replace(path)
root=Path(__file__).resolve().parent.parent
source=root/'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/cocos/platform/java/jni/JniHelper.cpp'
expected=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['JniHelperSha256']
if hashlib.sha256(source.read_bytes()).hexdigest()!=expected:
    raise SystemExit('Pinned JniHelper source hash differs; adapter review required')
text=source.read_text()
needle='    pthread_key_create(&g_key, cbDetachCurrentThread);'
if text.count(needle)!=1: raise SystemExit('JniHelper source changed; review platform adapter before building')
text=text.replace('#include <pthread.h>','#include <pthread.h>\n#include <mutex>')
text=text.replace(needle,'''    // SDK adaptation: sessions recreate engines on different threads. A single
    // process key avoids leaking one pthread TLS key on every engine creation.
    static std::once_flag keyOnce;
    std::call_once(keyOnce, [] { pthread_key_create(&g_key, cbDetachCurrentThread); });''')
out=root/'build/embedded-adapter';out.mkdir(parents=True,exist_ok=True)
write_generated(out/'JniHelper.cpp',text)
write_generated(out/'provenance.json',json.dumps({'source':str(source.relative_to(root)), 'sourceSha256':hashlib.sha256(source.read_bytes()).hexdigest(),'change':'one reusable process TLS key; engine/context cleanup unchanged'},indent=2)+'\n')

# Runtime safety changes are applied to a generated copy, not editor files.
import shutil
javaSource=root/'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/cocos/platform/android/java/src'
javaOut=out/'java'
shutil.copytree(javaSource,javaOut,dirs_exist_ok=True)
checks=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['javaSourceSha256']
for name,digest in checks.items():
    original=javaSource/'com/cocos/lib'/name
    if hashlib.sha256(original.read_bytes()).hexdigest()!=digest:
        raise SystemExit('Pinned Java source changed: '+name)
    target=javaOut/'com/cocos/lib'/name
    text=target.read_text()
    if name=='CocosHelper.java':
        text=text.replace('    public static void vibrate(float duration) {',
            '    // VIBRATE is an optional host permission; every API branch is guarded below.\n    // Lint expects a manifest declaration even when this normal permission is optional.\n    @android.annotation.SuppressLint("MissingPermission")\n    public static void vibrate(float duration) {\n        Context context = GlobalObject.getContext();\n        if (context == null) return;\n        if (context.checkSelfPermission(android.Manifest.permission.VIBRATE)\n                != android.content.pm.PackageManager.PERMISSION_GRANTED) return;')
    elif name=='websocket/CocosWebSocket.java':
        needle='            new OkHttpClient.Builder()\n                .dispatcher(dispatcher)'
        if text.count(needle)!=1:raise SystemExit('Pinned WebSocket client builder changed')
        text=text.replace(needle, '''            new OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .dispatcher(dispatcher)''')
    else:
        text=text.replace('getColumnIndex(', 'getColumnIndexOrThrow(')
    write_generated(target,text)

# Isolate vendor Java helpers from other game SDKs and the embedding host. Keep installed
# sources untouched and pin every native source whose JNI names are rewritten.
isolation=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['dependencyIsolation']
def relocate(value):
    for old,new in isolation['packages'].items():
        value=value.replace(old,new).replace(old.replace('/','.'),new.replace('/','.'))
        value=value.replace(old.replace('/','_'),new.replace('/','_'))
    return value

for target in javaOut.rglob('*.java'):
    text=target.read_text()
    updated=relocate(text)
    if updated!=text:write_generated(target,updated)

nativeRoot=root/'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native'
for name,digest in isolation['nativeSourceSha256'].items():
    original=nativeRoot/name
    if hashlib.sha256(original.read_bytes()).hexdigest()!=digest:
        raise SystemExit('Pinned JNI dependency source changed: '+name)
    text=original.read_text()
    updated=relocate(text)
    if updated==text:raise SystemExit('Expected vendor JNI names not found: '+name)
    write_generated(out/original.name,updated)

# Cocos aborts on EGL_BAD_SURFACE in debug even when an embedding host has already
# destroyed its Surface. Keep other EGL errors visible; only retirement is expected.
glSource=root/'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/cocos/renderer/gfx-gles3/GLES3GPUContext.cpp'
glHash=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['GLES3GPUContextSha256']
if hashlib.sha256(glSource.read_bytes()).hexdigest()!=glHash:raise SystemExit('Pinned GLES3 context source changed')
gl=glSource.read_text()
gl=gl.replace('#include <thread>', '#include <thread>\nextern "C" bool billiardsSurfacePresentationAllowed();')
gl=gl.replace('void GLES3GPUContext::present(const GLES3GPUSwapchain *swapchain) {', 'void GLES3GPUContext::present(const GLES3GPUSwapchain *swapchain) {\n    if (!billiardsSurfacePresentationAllowed()) return;')
swap='    EGL_CHECK(eglSwapBuffers(eglDisplay, swapchain->eglSurface));'
if gl.count(swap)!=1:raise SystemExit('GLES3 present changed')
gl=gl.replace(swap,'''    if (!billiardsSurfacePresentationAllowed()) return;
    eglSwapBuffers(eglDisplay, swapchain->eglSurface);
    const EGLint error = eglGetError();
    if (error != EGL_SUCCESS) {
        if (!billiardsSurfacePresentationAllowed() && (error == EGL_BAD_SURFACE || error == EGL_BAD_NATIVE_WINDOW)) return;
        CC_LOG_ERROR("SDK eglSwapBuffers error: 0x%x", error);
#if CC_DEBUG > 0
        CC_ABORT();
#endif
    }''')
make='    EGL_CHECK(succeeded = eglMakeCurrent(eglDisplay, drawSurface, readSurface, context));'
if gl.count(make)!=1:raise SystemExit('GLES3 makeCurrent changed')
gl=gl.replace(make,'''    succeeded = eglMakeCurrent(eglDisplay, drawSurface, readSurface, context);
    const EGLint error = eglGetError();
    if (error != EGL_SUCCESS) {
        if (!billiardsSurfacePresentationAllowed() && (error == EGL_BAD_SURFACE || error == EGL_BAD_NATIVE_WINDOW)) return false;
        CC_LOG_ERROR("SDK eglMakeCurrent error: 0x%x", error);
#if CC_DEBUG > 0
        CC_ABORT();
#endif
    }''')
write_generated(out/'GLES3GPUContext.cpp',gl)

# Core only: while resetting a detached runtime, boot the fixed idle Launcher on
# a 1x1 PBUFFER. The existing embedding target does not compile this adapter.
swapSource=nativeRoot/'cocos/renderer/gfx-gles3/GLES3Swapchain.cpp'
swapHash=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['GLES3SwapchainSha256']
if hashlib.sha256(swapSource.read_bytes()).hexdigest()!=swapHash:raise SystemExit('Pinned GLES3 swapchain source changed')
swapText=swapSource.read_text()
swapText=swapText.replace('#include "GLES3Device.h"', '#include "GLES3Device.h"\nextern "C" bool hjGameOffscreenResetAllowed();')
needle='    ANativeWindow_setBuffersGeometry(window, width, height, nFmt);'
if swapText.count(needle)!=2:raise SystemExit('Swapchain native window setup changed')
swapText=swapText.replace(needle, '    if (window) ANativeWindow_setBuffersGeometry(window, width, height, nFmt);',1)
needle='    EGLSurfaceType surfaceType = _xr ? _xr->acquireEGLSurfaceType(getTypedID()) : EGLSurfaceType::WINDOW;'
if swapText.count(needle)!=1:raise SystemExit('Swapchain surface selection changed')
swapText=swapText.replace(needle,needle+'\n    if (!window && hjGameOffscreenResetAllowed()) surfaceType = EGLSurfaceType::PBUFFER;')
write_generated(out/'CoreGLES3Swapchain.cpp',swapText)

# The shared swapchain precondition must recognize that same explicit Core-only
# reset mode. Normal first launch and all non-Core targets still require a window.
baseSwapSource=nativeRoot/'cocos/renderer/gfx-base/GFXSwapchain.cpp'
baseSwapHash=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['GFXSwapchainSha256']
if hashlib.sha256(baseSwapSource.read_bytes()).hexdigest()!=baseSwapHash:raise SystemExit('Pinned base swapchain source changed')
baseSwapText=baseSwapSource.read_text()
needle='    CC_ASSERT(info.windowHandle);'
if baseSwapText.count(needle)!=1:raise SystemExit('Base swapchain precondition changed')
baseSwapText=baseSwapText.replace('#include "GFXSwapchain.h"', '#include "GFXSwapchain.h"\nextern "C" bool hjGameOffscreenResetAllowed();')
baseSwapText=baseSwapText.replace(needle, '    CC_ASSERT(info.windowHandle || hjGameOffscreenResetAllowed());')
write_generated(out/'CoreGFXSwapchain.cpp',baseSwapText)

# RenderWindow framebuffers borrow swapchain textures. Destroy these attachments
# before Root deletes swapchains; destructor member order is otherwise too late.
rootSource=root/'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native/cocos/core/Root.cpp'
rootHash=json.loads((root/'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['RootSha256']
if hashlib.sha256(rootSource.read_bytes()).hexdigest()!=rootHash:raise SystemExit('Pinned Root source changed')
rootText=rootSource.read_text()
needle='    CC_SAFE_DELETE(_batcher);'
if rootText.count(needle)!=1:raise SystemExit('Root destruction changed')
rootText=rootText.replace(needle, needle+"\n\n    // SDK: framebuffers borrow swapchain textures; enqueue their destruction first.\n    destroyWindows();\n    _mainRenderWindow = nullptr;\n    _curRenderWindow = nullptr;\n    _tempWindow = nullptr;")
write_generated(out/'Root.cpp',rootText)
write_generated(out/'provenance.json',json.dumps({'engine':'3.8.8', 'patches':[
    {'source':str(source.relative_to(root)), 'sourceSha256':expected, 'change':'reuse process TLS key'},
    {'source':str(glSource.relative_to(root)), 'sourceSha256':glHash, 'change':'gate invalid surface presentation'},
    {'source':str(rootSource.relative_to(root)), 'sourceSha256':rootHash, 'change':'destroy windows before swapchains'},
    {'source':str(swapSource.relative_to(root)), 'sourceSha256':swapHash, 'change':'Core only: explicit offscreen idle Launcher reset'},
    {'source':str(baseSwapSource.relative_to(root)), 'sourceSha256':baseSwapHash, 'change':'Core only: accept a null window exclusively during offscreen reset'}
], 'dependencyIsolation':isolation},indent=2)+'\n')

# Generic Cocos audio is additive; legacy capability audio remains untouched.
from cocos_audio_adapter import stage as stage_audio
audio_inputs = stage_audio(source.parents[4], out)
write_generated(out/'audio-provenance.json', json.dumps(audio_inputs, indent=2)+'\n')

notices = []
for target in sorted([*out.glob('*.cpp'), *javaOut.rglob('*.java')]):
    header = strip_cocos_file_header(target)
    if header:
        notices.append(str(target.relative_to(out)).encode() + b'\n' + header)
write_generated(out/'COCOS_SOURCE_NOTICES.txt', b'\n\n'.join(notices).decode() + '\n')
