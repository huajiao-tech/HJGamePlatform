#!/usr/bin/env python3
"""Run actual lifecycle EGL transactions with CC_DEBUG=0/1 and injected failures.

The transaction helpers, lifecycle bind, present, retire and device destroy are
production code. EGL/GL are deterministic stubs; this is not GPU/driver proof.
"""
import argparse
import importlib.util
from pathlib import Path
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parents[2]


def between(source,start,end):
    offset=source.index(start)
    return source[offset:source.index(end,offset)]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator',type=Path,required=True)
    args=parser.parse_args()
    spec=importlib.util.spec_from_file_location('fixture',ROOT/'harmony/tests/render-consumer-queue.test.py')
    fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
    with tempfile.TemporaryDirectory(prefix='harmony-egl-transactions-') as directory:
        work=Path(directory)
        fixture.patched_present(args.creator/'Contents/Resources/resources/3d/engine',work)
        context=(work/'native/cocos/renderer/gfx-gles3/GLES3GPUContext.cpp').read_text()
        swap=(work/'native/cocos/renderer/gfx-gles3/GLES3Swapchain.cpp').read_text()
        std=(work/'native/cocos/renderer/gfx-gles3/GLES3Std.h').read_text()
        macros=between(std,'#if CC_DEBUG > 0','\n#endif')+'\n#endif\n'
        lifecycle=between(context,'bool GLES3GPUContext::lifecycleMakeCurrent(','extern "C" void hjHarmonyFinishControlFrame(')
        control=between(context,'extern "C" void hjHarmonyFinishControlFrame(','\n#endif')
        present=between(context,'void GLES3GPUContext::present(','EGLContext GLES3GPUContext::getSharedContext(')
        napi=(work/'native/cocos/platform/openharmony/napi/NapiHelper.cpp').read_text()
        app_lifecycle=between(napi,'static void napiOnShow(', 'static void napiOnBackPress(').replace('&info)', '&)')
        destroy=between(context,'void GLES3GPUContext::destroy() {','void GLES3GPUContext::bindContext(')
        retire=between(swap,'void GLES3Swapchain::doDestroySurface() {','void GLES3Swapchain::doCreateSurface(')
        include=work/'native_window';include.mkdir()
        (include/'external_window.h').write_text('#pragma once\nint OH_NativeWindow_NativeObjectReference(void*);\nint OH_NativeWindow_NativeObjectUnreference(void*);\n')
        source=work/'egl.cpp'
        source.write_text(r'''#include <cassert>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>
#include "HarmonyRenderCoordinator.h"
using C=hjgame::RenderCoordinator;using O=hjgame::GraphicsObserver;using R=hjgame::SurfaceRegistry;using Owner=hjgame::MountIdentity;
#define CC_PLATFORM 10
#define CC_PLATFORM_OPENHARMONY 10
#define CC_SWAPPY_ENABLED 0
#define CC_LOG_ERROR(...) ((void)0)
#define CC_LOG_INFO(...) ((void)0)
struct Fatal{};
#define CC_ABORT() throw Fatal{}
#define HJ_OBSERVE_GL_ERROR(err,op) do {O::glError(err,op,__LINE__);C::graphicsError(err);} while(0)
using EGLDisplay=void*;using EGLContext=void*;using EGLSurface=void*;using EGLConfig=void*;using EGLBoolean=int;using EGLint=int;using GLenum=unsigned;
constexpr EGLBoolean EGL_TRUE=1,EGL_FALSE=0;constexpr int EGL_SUCCESS=0x3000,EGL_BAD_ALLOC=0x3003,EGL_BAD_NATIVE_WINDOW=0x300b,EGL_BAD_SURFACE=0x300d,EGL_CONTEXT_LOST=0x300e,EGL_DRAW=0x3059,EGL_READ=0x305a,EGL_WIDTH=0x3057,EGL_HEIGHT=0x3056;
constexpr auto EGL_NO_DISPLAY=nullptr;constexpr auto EGL_NO_CONTEXT=nullptr;constexpr auto EGL_NO_SURFACE=nullptr;constexpr GLenum GL_NO_ERROR=0;
void* handle(uintptr_t n){return reinterpret_cast<void*>(n);}
EGLDisplay currentDisplay=nullptr;EGLContext currentContext=nullptr;EGLSurface currentDraw=nullptr,currentRead=nullptr;
EGLint eglError=EGL_SUCCESS;GLenum glError=GL_NO_ERROR;
bool bindFails=false,bindError=false,wrongCurrent=false,detachFails=false,finishFails=false,destroySurfaceFails=false,destroyContextFails=false,queryFails=false,swapFails=false,windowAbandoned=false,defaultBindFails=false;
EGLint swapError=EGL_SUCCESS;int finishes=0,swaps=0;void (*onSwap)()=nullptr;
EGLint eglGetError(){auto e=eglError;eglError=EGL_SUCCESS;return e;}
GLenum glGetError(){auto e=glError;glError=GL_NO_ERROR;return e;}
EGLDisplay eglGetCurrentDisplay(){return currentDisplay;}EGLContext eglGetCurrentContext(){return currentContext;}EGLSurface eglGetCurrentSurface(int type){return type==EGL_DRAW?currentDraw:currentRead;}
EGLBoolean eglMakeCurrent(EGLDisplay display,EGLSurface draw,EGLSurface read,EGLContext context){
 if(windowAbandoned&&draw==handle(44)){eglError=EGL_BAD_NATIVE_WINDOW;return EGL_FALSE;}
 if(defaultBindFails&&draw==handle(33)){eglError=EGL_BAD_SURFACE;return EGL_FALSE;}
 if(bindFails||(detachFails&&!context)){if(bindError)eglError=0x3002;return EGL_FALSE;}
 currentDisplay=context?display:nullptr;currentContext=wrongCurrent?handle(999):context;currentDraw=draw;currentRead=read;return EGL_TRUE;
}
void glFinish(){++finishes;if(finishFails)glError=0x505;}
EGLBoolean eglDestroySurface(EGLDisplay,EGLSurface){return destroySurfaceFails?EGL_FALSE:EGL_TRUE;}
EGLBoolean eglDestroyContext(EGLDisplay,EGLContext){return destroyContextFails?EGL_FALSE:EGL_TRUE;}
EGLBoolean eglQuerySurface(EGLDisplay,EGLSurface,int type,EGLint* result){if(queryFails)return EGL_FALSE;*result=type==EGL_WIDTH?100:200;return EGL_TRUE;}
EGLBoolean eglSwapBuffers(EGLDisplay,EGLSurface){++swaps;if(onSwap)onSwap();eglError=swapError;return swapFails?EGL_FALSE:EGL_TRUE;}
EGLBoolean eglSwapInterval(EGLDisplay,int){return EGL_TRUE;}void gles3wExit(){}
struct Window {int refs=1;};Window window;
int OH_NativeWindow_NativeObjectReference(void* p){++static_cast<Window*>(p)->refs;return 0;}
int OH_NativeWindow_NativeObjectUnreference(void* p){auto* w=static_cast<Window*>(p);assert(w->refs>1);--w->refs;return 0;}
extern "C" void hjHarmonyWakeLifecycle(){}
'''+macros+r'''
#include "HarmonyEglTransactions.h"
namespace Napi {struct CallbackInfo {};}
namespace cc {
enum class MessageType {WM_APP_SHOW,WM_APP_HIDE};
struct WorkerMessageData {MessageType type;void* a;void* b;};
struct OpenHarmonyPlatform {static OpenHarmonyPlatform* getInstance(){static OpenHarmonyPlatform value;return &value;}void enqueue(const WorkerMessageData&) {}};
'''+app_lifecycle+r'''
}
namespace cc {namespace gfx {
struct GLES3GPUSwapchain {EGLSurface eglSurface=handle(44);int eglSwapInterval=1;};
struct GLES3GPUContext {
 EGLDisplay eglDisplay=handle(11);EGLContext eglDefaultContext=handle(22);EGLSurface eglDefaultSurface=handle(33);int _eglCurrentInterval=1;
 std::unordered_map<size_t,EGLContext> _sharedContexts{{1,eglDefaultContext}};
 bool makeCurrent(EGLSurface draw,EGLSurface read,EGLContext context){EGLBoolean accepted=EGL_FALSE;EGL_CHECK(accepted=eglMakeCurrent(eglDisplay,draw,read,context));return accepted==EGL_TRUE;}
 void resetStates(){}bool lifecycleMakeCurrent(EGLSurface);void present(const GLES3GPUSwapchain*);void destroy();
};
GLES3GPUContext ctx;
struct GLES3Device {static GLES3Device* getInstance(){static GLES3Device d;return &d;}GLES3GPUContext* context(){return &ctx;}};
struct GLES3Swapchain {GLES3GPUSwapchain* _gpuSwapchain;void doDestroySurface();};
'''+lifecycle+control+present+destroy+retire+r'''}}
using cc::gfx::ctx;using cc::gfx::GLES3GPUSwapchain;using cc::gfx::GLES3Swapchain;
const Owner owner{1,"00000000-0000-4000-8000-000000000001"};int component=0;
GLES3GPUSwapchain gpuSwap;std::shared_ptr<hjgame::SurfaceLease> lease;std::vector<hjgame::SurfaceEvent*> pending;std::vector<std::string> events;
auto enqueue=[](hjgame::SurfaceEvent* p){pending.push_back(p);};auto revoke=[](hjgame::MountEvent* p){delete p;};
int count(const char* type){for(auto& e:C::takeEvents())events.push_back(std::move(e));int n=0;for(auto& e:events)if(e.find(std::string("\"type\":\"")+type+'"')!=std::string::npos)++n;return n;}
uint64_t initDevice(uint64_t runtime){C::runtimeRegistered(runtime);auto epoch=O::beginDevice(&ctx);O::queueStarted();C::deviceCreated(epoch);C::deviceInitialized(epoch);O::created(hjgame::GraphicsResource::CONTEXT,ctx.eglDefaultContext);O::created(hjgame::GraphicsResource::DEFAULT_SURFACE,ctx.eglDefaultSurface);return epoch;}
uint64_t setup(bool bindTarget=true){assert(R::authorize(owner));C::authorized(owner,true);assert(R::bind(&component,owner));assert(R::create(&component,&window,100,200,enqueue));lease=pending.back()->lease;C::registered(lease);delete pending.back();pending.clear();assert(C::desiredWindow(lease,100,200));assert(C::beginEngine(owner));auto epoch=initDevice(1);O::created(hjgame::GraphicsResource::WINDOW_SURFACE,gpuSwap.eglSurface);if(bindTarget){C::gpuSurfaceBound(&gpuSwap,false,&window,100,200);C::gpuFramebufferReady(&gpuSwap,100,200,true);C::gpuCommitTarget();}C::launcherReady(1);assert(C::windowReady()==bindTarget);return epoch;}
void physicalDestroy(){assert(R::event(&component,&window,0,0,0,true,enqueue));auto id=lease->id;delete pending.back();pending.clear();lease.reset();C::surfaceDestroyed(id,owner);}
void retire(){C::retiringTarget();GLES3Swapchain swap{&gpuSwap};swap.doDestroySurface();}
void queueJoin(uint64_t epoch){O::queueJoined(epoch);C::deviceQueueJoined(epoch,O::retiredBalanced(epoch));}
int main(int argc,char** argv){struct ClearGlobalLease {~ClearGlobalLease(){lease.reset();}} clearGlobalLease;assert(argc==2);const std::string mode=argv[1];auto epoch=setup(mode!="untracked_bind_failure");bool fatal=false;
 if(mode=="untracked_bind_failure"){
  queryFails=true;EGLint width=0,height=0;assert(!hjgame::EglTransactions::querySize(ctx.eglDisplay,gpuSwap.eglSurface,width,height));
  assert(R::revoke(owner,revoke));C::mountRevoked(owner);physicalDestroy();assert(window.refs==2&&count("targetReady")==0&&count("mountDrained")==0);return 0;
 }
 const bool control=mode.find("control_")==0;
 if(control){
  assert(R::revoke(owner,revoke));C::mountRevoked(owner);R::seal(1,revoke);assert(C::beginReset(21,1,1));retire();physicalDestroy();ctx.destroy();queueJoin(epoch);assert(O::retiredBalanced(epoch));
  ctx=cc::gfx::GLES3GPUContext{};gpuSwap.eglSurface=handle(44);epoch=initDevice(2);O::created(hjgame::GraphicsResource::CONTROL_SURFACE,gpuSwap.eglSurface);C::gpuSurfaceBound(&gpuSwap,true,nullptr,1,1);C::gpuFramebufferReady(&gpuSwap,1,1,true);C::gpuCommitTarget();C::launcherReady(2);
  if(mode=="control_background")cc::napiOnHide(Napi::CallbackInfo{});
  assert(C::beginProducerFrame());auto frame=O::submitFrame();auto target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);
  bindFails=mode=="control_bind_false";wrongCurrent=mode=="control_identity";finishFails=mode=="control_finish_error";
  try{cc::gfx::hjHarmonyFinishControlFrame();}catch(const Fatal&){fatal=true;}
  if(!fatal){O::completed(frame,epoch);C::frameCompleted(frame,epoch,target);}
  if(mode=="control_success"||mode=="control_background"){assert(!fatal&&count("resetCompleted")==1&&finishes>=3);}else assert(count("resetCompleted")==0&&(fatal||!C::needsEngineProgress()));
  return 0;
 }
 if(mode=="retire_abandoned_window"||mode=="retire_default_bind_error"){
  const bool abandonAfterSwap=mode=="retire_abandoned_window";
  assert(C::armPresent(31,owner,1));assert(C::beginProducerFrame());auto frame=O::submitFrame();auto target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);
  if(abandonAfterSwap){onSwap=[](){cc::napiOnHide(Napi::CallbackInfo{});};swapFails=true;swapError=EGL_BAD_ALLOC;}
  ctx.present(&gpuSwap);O::completed(frame,epoch);C::frameCompleted(frame,epoch,target);assert(count("targetPresented")==int(!abandonAfterSwap));
  onSwap=nullptr;swapFails=false;swapError=EGL_SUCCESS;
  if(!abandonAfterSwap)cc::napiOnHide(Napi::CallbackInfo{});
  windowAbandoned=abandonAfterSwap;defaultBindFails=!windowAbandoned;
  try{retire();}catch(const Fatal&){fatal=true;}
  if(windowAbandoned){
   assert(!fatal&&count("targetRetired")==1&&gpuSwap.eglSurface==EGL_NO_SURFACE&&finishes>0);
   assert(currentDisplay==ctx.eglDisplay&&currentContext==ctx.eglDefaultContext&&currentDraw==ctx.eglDefaultSurface&&currentRead==ctx.eglDefaultSurface);
   assert(R::revoke(owner,revoke));C::mountRevoked(owner);physicalDestroy();assert(window.refs==1&&count("mountDrained")==1);ctx.destroy();queueJoin(epoch);assert(O::retiredBalanced(epoch)&&count("lifecycleFailed")==0);
  }else{
   assert((fatal||count("lifecycleFailed")==1)&&count("targetRetired")==0&&gpuSwap.eglSurface==handle(44));
   assert(R::revoke(owner,revoke));C::mountRevoked(owner);physicalDestroy();assert(window.refs==2&&count("mountDrained")==0);
  }
  return 0;
 }
 if(mode.find("background_inflight_")==0){
  assert(C::armPresent(31,owner,1));assert(C::beginProducerFrame());auto frame=O::submitFrame();auto target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);
  // Invoke the real onHide after admission, from inside the EGL swap stub.
  onSwap=[](){cc::napiOnHide(Napi::CallbackInfo{});};swapFails=true;
  swapError=mode=="background_inflight_bad_alloc"?EGL_BAD_ALLOC:mode=="background_inflight_context_lost"?EGL_CONTEXT_LOST:EGL_SUCCESS;
  try{ctx.present(&gpuSwap);}catch(const Fatal&){fatal=true;}
  assert(swaps==1&&count("targetPresented")==0&&count("targetRetired")==0&&count("mountDrained")==0&&eglGetError()==EGL_SUCCESS);
  if(mode=="background_inflight_bad_alloc"){
   assert(!fatal&&count("lifecycleFailed")==0&&C::hasLiveTarget()&&window.refs==2);
   O::completed(frame,epoch);C::frameCompleted(frame,epoch,target);
   cc::napiOnShow(Napi::CallbackInfo{});onSwap=nullptr;swapFails=false;swapError=EGL_SUCCESS;
   assert(C::beginProducerFrame());frame=O::submitFrame();target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);ctx.present(&gpuSwap);
   assert(swaps==2&&count("targetPresented")==1&&count("lifecycleFailed")==0);
  }else{
#if CC_DEBUG > 0
   assert(fatal==(swapError!=EGL_SUCCESS));
#else
   assert(!fatal);
#endif
   assert(fatal||(count("lifecycleFailed")==1&&!C::windowReady()));
  }
  return 0;
 }
 if(mode=="background_queued_present"){
  assert(C::armPresent(31,owner,1));assert(C::beginProducerFrame());auto frame=O::submitFrame();auto target=C::frameSubmitted(frame,epoch);C::endProducerFrame();
  // The real NAPI callback only enqueues its Worker message in this fixture.
  // The already-submitted GPU frame must stop before that message is drained.
  cc::napiOnHide(Napi::CallbackInfo{});assert(!C::windowReady()&&!C::renderPassAllowed()&&!C::beginProducerFrame());
  C::gpuFrameExecuting(frame,epoch,target);ctx.present(&gpuSwap);assert(swaps==0&&count("targetPresented")==0&&count("lifecycleFailed")==0);
  O::completed(frame,epoch);C::frameCompleted(frame,epoch,target);assert(C::hasLiveTarget()&&window.refs==2&&count("targetRetired")==0&&count("mountDrained")==0);
  cc::napiOnShow(Napi::CallbackInfo{});assert(C::windowReady()&&C::beginProducerFrame());frame=O::submitFrame();target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);
  ctx.present(&gpuSwap);assert(swaps==1&&count("targetPresented")==1&&count("lifecycleFailed")==0);return 0;
 }
 if(mode.find("device_")==0){
  retire();assert(R::revoke(owner,revoke));C::mountRevoked(owner);physicalDestroy();
  finishFails=mode=="device_finish_error";destroySurfaceFails=mode=="device_surface_false";destroyContextFails=mode=="device_context_false";detachFails=mode=="device_detach_false";
  try{ctx.destroy();}catch(const Fatal&){fatal=true;}
  queueJoin(epoch);assert(fatal||!O::retiredBalanced(epoch));assert(!C::supportedDeviceReady()&&count("resetCompleted")==0);return 0;
 }
 if(mode=="success"){
  assert(C::armPresent(31,owner,1));assert(C::beginProducerFrame());auto frame=O::submitFrame();auto target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);ctx.present(&gpuSwap);assert(swaps==1&&count("targetPresented")==1);O::completed(frame,epoch);C::frameCompleted(frame,epoch,target);
  retire();assert(count("targetRetired")==1&&gpuSwap.eglSurface==EGL_NO_SURFACE);assert(R::revoke(owner,revoke));C::mountRevoked(owner);physicalDestroy();assert(window.refs==1&&count("mountDrained")==1);ctx.destroy();queueJoin(epoch);assert(O::retiredBalanced(epoch)&&count("lifecycleFailed")==0);return 0;
 }
 bindFails=mode=="bind_false"||mode=="bind_error"||mode=="present_bind_false";bindError=mode=="bind_error";wrongCurrent=mode=="bind_identity";finishFails=mode=="retire_finish_error";destroySurfaceFails=mode=="retire_destroy_false";swapFails=mode=="present_false"||mode=="present_error";swapError=mode=="present_error"?EGL_BAD_ALLOC:EGL_SUCCESS;queryFails=mode=="query_false";
 try{
  if(mode.find("retire_")==0)retire();
  else if(mode.find("present_")==0){assert(C::armPresent(31,owner,1));assert(C::beginProducerFrame());auto frame=O::submitFrame();auto target=C::frameSubmitted(frame,epoch);C::endProducerFrame();C::gpuFrameExecuting(frame,epoch,target);ctx.present(&gpuSwap);}
  else if(mode=="query_false"){EGLint w=0,h=0;assert(!hjgame::EglTransactions::querySize(ctx.eglDisplay,gpuSwap.eglSurface,w,h));}
  else if(mode=="bind_missing_surface")assert(!ctx.lifecycleMakeCurrent(EGL_NO_SURFACE));
  else if(mode=="bind_missing_context"){ctx.eglDefaultContext=EGL_NO_CONTEXT;assert(!ctx.lifecycleMakeCurrent(gpuSwap.eglSurface));}
  else assert(!ctx.lifecycleMakeCurrent(gpuSwap.eglSurface));
 }catch(const Fatal&){fatal=true;}
 if(mode=="present_error"){
#if CC_DEBUG > 0
  assert(fatal);
#else
  assert(!fatal&&count("lifecycleFailed")==1);
#endif
 }
 assert(count("targetPresented")==0&&count("targetRetired")==0&&count("resetCompleted")==0);assert(fatal||!C::windowReady());
 // A failed/unproved retire cannot return its NativeWindow lease or claim a
 // drained mount even after the actual ACE destruction callback is processed.
 if(!fatal){assert(R::revoke(owner,revoke));C::mountRevoked(owner);physicalDestroy();assert(window.refs==2&&count("mountDrained")==0);}
}
''')
        modes=('retire_abandoned_window','retire_default_bind_error','background_inflight_bad_alloc','background_inflight_context_lost','background_inflight_false','background_queued_present','control_background','success','untracked_bind_failure','bind_false','bind_missing_surface','bind_missing_context','bind_error','bind_identity','query_false','retire_finish_error','retire_destroy_false','present_bind_false','present_false','present_error','device_finish_error','device_surface_false','device_context_false','device_detach_false','control_success','control_bind_false','control_identity','control_finish_error')
        for debug in (0,1):
            binary=work/('egl-debug-'+str(debug))
            subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-DCC_DEBUG='+str(debug),'-I',str(work),'-I',str(work/'native/cocos/platform/openharmony'),str(source),'-o',str(binary)],check=True)
            for mode in modes:
                subprocess.run([str(binary),mode],check=True)
                print('PASS actual EGL lifecycle CC_DEBUG='+str(debug)+':',mode)
        print('LIMIT: deterministic EGL/GL stubs; real GPU/driver/device verification is still required')


if __name__=='__main__':main()
