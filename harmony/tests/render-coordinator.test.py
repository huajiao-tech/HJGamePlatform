#!/usr/bin/env python3
"""Production coordinator/queue ordering regression; mocked NativeWindow/GL, no GPU proof."""
import argparse
import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator', type=Path, required=True)
    args = parser.parse_args()
    engine = args.creator/'Contents/Resources/resources/3d/engine'
    with tempfile.TemporaryDirectory(prefix='harmony-render-coordinator-') as directory:
        work = Path(directory)
        include = work/'native_window'
        include.mkdir()
        (include/'external_window.h').write_text('#pragma once\nint OH_NativeWindow_NativeObjectReference(void*);\nint OH_NativeWindow_NativeObjectUnreference(void*);\n')
        source = work/'ordering.cpp'
        source.write_text(r'''#include <cassert>
#include <functional>
#include <iostream>
#include <string>
#include <vector>
#include "HarmonyRenderCoordinator.h"
struct Window { int refs=1; bool refFails=false; };
Window window, replacement, next;
int OH_NativeWindow_NativeObjectReference(void* p) {auto* w=static_cast<Window*>(p);if(w->refFails)return -1;++w->refs;return 0;}
int OH_NativeWindow_NativeObjectUnreference(void* p) {auto* w=static_cast<Window*>(p);assert(w->refs>0);--w->refs;return 0;}
extern "C" void hjHarmonyWakeLifecycle() {}
using C=hjgame::RenderCoordinator;using R=hjgame::SurfaceRegistry;using O=hjgame::GraphicsObserver;
using Owner=hjgame::MountIdentity;
const Owner a{1,"00000000-0000-4000-8000-000000000001"},b{2,"00000000-0000-4000-8000-000000000002"},c{2,"00000000-0000-4000-8000-000000000003"};
std::vector<hjgame::SurfaceEvent*> events;
std::vector<hjgame::MountEvent*> revocations;
auto enqueue=[](hjgame::SurfaceEvent* e){events.push_back(e);};
auto revoke=[](hjgame::MountEvent* e){revocations.push_back(e);};
std::vector<std::string> recorded;
void collect(){for(auto& value:C::takeEvents())recorded.push_back(std::move(value));}
int count(const char* type){collect();int n=0;const auto key=std::string("\"type\":\"")+type+'"';for(auto& e:recorded)if(e.find(key)!=std::string::npos)++n;return n;}
std::shared_ptr<hjgame::SurfaceLease> create(const Owner& owner,void* component,Window& window){
 assert(R::authorize(owner));C::authorized(owner,true);assert(R::bind(component,owner));assert(R::create(component,&window,100,200,enqueue));
 auto lease=events.back()->lease;C::registered(lease);delete events.back();events.pop_back();return lease;
}
void retire(void* swap){C::retiringTarget();C::gpuTargetFinished(swap);C::gpuTargetRetired(swap);}
void destroyed(void* component,Window& window,std::shared_ptr<hjgame::SurfaceLease>& lease){
 assert(R::event(component,&window,0,0,0,true,enqueue));auto id=lease->id;auto owner=lease->owner;
 delete events.back();events.pop_back();lease.reset();C::surfaceDestroyed(id,owner);
}
uint64_t device(void* context){auto epoch=O::beginDevice(context);O::queueStarted();C::deviceCreated(epoch);C::deviceInitialized(epoch);return epoch;}
void deviceRetired(void* context,uint64_t epoch){C::deviceDriverFinished(epoch);C::deviceObjectsDestroyed(epoch);O::contextDestroyed(context);O::queueJoined(epoch);C::deviceQueueJoined(epoch,O::retiredBalanced(epoch));}
uint64_t submit(uint64_t epoch){auto sequence=O::submitFrame();auto target=C::frameSubmitted(sequence,epoch);assert(target);return sequence;}
void complete(uint64_t sequence,uint64_t epoch,uint64_t target){C::gpuFrameExecuting(sequence,epoch,target);O::completed(sequence,epoch);C::frameCompleted(sequence,epoch,target);}
int main(int argc,char** argv){assert(argc==2);std::string mode=argv[1];int component=0,component2=0,context1=0,context2=0,swap=0;
 if(mode=="identity"){
  assert((!Owner{0,a.mountToken}.valid()));assert((!Owner{9007199254740992ULL,a.mountToken}.valid()));
  assert(hjgame::surfaceBindingEpochFromId("hjgame-9007199254740991-"+a.mountToken)==9007199254740991ULL);
  for(const auto& id:{"x-hjgame-1-"+a.mountToken,"hjgame-01-"+a.mountToken,"hjgame-1-"+a.mountToken+"f",std::string("hjgame-1-no_owner"),"hjgame-9007199254740992-"+a.mountToken})assert(hjgame::surfaceBindingEpochFromId(id)==0);
  assert(R::authorize(a));assert(R::bind(&component,a));assert(!R::authorize(b));assert(!R::bind(&component,b));
  window.refFails=true;assert(!R::create(&component,&window,100,200,enqueue));assert(window.refs==1&&events.empty());
  R::seal(1,revoke);assert(!R::create(&component,&window,100,200,enqueue));for(auto* e:revocations)delete e;return 0;
 }
 if(mode=="unstarted"){
  assert(R::revoke(a,revoke));C::mountRevoked(a);delete revocations.back();revocations.clear();assert(count("mountDrained")==1);assert(!R::authorize(a));
  R::seal(1,revoke);assert(C::beginReset(1,1,0));assert(count("resetCompleted")==1);assert(recorded.back().find("unstarted\\\":true")!=std::string::npos);return 0;
 }
 auto lease=create(a,&component,window);assert(window.refs==2);
 assert(C::desiredWindow(lease,100,200));assert(C::beginEngine(a));
 if(mode=="partial_init"){
  assert(C::engineWasStarted()&&C::runtimeEpoch()==0);assert(C::beginReset(1,1,0));assert(count("resetStarted")==1&&count("resetCompleted")==0);
  C::engineFailed(a);assert(!C::needsEngineProgress()&&count("lifecycleFailed")==1&&count("resetCompleted")==0);return 0;
 }
 C::runtimeRegistered(1);auto first=device(&context1);
 C::gpuSurfaceBound(&swap,false,&window,100,200);C::gpuFramebufferReady(&swap,100,200,true);C::gpuCommitTarget();assert(C::windowReady());assert(C::acceptInput(lease));C::launcherReady(1);
 if(mode=="superseded"){
  assert(R::create(&component,&replacement,100,200,enqueue));auto next=events.back()->lease;
  lease->mouseLeftActive.store(true);assert(!next->mouseLeftActive.load());assert(!lease->canPresent());assert(R::event(&component,&window,0,0,1,false,enqueue));assert(!lease->canPresent());assert(!C::windowReady());
  assert(R::revoke(a,revoke));assert(!next->canPresent());assert(!R::inputLease(&component,&replacement));
  for(auto* e:events)delete e;for(auto* e:revocations)delete e;return 0;
 }
 if(mode=="target_overlap"){
  assert(C::beginProducerFrame());auto frame=submit(first);auto target=C::frameSubmitted(frame,first);C::endProducerFrame();
  int anotherSwap=0;C::gpuSurfaceBound(&anotherSwap,false,&window,100,200);assert(!C::windowReady()&&count("lifecycleFailed")==1);assert(!C::beginProducerFrame());
  C::gpuFrameExecuting(frame,first,target);assert(!C::mayPresent(&swap));C::gpuPresented(&swap);assert(count("targetPresented")==0);return 0;
 }
 if(mode=="driver_finish_missing"){
  C::retiringTarget();C::gpuTargetRetired(&swap);assert(count("lifecycleFailed")==1);assert(C::hasLiveTarget()&&!C::windowReady());return 0;
 }
 if(mode=="stale_reset"){
  assert(R::revoke(a,revoke));C::mountRevoked(a);for(auto* e:revocations)delete e;revocations.clear();retire(&swap);destroyed(&component,window,lease);
  auto lease2=create(b,&component2,next);assert(C::desiredWindow(lease2,100,200));C::gpuSurfaceBound(&swap,false,&next,100,200);C::gpuFramebufferReady(&swap,100,200,true);C::gpuCommitTarget();
  assert(C::windowReady());assert(!C::beginReset(99,1,0));assert(count("resetStarted")==0&&count("lifecycleFailed")==1&&C::windowReady());return 0;
 }
 if(mode=="framebuffer_failure"){
  retire(&swap);assert(C::desiredWindow(lease,100,200));C::gpuSurfaceBound(&swap,false,&window,100,200);C::gpuFramebufferReady(&swap,99,200,true);C::gpuCommitTarget();assert(!C::windowReady());assert(count("lifecycleFailed")==1);assert(!C::needsEngineProgress());return 0;
 }
 if(mode=="armed_frame"){
  assert(C::beginProducerFrame());auto f1=submit(first);auto t1=C::frameSubmitted(f1,first);C::endProducerFrame();
  assert(C::armPresent(11,a,1));C::gpuFrameExecuting(f1,first,t1);assert(C::mayPresent(&swap));C::gpuPresented(&swap);complete(f1,first,t1);assert(count("targetPresented")==0);
  assert(C::beginProducerFrame());auto f2=submit(first);auto t2=C::frameSubmitted(f2,first);C::endProducerFrame();C::gpuFrameExecuting(f2,first,t2);C::gpuPresented(&swap);complete(f2,first,t2);assert(count("targetPresented")==1);
  assert(R::revoke(a,revoke));C::mountRevoked(a);assert(!C::mayPresent(&swap));assert(!C::acceptInput(lease));return 0;
 }
 assert(mode=="reset_join"||mode=="reset_quarantine"||mode=="post_reset_bind_failure"||mode=="post_reset_framebuffer_failure"||mode=="post_reset_commit_failure");
 assert(R::revoke(a,revoke));C::mountRevoked(a);for(auto* e:revocations)delete e;revocations.clear();R::seal(1,revoke);
 assert(C::beginReset(21,1,1));assert(count("resetStarted")==1);assert(count("resetCompleted")==0);
 retire(&swap);assert(count("mountDrained")==0);destroyed(&component,window,lease);assert(window.refs==1);assert(count("mountDrained")==1);deviceRetired(&context1,first);
 C::runtimeRegistered(2);auto second=device(&context2);C::gpuSurfaceBound(&swap,true,nullptr,1,1);C::gpuFramebufferReady(&swap,1,1,true);C::gpuCommitTarget();assert(!C::windowReady());assert(C::needsEngineProgress());C::launcherReady(2);
 assert(C::beginProducerFrame());assert(C::producerIsControl());auto f1=submit(second);auto t1=C::frameSubmitted(f1,second);C::endProducerFrame();
 assert(C::beginProducerFrame());auto f2=submit(second);auto t2=C::frameSubmitted(f2,second);
 C::gpuFrameExecuting(f1,second,t1);assert(C::executingControlSwapchain()==&swap);complete(f1,second,t1);assert(count("resetCompleted")==0);assert(!C::needsEngineProgress());
 if(mode=="reset_quarantine"){
  C::graphicsError(0x505);C::endProducerFrame();complete(f2,second,t2);assert(count("resetCompleted")==0&&count("lifecycleFailed")==1);assert(!C::needsEngineProgress());assert(recorded.back().find("requestId\\\":21")!=std::string::npos);return 0;
 }
 C::endProducerFrame();assert(count("resetCompleted")==0);complete(f2,second,t2);assert(count("resetCompleted")==1);assert(!C::needsEngineProgress());assert(!C::beginProducerFrame());
 // A completed control target is explicitly retired before binding a new Window.
 retire(&swap);auto lease2=create(b,&component2,next);assert(C::desiredWindow(lease2,100,200));
 if(mode=="post_reset_bind_failure") C::targetBindFailed("egl_window_surface_failed");
 else if(mode=="post_reset_framebuffer_failure"||mode=="post_reset_commit_failure") {
  C::gpuSurfaceBound(&swap,false,&next,100,200);
  if(mode=="post_reset_framebuffer_failure") C::gpuFramebufferReady(&swap,99,200,true);
  else C::gpuCommitTarget();
 }
 if(mode.rfind("post_reset_",0)==0) {
  assert(count("lifecycleFailed")==1);assert(!C::windowReady()&&!C::needsEngineProgress());
  assert(recorded.back().find("sessionGeneration\\\":2")!=std::string::npos);
  assert(recorded.back().find("requestId\\\":0")!=std::string::npos);return 0;
 }
 assert(C::armPresent(31,b,2));C::gpuSurfaceBound(&swap,false,&next,100,200);C::gpuFramebufferReady(&swap,100,200,true);C::gpuCommitTarget();assert(C::windowReady());
 assert(C::beginProducerFrame());auto f3=submit(second);auto t3=C::frameSubmitted(f3,second);C::endProducerFrame();C::gpuFrameExecuting(f3,second,t3);C::gpuPresented(&swap);complete(f3,second,t3);assert(count("targetPresented")==1);
 assert(!R::authorize(c));for(auto* e:revocations)delete e;
}
''')
        binary = work/'ordering'
        subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-I',str(work),'-I',str(ROOT/'harmony/har'),str(source),'-o',str(binary)],check=True)
        for mode in ('identity','unstarted','partial_init','superseded','target_overlap','driver_finish_missing','stale_reset','framebuffer_failure','armed_frame','reset_join','reset_quarantine','post_reset_bind_failure','post_reset_framebuffer_failure','post_reset_commit_failure'):
            subprocess.run([str(binary),mode],check=True)
            print('PASS production coordinator:',mode)
        # Actual locked source contracts; queue flushing is independent of the
        # first visible frame and the camera-free control path is explicit.
        window=(engine/'native/cocos/scene/RenderWindow.cpp').read_text()
        resume=window[window.index('void RenderWindow::onNativeWindowResume('):window.index('void RenderWindow::generateFrameBuffer(')]
        assert resume.index('createSurface(hWnd)') < resume.index('generateFrameBuffer()')
        tick=(engine/'native/cocos/engine/Engine.cpp').read_text()
        tick=tick[tick.index('void Engine::tick()'):tick.index('void Engine::doRestart()')]
        assert tick.index('if (_needRestart)') < tick.index('events::Tick::broadcast')
        spec=importlib.util.spec_from_file_location('patcher',ROOT/'scripts/patch-cocos-harmony-xcomponent.py')
        patcher=importlib.util.module_from_spec(spec);spec.loader.exec_module(patcher)
        # Source-apply all touched files against pinned Creator, no shared work writes.
        files=['platform/openharmony/OpenHarmonyPlatform.cpp','platform/openharmony/OpenHarmonyPlatform.h','platform/openharmony/WorkerMessageQueue.h','platform/openharmony/napi/NapiHelper.cpp','bindings/jswrapper/jsvm/ScriptEngine.cpp',
               'renderer/gfx-gles3/GLES3GPUContext.cpp','renderer/gfx-gles3/GLES3GPUObjects.h','renderer/gfx-gles2/GLES2GPUContext.cpp','renderer/gfx-gles3/GLES3Swapchain.cpp','renderer/gfx-gles3/GLES3Buffer.cpp','renderer/gfx-gles3/GLES3Texture.cpp','renderer/gfx-gles3/GLES3Framebuffer.cpp','renderer/gfx-agent/DeviceAgent.cpp','renderer/gfx-base/GFXSwapchain.cpp','core/Root.cpp','scene/RenderWindow.cpp','network/WebSocket-libwebsockets.cpp','network/HttpClient.cpp']
        for relative in files:
            target=work/'native/cocos'/relative;target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(engine/'native/cocos'/relative,target)
        shutil.copy2(engine/'native/cocos/renderer/gfx-gles3/GLES3Std.h',work/'native/cocos/renderer/gfx-gles3/GLES3Std.h')
        shutil.copy2(engine/'native/CMakeLists.txt', work/'native/CMakeLists.txt')
        subprocess.run(['patch','--force','--fuzz=0','-p1','-i',str(ROOT/'harmony/har/creator-3.8.8-harmony.patch')],cwd=work,check=True,stdout=subprocess.DEVNULL)
        patcher.extra_patch(work)
        cmake = (work/'native/CMakeLists.txt').read_text()
        assert 'cocos/platform/openharmony/modules/Accelerometer.' not in cmake
        assert 'cocos/platform/empty/modules/Accelerometer.cpp' in cmake
        assert 'libohsensor.so' not in cmake
        before={p:p.read_bytes() for p in work.rglob('*') if p.is_file()};patcher.extra_patch(work);assert all(p.read_bytes()==v for p,v in before.items())
        platform=(work/'native/cocos/platform/openharmony/OpenHarmonyPlatform.cpp').read_text()
        commit=platform[platform.index('extern "C" void hjHarmonyCommitRenderTarget()'):platform.index('extern "C" void hjHarmonyRetireRuntimeTarget()')]
        assert commit.index('ENQUEUE_MESSAGE_0')<commit.index('kickAndWait()')
        show=platform[platform.index('void OpenHarmonyPlatform::onSurfaceShow('):platform.index('bool OpenHarmonyPlatform::dispatchMouseWheelCB(')]
        assert show.index('WindowRecreated::broadcast')<show.index('hjHarmonyCommitRenderTarget()')
        context=(work/'native/cocos/renderer/gfx-gles3/GLES3GPUContext.cpp').read_text()
        finish=context[context.index('extern "C" void hjHarmonyFinishControlFrame()'):context.index('void GLES3GPUContext::present(')]
        assert finish.index('lifecycleMakeCurrent(swapchain->eglSurface)')<finish.index('EglTransactions::finish(')
        root=(work/'native/cocos/core/Root.cpp').read_text()
        frame=root[root.index('void Root::frameMove(float'):root.index('scene::RenderWindow *Root::createWindow')]
        assert frame.index('producerIsControl()')<frame.index('_device->present()')<frame.index('frameMoveBegin()')
        assert 'hjHarmonyCommitRenderTarget();' in root
        assert 'CC_ABORT();' in (work/'native/cocos/renderer/gfx-gles3/GLES3Std.h').read_text()
        assert 'eglTerminate(eglDisplay)' in context and '#if CC_PLATFORM != CC_PLATFORM_OPENHARMONY' in context
        print('PASS pinned Root/Engine/RenderWindow/GPU source fences, control-only path, explicit FBO flush and patch idempotence')
        print('LIMIT: no real EGL/graphics driver or device execution in this suite')


if __name__=='__main__':main()
