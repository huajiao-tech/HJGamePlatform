#!/usr/bin/env python3
"""Generate reviewed iOS Core platform adapters from pinned engine inputs.

The installed Creator and mainline legacy Runtime are never rewritten. This
generator stages only the fixed Launcher, not any game Bundle.
"""
import argparse
import hashlib
import importlib.util
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from public_license_metadata import split_cocos_file_header

ROOT = Path(__file__).resolve().parents[1]
from hjgame.errors import check as check_error_catalog
check_error_catalog()



def adapt_screen(text):
    """Read interface orientation from this SDK view, never the global status bar."""
    start = 'Screen::Orientation Screen::getDeviceOrientation() const {'
    end = '\nVec4 Screen::getSafeAreaEdge() const {'
    if text.count(start) != 1 or text.count(end) != 1 or text.index(start) >= text.index(end):
        raise ValueError('Pinned Screen orientation adapter layout changed')
    orientation = '''Screen::Orientation Screen::getDeviceOrientation() const {
    UIWindow *window = HJGameWindow().window;
    UIInterfaceOrientation orientation = UIInterfaceOrientationUnknown;
    if (window.windowScene != nil) {
        if (@available(iOS 26.0, *)) {
            orientation = window.windowScene.effectiveGeometry.interfaceOrientation;
        } else {
            orientation = window.windowScene.interfaceOrientation;
        }
    }
    switch (orientation) {
        case UIInterfaceOrientationLandscapeRight:
            return Orientation::LANDSCAPE_RIGHT;
        case UIInterfaceOrientationLandscapeLeft:
            return Orientation::LANDSCAPE_LEFT;
        case UIInterfaceOrientationPortraitUpsideDown:
            return Orientation::PORTRAIT_UPSIDE_DOWN;
        case UIInterfaceOrientationPortrait:
            return Orientation::PORTRAIT;
        default:
            break;
    }
    // A legacy non-scene host, attachment, or transition may have no resolved
    // orientation. Infer only the local interface aspect; never abort the host,
    // use physical face-up/down orientation, or request a host rotation.
    CGSize size = window != nil ? window.bounds.size : HJGameWindow().bounds.size;
    return size.width > size.height ? Orientation::LANDSCAPE_RIGHT : Orientation::PORTRAIT;
}
'''
    text = text[:text.index(start)] + orientation + text[text.index(end):]
    text = text.replace('namespace cc {', 'extern "C" UIView *HJGameWindow();\nnamespace cc {', 1)
    return text.replace('return [[UIScreen mainScreen] nativeScale];', 'return HJGameWindow().contentScaleFactor ?: UIScreen.mainScreen.scale;') \
        .replace('[[UIApplication sharedApplication] setIdleTimerDisabled:(BOOL)value];', '// Host owns the idle timer.') \
        .replace('UIApplication.sharedApplication.delegate.window.rootViewController.view', 'HJGameWindow()') \
        .replace('UIEdgeInsets safeAreaEdge = screenView.safeAreaInsets;', 'UIEdgeInsets safeAreaEdge = UIEdgeInsetsZero; // local SDK viewport')


def adapt_system_language(text):
    # Language is a locale setting. Do not read the system's AppleLanguages
    # UserDefaults key under an app-private defaults privacy reason.
    old = 'NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];\n    NSArray *languages = [defaults objectForKey:@"AppleLanguages"];'
    if text.count(old) != 2:
        raise ValueError('Pinned System language adapter layout changed')
    return text.replace(old, 'NSArray *languages = NSLocale.preferredLanguages;')


