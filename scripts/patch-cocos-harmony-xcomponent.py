#!/usr/bin/env python3
"""Apply the locked Creator 3.8.8 HAR Surface/service-loop patch idempotently."""
from pathlib import Path
import hashlib
import shutil
import subprocess
import sys


def patch_graphics_observer(engine: Path) -> None:
    """Instrumentation only; also applies to an isolated frozen 548306c engine."""
    native = engine/'native/cocos'
    source = Path(__file__).resolve().parent.parent/'harmony/har'
    shutil.copy2(source/'HarmonyGraphicsObserver.h', native/'platform/openharmony/HarmonyGraphicsObserver.h')
    def change(path: Path, old: str, new: str) -> None:
        value = path.read_text()
        if new in value: return
        if value.count(old) != 1: raise SystemExit(f'Pinned graphics observer source differs: {path.name}')
        path.write_text(value.replace(old, new))
    def guarded(body: str) -> str:
        return '\n#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY\n' + body + '\n#endif\n'
    files = ['gfx-gles3/GLES3GPUContext.cpp', 'gfx-gles3/GLES3Swapchain.cpp', 'gfx-gles3/GLES3Buffer.cpp',
             'gfx-gles3/GLES3Texture.cpp', 'gfx-gles3/GLES3Framebuffer.cpp', 'gfx-agent/DeviceAgent.cpp']
    for relative in files:
        path = native/'renderer'/relative
        if '#include "platform/openharmony/HarmonyGraphicsObserver.h"' not in path.read_text():
            change(path, 'namespace cc {', guarded('#include "platform/openharmony/HarmonyGraphicsObserver.h"') + '\nnamespace cc {')
    context = native/'renderer/gfx-gles3/GLES3GPUContext.cpp'
    start = 'bool GLES3GPUContext::initialize(GLES3GPUStateCache *stateCache, GLES3GPUConstantRegistry *constantRegistry) {'
    change(context, start, start + guarded('    hjgame::GraphicsObserver::setSink([](const std::string& value) { CC_LOG_INFO("GP2_NATIVE %s", value.c_str()); });\n    hjgame::GraphicsObserver::beginDevice(this);'))
    change(context, '    _sharedContexts[threadID] = eglDefaultContext;', guarded('    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::CONTEXT, eglDefaultContext);\n    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::DEFAULT_SURFACE, eglDefaultSurface);') + '    _sharedContexts[threadID] = eglDefaultContext;')
    change(context, '        eglDefaultSurface = EGL_NO_SURFACE;', guarded('        hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::DEFAULT_SURFACE, eglDefaultSurface);') + '        eglDefaultSurface = EGL_NO_SURFACE;')
    change(context, '            EGL_CHECK(eglDestroyContext(eglDisplay, pair.second));', '            EGL_CHECK(eglDestroyContext(eglDisplay, pair.second));' + guarded('            hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::CONTEXT, pair.second);'))
    change(context, '        eglDefaultContext = EGL_NO_SURFACE;', guarded('        hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::CONTEXT, eglDefaultContext);') + '        eglDefaultContext = EGL_NO_SURFACE;')
    change(context, '    gles3wExit();', '    gles3wExit();' + guarded('    hjgame::GraphicsObserver::contextDestroyed(this);'))
    change(context, '    _sharedContexts[threadID] = context;', guarded('    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::CONTEXT, context);') + '    _sharedContexts[threadID] = context;')
    swap = native/'renderer/gfx-gles3/GLES3Swapchain.cpp'
    change(swap, '    if (_xr) {\n        GLES3Device::getInstance()->context()->makeCurrent(_gpuSwapchain, _gpuSwapchain);', guarded('    hjgame::GraphicsObserver::created(surfaceType == EGLSurfaceType::PBUFFER ? hjgame::GraphicsResource::CONTROL_SURFACE : hjgame::GraphicsResource::WINDOW_SURFACE, _gpuSwapchain->eglSurface);\n    hjgame::GraphicsObserver::observe("swapchain_initialized");') + '    if (_xr) {\n        GLES3Device::getInstance()->context()->makeCurrent(_gpuSwapchain, _gpuSwapchain);')
    change(swap, '        _gpuSwapchain->eglSurface = EGL_NO_SURFACE;', guarded('        hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::CONTROL_SURFACE, _gpuSwapchain->eglSurface);\n        hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::WINDOW_SURFACE, _gpuSwapchain->eglSurface);') + '        _gpuSwapchain->eglSurface = EGL_NO_SURFACE;')
    # on-resume allocation is inside a no-existing-surface branch; the marker
    # distinguishes a real new native surface from metadata-only createSurface.
    change(swap, '    context->makeCurrent(_gpuSwapchain, _gpuSwapchain);\n}', guarded('    // A retained surface is already in the ledger; only new WINDOW surfaces are absent.\n    if (_gpuSwapchain->eglSurface != EGL_NO_SURFACE) hjgame::GraphicsObserver::observe("swapchain_resume");') + '    context->makeCurrent(_gpuSwapchain, _gpuSwapchain);\n}')
    # Exact allocation hook in the resume branch, separate from initial allocation.
    value = swap.read_text()
    marker = '    // GP2_OBSERVER resumed surface allocation'
    if marker not in value:
        begin = value.index('void GLES3Swapchain::doCreateSurface(')
        end = value.index('\n    context->makeCurrent(_gpuSwapchain, _gpuSwapchain);', begin)
        position = value.rfind('    }', begin, end)
        body = guarded('    // GP2_OBSERVER resumed surface allocation\n        hjgame::GraphicsObserver::created(surfaceType == EGLSurfaceType::PBUFFER ? hjgame::GraphicsResource::CONTROL_SURFACE : hjgame::GraphicsResource::WINDOW_SURFACE, _gpuSwapchain->eglSurface);')
        value = value[:position] + body + value[position:]
        swap.write_text(value)
    buffer = native/'renderer/gfx-gles3/GLES3Buffer.cpp'
    change(buffer, '    CC_PROFILE_MEMORY_INC(Buffer, _size);', '    CC_PROFILE_MEMORY_INC(Buffer, _size);' + guarded('    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::BUFFER, _gpuBuffer, _size);'))
    change(buffer, '            CC_PROFILE_MEMORY_DEC(Buffer, _size);', '            CC_PROFILE_MEMORY_DEC(Buffer, _size);' + guarded('            hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::BUFFER, _gpuBuffer);'))
    change(buffer, '    CC_PROFILE_MEMORY_INC(Buffer, size);', '    CC_PROFILE_MEMORY_INC(Buffer, size);' + guarded('    hjgame::GraphicsObserver::resized(hjgame::GraphicsResource::BUFFER, _gpuBuffer, size);'))
    texture = native/'renderer/gfx-gles3/GLES3Texture.cpp'
    change(texture, '    cmdFuncGLES3CreateTexture(GLES3Device::getInstance(), _gpuTexture);', '    cmdFuncGLES3CreateTexture(GLES3Device::getInstance(), _gpuTexture);' + guarded('    hjgame::GraphicsObserver::created(_gpuTexture->useRenderBuffer ? hjgame::GraphicsResource::RENDERBUFFER : hjgame::GraphicsResource::TEXTURE, _gpuTexture, _gpuTexture->memoryAllocated ? _size : 0);'))
    change(texture, '            cmdFuncGLES3DestroyTexture(GLES3Device::getInstance(), _gpuTexture);', '            cmdFuncGLES3DestroyTexture(GLES3Device::getInstance(), _gpuTexture);' + guarded('            hjgame::GraphicsObserver::destroyed(_gpuTexture->useRenderBuffer ? hjgame::GraphicsResource::RENDERBUFFER : hjgame::GraphicsResource::TEXTURE, _gpuTexture);'))
    change(texture, '    cmdFuncGLES3ResizeTexture(GLES3Device::getInstance(), _gpuTexture);', '    cmdFuncGLES3ResizeTexture(GLES3Device::getInstance(), _gpuTexture);' + guarded('    if (!_isTextureView) hjgame::GraphicsObserver::resized(_gpuTexture->useRenderBuffer ? hjgame::GraphicsResource::RENDERBUFFER : hjgame::GraphicsResource::TEXTURE, _gpuTexture, _gpuTexture->memoryAllocated ? size : 0);'))
    framebuffer = native/'renderer/gfx-gles3/GLES3Framebuffer.cpp'
    change(framebuffer, '    cmdFuncGLES3CreateFramebuffer(GLES3Device::getInstance(), _gpuFBO);', '    cmdFuncGLES3CreateFramebuffer(GLES3Device::getInstance(), _gpuFBO);' + guarded('    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::FRAMEBUFFER, _gpuFBO);'))
    change(framebuffer, '        cmdFuncGLES3DestroyFramebuffer(GLES3Device::getInstance(), _gpuFBO);', '        cmdFuncGLES3DestroyFramebuffer(GLES3Device::getInstance(), _gpuFBO);' + guarded('        hjgame::GraphicsObserver::destroyed(hjgame::GraphicsResource::FRAMEBUFFER, _gpuFBO);'))
    agent = native/'renderer/gfx-agent/DeviceAgent.cpp'
    change(agent, '    setMultithreaded(true);', '    setMultithreaded(true);' + guarded('    hjgame::GraphicsObserver::queueStarted();'))
    change(agent, 'void DeviceAgent::doDestroy() {', 'void DeviceAgent::doDestroy() {' + guarded('    const auto hjObserverEpoch = hjgame::GraphicsObserver::currentEpoch();'))
    change(agent, '        _mainMessageQueue->terminateConsumerThread();\n\n        delete _mainMessageQueue;', '        _mainMessageQueue->terminateConsumerThread();' + guarded('        hjgame::GraphicsObserver::queueJoined(hjObserverEpoch);') + '\n        delete _mainMessageQueue;')
    change(agent, 'namespace cc {', '#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY\n#define HJ_OBSERVER_FRAME_COMPLETE(frame, epoch) hjgame::GraphicsObserver::completed(frame, epoch)\n#else\n#define HJ_OBSERVER_FRAME_COMPLETE(frame, epoch) ((void)0)\n#endif\n\nnamespace cc {')
    change(agent, 'void DeviceAgent::present() {', 'void DeviceAgent::present() {\n    uint64_t hjObserverFrame = 0, hjObserverEpoch = 0;' + guarded('    hjObserverFrame = hjgame::GraphicsObserver::submitFrame();\n    hjObserverEpoch = hjgame::GraphicsObserver::currentEpoch();'))
    change(agent, '        ENQUEUE_MESSAGE_1(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            {\n                actor->present();\n            });', '        ENQUEUE_MESSAGE_3(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            observerFrame, hjObserverFrame,\n            observerEpoch, hjObserverEpoch,\n            {\n                actor->present();\n                HJ_OBSERVER_FRAME_COMPLETE(observerFrame, observerEpoch);\n            });')
    change(agent, '        ENQUEUE_MESSAGE_2(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            frameBoundarySemaphore, &_frameBoundarySemaphore,\n            {\n                actor->present();\n                frameBoundarySemaphore->signal();\n            });', '        ENQUEUE_MESSAGE_4(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            frameBoundarySemaphore, &_frameBoundarySemaphore,\n            observerFrame, hjObserverFrame,\n            observerEpoch, hjObserverEpoch,\n            {\n                actor->present();\n                HJ_OBSERVER_FRAME_COMPLETE(observerFrame, observerEpoch);\n                frameBoundarySemaphore->signal();\n            });')
    std = native/'renderer/gfx-gles3/GLES3Std.h'
    # Observe the original error immediately before the original fatal path.
    change(std, '#if CC_DEBUG > 0', '#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY\n#include "platform/openharmony/HarmonyGraphicsObserver.h"\n#define HJ_OBSERVE_GL_ERROR(error, operation) hjgame::GraphicsObserver::glError(error, operation, __LINE__)\n#else\n#define HJ_OBSERVE_GL_ERROR(error, operation) ((void)0)\n#endif\n\n#if CC_DEBUG > 0')
    change(std, '                CC_LOG_ERROR("%s returned GL error: 0x%x", #x, err);', '                HJ_OBSERVE_GL_ERROR(err, #x);                         \\\n                CC_LOG_ERROR("%s returned GL error: 0x%x", #x, err);')


