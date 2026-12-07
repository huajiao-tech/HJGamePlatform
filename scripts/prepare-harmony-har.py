#!/usr/bin/env python3
"""Stage the V2 HAR with SDK integrity metadata; the host supplies service URLs."""
from __future__ import annotations
import hashlib
from sdk_versions import read_public
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import public_license_metadata

ROOT = Path(__file__).resolve().parents[1]
from hjgame.errors import check as check_error_catalog
check_error_catalog()

RUNTIME = Path(os.environ.get('HJGAME_HARMONY_PROJECT',ROOT/'work/harmony-runtime'))
NATIVE = RUNTIME/'native/engine/harmonyos-next'
MODULE = NATIVE / 'entry'
DATA = RUNTIME/'build/harmonyos-next/data'
SOURCE = ROOT / 'harmony/har'
CREATOR_CMAKE_INCLUDE = 'include(${COMMON_DIR}/CMakeLists.txt)'
CREATOR_WORKER_FILES = (
    'cocos/WorkerManager.ets',
    'cocos/oh-adapter/sys-ability-polyfill.ets',
    'workers/cocos_worker.ets',
    'workers/ui_port.ts',
    'common/Constants.ts',
    'common/WorkerPort.ts',
)
MIT_ARKTS_FILES = ('CallbacksInvoker.ts', 'EventTarget.ts', 'Eventify.ts', 'Pool.ts')

def edit(path: Path, old: str, new: str) -> None:
    text = path.read_text()
    if new in text: return
    if old not in text: raise RuntimeError(f'Creator template changed: {path}: {old[:64]}')
    path.write_text(text.replace(old, new))


def creator_native_notices(engine: Path) -> bytes:
    revision = json.loads((ROOT/'toolchain.lock.json').read_text())['cocosEngineRevision']
    sections = [(
        '===== Cocos Creator terms (Harmony templates and native build inputs) =====\n'
        f'Upstream source: https://github.com/cocos/cocos-engine/tree/{revision}\n'
        'Project-authored changes are marked separately. Public redistribution of the Creator-specific '
        'portions is pending confirmation.'
    ).encode()]
    for relative in (
        'templates/common/Classes/Game.cpp',
        'templates/common/Classes/Game.h',
        'templates/harmonyos-next/entry/src/main/ets/cocos/game.ts',
        *(f'templates/harmonyos-next/entry/src/main/ets/{name}' for name in CREATOR_WORKER_FILES),
        'native/cocos/platform/openharmony/FileUtils-OpenHarmony.cpp',
        'native/cocos/platform/openharmony/FileUtils-OpenHarmony.h',
        'native/cocos/platform/openharmony/OpenHarmonyPlatform.cpp',
        'native/cocos/platform/openharmony/OpenHarmonyPlatform.h',
        'native/cocos/platform/openharmony/WorkerMessageQueue.cpp',
        'native/cocos/platform/openharmony/WorkerMessageQueue.h',
        'native/cocos/platform/openharmony/napi/NapiHelper.cpp',
        'native/cocos/platform/openharmony/napi/NapiHelper.h',
        'native/cocos/platform/openharmony/napi/NapiPromiseBridge.cpp',
        'native/cocos/platform/openharmony/napi/NapiPromiseBridge.h',
        'native/cocos/platform/openharmony/napi/native_common.h',
        'native/cocos/platform/openharmony/modules/Accelerometer.cpp',
        'native/cocos/platform/openharmony/modules/Accelerometer.h',
        'native/cocos/platform/openharmony/modules/Battery.cpp',
        'native/cocos/platform/openharmony/modules/Battery.h',
        'native/cocos/platform/openharmony/modules/CanvasRenderingContext2DDelegate.cpp',
        'native/cocos/platform/openharmony/modules/CanvasRenderingContext2DDelegate.h',
        'native/cocos/platform/openharmony/modules/Screen.cpp',
        'native/cocos/platform/openharmony/modules/Screen.h',
        'native/cocos/platform/openharmony/modules/System.cpp',
        'native/cocos/platform/openharmony/modules/System.h',
        'native/cocos/platform/openharmony/modules/SystemWindow.cpp',
        'native/cocos/platform/openharmony/modules/SystemWindow.h',
        'native/cocos/bindings/jswrapper/jsvm/Class.cpp',
        'native/cocos/bindings/jswrapper/jsvm/Class.h',
        'native/cocos/bindings/jswrapper/jsvm/CommonHeader.h',
        'native/cocos/bindings/jswrapper/jsvm/HelperMacros.h',
        'native/cocos/bindings/jswrapper/jsvm/Object.cpp',
        'native/cocos/bindings/jswrapper/jsvm/Object.h',
        'native/cocos/bindings/jswrapper/jsvm/ScriptEngine.cpp',
        'native/cocos/bindings/jswrapper/jsvm/ScriptEngine.h',
        'native/cocos/bindings/jswrapper/jsvm/SeApi.h',
        'native/cocos/bindings/jswrapper/jsvm/Utils.cpp',
        'native/cocos/bindings/jswrapper/jsvm/Utils.h',
        'native/cocos/bindings/manual/jsb_platform_openharmony.cpp',
    ):
        header, end, _ = (engine/relative).read_bytes().partition(b'*/')
        if not end or not header.removeprefix(b'\xef\xbb\xbf').startswith(b'/*') or b'solely to develop games' not in header:
            raise ValueError(f'Expected the original Creator notice in {relative}')
        sections.append(relative.encode() + b'\n' + header + end)
    return b'\n\n'.join(sections) + b'\n'


