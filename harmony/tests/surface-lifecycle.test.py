#!/usr/bin/env python3
"""Execute actual patched Worker Surface/service methods with NativeWindow/GL stubs.

These checks establish ownership and task ordering; full NDK/HAR and real EGL/
device checks remain separate requirements.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parents[2]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator',type=Path,required=True)
    parser.add_argument('--ndk-commands',type=Path)
    parser.add_argument('--ndk-debug',type=int,choices=(0,1))
    args=parser.parse_args()
    spec=importlib.util.spec_from_file_location('consumer_fixture',ROOT/'harmony/tests/render-consumer-queue.test.py')
    helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)
    with tempfile.TemporaryDirectory(prefix='harmony-surface-worker-') as directory:
        work=Path(directory)
        helper.patched_present(args.creator/'Contents/Resources/resources/3d/engine',work)
        platform=(work/'native/cocos/platform/openharmony/OpenHarmonyPlatform.cpp').read_text()
        begin=platform.index('void OpenHarmonyPlatform::applySurfaceEvent(')
        methods=platform[begin:platform.index('bool OpenHarmonyPlatform::dispatchMouseWheelCB(',begin)]
        begin=platform.index('void OpenHarmonyPlatform::pumpServiceTasks()')
        pump=platform[begin:platform.index('void OpenHarmonyPlatform::restartJSVM()',begin)]
        include=work/'native_window';include.mkdir()
        (include/'external_window.h').write_text('#pragma once\nint OH_NativeWindow_NativeObjectReference(void*);\nint OH_NativeWindow_NativeObjectUnreference(void*);\n')
        source=work/'worker.cpp'
        source.write_text(r'''#include <cassert>
#include <functional>
#include <memory>
#include <string>
#include <vector>
#include "HarmonyRenderCoordinator.h"
using C=hjgame::RenderCoordinator;using R=hjgame::SurfaceRegistry;using O=hjgame::GraphicsObserver;using Owner=hjgame::MountIdentity;
struct Window {int references=1;};Window first,second,third;
int OH_NativeWindow_NativeObjectReference(void* p){++static_cast<Window*>(p)->references;return 0;}
int OH_NativeWindow_NativeObjectUnreference(void* p){auto* w=static_cast<Window*>(p);assert(w->references>1);--w->references;return 0;}
extern "C" void hjHarmonyWakeLifecycle(){}
#define CC_LOG_INFO(...) ((void)0)
int uv_timer_stop(int*){return 0;}template<class F>int uv_timer_start(int*,F,int,int){return 0;}
int vmJobs=0,schedulerJobs=0,serviceTicks=0,retirements=0,creations=0,commits=0,swap=0,context=0;
namespace se {struct ScriptEngine {static ScriptEngine* getInstance(){static ScriptEngine s;return &s;}bool isValid(){return true;}void mainLoopUpdate(){++vmJobs;}};}
struct Scheduler {void runFunctionsToBePerformedInCocosThread(){++schedulerJobs;}};
struct Engine {std::shared_ptr<Scheduler> getScheduler(){return std::make_shared<Scheduler>();}};
struct Application {Engine* getEngine(){static Engine e;return &e;}};Application* currentApplication(){static Application a;return &a;}
#define CC_CURRENT_APPLICATION() currentApplication()
namespace cc {
struct ISystemWindow {static constexpr uint32_t mainWindowId=1;};
struct SystemWindow {void* handle=nullptr;struct Size {uint64_t width=0,height=0;}size;void setWindowHandle(void* p){handle=p;}void* getWindowHandle(){return handle;}void setViewSize(uint64_t w,uint64_t h){size={w,h};}Size getViewSize(){return size;}};
struct ISystemWindowInfo {void* externalHandle=nullptr;};
struct SystemWindowManager {std::unique_ptr<SystemWindow> window;SystemWindow* getWindow(uint32_t){return window.get();}void createWindow(const ISystemWindowInfo& info){window=std::make_unique<SystemWindow>();window->handle=info.externalHandle;}};
enum class MessageType {WM_XCOMPONENT_SURFACE_CREATED,WM_XCOMPONENT_SURFACE_CHANGED,WM_XCOMPONENT_SURFACE_HIDE,WM_XCOMPONENT_SURFACE_SHOW,WM_XCOMPONENT_SURFACE_DESTROY};
struct Root {static bool exists;static Root* getInstance(){static Root r;return exists?&r:nullptr;}void resize(uint64_t,uint64_t,uint32_t){}};bool Root::exists=false;
namespace events {
struct WindowDestroy {static void broadcast(uint32_t){++retirements;C::gpuTargetFinished(&swap);C::gpuTargetRetired(&swap);}};
struct WindowRecreated {static void broadcast(uint32_t){const auto& lease=hjgame::workerSurface();assert(lease);++creations;C::gpuSurfaceBound(&swap,false,lease->window,lease->initialWidth,lease->initialHeight);C::gpuFramebufferReady(&swap,lease->initialWidth,lease->initialHeight,true);}};
}
struct NapiHelper {static void napiCallFunction(const char* name){assert(std::string(name)=="billiardsServiceTick");++serviceTicks;}};
struct OpenHarmonyPlatform {SystemWindowManager manager;bool _surfaceVisible=false,_timerInited=true;void* _renderSurface=nullptr;int _timerHandle=0;
 template<class T>T* getInterface(){return &manager;}
 void applySurfaceEvent(const MessageType&,void*);void onSurfaceHide();void onSurfaceShow(void*);void pumpServiceTasks();static void timerCb(void*){}
};
}
extern "C" void hjHarmonyCommitRenderTarget(){++commits;C::gpuCommitTarget();}
namespace cc {
'''+methods+pump+r'''}
using Kind=cc::MessageType;
cc::OpenHarmonyPlatform platform;
std::vector<std::function<void()>> pending;
auto enqueue(Kind type){return [type](hjgame::SurfaceEvent* event){pending.push_back([type,event]{platform.applySurfaceEvent(type,event);});};}
auto revoked=[](hjgame::MountEvent* event){pending.push_back([event]{if(C::targetBelongsToMount(event->owner))platform.onSurfaceHide();C::mountRevoked(event->owner);delete event;});};
void drain(){while(!pending.empty()){auto next=pending.front();pending.erase(pending.begin());next();}}
std::vector<std::string> logEvents;
int count(const char* type){for(auto& e:C::takeEvents())logEvents.push_back(std::move(e));int n=0;const auto key=std::string("\"type\":\"")+type+'"';for(auto& e:logEvents)if(e.find(key)!=std::string::npos)++n;return n;}
uint64_t active(){return hjgame::workerSurface()?hjgame::workerSurface()->id:0;}
void close(void* component,Window& window){assert(R::event(component,&window,0,0,0,true,enqueue(Kind::WM_XCOMPONENT_SURFACE_DESTROY)));drain();assert(window.references==1);}
int main(int argc,char** argv){assert(argc==2);std::string mode=argv[1];int component=0;
 const Owner owner{1,"00000000-0000-4000-8000-000000000001"},nextOwner{1,"00000000-0000-4000-8000-000000000002"};
 assert(R::authorize(owner));C::authorized(owner,true);assert(R::bind(&component,owner));
 assert(R::create(&component,&first,100,200,enqueue(Kind::WM_XCOMPONENT_SURFACE_CREATED)));assert(first.references==2);
 if(mode=="revoke_before_created"){
  assert(R::revoke(owner,revoked));drain();assert(!active()&&!C::windowReady());assert(count("surfaceRegistered")==1&&count("targetReady")==0&&count("mountDrained")==0);
  close(&component,first);assert(count("surfaceDestroyed")==1&&count("mountDrained")==1);assert(!R::authorize(owner));return 0;
 }
 drain();assert(active()&&creations==0&&count("surfaceRegistered")==1);
 // Registration before nativeEngineInit records desired ownership; Root does
 // not exist until JS bootstrap. The actual Root initializer commits later.
 assert(C::beginEngine(owner));C::runtimeRegistered(1);auto epoch=O::beginDevice(&context);O::queueStarted();C::deviceCreated(epoch);C::deviceInitialized(epoch);
 cc::Root::exists=true;cc::events::WindowRecreated::broadcast(1);hjHarmonyCommitRenderTarget();assert(C::windowReady());auto firstId=active();
 if(mode=="hide_resume"){
  assert(R::event(&component,&first,0,0,0,false,enqueue(Kind::WM_XCOMPONENT_SURFACE_HIDE)));assert(!C::windowReady());drain();assert(retirements==1&&!C::hasLiveTarget());
  assert(R::event(&component,&first,100,200,1,false,enqueue(Kind::WM_XCOMPONENT_SURFACE_SHOW)));drain();assert(C::windowReady()&&active()==firstId&&creations==2&&commits==2);assert(count("targetReady")==2);
  assert(R::revoke(owner,revoked));drain();assert(!C::acceptInput(hjgame::workerSurface()));assert(count("mountDrained")==0);close(&component,first);assert(!active()&&count("mountDrained")==1);
  platform.pumpServiceTasks();assert(vmJobs==1&&schedulerJobs==1&&serviceTicks==1);return 0;
 }
 assert(mode=="replacement_and_old_destroy");
 assert(R::create(&component,&second,100,200,enqueue(Kind::WM_XCOMPONENT_SURFACE_CREATED)));assert(!C::windowReady());
 // A late SHOW cannot reverse replacement invalidation, even before Worker drain.
 assert(R::event(&component,&first,0,0,1,false,enqueue(Kind::WM_XCOMPONENT_SURFACE_SHOW)));assert(!C::windowReady());drain();auto secondId=active();assert(secondId>firstId&&C::windowReady());assert(retirements==1);
 close(&component,first);assert(active()==secondId&&C::windowReady()&&retirements==1);
 assert(R::revoke(owner,revoked));drain();assert(!C::windowReady()&&count("mountDrained")==0);close(&component,second);assert(count("mountDrained")==1);
 assert(R::authorize(nextOwner));C::authorized(nextOwner,true);int replacementComponent=0;assert(R::bind(&replacementComponent,nextOwner));
 // Revoked same-session component cannot automatically register a late window.
 assert(!R::create(&component,&third,100,200,enqueue(Kind::WM_XCOMPONENT_SURFACE_CREATED)));assert(third.references==1);
 assert(R::create(&replacementComponent,&third,100,200,enqueue(Kind::WM_XCOMPONENT_SURFACE_CREATED)));drain();assert(C::windowReady());
 R::seal(1,revoked);drain();assert(!C::windowReady());close(&replacementComponent,third);assert(count("mountDrained")==2);
 assert(!R::authorize(owner)&&!R::authorize(nextOwner));
}
''')
        binary=work/'worker'
        subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-I',str(work),'-I',str(ROOT/'harmony/har'),str(source),'-o',str(binary)],check=True)
        for mode in ('revoke_before_created','hide_resume','replacement_and_old_destroy'):
            subprocess.run([str(binary),mode],check=True)
            print('PASS actual patched Worker Surface methods:',mode)
        # Exact source safeguards around inputs and service-only progress.
        touch=platform[platform.index('void dispatchTouchEventCB('):platform.index('void onSurfaceChangedCB(')]
        assert 'SystemWindowManager' not in touch and 'ISystemWindow::mainWindowId' in touch
        mouse=platform[platform.index('void dispatchMouseEventCB('):platform.index('void dispatchHoverEventCB(')]
        assert mouse.index('SurfaceRegistry::inputLease(component, window)') < mouse.index('mouseLeftActive.store')
        assert 'lease->mouseLeftActive.load(std::memory_order_acquire)' in platform
        assert 'isMouseLeftActive' not in (work/'native/cocos/platform/openharmony/OpenHarmonyPlatform.h').read_text()
        napi=(work/'native/cocos/platform/openharmony/napi/NapiHelper.cpp').read_text()
        assert 'surfaceMountFromId(id)' in napi and 'SurfaceRegistry::bind(nativeXComponent, owner)' in napi
        assert 'exports.Has(OH_NATIVE_XCOMPONENT_OBJ) && exportFunctions(exports)' in napi
        initialize=napi[napi.index('static Napi::Value napiNativeEngineInit('):napi.index('static void napiNativeEngineStart(')]
        assert initialize.index('SurfaceRegistry::authorized(owner)') < initialize.index('OpenHarmonyPlatform::onMessageCallback(nullptr)')
        assert 'info.Length() != 2' in initialize and 'supportedDeviceReady()' in initialize
        assert platform.count('std::unique_ptr<hjgame::ScopedInput>')==3
        assert platform.count('RenderCoordinator::acceptInput(input->lease)')==3
        assert 'new hjgame::ScopedInput{lease, ev}' in platform
        assert 'return false;' in platform[platform.index('bool OpenHarmonyPlatform::dispatchMouseWheelCB('):]
        assert 'Engine::tick' in pump and 'mainLoopUpdate()' in pump
        print('PASS production input envelope and service-only microtask source boundaries')
        if args.ndk_commands:
            # Reuse actual configured NDK flags, replacing all engine include
            # roots consistently so pragma-once headers are never mixed with
            # duplicate copies from the shared build directory.
            engine=args.creator/'Contents/Resources/resources/3d/engine'
            for original in (engine/'native/cocos').rglob('*'):
                if original.is_file() and original.suffix in ('.h','.hpp','.inl'):
                    target=work/original.relative_to(engine)
                    if not target.exists():
                        target.parent.mkdir(parents=True,exist_ok=True)
                        shutil.copy2(original,target)
            commands=json.loads(args.ndk_commands.read_text())
            engine_root=next(item['file'].split('/native/cocos/')[0] for item in commands if item['file'].endswith('/core/Root.cpp'))
            files=['renderer/gfx-gles3/GLES3GPUContext.cpp','renderer/gfx-gles3/GLES3Swapchain.cpp',
                   'renderer/gfx-gles3/GLES3Buffer.cpp','renderer/gfx-gles3/GLES3Texture.cpp',
                   'renderer/gfx-gles3/GLES3Framebuffer.cpp','renderer/gfx-agent/DeviceAgent.cpp',
                   'renderer/gfx-base/GFXSwapchain.cpp','core/Root.cpp','scene/RenderWindow.cpp',
                   'platform/openharmony/OpenHarmonyPlatform.cpp','platform/openharmony/napi/NapiHelper.cpp','GameRuntime.cpp']
            for relative in files:
                item=next(entry for entry in commands if entry['file'].endswith('/'+relative))
                original=shlex.split(item['command']);command=[];index=0
                while index<len(original):
                    argument=original[index]
                    if argument in ('-o','-MF','-MT','-MQ'):
                        index+=2;continue
                    if argument in ('-c','-MD','-MMD'):
                        index+=1;continue
                    if argument==item['file']:
                        argument=str(ROOT/'harmony/har/GameRuntime.cpp' if relative=='GameRuntime.cpp' else work/'native/cocos'/relative)
                    argument=argument.replace(engine_root+'/native/cocos',str(work/'native/cocos'))
                    if argument=='-I'+engine_root+'/native':argument='-I'+str(work/'native')
                    command.append(argument);index+=1
                command[1:1]=['-I',str(work/'native/cocos'),'-I',str(work/'native/cocos'/Path(relative).parent),'-fsyntax-only']
                if args.ndk_debug is not None:
                    command=[('-DCC_DEBUG='+str(args.ndk_debug)) if value.startswith('-DCC_DEBUG=') else value for value in command]
                result=subprocess.run(command,cwd=item['directory'],capture_output=True,text=True)
                if result.returncode:
                    print(result.stderr)
                    raise RuntimeError('NDK syntax failed: '+relative)
                print('PASS full Native NDK syntax:',relative)
        print('LIMIT: NativeWindow/EGL are stubbed; no real driver/device pass')


if __name__=='__main__':main()
