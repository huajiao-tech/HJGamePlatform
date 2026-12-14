#!/usr/bin/env python3
"""Compile the patched DevicePresent queue body; CPU/stub evidence, not GPU proof."""
import argparse
import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def patched_present(engine: Path, work: Path) -> str:
    """Apply the complete production patch to a private, pinned source fixture."""
    files = [
        'platform/openharmony/OpenHarmonyPlatform.cpp',
        'platform/openharmony/OpenHarmonyPlatform.h',
        'platform/openharmony/WorkerMessageQueue.h',
        'platform/openharmony/napi/NapiHelper.cpp',
        'bindings/jswrapper/jsvm/ScriptEngine.cpp',
        'renderer/gfx-gles3/GLES3GPUContext.cpp',
        'renderer/gfx-gles2/GLES2GPUContext.cpp',
        'renderer/gfx-gles3/GLES3Swapchain.cpp',
        'renderer/gfx-gles3/GLES3Buffer.cpp',
        'renderer/gfx-gles3/GLES3Texture.cpp',
        'renderer/gfx-gles3/GLES3Framebuffer.cpp',
        'renderer/gfx-gles3/GLES3Std.h',
        'renderer/gfx-gles3/GLES3GPUObjects.h',
        'renderer/gfx-agent/DeviceAgent.cpp',
        'renderer/gfx-base/GFXSwapchain.cpp',
        'core/Root.cpp',
        'scene/RenderWindow.cpp',
        'network/WebSocket-libwebsockets.cpp',
        'network/HttpClient.cpp',
    ]
    for relative in files:
        target = work/'native/cocos'/relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(engine/'native/cocos'/relative, target)
    shutil.copy2(engine/'native/CMakeLists.txt', work/'native/CMakeLists.txt')
    subprocess.run(
        ['patch', '--force', '--fuzz=0', '-p1', '-i',
         str(ROOT/'harmony/har/creator-3.8.8-harmony.patch')],
        cwd=work, check=True, stdout=subprocess.DEVNULL)
    spec = importlib.util.spec_from_file_location(
        'render_queue_patcher', ROOT/'scripts/patch-cocos-harmony-xcomponent.py')
    patcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(patcher)
    patcher.extra_patch(work)
    agent = (work/'native/cocos/renderer/gfx-agent/DeviceAgent.cpp').read_text()
    start = agent.index('void DeviceAgent::present() {')
    present = agent[start:agent.index('void DeviceAgent::setMultithreaded(', start)]
    # The harness below replaces queue primitives and the called GL finish, not
    # the production method body or its immutable ENQUEUE capture list.
    assert 'ENQUEUE_MESSAGE_4(' in present and 'ENQUEUE_MESSAGE_5(' in present
    assert 'renderTarget, hjRenderTarget,' in present
    assert present.count('HJ_RENDER_FRAME_EXECUTING(') == 2
    assert present.count('HJ_FINISH_CONTROL_FRAME();') == 2
    assert present.count('HJ_RENDER_FRAME_COMPLETE(') == 2
    for body in present.split('actor->present();')[1:]:
        assert (body.index('HJ_FINISH_CONTROL_FRAME();') <
                body.index('HJ_OBSERVER_FRAME_COMPLETE(') <
                body.index('HJ_RENDER_FRAME_COMPLETE('))
    return present