def stage_third_party_notices(raw: Path, engine: Path, sdk: Path, public: bool) -> None:
    external = engine/'native/external/sources'
    notices = [
        ('Cocos Creator engine', engine/'LICENSE.md'),
        ('Box2D', external/'box2d/LICENSE'),
        ('Tremolo', external/'tremolo/Tremolo/COPYING'),
        ('Tremolo notices', external/'tremolo/NOTICE'),
        ('tinydir', external/'tinydir/COPYING'),
    ]
    if public:
        vendor = engine/'licenses'
        originals = ROOT/'third_party/licenses/harmony'
        notices.extend([
            ('DragonBones', vendor/'LICENSE_DragonBones.txt'),
            ('libcurl notice supplied with Creator', vendor/'LICENSE_curl.txt'),
            ('libwebsockets 2.4.2', originals/'LICENSE-libwebsockets-2.4.2.txt'),
            ('libpng 1.6.37', originals/'LICENSE-libpng-1.6.37.txt'),
            ('Independent JPEG Group 9d', originals/'LICENSE-libjpeg-9d-README.txt'),
            ('WebP notice supplied with Creator', vendor/'LICENSE_libwebp.txt'),
            ('SQLite public domain notice', vendor/'LICENSE_sqlite.md'),
            ('Boost 1.78.0', originals/'LICENSE-Boost-1.0.txt'),
            ('glslang and SPIR-V (link inputs)', vendor/'LICENSE_glslang.txt'),
            ('Harmony native LLVM toolchain notice (libc++ and unwind)', sdk/'native/llvm/NOTICE'),
        ])
    sections = [f'===== {name} =====\n'.encode() + (path.read_bytes() if public else path.read_text().encode())
                for name, path in notices]
    for name in MIT_ARKTS_FILES:
        relative = f'templates/harmonyos-next/entry/src/main/ets/common/{name}'
        header, _ = public_license_metadata.split_cocos_file_header((engine/relative).read_bytes())
        sections.append(relative.encode() + b'\n' + header)
    if public:
        sections.append(creator_native_notices(engine))
        sections.append(
            b'===== Mbed TLS 2.28.1 and PacketVideo MP3 decoder =====\n'
            b'Copyright The Mbed TLS Contributors\n'
            b'Copyright (C) 1998-2009 PacketVideo\n\n' +
            (ROOT/'LICENSES/Apache-2.0.txt').read_bytes()
        )
    (raw/'THIRD_PARTY_NOTICES.txt').write_bytes(b'\n\n'.join(sections))

