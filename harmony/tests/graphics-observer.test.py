#!/usr/bin/env python3
"""Observer accounting and pinned-source checks; no EGL/device execution."""
import argparse
import importlib.util
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator', type=Path, required=True)
    parser.add_argument('--ndk-commands', type=Path)
    args = parser.parse_args()
    engine = args.creator/'Contents/Resources/resources/3d/engine'
    spec = importlib.util.spec_from_file_location('patcher', ROOT/'scripts/patch-cocos-harmony-xcomponent.py')
    patcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(patcher)
    with tempfile.TemporaryDirectory(prefix='harmony-graphics-observer-') as temporary:
        work = Path(temporary)
        (work/'native/cocos/platform/openharmony').mkdir(parents=True)
        files = ['gfx-gles3/GLES3GPUContext.cpp', 'gfx-gles3/GLES3Swapchain.cpp', 'gfx-gles3/GLES3Buffer.cpp',
                 'gfx-gles3/GLES3Texture.cpp', 'gfx-gles3/GLES3Framebuffer.cpp', 'gfx-agent/DeviceAgent.cpp']
        for relative in files:
            path = Path('native/cocos/renderer')/relative
            target = work/path
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(engine/path, target)
        for folder in ('gfx-gles3', 'gfx-agent'):
            for header in (engine/'native/cocos/renderer'/folder).glob('*.h'):
                shutil.copy2(header, work/'native/cocos/renderer'/folder/header.name)
        patcher.patch_graphics_observer(work)
        first = {p: p.read_bytes() for p in work.rglob('*') if p.is_file()}
        patcher.patch_graphics_observer(work)
        assert all(p.read_bytes() == data for p, data in first.items())
        context = (work/'native/cocos/renderer/gfx-gles3/GLES3GPUContext.cpp').read_text()
        original = (engine/'native/cocos/renderer/gfx-gles3/GLES3GPUContext.cpp').read_text()
        assert context.count('eglTerminate(eglDisplay)') == original.count('eglTerminate(eglDisplay)')
        std = (work/'native/cocos/renderer/gfx-gles3/GLES3Std.h').read_text()
        assert 'CC_ABORT();' in std and 'HJ_OBSERVE_GL_ERROR(err, #x)' in std
        assert 'hjHarmonySurfacePresentationAllowed' not in context
        probe = work/'counts.cpp'
        probe.write_text(r'''#include <cassert>
#include <string>
#include <vector>
#include "HarmonyGraphicsObserver.h"
using O=hjgame::GraphicsObserver;using R=hjgame::GraphicsResource;
std::vector<std::string> observations;
int main(){
 O::setSink([](const std::string& value){observations.push_back(value);});
 int context=1,surface=2,texture=3,buffer=4;
 const auto first=O::beginDevice(&context);O::queueStarted();
 O::created(R::CONTEXT,&context);O::created(R::DEFAULT_SURFACE,&surface);
 O::created(R::TEXTURE,&texture,8192);O::created(R::BUFFER,&buffer,4096);
 O::resized(R::TEXTURE,&texture,16384);
 auto frame=O::submitFrame();O::completed(frame,first);
 auto snapshot=O::snapshot(first);assert(snapshot.find("\"logicalBytes\":16384")!=std::string::npos);
 assert(snapshot.find("\"driverGraphicsAvailable\":false")!=std::string::npos);
 O::destroyed(R::TEXTURE,&texture);O::destroyed(R::BUFFER,&buffer);
 O::destroyed(R::DEFAULT_SURFACE,&surface);O::destroyed(R::CONTEXT,&context);
 O::contextDestroyed(&context);assert(!O::retiredBalanced(first));
 O::queueJoined(first);assert(O::retiredBalanced(first));
 const auto second=O::beginDevice(&context);assert(second>first);O::queueStarted();
 O::created(R::TEXTURE,&texture,2048); // same pointer, different Device generation
 assert(O::snapshot(second).find("\"logicalBytes\":2048")!=std::string::npos);
 O::glError(0x505,"glClear(glClears)",1929);
 assert(observations[observations.size()-2].find("\"errorEnum\":1285")!=std::string::npos);
 O::contextDestroyed(&context);O::queueJoined(second);
 assert(!O::retiredBalanced(second)); // a live texture is not made zero by a join
 O::destroyed(R::TEXTURE,&texture);assert(O::retiredBalanced(second));
 const auto third=O::beginDevice(&context);O::created(R::BUFFER,&buffer,1);O::created(R::BUFFER,&buffer,1);
 O::destroyed(R::BUFFER,&buffer);O::contextDestroyed(&context);O::queueJoined(third);
 assert(!O::retiredBalanced(third)); // duplicate allocation is diagnostic, never silently balanced
}
''')
        binary = work/'counts'
        subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(ROOT/'harmony/har'),
                        str(probe), '-o', str(binary)], check=True)
        subprocess.run([str(binary)], check=True)
        print('PASS observer ledger: generation identity, byte resize, real join requirement, live-resource mismatch, duplicate allocation, OOM enum')
        print('PASS observer-only pinned instrumentation is idempotent and preserves original EGL termination/GL fatal behavior')
        agent = (work/'native/cocos/renderer/gfx-agent/DeviceAgent.cpp').read_text()
        start = agent.index('void DeviceAgent::present() {')
        present = agent[start:agent.index('void DeviceAgent::setMultithreaded(', start)]
        assert 'completed(hjObserverFrame' not in present
        probe.write_text(r'''#include <cassert>
#include <functional>
#include <vector>
#include "HarmonyGraphicsObserver.h"
#define CC_PLATFORM 10
#define CC_PLATFORM_OPENHARMONY 10
#define HJ_OBSERVER_FRAME_COMPLETE(frame,epoch) hjgame::GraphicsObserver::completed(frame,epoch)
std::vector<std::function<void()>> gpu;
#define ENQUEUE_MESSAGE_3(q,t,n1,v1,n2,v2,n3,v3,...) gpu.push_back([n1=v1,n2=v2,n3=v3](){__VA_ARGS__;})
#define ENQUEUE_MESSAGE_4(q,t,n1,v1,n2,v2,n3,v3,n4,v4,...) gpu.push_back([n1=v1,n2=v2,n3=v3,n4=v4](){__VA_ARGS__;})
namespace cc {namespace gfx {
struct Actor {int presents=0;void present(){++presents;}};
struct Semaphore {int permits=2;void wait(){assert(permits>0);--permits;}void signal(){++permits;}};
struct MessageQueue {static void freeChunksInFreeQueue(MessageQueue*){}void finishWriting(){}};
struct DeviceAgent {Actor* _actor;MessageQueue* _mainMessageQueue;bool _xr=false;Semaphore _frameBoundarySemaphore;int _currentIndex=0;static constexpr int MAX_FRAME_INDEX=3;void present();};
'''+present+r'''
}}
int main(){
 int context=0;auto epoch=hjgame::GraphicsObserver::beginDevice(&context);
 cc::gfx::Actor actor;cc::gfx::MessageQueue queue;cc::gfx::DeviceAgent device{};device._actor=&actor;device._mainMessageQueue=&queue;
 device.present(); // consumes a pre-issued semaphore permit, no GPU execution
 assert(actor.presents==0 && gpu.size()==1);
 assert(hjgame::GraphicsObserver::snapshot(epoch).find("\"frameCompleted\":0")!=std::string::npos);
 gpu[0]();assert(actor.presents==1);
 assert(hjgame::GraphicsObserver::snapshot(epoch).find("\"frameCompleted\":1")!=std::string::npos);
 device._xr=true;device.present();assert(actor.presents==1 && gpu.size()==2);
 assert(hjgame::GraphicsObserver::snapshot(epoch).find("\"frameCompleted\":1")!=std::string::npos);
 gpu[1]();assert(actor.presents==2);
 assert(hjgame::GraphicsObserver::snapshot(epoch).find("\"frameCompleted\":2")!=std::string::npos);
}
''')
        subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(ROOT/'harmony/har'), str(probe), '-o', str(binary)], check=True)
        subprocess.run([str(binary)], check=True)
        print('PASS actual DeviceAgent::present: pre-issued producer permit is not consumer completion; normal/XR callbacks carry immutable frame+Device identities')
        if args.ndk_commands:
            commands = json.loads(args.ndk_commands.read_text())
            for relative in files:
                item = next(x for x in commands if x['file'].endswith('/'+relative))
                old = shlex.split(item['command']); command = []; i = 0
                while i < len(old):
                    value = old[i]
                    if value in ('-o', '-MF', '-MT', '-MQ'):
                        i += 2; continue
                    if value in ('-c', '-MD', '-MMD'):
                        i += 1; continue
                    if value == item['file']: value = str(work/'native/cocos/renderer'/relative)
                    command.append(value); i += 1
                command[1:1] = ['-I', str(work/'native/cocos'), '-I', str(Path(item['file']).parent), '-fsyntax-only']
                result = subprocess.run(command, cwd=item['directory'], capture_output=True, text=True)
                if result.returncode:
                    print(result.stderr); raise RuntimeError(f'NDK syntax failed: {relative}')
                print('PASS NDK syntax:', relative)
    print('Accounting/source/NDK checks only; no real GPU, EGL, driver memory or device pass claimed')


if __name__ == '__main__':
    main()
