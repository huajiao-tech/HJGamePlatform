#!/usr/bin/env python3
"""Apply project-owned demo sources to a fresh Creator export, without editing its engine."""
from pathlib import Path
import os
import plistlib
import shutil

ROOT = Path(__file__).resolve().parents[1]
native = ROOT / 'game/native/engine'
resources = ROOT / 'game/build/ios/data'
demo = ROOT / 'ios/demo'
if not (resources / 'main.js').is_file() or not (native / 'ios/CMakeLists.txt').is_file():
    raise SystemExit('Run scripts/export-cocos-ios.sh first; native runtime resources are required.')

# Offline demo: Creator's arm64 simulator SSL archives contain device objects.
# Omit unused networking instead of relabeling or weakening platform validation.
cfg = ROOT / 'game/build/ios/proj/cfg.cmake'
configuration = cfg.read_text()
if 'set(USE_SOCKET ON)' not in configuration and 'set(USE_SOCKET OFF)' not in configuration:
    raise SystemExit('Cocos networking configuration changed; review the offline demo build.')
cfg.write_text(configuration.replace('set(USE_SOCKET ON)', 'set(USE_SOCKET OFF)'))

for name in ('AppDelegate.h', 'AppDelegate.mm'):
    shutil.copy2(demo / name, native / 'ios' / name)

# Use exactly the existing native command implementation. The only iOS change
# is the resource root/host registration. Fail if the Android seam ever changes.
game = (ROOT / 'android/runtime/src/main/cpp/EmbeddedGame.cpp').read_text()
needle = '    cc::FileUtils::getInstance()->setSearchPaths({"@assets/billiards-sdk/"});'
if game.count(needle) != 1:
    raise SystemExit('Native bridge registration changed; review iOS generation before building.')
game = '#include "IOSHost.h"\n' + game.replace(needle, '    if (!registerIOSHost(global)) return false;')
adapter = ROOT / 'build/ios-adapter'
adapter.mkdir(parents=True, exist_ok=True)
(adapter / 'Game.cpp').write_text(game)

cmake = native / 'ios/CMakeLists.txt'
marker = 'include("${CMAKE_CURRENT_LIST_DIR}/../../../../ios/demo/demo.cmake")'
text = cmake.read_text()
if marker not in text:
    cmake.write_text(text + '\n' + marker + '\n')

plist = native / 'ios/Info.plist'
info = plistlib.loads(plist.read_bytes())
info['CFBundleDisplayName'] = '台球 Demo'
info['CFBundleIdentifier'] = 'dev.billiards.iosdemo'
info['MinimumOSVersion'] = '15.0'
info['UIRequiredDeviceCapabilities'] = ['metal', 'arm64']
info['UISupportedInterfaceOrientations'] = ['UIInterfaceOrientationPortrait']
info['UIStatusBarHidden'] = False
info.pop('NSAppTransportSecurity', None)
info.pop('UIRequiresFullScreen', None)
plist.write_bytes(plistlib.dumps(info))
shutil.copytree(ROOT / 'assets/audio', resources / 'audio', dirs_exist_ok=True)
shutil.copytree(ROOT / 'third_party', resources / 'licenses', dirs_exist_ok=True)
editor = Path(os.environ.get('COCOS_CREATOR', ROOT / 'work/tools/CocosCreator.app/Contents/MacOS/CocosCreator')).resolve()
engine = editor.parents[1] / 'Resources/resources/3d/engine'
if not (engine / 'LICENSE.md').is_file() or not (engine / 'licenses').is_dir():
    raise SystemExit('Pinned Cocos engine license bundle missing; refusing to package without notices.')
shutil.copy2(engine / 'LICENSE.md', resources / 'licenses/Cocos-3.8.8-LICENSE.md')
shutil.copytree(engine / 'licenses', resources / 'licenses/cocos-bundled', dirs_exist_ok=True)
print('Prepared iOS local demo sources, native physics bridge, PCM and dependency notices.')