def patch_render_coordinator(engine: Path) -> None:
    """Bind target transactions to the actual Root and graphics-consumer calls."""
    native = engine/'native/cocos'
    source = Path(__file__).resolve().parent.parent/'harmony/har'
    for name in ('HarmonySurfaceLease.h', 'HarmonyRenderCoordinator.h', 'HarmonyEglTransactions.h'):
        shutil.copy2(source/name, native/'platform/openharmony'/name)
    def change(path: Path, old: str, new: str) -> None:
        text = path.read_text()
        if new in text: return
        if text.count(old) != 1: raise SystemExit(f'Pinned RenderTarget source differs: {path.name}')
        path.write_text(text.replace(old, new))
    def guarded(body: str) -> str:
        return '\n#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY\n' + body + '\n#endif\n'
    relatives = ['renderer/gfx-gles3/GLES3GPUContext.cpp', 'renderer/gfx-gles3/GLES3Swapchain.cpp',
                 'renderer/gfx-gles3/GLES3Framebuffer.cpp', 'renderer/gfx-agent/DeviceAgent.cpp', 'core/Root.cpp',
                 'scene/RenderWindow.cpp']
    for relative in relatives:
        path = native/relative
        if '#include "platform/openharmony/HarmonyRenderCoordinator.h"' not in path.read_text():
            change(path, 'namespace cc {', guarded('#include "platform/openharmony/HarmonyRenderCoordinator.h"') + '\nnamespace cc {')
    for relative in relatives[:3]:
        path = native/relative
        change(path, '#include "platform/openharmony/HarmonyRenderCoordinator.h"', '#include "platform/openharmony/HarmonyRenderCoordinator.h"\n#include "platform/openharmony/HarmonyEglTransactions.h"')
    objects = native/'renderer/gfx-gles3/GLES3GPUObjects.h'
    change(objects, '    void present(const GLES3GPUSwapchain *swapchain);', '    void present(const GLES3GPUSwapchain *swapchain);' + guarded('    bool lifecycleMakeCurrent(EGLSurface surface);'))
    context = native/'renderer/gfx-gles3/GLES3GPUContext.cpp'
    change(context, '    hjgame::GraphicsObserver::beginDevice(this);', '    hjgame::GraphicsObserver::beginDevice(this);\n    hjgame::RenderCoordinator::deviceCreated(hjgame::GraphicsObserver::epochForContext(this));')
    change(context, '    bindContext(true);\n\n    return true;', '    ' + """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
    if (!lifecycleMakeCurrent(eglDefaultSurface)) return false;
    hjgame::RenderCoordinator::deviceInitialized(hjgame::GraphicsObserver::epochForContext(this));
#else
    bindContext(true);
#endif
    return true;""")
    change(context, 'void GLES3GPUContext::destroy() {', 'void GLES3GPUContext::destroy() {' + guarded("""    if (eglDefaultContext && eglDefaultSurface) {
        if (!lifecycleMakeCurrent(eglDefaultSurface) || !hjgame::EglTransactions::finish(eglDisplay, eglDefaultContext, eglDefaultSurface, "device_retire")) return;
        // All SDK-owned contexts, including any future shared context, must
        // finish on this consumer before destruction. A context still owned
        // by another thread fails binding and quarantines rather than ACKing.
        for (const auto& pair : _sharedContexts) {
            if (pair.second == eglDefaultContext) continue;
            const bool bound = makeCurrent(eglDefaultSurface, eglDefaultSurface, pair.second);
            if (!hjgame::EglTransactions::bound(bound, eglDisplay, pair.second, eglDefaultSurface, "device_retire") ||
                !hjgame::EglTransactions::finish(eglDisplay, pair.second, eglDefaultSurface, "device_retire")) return;
        }
        hjgame::RenderCoordinator::deviceDriverFinished(hjgame::GraphicsObserver::epochForContext(this));
        hjgame::GraphicsObserver::observe("device_driver_commands_finished");
    }"""))
    change(context, '        makeCurrent(EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
        const bool detached = makeCurrent(EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        if (!hjgame::EglTransactions::eglResult(detached, "device_retire", "egl_make_current_failed") ||
            !hjgame::EglTransactions::current(EGL_NO_DISPLAY, EGL_NO_CONTEXT, EGL_NO_SURFACE, EGL_NO_SURFACE, "device_retire")) return;
#else
        makeCurrent(EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
#endif""")
    change(context, '        EGL_CHECK(eglDestroySurface(eglDisplay, eglDefaultSurface));', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
        if (!hjgame::EglTransactions::destroySurface(eglDisplay, eglDefaultSurface, "device_retire")) return;
#else
        EGL_CHECK(eglDestroySurface(eglDisplay, eglDefaultSurface));
#endif""")
    change(context, '            EGL_CHECK(eglDestroyContext(eglDisplay, pair.second));', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
            if (!hjgame::EglTransactions::destroyContext(eglDisplay, pair.second)) return;
#else
            EGL_CHECK(eglDestroyContext(eglDisplay, pair.second));
#endif""")
    change(context, '        EGL_CHECK(eglDestroyContext(eglDisplay, eglDefaultContext));', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
        if (!hjgame::EglTransactions::destroyContext(eglDisplay, eglDefaultContext)) return;
#else
        EGL_CHECK(eglDestroyContext(eglDisplay, eglDefaultContext));
#endif""")
    change(context, '    hjgame::GraphicsObserver::contextDestroyed(this);', '    hjgame::RenderCoordinator::deviceObjectsDestroyed(hjgame::GraphicsObserver::epochForContext(this));\n    hjgame::GraphicsObserver::contextDestroyed(this);')
    change(context, '    if (!hjHarmonySurfacePresentationAllowed()) return;', '    if (!hjgame::RenderCoordinator::mayPresent(swapchain)) return;')
    change(context, '    makeCurrent(swapchain, swapchain);', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
    if (!lifecycleMakeCurrent(swapchain->eglSurface) || !hjgame::EglTransactions::glResult("window_render")) return;
#else
    makeCurrent(swapchain, swapchain);
#endif""")
    change(context, '    EGL_CHECK(eglSwapBuffers(eglDisplay, swapchain->eglSurface));', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
    EGLBoolean presented = EGL_FALSE;
    EGL_CHECK(presented = eglSwapBuffers(eglDisplay, swapchain->eglSurface));
    if (!hjgame::EglTransactions::eglResult(presented == EGL_TRUE, "window_present", "egl_swap_failed")) return;
    hjgame::RenderCoordinator::gpuPresented(swapchain);
#else
    EGL_CHECK(eglSwapBuffers(eglDisplay, swapchain->eglSurface));
#endif""")
    swap = native/'renderer/gfx-gles3/GLES3Swapchain.cpp'
    change(swap, '    auto height = static_cast<int32_t>(info.height);\n    const auto *context = GLES3Device::getInstance()->context();', '    auto height = static_cast<int32_t>(info.height);\n    auto *context = GLES3Device::getInstance()->context();')
    change(swap, '    if (!window && hjGameOffscreenResetAllowed()) surfaceType = EGLSurfaceType::PBUFFER;', '''    if (hjGameOffscreenResetAllowed()) {
        // The control target belongs to this reset/new Device generation even
        // if an old ACE window has not delivered its destroyed callback yet.
        surfaceType = EGLSurfaceType::PBUFFER; width = height = 1;
    }''')
    change(swap, '    _gpuSwapchain->gpuColorTexture = static_cast<GLES3Texture *>(_colorTexture.get())->gpuTexture();', '    _gpuSwapchain->gpuColorTexture = static_cast<GLES3Texture *>(_colorTexture.get())->gpuTexture();' + guarded('    if (!context->lifecycleMakeCurrent(_gpuSwapchain->eglSurface)) return;\n    EGLint actualWidth = 0, actualHeight = 0;\n    if (!hjgame::EglTransactions::querySize(context->eglDisplay, _gpuSwapchain->eglSurface, actualWidth, actualHeight)) return;\n    hjgame::RenderCoordinator::gpuSurfaceBound(_gpuSwapchain, surfaceType == EGLSurfaceType::PBUFFER, window, actualWidth, actualHeight);'))
    change(swap, '        eglDestroySurface(context->eglDisplay, _gpuSwapchain->eglSurface);', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
        if (!context->lifecycleMakeCurrent(_gpuSwapchain->eglSurface) ||
            !hjgame::EglTransactions::finish(context->eglDisplay, context->eglDefaultContext, _gpuSwapchain->eglSurface, "target_retire")) return;
        hjgame::RenderCoordinator::gpuTargetFinished(_gpuSwapchain);
        hjgame::GraphicsObserver::observe("target_driver_commands_finished");
        if (!hjgame::EglTransactions::destroySurface(context->eglDisplay, _gpuSwapchain->eglSurface, "target_retire")) return;
#else
        eglDestroySurface(context->eglDisplay, _gpuSwapchain->eglSurface);
#endif""")
    change(swap, '        context->bindContext(true);', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
        if (!context->lifecycleMakeCurrent(context->eglDefaultSurface)) return;
        hjgame::RenderCoordinator::gpuTargetRetired(_gpuSwapchain);
        hjgame::GraphicsObserver::observe("target_retired");
#else
        context->bindContext(true);
#endif""")
    change(swap, 'void GLES3Swapchain::doCreateSurface(void *windowHandle) {', 'void GLES3Swapchain::doCreateSurface(void *windowHandle) {\n    bool hjCreatedSurface = false;')
    change(swap, '    // GP2_OBSERVER resumed surface allocation', '    // GP2_OBSERVER resumed surface allocation\n        hjCreatedSurface = true;')
    change(swap, '    context->makeCurrent(_gpuSwapchain, _gpuSwapchain);\n}', """#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
    if (!context->lifecycleMakeCurrent(_gpuSwapchain->eglSurface)) return;
    if (hjCreatedSurface) {
        EGLint actualWidth = 0, actualHeight = 0;
        if (!hjgame::EglTransactions::querySize(context->eglDisplay, _gpuSwapchain->eglSurface, actualWidth, actualHeight)) return;
        hjgame::RenderCoordinator::gpuSurfaceBound(_gpuSwapchain, false, window, actualWidth, actualHeight);
    }
#else
    context->makeCurrent(_gpuSwapchain, _gpuSwapchain);
#endif
}""")
    change(swap, '            CC_LOG_ERROR("Create window surface failed.");', '            CC_LOG_ERROR("Create window surface failed.");' + guarded('            hjgame::RenderCoordinator::targetBindFailed("egl_window_surface_failed");'))
    change(swap, '            CC_LOG_ERROR("Recreate window surface failed.");', '            CC_LOG_ERROR("Recreate window surface failed.");' + guarded('            hjgame::RenderCoordinator::targetBindFailed("egl_window_surface_failed");'))
    framebuffer = native/'renderer/gfx-gles3/GLES3Framebuffer.cpp'
    change(framebuffer, '    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::FRAMEBUFFER, _gpuFBO);', '''    hjgame::GraphicsObserver::created(hjgame::GraphicsResource::FRAMEBUFFER, _gpuFBO);
    if (_gpuFBO->framebuffer.swapchain) {
        if (!GLES3Device::getInstance()->context()->lifecycleMakeCurrent(_gpuFBO->framebuffer.swapchain->eglSurface)) return;
        GLint previous = 0;
        GL_CHECK(glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &previous));
        GL_CHECK(glBindFramebuffer(GL_DRAW_FRAMEBUFFER, _gpuFBO->framebuffer.getHandle()));
        GLenum status = GL_FRAMEBUFFER_UNDEFINED;
        GL_CHECK(status = glCheckFramebufferStatus(GL_DRAW_FRAMEBUFFER));
        GL_CHECK(glBindFramebuffer(GL_DRAW_FRAMEBUFFER, previous));
        if (!hjgame::EglTransactions::glResult("framebuffer_bind")) return;
        hjgame::RenderCoordinator::gpuFramebufferReady(_gpuFBO->framebuffer.swapchain, _gpuFBO->width, _gpuFBO->height, status == GL_FRAMEBUFFER_COMPLETE);
    }''')
    agent = native/'renderer/gfx-agent/DeviceAgent.cpp'
    change(agent, '        hjgame::GraphicsObserver::queueJoined(hjObserverEpoch);', '        hjgame::GraphicsObserver::queueJoined(hjObserverEpoch);\n        hjgame::RenderCoordinator::deviceQueueJoined(hjObserverEpoch, hjgame::GraphicsObserver::retiredBalanced(hjObserverEpoch));')
    change(agent, '#define HJ_OBSERVER_FRAME_COMPLETE(frame, epoch) hjgame::GraphicsObserver::completed(frame, epoch)', '''#define HJ_OBSERVER_FRAME_COMPLETE(frame, epoch) hjgame::GraphicsObserver::completed(frame, epoch)
#define HJ_RENDER_FRAME_EXECUTING(frame, epoch, target) hjgame::RenderCoordinator::gpuFrameExecuting(frame, epoch, target)
#define HJ_RENDER_FRAME_COMPLETE(frame, epoch, target) hjgame::RenderCoordinator::frameCompleted(frame, epoch, target)''')
    change(agent, '#define HJ_OBSERVER_FRAME_COMPLETE(frame, epoch) ((void)0)', '''#define HJ_OBSERVER_FRAME_COMPLETE(frame, epoch) ((void)0)
#define HJ_RENDER_FRAME_EXECUTING(frame, epoch, target) ((void)0)
#define HJ_RENDER_FRAME_COMPLETE(frame, epoch, target) ((void)0)''')
    change(agent, '    uint64_t hjObserverFrame = 0, hjObserverEpoch = 0;', '    uint64_t hjObserverFrame = 0, hjObserverEpoch = 0, hjRenderTarget = 0;')
    change(agent, '    hjObserverEpoch = hjgame::GraphicsObserver::currentEpoch();', '    hjObserverEpoch = hjgame::GraphicsObserver::currentEpoch();\n    hjRenderTarget = hjgame::RenderCoordinator::frameSubmitted(hjObserverFrame, hjObserverEpoch);')
    change(agent, '        ENQUEUE_MESSAGE_3(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            observerFrame, hjObserverFrame,', '        ENQUEUE_MESSAGE_4(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            observerFrame, hjObserverFrame,')
    change(agent, '        ENQUEUE_MESSAGE_4(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            frameBoundarySemaphore, &_frameBoundarySemaphore,', '        ENQUEUE_MESSAGE_5(\n            _mainMessageQueue, DevicePresent,\n            actor, _actor,\n            frameBoundarySemaphore, &_frameBoundarySemaphore,')
    value = agent.read_text()
    marker = '            renderTarget, hjRenderTarget,'
    if marker not in value:
        value = value.replace('            observerEpoch, hjObserverEpoch,\n            {\n                actor->present();', '            observerEpoch, hjObserverEpoch,\n            renderTarget, hjRenderTarget,\n            {\n                HJ_RENDER_FRAME_EXECUTING(observerFrame, observerEpoch, renderTarget);\n                actor->present();')
        value = value.replace('                HJ_OBSERVER_FRAME_COMPLETE(observerFrame, observerEpoch);', '                HJ_FINISH_CONTROL_FRAME();\n                HJ_OBSERVER_FRAME_COMPLETE(observerFrame, observerEpoch);\n                HJ_RENDER_FRAME_COMPLETE(observerFrame, observerEpoch, renderTarget);')
        agent.write_text(value)
    change(agent, '#define HJ_RENDER_FRAME_EXECUTING(frame, epoch, target) hjgame::RenderCoordinator::gpuFrameExecuting(frame, epoch, target)', 'extern "C" void hjHarmonyFinishControlFrame();\n#define HJ_FINISH_CONTROL_FRAME() hjHarmonyFinishControlFrame()\n#define HJ_RENDER_FRAME_EXECUTING(frame, epoch, target) hjgame::RenderCoordinator::gpuFrameExecuting(frame, epoch, target)')
    # The non-Harmony branch must remain source compatible.
    text = agent.read_text()
    text = text.replace('#define HJ_RENDER_FRAME_EXECUTING(frame, epoch, target) ((void)0)', '#define HJ_FINISH_CONTROL_FRAME() ((void)0)\n#define HJ_RENDER_FRAME_EXECUTING(frame, epoch, target) ((void)0)')
    agent.write_text(text)
    change(context, '#include "GLES3GPUObjects.h"', '#include "GLES3GPUObjects.h"\n#include "GLES3Device.h"')
    helper = '''
#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
bool GLES3GPUContext::lifecycleMakeCurrent(EGLSurface surface) {
    const bool contextChanged = eglGetCurrentContext() != eglDefaultContext;
    const bool bound = makeCurrent(surface, surface, eglDefaultContext);
    if (!hjgame::EglTransactions::bound(bound, eglDisplay, eglDefaultContext, surface, "target_bind")) return false;
    if (contextChanged) resetStates();
    return hjgame::EglTransactions::glResult("context_bind");
}
extern "C" void hjHarmonyFinishControlFrame() {
    const auto* swapchain = static_cast<const GLES3GPUSwapchain*>(hjgame::RenderCoordinator::executingControlSwapchain());
    if (!swapchain) return;
    auto* context = GLES3Device::getInstance()->context();
    if (!context->lifecycleMakeCurrent(swapchain->eglSurface) ||
        !hjgame::EglTransactions::finish(context->eglDisplay, context->eglDefaultContext, swapchain->eglSurface, "control_frame")) return;
    hjgame::GraphicsObserver::observe("control_driver_commands_finished");
}
#endif
'''
    change(context, 'void GLES3GPUContext::present(const GLES3GPUSwapchain *swapchain) {', helper + '\nvoid GLES3GPUContext::present(const GLES3GPUSwapchain *swapchain) {')
    root = native/'core/Root.cpp'
    # Retirement has already removed the old EGLSurface. Resizing here would
    # rebuild a framebuffer before WindowRecreated can bind the replacement.
    change(native/'platform/openharmony/OpenHarmonyPlatform.cpp',
           '            root->resize(size.width, size.height, ISystemWindow::mainWindowId);\n            events::WindowRecreated::broadcast(ISystemWindow::mainWindowId);',
           '            // RenderWindow binds its Surface before rebuilding the framebuffer.\n            events::WindowRecreated::broadcast(ISystemWindow::mainWindowId);')
    # RenderWindow owns both the resumed surface and its framebuffer. Bind the
    # real window first, then resize and create exactly one matching framebuffer.
    change(native/'scene/RenderWindow.cpp',
           '    _swapchain->createSurface(hWnd);\n    generateFrameBuffer();',
           '''    _swapchain->createSurface(hWnd);
#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
    if (!hjgame::RenderCoordinator::supportedDeviceReady()) return;
    const auto size = windowMgr->getWindow(windowId)->getViewSize();
    resize(size.width, size.height);
#else
    generateFrameBuffer();
#endif''')
    change(root, 'namespace cc {', 'extern "C" void hjHarmonyCommitRenderTarget();\nextern "C" bool hjGameOffscreenResetAllowed();\n\nnamespace cc {')
    change(root, '    info.width = static_cast<uint32_t>(size.width);\n    info.height = static_cast<uint32_t>(size.height);', '    info.width = static_cast<uint32_t>(size.width);\n    info.height = static_cast<uint32_t>(size.height);' + guarded('    if (hjGameOffscreenResetAllowed()) info.width = info.height = 1;'))
    change(root, '    _debugView = std::make_unique<pipeline::DebugView>();', '    _debugView = std::make_unique<pipeline::DebugView>();' + guarded('    hjHarmonyCommitRenderTarget();'))
    entry = 'void Root::frameMove(float deltaTime, int32_t totalFrames) { // NOLINT'
    change(root, entry, entry + guarded('    // HJ_RENDER_COORDINATOR_PATCH_V3\n    hjgame::RenderCoordinator::ProducerFrameScope frame;\n    if (!frame) return;\n    if (hjgame::RenderCoordinator::producerIsControl()) {\n        // Launcher intentionally has no camera. Submit a bounded control-only\n        // queue transaction, with a driver finish on its own context.\n        CCObject::deferredDestroy();\n        _device->present();\n        return;\n    }'))
    std = native/'renderer/gfx-gles3/GLES3Std.h'
    change(std, '#include "platform/openharmony/HarmonyGraphicsObserver.h"', '#include "platform/openharmony/HarmonyGraphicsObserver.h"\n#include "platform/openharmony/HarmonyRenderCoordinator.h"')
    change(std, '#define HJ_OBSERVE_GL_ERROR(error, operation) hjgame::GraphicsObserver::glError(error, operation, __LINE__)', '#define HJ_OBSERVE_GL_ERROR(error, operation) do { hjgame::GraphicsObserver::glError(error, operation, __LINE__); hjgame::RenderCoordinator::graphicsError(error); } while (0)')


def patch_embedded_egl(engine: Path) -> None:
    # eglGetDisplay(EGL_DEFAULT_DISPLAY) is shared with ArkUI/ArkWeb in the
    # embedding process. eglInitialize is idempotent, not reference counted.
    # Destroy our contexts/surfaces, but leave display termination to the host.
    for version in (2, 3):
        path = engine / f'native/cocos/renderer/gfx-gles{version}/GLES{version}GPUContext.cpp'
        old = '        EGL_CHECK(eglTerminate(eglDisplay));'
        new = '''#if CC_PLATFORM != CC_PLATFORM_OPENHARMONY
        EGL_CHECK(eglTerminate(eglDisplay));
#endif // The embedded Harmony Runtime does not own the process EGLDisplay.'''
        text = path.read_text()
        if new in text:
            continue
        if text.count(old) != 1:
            raise SystemExit(f'Pinned Harmony EGL source differs: {path.name}')
        path.write_text(text.replace(old, new))


def patch_surface_presentation(engine: Path) -> None:
    for version in (2, 3):
        path = engine / f'native/cocos/renderer/gfx-gles{version}/GLES{version}GPUContext.cpp'
        text = path.read_text()
        declaration = 'extern "C" bool hjHarmonySurfacePresentationAllowed();'
        if declaration not in text:
            needle = f'#include "GLES{version}GPUObjects.h"'
            if text.count(needle) != 1:
                raise SystemExit(f'Pinned Harmony presentation source differs: {path.name}')
            text = text.replace(needle, needle + '\n#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY\n' + declaration + '\n#endif')
        guard = '''#if CC_PLATFORM == CC_PLATFORM_OPENHARMONY
    // UI revocation is immediate; the worker's lease keeps any already-running
    // frame safe until its queued EGL detach. No later presentation may start.
    if (!hjHarmonySurfacePresentationAllowed()) return;
#endif'''
        if guard not in text:
            needle = f'void GLES{version}GPUContext::present(const GLES{version}GPUSwapchain *swapchain) {{'
            if text.count(needle) != 1:
                raise SystemExit(f'Pinned Harmony presentation method differs: {path.name}')
            text = text.replace(needle, needle + '\n' + guard)
        path.write_text(text)


def main() -> None:
    if len(sys.argv) == 3 and sys.argv[1] == '--observer-only':
        patch_graphics_observer(Path(sys.argv[2])/'Contents/Resources/resources/3d/engine')
        print('Applied graphics observer only; target/mount/reset behavior unchanged')
        return
    if len(sys.argv) != 2:
        raise SystemExit("usage: patch-cocos-harmony-xcomponent.py <CocosCreator.app>")
    engine = Path(sys.argv[1]) / 'Contents/Resources/resources/3d/engine'
    patch = Path(__file__).resolve().parent.parent / 'harmony/har/creator-3.8.8-harmony.patch'
    # Batch mode may silently invert the requested direction and return success.
    # Force honors --reverse/--forward; zero fuzz rejects mismatched context.
    stamp = engine/'.game-platform-base-patch'
    identity = hashlib.sha256(patch.read_bytes()).hexdigest()
    if stamp.exists():
        if stamp.read_text() != identity: raise SystemExit('Isolated Harmony base patch identity differs')
        extra_patch(engine); return
    command = ['patch', '--force', '--fuzz=0', '-p1', '-i', str(patch)]
    def check(direction: str) -> bool:
        return subprocess.run(command + ['--dry-run', direction], cwd=engine,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if check('--reverse'):
        print('Creator 3.8.8 HAR runtime patch already applied')
        stamp.write_text(identity); extra_patch(engine)
        return
    if not check('--forward'):
        raise SystemExit('Creator 3.8.8 source differs from the locked HAR patch; preserve local changes and review the engine diff')
    subprocess.run(command + ['--forward'], cwd=engine, check=True)
    stamp.write_text(identity); extra_patch(engine)
    print('Patched Creator 3.8.8 Surface, system TLS and fresh-VM reset')


def patch_background_present(engine: Path) -> None:
    context = engine/'native/cocos/renderer/gfx-gles3/GLES3GPUContext.cpp'
    old = '''    EGLBoolean presented = EGL_FALSE;
    EGL_CHECK(presented = eglSwapBuffers(eglDisplay, swapchain->eglSurface));
    if (!hjgame::EglTransactions::eglResult(presented == EGL_TRUE, "window_present", "egl_swap_failed")) return;'''
    new = '''    const EGLBoolean presented = eglSwapBuffers(eglDisplay, swapchain->eglSurface);
    const EGLint presentError = eglGetError();
    if (!hjgame::EglTransactions::windowPresentResult(presented == EGL_TRUE, presentError, swapchain)) return;'''
    text = context.read_text()
    if new in text: return
    if text.count(old) != 1: raise SystemExit('Pinned Window present source differs: GLES3GPUContext.cpp')
    context.write_text(text.replace(old, new))


def patch_target_retirement(engine: Path) -> None:
    swap = engine/'native/cocos/renderer/gfx-gles3/GLES3Swapchain.cpp'
    old = '''        if (!context->lifecycleMakeCurrent(_gpuSwapchain->eglSurface) ||
            !hjgame::EglTransactions::finish(context->eglDisplay, context->eglDefaultContext, _gpuSwapchain->eglSurface, "target_retire")) return;'''
    new = '''        // The native Window may already be gone. Finish this Context's queued
        // work on its existing default PBUFFER before destroying the old Surface.
        if (!context->lifecycleMakeCurrent(context->eglDefaultSurface) ||
            !hjgame::EglTransactions::finish(context->eglDisplay, context->eglDefaultContext, context->eglDefaultSurface, "target_retire")) return;'''
    text = swap.read_text()
    if new in text: return
    if text.count(old) != 1: raise SystemExit('Pinned target retirement source differs: GLES3Swapchain.cpp')
    swap.write_text(text.replace(old, new))


def extra_patch(engine: Path) -> None:
    source = Path(__file__).resolve().parent.parent/'harmony/har'
    cmake = engine/'native/CMakeLists.txt'
    cmake_source = cmake.read_text()
    # Keep the accelerometer interface without subscribing to device sensors.
    cmake_source = cmake_source.replace('        cocos/platform/openharmony/modules/Accelerometer.',
                                        '        cocos/platform/empty/modules/Accelerometer.')
    cmake_source = cmake_source.replace('        libohsensor.so\n', '')
    cmake.write_text(cmake_source)
    if any(marker in (engine/'native/cocos/core/Root.cpp').read_text() for marker in
           ('HJ_RENDER_COORDINATOR_PATCH_V1', 'HJ_RENDER_COORDINATOR_PATCH_V2')):
        raise SystemExit('Render coordinator source identity differs; rebuild the isolated editor from its locked base')
    # Stop queued Window presents on the calling UI thread. Apply this to an
    # already-patched V3 editor as well as a fresh pinned engine.
    napi = engine/'native/cocos/platform/openharmony/napi/NapiHelper.cpp'
    text = napi.read_text()
    for callback, visible in (('napiOnHide', 'false'), ('napiOnShow', 'true')):
        old = f'    CC_LOG_INFO("{callback}");'
        new = old + f'\n    hjgame::RenderCoordinator::setApplicationVisible({visible});'
        if new not in text:
            if text.count(old) != 1: raise SystemExit('Pinned application lifecycle source differs: NapiHelper.cpp')
            text = text.replace(old, new)
    napi.write_text(text)
    if 'HJ_RENDER_COORDINATOR_PATCH_V3' in (engine/'native/cocos/core/Root.cpp').read_text():
        patch_background_present(engine)
        patch_target_retirement(engine)
        for name in ('HarmonySurfaceLease.h', 'HarmonyRenderCoordinator.h', 'HarmonyGraphicsObserver.h', 'HarmonyEglTransactions.h'):
            shutil.copy2(source/name, engine/'native/cocos/platform/openharmony'/name)
        return
    patch_embedded_egl(engine)
    patch_surface_presentation(engine)
    patch_graphics_observer(engine)
    def replace(path: Path, old: str, new: str) -> None:
        text = path.read_text()
        if new in text: return
        if text.count(old) != 1: raise SystemExit(f'Pinned Harmony engine source differs: {path.name}')
        path.write_text(text.replace(old, new))
    source = Path(__file__).resolve().parent.parent/'harmony/har'
    shutil.copy2(source/'HarmonySurfaceLease.h', engine/'native/cocos/platform/openharmony/HarmonySurfaceLease.h')
    network = engine/'native/cocos/network/WebSocket-libwebsockets.cpp'
    shutil.copy2(source/'HarmonyRuntimeTLS.h', network.parent/'HarmonyRuntimeTLS.h')
    replace(network, '#include <atomic>', '#include <atomic>\n#include "HarmonyRuntimeTLS.h"')
    text = network.read_text()
    if 'hjHarmonyCreateCAFile(cc::network::Uri::parse(_url).getHostName())' not in text:
        start = text.index('    auto *fileUtils = cc::FileUtils::getInstance();', text.index('struct lws_vhost *WebSocketImpl::createVhost'))
        end = text.index('    return vhost;',start)
        text = text[:start]+'''    lws_context_creation_info info = convertToContextCreationInfo(protocols, true);
    std::string caFile;
    if (*sslConnectionOut) {
        caFile = hjHarmonyCreateCAFile(cc::network::Uri::parse(_url).getHostName());
        if (caFile.empty()) return nullptr;
        // Let LWS initialize x509_client_CA and SSL_VERIFY_PEER itself. A provided
        // context bypasses that state in the pinned mbedTLS backend.
        info.client_ssl_ca_filepath = caFile.c_str();
    }
    lws_vhost *vhost = lws_create_vhost(wsContext, &info);
    // lws_create_vhost synchronously imports the CA chain into its owned TLS context.
    if (!caFile.empty()) unlink(caFile.c_str());

'''+text[end:]
        network.write_text(text)
    # This option is consumed from the context in the pinned LWS client handshake.
    replace(network, '    info.user = nullptr;', '    info.options |= LWS_SERVER_OPTION_JUST_USE_RAW_ORIGIN;\n    info.user = nullptr;')
    replace(network, '    if (websocketInstances == nullptr || websocketInstances->empty()) {', '    if ((websocketInstances == nullptr || websocketInstances->empty()) && wsHelper) {')
    # Never let a missing strict TLS vhost fall back to the global context.
    replace(network, '        connectInfo.vhost = vhost;', '        connectInfo.vhost = vhost;\n        if (!vhost) { onConnectionError(); return; }')
    replace(network, '        connectInfo.origin = authority.c_str();',
            '        const ccstd::string origin = (uri.isSecure() ? "https://" : "http://") + authority;\n        connectInfo.origin = origin.c_str();')
    replace(network, '    lws_context_creation_info info = convertToContextCreationInfo(protocols, true);',
            '    lws_context_creation_info info = convertToContextCreationInfo(protocols, true);\n    info.options |= LWS_SERVER_OPTION_JUST_USE_RAW_ORIGIN;')
    # Standard Cocos XMLHttpRequest also uses native libcurl. Its bundled mbedTLS
    # backend implements parse_path; peer/hostname failures must never retry insecurely.
    http = engine/'native/cocos/network/HttpClient.cpp'
    replace(http, '''    ccstd::string sslCaFilename = client->getSSLVerification();
    if (sslCaFilename.empty()) {
        curl_easy_setopt(handle, CURLOPT_SSL_VERIFYPEER, 0L);
        curl_easy_setopt(handle, CURLOPT_SSL_VERIFYHOST, 0L);
    } else {
        curl_easy_setopt(handle, CURLOPT_SSL_VERIFYPEER, 1L);
        curl_easy_setopt(handle, CURLOPT_SSL_VERIFYHOST, 2L);
        curl_easy_setopt(handle, CURLOPT_CAINFO, sslCaFilename.c_str());
    }''', '''    if (curl_easy_setopt(handle, CURLOPT_SSL_VERIFYPEER, 1L) != CURLE_OK ||
        curl_easy_setopt(handle, CURLOPT_SSL_VERIFYHOST, 2L) != CURLE_OK ||
        curl_easy_setopt(handle, CURLOPT_CAINFO, nullptr) != CURLE_OK ||
        curl_easy_setopt(handle, CURLOPT_CAPATH, "/etc/security/certificates") != CURLE_OK) return false;''')
    platform = engine/'native/cocos/platform/openharmony/OpenHarmonyPlatform.cpp'
    replace(platform, '#include "base/Scheduler.h"', '#include "base/Scheduler.h"\nextern "C" bool hjGameOffscreenResetAllowed();')
    swap = engine/'native/cocos/renderer/gfx-gles3/GLES3Swapchain.cpp'
    replace(swap, '#include "GLES3Swapchain.h"', '#include "GLES3Swapchain.h"\nextern "C" bool hjGameOffscreenResetAllowed();')
    needle = '    EGLSurfaceType surfaceType = _xr ? _xr->acquireEGLSurfaceType(getTypedID()) : EGLSurfaceType::WINDOW;'
    replace(swap, needle, needle+'\n    if (!window && hjGameOffscreenResetAllowed()) surfaceType = EGLSurfaceType::PBUFFER;')
    base_swap = engine/'native/cocos/renderer/gfx-base/GFXSwapchain.cpp'
    replace(base_swap, '#include "GFXSwapchain.h"', '#include "GFXSwapchain.h"\nextern "C" bool hjGameOffscreenResetAllowed();')
    replace(base_swap, '    CC_ASSERT(info.windowHandle);', '    CC_ASSERT(info.windowHandle || hjGameOffscreenResetAllowed());')
    root = engine/'native/cocos/core/Root.cpp'
    replace(root, '    CC_SAFE_DELETE(_batcher);', '    CC_SAFE_DELETE(_batcher);\n    destroyWindows();\n    _mainRenderWindow = nullptr;\n    _curRenderWindow = nullptr;\n    _tempWindow = nullptr;')
    patch_render_coordinator(engine)
    patch_background_present(engine)
    patch_target_retirement(engine)


if __name__ == '__main__':
    main()