def main() -> None:
    if not (DATA / 'main.js').is_file() or not (MODULE / 'src/main/ets/pages/index.ets').is_file():
        raise SystemExit('Export the game with Creator 3.8.8 for harmonyos-next first')
    script = DATA/'assets/main/index.js'
    export_bytes = script.read_bytes()
    if b'hjGameNativeHost' not in export_bytes:
        raise RuntimeError('Re-export the V2 shared game before packaging')

    worker = MODULE/'src/main/ets/workers/cocos_worker.ets'
    edit(worker, "import cocos from 'libcocos.so';", "import cocos, { context } from 'libcocos.so';")
    for name, constant in [('nativeContext', 'WORKER_INIT'), ('nativeEditBox', 'EDITBOX_UTILS'),
                           ('nativeWebView', 'WEBVIEW_UTILS'), ('appLifecycle', 'APP_LIFECYCLE'),
                           ('nativeVideo', 'VIDEO_UTILS'), ('renderContext', 'NATIVE_RENDER_API')]:
        edit(worker, f'const {name} = cocos.getContext(ContextType.{constant});',
             f'const {name}: context = cocos.getContext(ContextType.{constant});')
    worker_source = worker.read_text()
    # The exported Worker is an incremental build product. Replace its control owner as one block.
    control_start = worker_source.find('let gamePlatformEngineStarted = false;')
    if control_start < 0: control_start = worker_source.find('uiPort.on("onXCLoad",')
    control_end = worker_source.find('uiPort.on("onTextInput",', control_start)
    if control_start >= 0 and control_end > control_start:
        worker_source = worker_source[:control_start] + worker_source[control_end:]
    elif 'installRuntimeControl(uiPort);' not in worker_source:
        raise RuntimeError('Creator Worker control entry differs')
    callback_start = worker_source.find('globalThis.gamePlatformNativeEvent = ')
    if callback_start >= 0:
        callback_end = worker_source.index('globalThis.openUrl = ', callback_start)
        worker_source = worker_source[:callback_start] + worker_source[callback_end:]
    callbacks = (
        "globalThis.gamePlatformNativeEvent = (raw: string) => { uiPort.postMessage('gamePlatformNativeEvent', raw); };\n"
        "globalThis.billiardsNativeLifecycle = (raw: string) => { uiPort.postMessage('gamePlatformNativeEvent', raw); };\n"
        "globalThis.billiardsServiceTick = () => {\n"
        "  cocos.evalString('globalThis.jsbWindow?.billiardsServiceTick?.(performance.now())');\n};\n")
    worker_source = worker_source.replace('globalThis.openUrl = ', callbacks + 'globalThis.openUrl = ', 1)
    if "import { installRuntimeControl } from '../RuntimeControl';" not in worker_source:
        worker_source = worker_source.replace("import { UiPort } from './ui_port';",
            "import { UiPort } from './ui_port';\nimport { installRuntimeControl } from '../RuntimeControl';", 1)
    if 'installRuntimeControl(uiPort);' not in worker_source:
        worker_source = worker_source.replace('const uiPort = UiPort.getInstance();',
            'const uiPort = UiPort.getInstance();\ninstallRuntimeControl(uiPort);', 1)
    worker.write_text(worker_source)
    polyfill = MODULE/'src/main/ets/cocos/oh-adapter/sys-ability-polyfill.ets'
    edit(polyfill, 'import cocos from "libcocos.so";', 'import cocos, { context } from "libcocos.so";')
    edit(polyfill, 'const displayUtils = cocos.getContext(ContextType.DISPLAY_UTILS);',
         'const displayUtils: context = cocos.getContext(ContextType.DISPLAY_UTILS);')
    manager = MODULE/'src/main/ets/cocos/WorkerManager.ets'
    for path in ['"billiardshar/ets/workers/cocos_worker.ets"', '"entry/ets/workers/billiards_cocos_worker.ets"',
                 '"entry/ets/workers/cocos_worker.ets"']:
        if path in manager.read_text(): edit(manager, path, '"../workers/cocos_worker.ets"')
    for path in SOURCE.glob('*.ets'):
        if path.name not in ('Index.ets', 'BilliardsCocosView.ets', 'BilliardsSocketBridge.ets'):
            shutil.copy2(path, MODULE/'src/main/ets'/path.name)
    shutil.copy2(SOURCE/'BilliardsCocosView.ets', MODULE/'src/main/ets/pages/index.ets')
    for template_component in ('EditBoxDialog.ets', 'CocosWebView.ets', 'CocosVideoPlayer.ets'):
        (MODULE/'src/main/ets/components'/template_component).unlink(missing_ok=True)
    shutil.copy2(SOURCE/'Index.ets', MODULE/'Index.ets')
    types = MODULE/'src/main/cpp/types/libcocos/index.d.ets'
    edit(types, 'export const evalString: (value: string)',
         'export const authorizeMount: (sessionGeneration: number, mountToken: string) => boolean;\n'
         'export const revokeMount: (sessionGeneration: number, mountToken: string) => boolean;\n'
         'export const bindXComponent: (component: object, sessionGeneration: number, mountToken: string) => boolean;\n'
         'export const armPresent: (requestId: number, sessionGeneration: number, runtimeEpoch: number, mountToken: string) => boolean;\n'
         'export const requestRuntimeReset: (requestId: number, sessionGeneration: number, runtimeEpoch: number) => boolean;\n'
         'export const sealSurfaceBinding: (bindingEpoch: number) => boolean;\nexport const evalString: (value: string)')
    edit(types, '  nativeEngineInit: () => void;', '  nativeEngineInit: (sessionGeneration: number, mountToken: string) => boolean;')
    edit(types, '  onMouseWheel: (type: string, offsetY: number) => void;',
         '  onMouseWheel: (type: string, offsetY: number, sessionGeneration: number, mountToken: string) => boolean;')
    raw = MODULE/'src/main/resources/rawfile/Resources'; raw.mkdir(parents=True, exist_ok=True)
    # No previous fixed CA survives an incremental export.
    for old in raw.glob('test-server-root-*.pem'): old.unlink()
    # Generic V2 loading must not retain a previous billiards-only image on incremental export.
    shutil.rmtree(raw/'loading', ignore_errors=True)
    main_js = DATA/'main.js'; value = main_js.read_text()
    # Fresh export is required: never stack bridge implementations.
    if 'host.hjGameDispatch = function' in value: raise RuntimeError('Use a fresh Harmony export before preparing')
    value = (SOURCE/'bootstrap.js').read_text() + '\n' + value
    init_call = 'return application.init(cc);'
    if value.count(init_call) != 1: raise RuntimeError('Creator application init hook differs')
    # Fixed Harmony startup checkpoints only; never log scope or credentials.
    # They do not send sceneReady or relax the real after-draw readiness gate.
    value = value.replace(init_call,
        "cc.game.once(cc.Game.EVENT_ENGINE_INITED, () => console.info('GP2_STAGE engine_inited'));\n"
        "        cc.game.once(cc.Game.EVENT_GAME_INITED, () => console.info('GP2_STAGE game_inited'));\n"
        "        cc.director.once(cc.Director.EVENT_AFTER_SCENE_LAUNCH, () => console.info('GP2_STAGE scene_launch'));\n"
        "        cc.director.once(cc.Director.EVENT_AFTER_DRAW, () => console.info('GP2_STAGE first_after_draw'));\n"
        "        " + init_call)
    main_js.write_text(value); (raw/'main.js').write_text(value)
    for base in (DATA, raw):
        edit(base/'jsb-adapter/web-adapter.js', 'jsbWindow.gameTick = tick;',
             'jsbWindow.billiardsServiceTick = fireTimeout;\njsbWindow.gameTick = tick;')
    # Remove environment inputs left by an older incremental export.
    (raw/'platform-environments.json').unlink(missing_ok=True)
    lock = json.loads((ROOT/'toolchain.lock.json').read_text())
    from hjgame.runtime import harmony_compiler
    _, compiler = harmony_compiler(lock)
    commit = __import__('subprocess').check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    compat_spec = importlib.util.spec_from_file_location('harmony_compat', ROOT/'scripts/dynamic-runtime-compatibility.py')
    compat = importlib.util.module_from_spec(compat_spec); compat_spec.loader.exec_module(compat)
    variant = os.environ.get('HJGAME_VARIANT', 'debug')
    engine_id = compat.engine_identity(commit, 'harmony', variant, compiler)
    version = read_public(ROOT)
    distribution = version  # Harmony uses VERSION; Pod candidates are iOS-only.
    manifest = dict(schema=3, sdkVersion=version, supportedPackageSchemas=[4], sdkDistributionVersion=distribution, hostContract=2, compileOnly=False,
        launcherSHA256=hashlib.sha256(export_bytes).hexdigest(),
        platform='harmony', minimumAPI=14, compileAPI=lock['harmonyTargetApi'], compileSDK=compiler['harmonyNativeSdk'],
        engineBuildId=engine_id, soundCapability=True)
    (raw/'sdk-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n')
    trust = json.loads((ROOT/'content/internal/catalogidentity/catalog-signing.json').read_text())
    is_native_demo = os.environ.get('HJGAME_NATIVE_BILLIARDS_DEMO') == '1'
    (MODULE/'src/main/ets/SDKBuildInfo.ets').write_text(f"export const SDK_VERSION: string = {json.dumps(version)};\nexport const SDK_DISTRIBUTION_VERSION: string = {json.dumps(distribution)};\nexport const RUNTIME_BUILD_ID: string = {json.dumps(engine_id)};\n"
        f"export const NATIVE_BILLIARDS_DEMO: boolean = {json.dumps(is_native_demo)};\n"
        f"export const LOCAL_CATALOG_KEY_ID: string = {json.dumps(trust['keyId'])};\nexport const LOCAL_CATALOG_PUBLIC_KEY: string = {json.dumps(trust['publicKey'])};\n")
    common = RUNTIME/'native/engine/common/Classes'
    for name in ['Game.cpp','GameRuntime.cpp','GameRuntime.h']: shutil.copy2(SOURCE/name, common/name)
    for path in (common/'Game.h', *(MODULE/'src/main/ets').rglob('*.ets'), *(MODULE/'src/main/ets').rglob('*.ts')):
        public_license_metadata.strip_cocos_file_header(path)
    native_demo = common/'NativeBilliardsDemo.h'
    if is_native_demo:
        shutil.copy2(ROOT/'scripts/native-billiards-demo-jsb.hpp', native_demo)
    else:
        native_demo.unlink(missing_ok=True)

    from cocos_audio_adapter import stage as stage_audio
    engine = Path(os.environ['COCOS_CREATOR']).parents[1]/'Resources/resources/3d/engine'
    stage_audio(engine/'native', common)
    shutil.copy2(ROOT/'android/cocos-core/src/main/cpp/CocosAudioPolicy.h', common/'CocosAudioPolicy.h')
    cmake = NATIVE/'CMakeLists.txt'; value = cmake.read_text()
    value = value.split('# Billiards C++17 core')[0]
    public = public_license_metadata.enabled()
    public_paths = (
        'get_filename_component(COMMON_DIR "${CMAKE_CURRENT_LIST_DIR}/../common" ABSOLUTE)\n'
        'get_filename_component(RES_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../build/harmonyos-next" ABSOLUTE)\n'
        'set(RES_DIR "${RES_DIR}" CACHE PATH "Creator export resources" FORCE)\n'
        f'add_compile_options("-ffile-prefix-map={ROOT.as_posix()}=.")\n'
    )
    value = value.replace(public_paths, '')
    if public:
        if value.count(CREATOR_CMAKE_INCLUDE) != 1:
            raise RuntimeError('Creator common CMake include missing or duplicated')
        value = value.replace(CREATOR_CMAKE_INCLUDE, public_paths + CREATOR_CMAKE_INCLUDE)
    paths = '\n'.join(f'  "{ROOT}/core/src/{name}.cpp"' for name in ('table','c_api','practice','pose_physics','eight_ball','match','prediction'))
    cmake.write_text(value + f'\n# Billiards C++17 core\ntarget_sources(cocos PRIVATE\n{paths}\n  "{common}/GameRuntime.cpp"\n)\n'
                     f'target_include_directories(cocos PRIVATE "{ROOT}/core/include" "{common}")\n'
                      f'get_target_property(hj_audio_sources cocos_engine SOURCES)\nlist(FILTER hj_audio_sources EXCLUDE REGEX "/AudioEngine.cpp$")\n'
                      f'set_property(TARGET cocos_engine PROPERTY SOURCES "${{hj_audio_sources}}")\n'
                      f'target_sources(cocos_engine PRIVATE "{common}/AudioEngine.cpp")\n'
                      f'target_include_directories(cocos_engine PRIVATE "{common}")\n'
                     f'include("{ROOT}/core/cmake/VerifySimulation.cmake")\nfind_package(Threads REQUIRED)\n'
                     'target_link_libraries(cocos Threads::Threads net_ssl)\n'
                     'target_compile_options(cocos PRIVATE -fno-fast-math -ffp-contract=off)\n')
    profile_path = MODULE/'build-profile.json5'; profile = profile_path.read_text()
    arguments = re.search(r"""["']?arguments["']?\s*:\s*(["'])(.*?)\1""", profile)
    if not arguments: raise RuntimeError('Creator native build arguments missing')
    native_arguments = arguments.group(2)
    if public:
        native_arguments = shlex.join(
            argument for argument in shlex.split(native_arguments)
            if not argument.startswith(('-DRES_DIR=', '-DCOMMON_DIR=', '-DCMAKE_SKIP_RPATH=', '-DOHOS_PLATFORM_LEVEL='))
        ) + ' -DCMAKE_SKIP_RPATH=ON'
    native_arguments += ' -DOHOS_PLATFORM_LEVEL=14'
    profile_path.write_text(json.dumps({'apiType':'stageMode', 'buildOption': {
        'sourceOption': {'workers':['./src/main/ets/workers/cocos_worker.ets']},
        'externalNativeOptions': {'path':'../CMakeLists.txt','arguments':native_arguments,
                                 'abiFilters':['arm64-v8a'],'cppFlags':''}},
        'targets':[{'name':'default'}]}, indent=2)+'\n')
    (NATIVE/'build-profile.json5').write_text(json.dumps({'app': {
        'signingConfigs':[], 'products':[{'name':'default','compileSdkVersion':lock['harmonyNativeSdk'],
            'compatibleSdkVersion':'5.0.2(14)','targetSdkVersion':lock['harmonyNativeSdk'],'runtimeOS':'HarmonyOS'}],
        'buildModeSet':[{'name':'debug'},{'name':'release'}]},
        'modules':[{'name':'billiardshar','srcPath':'./entry','targets':[{'name':'default','applyToProducts':['default']}]}]}, indent=2)+'\n')
    (MODULE/'src/main/module.json5').write_text(json.dumps({'module': {
        'name':'billiardshar','type':'har','deviceTypes':['phone','tablet'],
        'requestPermissions':[{'name':'ohos.permission.INTERNET'},{'name':'ohos.permission.GET_NETWORK_INFO'}]}},indent=2)+'\n')
    (MODULE/'hvigorfile.ts').write_text("export { harTasks } from '@ohos/hvigor-ohos-plugin';\n")
    (MODULE/'oh-package.json5').write_text(json.dumps({'name':'game-platform-v2','version':distribution,'main':'Index.ets',
        'dependencies':{'libcocos.so':'file:./src/main/cpp/types/libcocos'},'metadata':{'workers':['./src/main/ets/workers/cocos_worker.ets']}},indent=2)+'\n')
    engine = Path(os.environ['COCOS_CREATOR']).parents[1]/'Resources/resources/3d/engine'
    stage_third_party_notices(raw, engine, Path(os.environ.get('OHOS_SDK_ROOT', '')), public)
    print('Prepared V2 HAR: platform=harmony, min API14, Cocos WSS/audio, schema4 resources and schema3 environments')
if __name__ == '__main__': main()
