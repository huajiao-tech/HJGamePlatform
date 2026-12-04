#!/usr/bin/env python3
"""Compile actual Surface-show/Root/RenderWindow methods; CPU evidence, not GPU proof."""
import argparse
import importlib.util
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def method(text, signature):
    start = text.index(signature)
    begin = text.index('{', start)
    depth = 1
    end = begin + 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator', type=Path, required=True)
    parser.add_argument('--expect-failure', action='store_true')
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location('fixture', ROOT/'harmony/tests/render-consumer-queue.test.py')
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    with tempfile.TemporaryDirectory(prefix='harmony-surface-resume-') as temporary:
        work = Path(temporary)
        fixture.patched_present(args.creator/'Contents/Resources/resources/3d/engine', work)
        native = work/'native/cocos'
        platform = (native/'platform/openharmony/OpenHarmonyPlatform.cpp').read_text()
        window = (native/'scene/RenderWindow.cpp').read_text()
        root = (native/'core/Root.cpp').read_text()
        bodies = '\n'.join([
            method(root, 'void Root::resize('),
            method(window, 'void RenderWindow::resize('),
            method(window, 'void RenderWindow::onNativeWindowResume('),
            method(platform, 'void OpenHarmonyPlatform::onSurfaceShow('),
        ])
        source = work/'resume.cpp'
        source.write_text(r'''#include <cassert>
#include <cstdint>
#include <iostream>
#include <map>
#include <memory>
#include <stdexcept>
#include <vector>
#define CC_PLATFORM 10
#define CC_PLATFORM_OPENHARMONY 10
#define CC_LOG_INFO(...) ((void)0)
struct Size {uint32_t width=100,height=200;};
struct Lease {uint64_t id=2;void* window=this;bool allowed=true;bool canPresent(){return allowed;}};
struct SurfaceMissing:std::runtime_error {SurfaceMissing():runtime_error("framebuffer before surface") {}};
bool surface=true,failed=false,forceBindFailure=false;int framebuffers=0,commits=0,creates=0,resizes=0;
uint32_t gpuWidth=1,gpuHeight=1;Size desired;
namespace hjgame {
std::shared_ptr<Lease> lease=std::make_shared<Lease>();
std::shared_ptr<Lease>& workerSurface(){return lease;}
struct RenderCoordinator {
 static bool targetMatches(uint64_t,uint64_t,uint64_t){return false;}
 static bool desiredWindow(std::shared_ptr<Lease>,uint64_t w,uint64_t h){desired={uint32_t(w),uint32_t(h)};return true;}
 static bool supportedDeviceReady(){return !failed;}
 static bool windowReady(){return !failed&&surface&&framebuffers>0;}
};
}
void uv_timer_start(void*,void(*)(void*),int,int){}
extern "C" void hjHarmonyCommitRenderTarget(){if(!failed){assert(surface&&gpuWidth==desired.width&&gpuHeight==desired.height&&framebuffers>0);++commits;}}
namespace cc {
struct ISystemWindow {static constexpr uint32_t mainWindowId=1;};
struct SystemWindow {Size size;Size getViewSize(){return size;}void* getWindowHandle(){return hjgame::lease->window;}} systemWindow;
struct SystemWindowManager {SystemWindow* getWindow(uint32_t){return &systemWindow;}} manager;
using ISystemWindowManager=SystemWindowManager;
struct BasePlatform {static BasePlatform* getPlatform(){static BasePlatform p;return &p;}template<class T>T* getInterface(){return &manager;}};
struct Device {static int getDeviceOrientation(){return 0;}};
std::map<int,int> ORIENTATION_MAP{{0,0}};
struct Swapchain {
 uint32_t id=1;uint32_t getWindowId(){return id;}uint32_t getWidth(){return gpuWidth;}uint32_t getHeight(){return gpuHeight;}
 void resize(uint32_t w,uint32_t h,int){++resizes;gpuWidth=w;gpuHeight=h;}
 void createSurface(void*){++creates;if(forceBindFailure){failed=true;return;}surface=true;}
};
struct Texture {void resize(uint32_t,uint32_t){}};struct Camera {void resize(uint32_t,uint32_t){}};
struct RenderWindow {
 Swapchain* _swapchain;uint32_t _width=1,_height=1;bool _isResized=false;std::vector<Texture*> _colorTextures;Texture* _depthStencilTexture=nullptr;std::vector<Camera*> _cameras;
 Swapchain* getSwapchain(){return _swapchain;}uint32_t getWidth(){return _width;}uint32_t getHeight(){return _height;}
 void resize(uint32_t,uint32_t);void onNativeWindowResume(uint32_t);
 void generateFrameBuffer(){if(!surface)throw SurfaceMissing();assert(gpuWidth==desired.width&&gpuHeight==desired.height);++framebuffers;}
};
Swapchain swapchain;RenderWindow renderWindow{&swapchain};
struct Root {
 void* _xr=nullptr;std::vector<RenderWindow*> _renderWindows{&renderWindow};
 static Root* getInstance(){static Root r;return &r;}void resize(uint32_t,uint32_t,uint32_t);
};
namespace events {struct WindowRecreated {static void broadcast(uint32_t id){renderWindow.onNativeWindowResume(id);}};}
struct OpenHarmonyPlatform:BasePlatform {
 bool _surfaceVisible=false,_timerInited=false;void* _renderSurface=nullptr;int _timerHandle=0;
 void onSurfaceHide(){surface=false;}void onSurfaceShow(void*);static void timerCb(void*){}
};
'''+bodies+r'''
}
int main(int argc,char** argv){assert(argc==2);std::string mode=argv[1];cc::OpenHarmonyPlatform platform;
 if(mode=="stale_mount"){hjgame::lease->allowed=false;platform.onSurfaceShow(hjgame::lease->window);assert(creates==0&&resizes==0&&commits==0);return 0;}
 if(mode=="window_resize"){gpuWidth=300;gpuHeight=400;}
 if(mode=="bind_failure")forceBindFailure=true;
 platform.onSurfaceShow(hjgame::lease->window);
 if(forceBindFailure){assert(failed&&framebuffers==0&&commits==0&&!platform._surfaceVisible);return 0;}
 assert(creates==1&&resizes==1&&framebuffers==1&&commits==1&&platform._surfaceVisible);
 std::cout<<mode<<": actual createSurface -> resize -> framebuffer -> commit order passed\n";
}
''')
        binary = work/'resume'
        subprocess.run(['c++', '-std=c++17', str(source), '-o', str(binary)], check=True)
        for mode in ('control_to_window', 'window_resize', 'bind_failure', 'stale_mount'):
            run = subprocess.run([str(binary), mode], capture_output=True, text=True)
            if args.expect_failure and mode == 'control_to_window':
                assert run.returncode != 0 and 'framebuffer before surface' in run.stderr
                print('CONFIRMED: production methods rebuild a framebuffer after retirement, before creating the window surface')
                return
            assert run.returncode == 0, run.stderr
            print(run.stdout.strip() or mode+': passed')


if __name__ == '__main__':
    main()