PRELUDE = r'''#include <cassert>
#include <cstdint>
#include <functional>
#include <iostream>
#include <string>
#include <utility>
#include <vector>
#include "HarmonyRenderCoordinator.h"
using C=hjgame::RenderCoordinator;using O=hjgame::GraphicsObserver;
using R=hjgame::SurfaceRegistry;using Owner=hjgame::MountIdentity;
struct Window {int references=1;};
int OH_NativeWindow_NativeObjectReference(void* p){++static_cast<Window*>(p)->references;return 0;}
int OH_NativeWindow_NativeObjectUnreference(void* p){auto* w=static_cast<Window*>(p);assert(w->references>1);--w->references;return 0;}
extern "C" void hjHarmonyWakeLifecycle(){}
std::vector<std::function<void()>> gpu;
struct Captured {uint64_t frame,device,target;};
std::vector<Captured> captured;
std::vector<std::string> calls,events;
uint64_t executingFrame=0,executingDevice=0;
const void* expectedSwap=nullptr;
bool expectWindow=true;
int actorCalls=0,controlFinishes=0;
void collect(){for(auto& e:C::takeEvents())events.push_back(std::move(e));}
int count(const char* type){collect();int n=0;const auto key=std::string("\"type\":\"")+type+'"';for(auto& e:events)if(e.find(key)!=std::string::npos)++n;return n;}
bool snapshotContains(uint64_t device,const char* key,uint64_t value){return O::snapshot(device).find(std::string("\"")+key+"\":"+std::to_string(value))!=std::string::npos;}
void executing(uint64_t frame,uint64_t device,uint64_t target){
 executingFrame=frame;executingDevice=device;captured.push_back({frame,device,target});C::gpuFrameExecuting(frame,device,target);
}
void controlFinish(){
 calls.push_back("finish");
 if(!expectWindow){assert(C::executingControlSwapchain()==expectedSwap);++controlFinishes;}
 // This stub establishes call ordering only. It deliberately makes no claim
 // about EGL, glFinish or driver-memory completion.
 assert(!snapshotContains(executingDevice,"frameCompleted",executingFrame));
}
void observerComplete(uint64_t frame,uint64_t device){
 assert(calls.back()=="finish");O::completed(frame,device);calls.push_back("observer");
 assert(snapshotContains(device,"frameCompleted",frame));
}
void coordinatorComplete(uint64_t frame,uint64_t device,uint64_t target){
 assert(calls.back()=="observer");C::frameCompleted(frame,device,target);calls.push_back("coordinator");
}
#define CC_PLATFORM 10
#define CC_PLATFORM_OPENHARMONY 10
#define HJ_OBSERVER_FRAME_COMPLETE(frame,epoch) observerComplete(frame,epoch)
#define HJ_RENDER_FRAME_EXECUTING(frame,epoch,target) executing(frame,epoch,target)
#define HJ_FINISH_CONTROL_FRAME() controlFinish()
#define HJ_RENDER_FRAME_COMPLETE(frame,epoch,target) coordinatorComplete(frame,epoch,target)
#define ENQUEUE_MESSAGE_4(q,t,n1,v1,n2,v2,n3,v3,n4,v4,...) gpu.push_back([n1=v1,n2=v2,n3=v3,n4=v4](){__VA_ARGS__;})
#define ENQUEUE_MESSAGE_5(q,t,n1,v1,n2,v2,n3,v3,n4,v4,n5,v5,...) gpu.push_back([n1=v1,n2=v2,n3=v3,n4=v4,n5=v5](){__VA_ARGS__;})
namespace cc {namespace gfx {
struct Actor {
 void present(){
  ++actorCalls;calls.push_back("actor");
  if(expectWindow){assert(C::mayPresent(expectedSwap));C::gpuPresented(expectedSwap);}
  else assert(!C::mayPresent(expectedSwap));
 }
};
struct Semaphore {
 int permits=2; // Cocos MAX_CPU_FRAME_AHEAD initializes two producer permits.
 void wait(){assert(permits>0);--permits;}
 void signal(){++permits;}
};
struct MessageQueue {int flushes=0;static void freeChunksInFreeQueue(MessageQueue*){}void finishWriting(){++flushes;}};
struct DeviceAgent {
 Actor* _actor;MessageQueue* _mainMessageQueue;bool _xr=false;
 Semaphore _frameBoundarySemaphore;int _currentIndex=0;
 static constexpr int MAX_FRAME_INDEX=3;void present();
};
'''