def adapt_websocket(text):
    """Keep Cocos' API, TLS validation and main-queue callbacks; fix close lifetime."""
    replacements = {
        '        _ws.delegate = self;': '        _ws.delegate = self;\n        _ws.delegateDispatchQueue = dispatch_get_main_queue();',
        '- (void)close {\n    _isDestroyed = true;': '- (void)close {\n    if (_isDestroyed) return;\n    _isDestroyed = true;\n    _ws.delegate = nil;',
        '- (void)closeAsync {\n    [_ws close];\n}': '''- (void)closeAsync {
    [_ws close];
}

- (void)closeAsync:(int)code reason:(const ccstd::string &)reason {
    [_ws closeWithCode:code reason:[[NSString alloc] initWithBytes:reason.data() length:reason.size() encoding:NSUTF8StringEncoding]];
}''',
        '        auto codeArg = static_cast<uint16_t>(code);': '        _isDestroyed = true;\n        _ws.delegate = nil;\n        auto codeArg = static_cast<uint16_t>(code);',
        '''    for (auto iter = websocketInstances.cbegin(); iter != websocketInstances.cend(); ++iter) {
        (*iter)->close();
        ++iter;
    }

    websocketInstances.clear();''': '''    // onClose may release the socket and erase its entry. Retain a snapshot.
    auto connections = websocketInstances;
    for (auto *socket : connections) socket->addRef();
    for (auto *socket : connections) {
        socket->close();
        socket->release();
    }''',
        '''    if ([_impl getReadyState] == State::CLOSING || [_impl getReadyState] == State::CLOSED) {
        NSLog(@"WebSocket (%p) was closed, no need to close it again!", this);
        return;
    }

    [_impl close];''': '''    // VM cleanup must fence callbacks even while an asynchronous close is pending.
    [_impl close];''',
        '''    //lws_close_reason() replacement required
    closeAsync();''': '''    if ([_impl getReadyState] == State::CLOSING || [_impl getReadyState] == State::CLOSED) return;
    [_impl closeAsync:code reason:reason];''',
    }
    for old, new in replacements.items():
        if text.count(old) != 1:
            raise ValueError('Pinned Apple WebSocket adapter layout changed')
        text = text.replace(old, new)
    return text


def socket_rocket_prefix(engine, locks):
    """Isolate bundled ObjC classes, categories, selectors and exported C symbols."""
    directory = engine / 'external/sources/SocketRocket'
    files = sorted(p for p in directory.rglob('*') if p.suffix in ('.h', '.m') or p.name == 'CMakeLists.txt')
    expected = {name for name in locks if name.startswith('external/sources/SocketRocket/')}
    if {p.relative_to(engine).as_posix() for p in files} != expected:
        raise ValueError('Pinned SocketRocket input changed: file inventory')
    records, symbols = [], {'WebSocketImpl', 'SRMaskBytesSIMD', 'SR_networkRunLoop', 'SR_SSLPinnedCertificates', 'setSR_SSLPinnedCertificates',
                            'import_NSRunLoop_SRWebSocket', 'import_NSURLRequest_SRWebSocket'}
    for path in files:
        rel = path.relative_to(engine).as_posix()
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if locks.get(rel) != digest:
            raise ValueError('Pinned SocketRocket input changed: ' + rel)
        records.append(dict(source=rel, sha256=digest))
        text = path.read_text()
        symbols.update(re.findall(r'@(?:interface|protocol)\s+(SR\w+)', text))
        for declaration in re.findall(r'extern\s+[^;]+;', text):
            symbols.update(re.findall(r'\b(SR\w+)\s*(?=\(|;)', declaration))
    header = '// Generated from pinned SocketRocket inputs. No host SocketRocket symbols.\n#pragma once\n'
    for name in sorted(symbols):
        renamed = 'setHJGameSR_SSLPinnedCertificates' if name == 'setSR_SSLPinnedCertificates' else 'HJGame' + name
        header += f'#define {name} {renamed}\n'
    return header, records


