#!/usr/bin/env python3
"""Compile the pinned Cocos destroy methods against an EGL ownership model.

This exercises the actual GLES2/GLES3 method bodies after applying our engine
patch, with an independent host context/fence on the same display. It does not
replace real-device ArkWeb/Cocos coexistence verification.
"""
import argparse
import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('patcher', ROOT / 'scripts/patch-cocos-harmony-xcomponent.py')
patcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patcher)


def method(source, version):
    start = source.index(f'void GLES{version}GPUContext::destroy() {{')
    end = source.index(f'void GLES{version}GPUContext::bindContext', start)
    return source[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--creator', type=Path, required=True)
    args = parser.parse_args()
    engine = args.creator / 'Contents/Resources/resources/3d/engine'
    compiler = shutil.which('c++')
    if not compiler:
        raise RuntimeError('C++ compiler required')
    checks = 0
    with tempfile.TemporaryDirectory(prefix='harmony-egl-ownership-') as temporary:
        work = Path(temporary)
        originals = {}
        for version in (2, 3):
            relative = Path(f'native/cocos/renderer/gfx-gles{version}/GLES{version}GPUContext.cpp')
            source = (engine / relative).read_text()
            # Accept an already patched isolated editor as input, and recover
            # the original body for the regression control.
            source = source.replace('#if CC_PLATFORM != CC_PLATFORM_OPENHARMONY\n'
                '        EGL_CHECK(eglTerminate(eglDisplay));\n'
                '#endif // The embedded Harmony Runtime does not own the process EGLDisplay.',
                '        EGL_CHECK(eglTerminate(eglDisplay));')
            originals[version] = method(source, version)
            destination = work / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(source)
        patcher.patch_embedded_egl(work)
        once = {v: (work / f'native/cocos/renderer/gfx-gles{v}/GLES{v}GPUContext.cpp').read_bytes() for v in (2, 3)}
        patcher.patch_embedded_egl(work)
        for version in (2, 3):
            relative = work / f'native/cocos/renderer/gfx-gles{version}/GLES{version}GPUContext.cpp'
            assert relative.read_bytes() == once[version], 'patch must be idempotent'
            patched = method(relative.read_text(), version)
            for name, body, platform, expected in (
                ('regression-control', originals[version], 5, False),
                ('embedded-harmony', patched, 5, True),
                ('other-platform', patched, 1, False),
            ):
                source = work / 'probe.cpp'
                source.write_text('''#include <cassert>
#include <map>
#include <set>
#define CC_PLATFORM_OPENHARMONY 5
#define EGL_CHECK(call) assert(call)
constexpr int EGL_NO_SURFACE = 0, EGL_NO_CONTEXT = 0, EGL_NO_DISPLAY = 0;
bool hostFenceValid = true;
int unbinds = 0, exits = 0, terminated = 0;
std::set<int> contexts{10, 20, 21}, surfaces{11, 22};
bool eglDestroySurface(int, int surface) { return surfaces.erase(surface) == 1; }
bool eglDestroyContext(int, int context) { return contexts.erase(context) == 1; }
bool eglTerminate(int) { ++terminated; hostFenceValid = false; contexts.clear(); surfaces.clear(); return true; }
void gles2wExit() { ++exits; }
void gles3wExit() { ++exits; }
class CLASS {
public:
 int eglDisplay = 1, eglDefaultSurface = 22, eglDefaultContext = 20;
 std::map<int, int> _sharedContexts{{1,20},{2,21}};
 void makeCurrent(int draw, int read, int context) {
  assert(draw == 0 && read == 0 && context == 0); ++unbinds;
 }
 void destroy();
};
'''.replace('CLASS', f'GLES{version}GPUContext') + body + f'''
int main() {{
 GLES{version}GPUContext game;
 game.destroy();
 assert(unbinds == 1 && exits == 1);
 assert(game.eglDisplay == 0 && game.eglDefaultSurface == 0 && game.eglDefaultContext == 0);
 assert(game._sharedContexts.empty());
 assert(!contexts.count(20) && !contexts.count(21) && !surfaces.count(22));
 assert(hostFenceValid == {'true' if expected else 'false'});
 assert(contexts.count(10) == {1 if expected else 0} && surfaces.count(11) == {1 if expected else 0});
 assert(terminated == {0 if expected else 1});
 game.destroy(); // Repeated cleanup must not affect another client.
 assert(terminated == {0 if expected else 1});
}}
''')
                binary = work / 'probe'
                subprocess.run([compiler, '-std=c++17', f'-DCC_PLATFORM={platform}', str(source), '-o', str(binary)], check=True)
                subprocess.run([str(binary)], check=True)
                print(f'GLES{version} {name}: passed')
                checks += 1
    print(f'{checks} native ownership checks passed; device verification remains required')


if __name__ == '__main__':
    main()