CHECKS = r'''
}}
const Owner owner{1,"00000000-0000-4000-8000-000000000001"};
std::shared_ptr<hjgame::SurfaceLease> lease;
Window window;int component=0,context=0,swap=0;
std::vector<hjgame::SurfaceEvent*> surfaceEvents;
std::vector<hjgame::MountEvent*> revoked;
auto enqueue=[](hjgame::SurfaceEvent* e){surfaceEvents.push_back(e);};
auto revoke=[](hjgame::MountEvent* e){revoked.push_back(e);};
uint64_t setup(){
 assert(R::authorize(owner));assert(R::bind(&component,owner));assert(R::create(&component,&window,100,200,enqueue));
 lease=surfaceEvents.back()->lease;C::registered(lease);delete surfaceEvents.back();surfaceEvents.clear();
 assert(C::desiredWindow(lease,100,200));assert(C::beginEngine(owner));C::runtimeRegistered(1);
 auto epoch=O::beginDevice(&context);O::queueStarted();C::deviceCreated(epoch);C::deviceInitialized(epoch);
 C::gpuSurfaceBound(&swap,false,&window,100,200);C::gpuFramebufferReady(&swap,100,200,true);C::gpuCommitTarget();
 assert(C::windowReady());C::launcherReady(1);expectedSwap=&swap;collect();return epoch;
}
void retire(){C::retiringTarget();C::gpuTargetFinished(&swap);C::gpuTargetRetired(&swap);}
void execute(size_t index){
 assert(index<gpu.size());const auto before=calls.size();gpu[index]();
 assert(calls.size()==before+4);assert(calls[before]=="actor");assert(calls[before+1]=="finish");
 assert(calls[before+2]=="observer");assert(calls[before+3]=="coordinator");
}
int main(int argc,char** argv){
 struct ReleaseGlobalLease {~ReleaseGlobalLease(){lease.reset();}} releaseGlobalLease;
 assert(argc==2);const std::string mode=argv[1];const bool xr=mode=="xr"||mode=="control_xr";
 auto epoch=setup();cc::gfx::Actor actor;cc::gfx::MessageQueue queue;
 cc::gfx::DeviceAgent device{};device._actor=&actor;device._mainMessageQueue=&queue;device._xr=xr;
 if(mode=="normal"||mode=="xr"){
  assert(C::beginProducerFrame());device.present();C::endProducerFrame();
  assert(C::beginProducerFrame());device.present();C::endProducerFrame();
  // The real method returned twice: the semaphore's initial permits are not
  // completion evidence. XR also returns before its message executes.
  assert(actorCalls==0&&gpu.size()==2&&captured.empty());
  assert(snapshotContains(epoch,"frameSubmitted",2));assert(snapshotContains(epoch,"frameCompleted",0));
  assert(queue.flushes==(xr?0:2));assert(device._frameBoundarySemaphore.permits==(xr?2:0));
  assert(C::armPresent(11,owner,1));
  execute(0);assert(snapshotContains(epoch,"frameCompleted",1));assert(count("targetPresented")==0);
  execute(1);assert(snapshotContains(epoch,"frameCompleted",2));assert(count("targetPresented")==0);
  assert(captured[0].frame==1&&captured[1].frame==2&&captured[0].device==epoch&&captured[1].device==epoch);
  assert(captured[0].target!=0&&captured[0].target==captured[1].target);
  assert(C::beginProducerFrame());device.present();C::endProducerFrame();execute(2);
  assert(count("targetPresented")==1&&actorCalls==3&&controlFinishes==0);
  return 0;
 }
 if(mode=="immutable_capture"){
  assert(C::beginProducerFrame());device.present();C::endProducerFrame();
  assert(actorCalls==0&&gpu.size()==1);assert(snapshotContains(epoch,"frameCompleted",0));
  // Fault injection: move the active target and observer Device identity
  // after submission. The actual queue closure must retain its old keys.
  retire();assert(C::desiredWindow(lease,100,200));C::gpuSurfaceBound(&swap,false,&window,100,200);
  C::gpuFramebufferReady(&swap,100,200,true);C::gpuCommitTarget();
  int laterContext=0;const auto later=O::beginDevice(&laterContext);assert(later>epoch);
  expectWindow=false;expectedSwap=nullptr;execute(0);
  assert(captured.size()==1&&captured[0].frame==1&&captured[0].device==epoch&&captured[0].target!=0);
  assert(snapshotContains(epoch,"frameCompleted",1));assert(snapshotContains(later,"frameCompleted",0));
  assert(!C::mayPresent(&swap));assert(count("targetPresented")==0);return 0;
 }
 assert(mode=="control_normal"||mode=="control_xr");
 assert(R::revoke(owner,revoke));for(auto* e:revoked)delete e;revoked.clear();C::mountRevoked(owner);R::seal(1,revoke);
 assert(C::beginReset(21,1,1));retire();
 assert(R::event(&component,&window,0,0,0,true,enqueue));const auto surface=lease->id;
 delete surfaceEvents.back();surfaceEvents.clear();lease.reset();C::surfaceDestroyed(surface,owner);
 for(auto* e:revoked)delete e;revoked.clear();
 C::deviceDriverFinished(epoch);C::deviceObjectsDestroyed(epoch);O::contextDestroyed(&context);O::queueJoined(epoch);
 assert(O::retiredBalanced(epoch));C::deviceQueueJoined(epoch,true);
 int newContext=0;C::runtimeRegistered(2);const auto next=O::beginDevice(&newContext);O::queueStarted();C::deviceCreated(next);C::deviceInitialized(next);
 C::gpuSurfaceBound(&swap,true,nullptr,1,1);C::gpuFramebufferReady(&swap,1,1,true);C::gpuCommitTarget();C::launcherReady(2);
 assert(C::needsEngineProgress()&&!C::windowReady());expectWindow=false;expectedSwap=&swap;
 assert(C::beginProducerFrame()&&C::producerIsControl());device.present();C::endProducerFrame();
 assert(C::beginProducerFrame()&&C::producerIsControl());device.present();
 assert(actorCalls==0&&gpu.size()==2&&snapshotContains(next,"frameCompleted",0));assert(count("resetCompleted")==0);
 execute(0);assert(controlFinishes==1);assert(count("resetCompleted")==0);assert(!C::needsEngineProgress());
 // The first consumer frame cannot complete reset while another producer
 // scope is live, nor after that scope ends while its message is queued.
 C::endProducerFrame();assert(count("resetCompleted")==0);assert(!C::beginProducerFrame());
 execute(1);assert(controlFinishes==2);assert(count("resetCompleted")==1);
 assert(snapshotContains(next,"frameCompleted",2));assert(!C::needsEngineProgress());
 assert(captured[0].frame==1&&captured[1].frame==2&&captured[0].device==next&&captured[1].device==next);
 assert(captured[0].target!=0&&captured[0].target==captured[1].target);assert(count("targetPresented")==0);
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator', type=Path, required=True)
    args = parser.parse_args()
    engine = args.creator/'Contents/Resources/resources/3d/engine'
    with tempfile.TemporaryDirectory(prefix='harmony-render-consumer-queue-') as directory:
        work = Path(directory)
        present = patched_present(engine, work)
        include = work/'native_window'
        include.mkdir()
        (include/'external_window.h').write_text(
            '#pragma once\nint OH_NativeWindow_NativeObjectReference(void*);\n'
            'int OH_NativeWindow_NativeObjectUnreference(void*);\n')
        source = work/'consumer.cpp'
        source.write_text(PRELUDE + present + CHECKS)
        binary = work/'consumer'
        subprocess.run(
            ['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(work),
             '-I', str(work/'native/cocos/platform/openharmony'), str(source),
             '-o', str(binary)], check=True)
        for mode in ('normal', 'xr', 'immutable_capture', 'control_normal', 'control_xr'):
            subprocess.run([str(binary), mode], check=True)
            print('PASS patched DeviceAgent::present:', mode)
    print('CPU queue/stub regression only; no EGL, real GPU, driver-memory or device pass claimed')


if __name__ == '__main__':
    main()