def runtime_features(cfg):
    for feature in ('USE_AUDIO', 'USE_VIDEO', 'USE_WEBVIEW', 'USE_SOCKET', 'USE_EDIT_BOX', 'USE_V8_DEBUGGER'):
        state = 'ON' if feature in ('USE_SOCKET', 'USE_AUDIO') else 'OFF'
        cfg = re.sub(r'set\(' + feature + r' [^)]+\)', f'set({feature} {state})', cfg)
        cfg += f'\nset({feature} {state})\n'
    return cfg


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, required=True)
    args = parser.parse_args()
    project = args.project.resolve()
    identity = json.loads((project / 'hjgame-source.json').read_text())
    if identity['platform'] != 'ios':
        raise SystemExit('iOS export required')
    spec = importlib.util.spec_from_file_location('dynamic_export', ROOT / 'scripts/export-dynamic-cocos.py')
    exporter = importlib.util.module_from_spec(spec); spec.loader.exec_module(exporter)
    exporter.validate_export(project, 'ios')
    out = ROOT / 'build/ios-dynamic-generated' / project.name
    out.mkdir(parents=True, exist_ok=True)
    engine = ROOT / 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native'
    locks = json.loads((ROOT / 'ios/sdk/engine-inputs.json').read_text())
    locks.update(json.loads((ROOT / 'ios/sdk/Dynamic/engine-inputs.json').read_text()))
    records = []
    notices = []

    def write(path, value):
        if not path.exists() or path.read_text() != value:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(value)

    def adapt(rel, transform, expected=None):
        source = engine / rel
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        if digest != (expected or locks[rel]):
            raise SystemExit(f'Pinned engine changed: {rel}')
        original = source.read_text(); result = transform(original)
        if original == result:
            raise SystemExit(f'Adapter made no change: {rel}')
        header, body = split_cocos_file_header(result.encode())
        if header:
            notices.append(rel + '\n' + header.decode())
        write(out / source.name, body.decode())
        records.append({'source': rel, 'sha256': digest})

    def platform(text):
        text = text.replace('namespace cc {', 'extern "C" void HJGameSetFPS(int);\nextern "C" int HJGameGetFPS();\nnamespace cc {', 1)
        text = text.replace('    [_timer changeFPS:fps];', '    HJGameSetFPS(fps);').replace('    return [_timer getFPS];', '    return HJGameGetFPS();')
        text = text.replace('    _timer = [[MyTimer alloc] initWithApp:this fps:60];', '    // SDK owns scheduling, not the host AppDelegate.')
        start = text.index('void IOSPlatform::exit()'); end = text.index('int32_t IOSPlatform::loop()', start)
        text = text[:start] + 'void IOSPlatform::exit() {}\n\n' + text[end:]
        text = text.replace('    [_timer start];', '    // The SDK display link calls runTask.')
        start = text.index('void IOSPlatform::onDestroy()'); end = text.index('ISystemWindow *IOSPlatform::createNativeWindow', start)
        text = text[:start] + 'void IOSPlatform::onDestroy() {} // process-owned Runtime\n\n' + text[end:]
        return text.replace('    _requestExit = true;\n    onClose();', '    // No game may terminate the host.')

    def window(text):
        text = text.replace('namespace cc {', 'extern "C" UIView *HJGameWindow();\nnamespace cc {', 1)
        start = text.index('    // Force quit'); end = text.index('\n}', start)
        text = text[:start] + '    // Host owns process lifetime.' + text[end:]
        return text.replace('UIApplication.sharedApplication.delegate.window.rootViewController.view', 'HJGameWindow()') \
            .replace('[[UIScreen mainScreen] bounds]', '[HJGameWindow() bounds]') \
            .replace('bounds.size.width * dpr', 'MAX(1, bounds.size.width * dpr)').replace('bounds.size.height * dpr', 'MAX(1, bounds.size.height * dpr)')

    def root(text):
        text = text.replace('#include "core/Root.h"', '#include "core/Root.h"\nextern "C" bool HJGameRenderPermitted();')
        text = text.replace('    CC_SAFE_DELETE(_batcher);', '    CC_SAFE_DELETE(_batcher);\n    destroyWindows();\n    _mainRenderWindow = nullptr;\n    _curRenderWindow = nullptr;\n    _tempWindow = nullptr;')
        text = text.replace('void Root::frameMove(float deltaTime, int32_t totalFrames) { // NOLINT',
                            'void Root::frameMove(float deltaTime, int32_t totalFrames) { // NOLINT\n    if (!HJGameRenderPermitted()) return;')
        return text

    adapt('cocos/platform/ios/IOSPlatform.mm', platform)
    adapt('cocos/platform/ios/modules/SystemWindow.mm', window)
    adapt('cocos/platform/ios/modules/Screen.mm', adapt_screen)
    adapt('cocos/platform/ios/modules/System.mm', adapt_system_language)
    adapt('cocos/network/WebSocket-apple.mm', adapt_websocket)
    prefix, socket_inputs = socket_rocket_prefix(engine, locks)
    write(out / 'SocketRocketPrefix.h', prefix)
    records.extend(socket_inputs)
    adapt('cocos/core/Root.cpp', root, json.loads((ROOT / 'toolchain.lock.json').read_text())['androidEmbeddedAdapter']['RootSha256'])
    # Keep Creator's codec versions. Rebuild the legacy device archive from
    # its exact source; re-index simulator objects without changing their bytes.
    # Neither path modifies the installed Creator or Mach-O load commands.
    for external, filename in [('ios', 'libwebp-arm64-aligned.a'),
                               ('ios-m1-simulator', 'libwebp-simulator-arm64-aligned.a')]:
        rel = f'external/{external}/libs/libwebp.a'
        archive = engine / rel
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        if digest != locks[rel]:
            raise SystemExit(f'Pinned libwebp archive changed: {rel}')
        if external == 'ios':
            # The bundled device archive predates platform load commands.
            # Rebuild that exact version with the installed compiler instead
            # of patching Mach-O metadata or suppressing linker warnings.
            subprocess.run(['python3', str(ROOT / 'scripts/build-ios-webp.py'), '--output', str(out)], check=True)
            records.append({'source': rel, 'sha256': digest,
                            'rebuild': json.loads((out / 'webp-device-build.json').read_text())})
            continue
        with tempfile.TemporaryDirectory(prefix='webp-reindex-', dir=out) as scratch:
            scratch = Path(scratch)
            thin = scratch / 'original.a'
            # Xcode 27's architecture listing rejects an obsolete empty slice
            # in the device universal archive. Extract its requested arm64 slice
            # directly; lipo still verifies the universal table and slice bounds.
            universal_magic = (b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca',
                               b'\xca\xfe\xba\xbf', b'\xbf\xba\xfe\xca')
            if archive.read_bytes()[:4] in universal_magic:
                subprocess.run(['xcrun', 'lipo', str(archive), '-thin', 'arm64', '-output', str(thin)], check=True)
            else:
                shutil.copy2(archive, thin)
            architectures = subprocess.check_output(['xcrun', 'lipo', '-archs', str(thin)], text=True).split()
            if architectures != ['arm64']:
                raise SystemExit(f'WebP requires a thin arm64 archive: {rel}')
            members = subprocess.check_output(['xcrun', 'ar', '-t', str(thin)], text=True).splitlines()
            objects = [name for name in members if name.endswith('.o')]
            if not objects or len(objects) != len(set(objects)) or any(Path(name).name != name for name in objects):
                raise SystemExit('Unexpected libwebp object layout')
            subprocess.run(['xcrun', 'ar', '-x', str(thin)], cwd=scratch, check=True)
            before = {name: hashlib.sha256((scratch / name).read_bytes()).hexdigest() for name in objects}
            result = out / filename
            subprocess.run(['xcrun', 'libtool', '-static', '-o', str(result), *[str(scratch / name) for name in objects]], check=True)
            for name, sha in before.items():
                data = subprocess.check_output(['xcrun', 'ar', '-p', str(result), name])
                if hashlib.sha256(data).hexdigest() != sha:
                    raise SystemExit('Re-indexing changed a libwebp object')
            records.append({'source': rel, 'sha256': digest, 'arm64Objects': before,
                            'reindexedSha256': hashlib.sha256(result.read_bytes()).hexdigest()})
    # Creator's arm64 simulator TBB objects require 15.4. Build the same upstream
    # version for 15.0; never rewrite load commands to lower the reported target.
    subprocess.run(['python3', str(ROOT / 'scripts/build-ios-tbb.py'), '--output', str(out)], check=True)
    records.append({'source': 'upstream TBB 2020.2',
                    'rebuild': json.loads((out / 'tbb-simulator-build.json').read_text())})
    bridge = (ROOT / 'android/cocos-core/src/main/cpp/CoreBridge.cpp').read_text()
    bridge = bridge.replace('#include "platform/java/jni/JniHelper.h"', 'extern "C" void HJGameNativeEvent(const char*, const char*);\nextern "C" const char* HJGameLauncherRoot();')
    bridge = bridge.replace('cc::JniHelper::callStaticVoidMethod("dev/gameplatform/runtime/CocosRuntimeFactory", "onNativeEvent", type, payload);',
                            'HJGameNativeEvent(type.c_str(), payload.c_str());')
    bridge = bridge.replace('{"@assets/hjgame-runtime/"}', '{HJGameLauncherRoot()}')
    write(out / 'CoreBridge.cpp', bridge)
    game = (ROOT / 'android/runtime/src/main/cpp/EmbeddedGame.cpp').read_text()
    marker = 'bool registerPractice(se::Object* global) {'
    if game.count(marker) != 1 or game.count('SE_BIND_FUNC(practiceBridge)') != 1:
        raise SystemExit('Mainline practice binding changed; review extraction')
    practice = game.split(marker)[0].replace('#include "Game.h"\n', '').replace('#include "platform/FileUtils.h"\n', '')
    write(out / 'BilliardsPractice.cpp', practice + '''
}
bool HJBilliardsBindPractice(se::Object* global) {
    se::ScriptEngine::getInstance()->addBeforeCleanupHook([] { prediction_cancel(0); });
    return global->defineFunction("billiardsPractice", _SE(practiceBridge));
}
''')
    bootstrap = (ROOT / 'ios/sdk/Resources/bootstrap.js').read_text()
    if ')HJBOOT"' in bootstrap:
        raise SystemExit('Invalid bootstrap delimiter')
    write(out / 'BilliardsBootstrap.h', 'static const char *billiardsBootstrap = R"HJBOOT(' + bootstrap + ')HJBOOT";\n')
    records.append({'source': 'android/runtime/src/main/cpp/EmbeddedGame.cpp', 'sha256': hashlib.sha256(game.encode()).hexdigest(),
                    'change': 'unchanged practiceBridge body; independent registration'})
    records.append({'source': 'ios/sdk/Resources/bootstrap.js', 'sha256': hashlib.sha256(bootstrap.encode()).hexdigest()})
    data = out / 'resources/data'; data.mkdir(parents=True, exist_ok=True)
    source_data = project / 'build/ios/data'
    expected = {path.relative_to(source_data) for path in source_data.rglob('*') if path.is_file()
                and not any(part in ('billiards', 'core-smoke') for part in path.relative_to(source_data).parts)}
    # This directory is generated by this script. Remove stale generated files,
    # including any accidentally retained game Bundle, before copying Launcher.
    for stale in data.rglob('*'):
        if stale.is_symlink(): raise SystemExit('Unexpected symlink in generated Launcher')
        if stale.is_file() and stale.relative_to(data) not in expected: stale.unlink()
    for source in source_data.iterdir():
        if source.name == 'assets':
            for bundle in source.iterdir():
                if bundle.name not in ('billiards', 'core-smoke'):
                    target = data / 'assets' / bundle.name
                    if bundle.is_dir(): shutil.copytree(bundle, target, dirs_exist_ok=True)
                    else: target.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(bundle, target)
        elif source.is_dir(): shutil.copytree(source, data / source.name, dirs_exist_ok=True)
        else: shutil.copy2(source, data / source.name)
    staged_engine = project / 'creator-engine'
    staged_adapters = staged_engine / 'jsb-adapter'
    if staged_adapters.is_dir():
        shutil.copytree(staged_adapters, data / 'jsb-adapter', dirs_exist_ok=True)
    # The real Cocos AudioEngine is compiled; its host-session mutations are removed.
    from cocos_audio_adapter import stage as stage_audio
    stage_audio(engine, out, apple=True)
    write(out / 'COCOS_SOURCE_NOTICES.txt', '\n\n'.join(notices) + '\n')
    cfg = runtime_features((project / 'build/ios/proj/cfg.cmake').read_text())
    if (staged_engine / 'native').is_dir():
        cfg += f'\nset(COCOS_X_PATH "{staged_engine / "native"}")\n'
    write(out / 'resources/proj/cfg.cmake', cfg)
    write(out / 'provenance.json', json.dumps({'export': identity, 'engineInputs': records}, indent=2) + '\n')
    print(out)


if __name__ == '__main__':
    main()
