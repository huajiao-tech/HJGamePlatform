"""SDK-independent Cocos Bundle export; no Runtime snapshot or binary lookup.

Creator's normal platform build produces the Bundle; only that Bundle is packaged.
The neutral export scene is a tool-owned build input, never shipped as a Launcher.
"""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import uuid
from . import billiards_wasm, bundle, project, runtime, workspace
from .creator import executable as creator_executable

EXPORT_SCENE = 'b613b2ce-c867-51ae-9ae0-6c6b1b2493cc'


def inputs(config, definition):
    result = runtime.game_inputs(config, definition)
    for file in sorted((config.parent / 'settings').rglob('*')):
        if file.is_symlink(): raise ValueError('Game setting symlinks are forbidden')
        if file.is_file(): result.append(dict(path=file.relative_to(config.parent).as_posix(), sha256=runtime.legacy.file_sha256(file)))
    return result


def toolchain(config, creator):
    locked = project.strict_json(project.relative_file(config.parent, 'toolchain.lock.json').read_bytes())
    package = project.strict_json(project.relative_file(config.parent, 'package.json').read_bytes())
    if (locked.get('cocosCreator') != '3.8.8' or package.get('creator', {}).get('version') != '3.8.8'
            or locked.get('typescript') != '5.9.3' or locked.get('nodeMajor') != 20):
        raise ValueError('Independent Bundle requires the currently verified Creator 3.8.8 / TypeScript 5.9.3 / Node 20 toolchain')
    info = creator.parents[1] / 'Info.plist'
    if not info.is_file() or plistlib.loads(info.read_bytes()).get('CFBundleShortVersionString') != locked['cocosCreator']:
        raise ValueError('Installed Creator differs from the game toolchain lock')
    node = os.environ.get('HJGAME_NODE', shutil.which('node') or '')
    if not node or not subprocess.check_output([node, '--version'], text=True).strip().startswith('v20.'):
        raise ValueError('Use project-locked Node 20 (HJGAME_NODE)')
    compiler = project.relative_file(config.parent, 'node_modules/typescript/bin/tsc')
    if project.strict_json(project.relative_file(config.parent, 'node_modules/typescript/package.json').read_bytes()).get('version') != locked['typescript']:
        raise ValueError('Install the locked TypeScript with npm ci --ignore-scripts')
    identity = dict(creatorVersion=locked['cocosCreator'], creatorExecutableSha256=runtime.legacy.file_sha256(creator),
                    nodeVersion=subprocess.check_output([node, '--version'], text=True).strip(),
                    typescript=locked['typescript'], lockSha256=runtime.legacy.file_sha256(config.parent / 'toolchain.lock.json'))
    return node, compiler, identity


def native_options(config, platform):
    """Platform export tools, not an SDK binary cache or a Runtime baseline."""
    locked = project.strict_json(project.relative_file(config.parent, 'toolchain.lock.json').read_bytes())
    if platform == 'android':
        sdk = Path(os.environ.get('ANDROID_HOME', os.environ.get('ANDROID_SDK_ROOT', str(Path.home() / 'Library/Android/sdk')))).resolve()
        pinned = locked.get('androidNdk')
        path = os.environ.get('ANDROID_NDK_HOME') or os.environ.get('ANDROID_NDK_ROOT')
        if not path and isinstance(pinned, str): path = str(sdk / 'ndk' / pinned)
        if not path:
            raise ValueError('Android resource export needs ANDROID_NDK_HOME or androidNdk in the game toolchain.lock.json; no SDK binary cache is needed')
        ndk = Path(path).resolve()
        metadata = ndk / 'source.properties'
        if not sdk.is_dir() or not metadata.is_file(): raise ValueError('Configured Android SDK/NDK is not installed')
        if pinned and ('Pkg.Revision = ' + pinned) not in metadata.read_text(): raise ValueError('Installed NDK differs from the game toolchain lock')
        return dict(sdkPath=str(sdk), ndkPath=str(ndk), apiLevel=locked.get('androidCompileSdk', 35), appABIs=['arm64-v8a'])
    if platform == 'harmony':
        sdk = Path(os.environ.get('OHOS_SDK_ROOT', '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony')).resolve()
        if not (sdk / 'native/build/cmake/ohos.toolchain.cmake').is_file(): raise ValueError('Installed Harmony export toolchain is missing; set OHOS_SDK_ROOT')
        return dict(sdkPath=str(sdk), ndkPath=str(sdk / 'native'), apiLevel=locked.get('harmonyMinimumApi', 14),
                    appABIs=['arm64-v8a'], renderBackEnd=dict(gles3=True), jsEngine='JSVM', useAotOptimization=False)
    return {}


def neutral_scene():
    return [
        {'__type__': 'cc.SceneAsset', '_name': 'BundleExporter', '_objFlags': 0, '_native': '', 'scene': {'__id__': 1}},
        {'__type__': 'cc.Scene', '_name': 'BundleExporter', '_objFlags': 0, '_parent': None, '_children': [], '_active': True,
         '_components': [], '_prefab': None, 'autoReleaseAssets': False, '_globals': {'__id__': 2}, '_id': EXPORT_SCENE},
        {'__type__': 'cc.SceneGlobals', 'ambient': {'__id__': 3}, 'shadows': {'__id__': 4}, '_skybox': {'__id__': 5},
         'fog': {'__id__': 6}, 'octree': {'__id__': 7}, 'skin': {'__id__': 8}},
        {'__type__': 'cc.AmbientInfo'}, {'__type__': 'cc.ShadowsInfo', '_enabled': False},
        {'__type__': 'cc.SkyboxInfo', '_enabled': False, '_envmap': None}, {'__type__': 'cc.FogInfo', '_enabled': False},
        {'__type__': 'cc.OctreeInfo', '_enabled': False}, {'__type__': 'cc.SkinInfo', '_enabled': False}]


def prepare(config, definition, platform, variant, evidence, operation, attempt):
    fingerprint = bundle.digest(bundle.encoded(evidence))
    destination = config.parent / '.hjgame/exports' / (fingerprint[:32] + '-independent-' + platform + '-' + variant + '-' + operation[:16] + '-a' + str(attempt))
    if destination.exists(): raise ValueError('Independent export attempt already exists')
    destination.mkdir(parents=True)
    if (config.parent / 'settings').is_dir(): shutil.copytree(config.parent / 'settings', destination / 'settings')
    shutil.copyfile(config.parent / 'package.json', destination / 'package.json')
    target = destination / 'assets' / definition['gameId']
    shutil.copytree(config.parent / 'assets', target)
    if definition['gameId'] == 'billiards' and (target / 'scripts/simulation/WasmPractice.ts').is_file():
        billiards_wasm.stage(target / 'resources')
    resources = target / 'resources.meta'
    if resources.is_file():
        value = project.strict_json(resources.read_bytes()); value['userData'] = {}; resources.write_bytes(bundle.encoded(value))
    meta = dict(ver='1.2.0', importer='directory', imported=True,
                uuid=str(uuid.uuid5(uuid.NAMESPACE_URL, 'hjgame:' + definition['gameId'])), files=[], subMetas={},
                userData=dict(isBundle=True, bundleName=definition['gameId'], priority=8, bundleConfigID='default'))
    (destination / 'assets' / (definition['gameId'] + '.meta')).write_bytes(bundle.encoded(meta))
    # Not an SDK Launcher. This empty scene only satisfies Creator's platform task.
    (destination / 'assets/BundleExporter.scene').write_bytes(bundle.encoded(neutral_scene()))
    (destination / 'assets/BundleExporter.scene.meta').write_bytes(bundle.encoded(
        dict(ver='1.1.50', importer='scene', imported=True, uuid=EXPORT_SCENE, files=['.json'], subMetas={}, userData={})))
    creator_platform = runtime.legacy.creator_platform(platform)
    settings = dict(name='IndependentBundleExport', platform=creator_platform, debug=variant == 'debug',
                    buildPath='project://build', startScene=EXPORT_SCENE,
                    scenes=[dict(url='db://assets/BundleExporter.scene', uuid=EXPORT_SCENE)],
                    polyfills=dict(asyncFunctions=True), mainBundleCompressionType='merge_dep',
                    packages={creator_platform: dict(packageName='dev.hjgame.bundleexport',
                        orientation=dict(portrait=True, upsideDown=False, landscapeLeft=False, landscapeRight=False))})
    settings['packages'][creator_platform].update(evidence['nativeExport'])
    (destination / 'hjgame-creator.json').write_bytes(bundle.encoded(settings))
    (destination / 'tsconfig.json').write_bytes(bundle.encoded(dict(extends='./temp/tsconfig.cocos.json',
        compilerOptions=dict(strict=True, skipLibCheck=True, noEmit=True, target='ES2020'), include=['assets/' + definition['gameId'] + '/**/*.ts'])))
    if variant == 'release': runtime.install_release_script_policy(destination, definition)
    workspace.atomic_json(destination / 'hjgame-build.json', evidence)
    return destination


def build(config, definition, platform, variant, development):
    if platform not in ('android', 'ios', 'harmony') or variant not in ('debug', 'release'):
        raise ValueError('Unsupported independent Bundle target')
    bundle.package_mode(definition)
    config = Path(config).resolve(strict=True)
    creator = creator_executable()
    node, compiler, tools = toolchain(config, creator)
    source, producer = runtime.source_identity(config.parent, development), runtime.source_identity(project.ROOT, development)
    native = native_options(config, platform)
    game_inputs = inputs(config, definition)
    if not development: runtime.require_committed_inputs(config, game_inputs)
    evidence = dict(profile='independent', definition=definition, platform=platform, variant=variant,
                    gameSource=source, producer=producer, inputs=game_inputs, producerInputs=runtime.producer_inputs(), toolchain=tools, nativeExport=native)
    fingerprint = bundle.digest(bundle.encoded(evidence))
    operation = uuid.uuid4().hex
    env = runtime.export_environment(node, platform)
    with workspace.lock(runtime.creator_lock(creator)):
        for attempt in (1, 2, 3):
            directory = prepare(config, definition, platform, variant, evidence, operation, attempt)
            if attempt == 1:
                test_env = env.copy()
                staged_wasm = directory / 'assets' / definition['gameId'] / 'resources/billiards-core.json'
                if staged_wasm.is_file(): test_env['BILLIARDS_TEST_WASM_JSON'] = str(staged_wasm)
                with (directory / 'game-tests.log').open('wb') as log:
                    tested = subprocess.run(['npm', '--prefix', str(config.parent), 'test', '--ignore-scripts'], env=test_env, stdout=log, stderr=subprocess.STDOUT)
                if tested.returncode: raise ValueError('Game tests failed; inspect ' + str(directory / 'game-tests.log'))
            with (directory / 'creator.log').open('wb') as log:
                result = subprocess.run([str(creator), '--project', str(directory), '--build', 'configPath=' + str(directory / 'hjgame-creator.json')],
                    cwd=directory, env=env, stdout=log, stderr=subprocess.STDOUT)
            if not runtime.importer_startup_failed(directory): break
            if attempt == 3: raise ValueError('Creator importers unavailable after three isolated attempts; inspect ' + str(directory / 'creator.log'))
        if result.returncode != 36: raise ValueError('Independent Creator export failed; inspect ' + str(directory / 'creator.log'))
    folder = directory / 'build' / runtime.legacy.creator_platform(platform) / 'data/assets' / definition['gameId']
    policy = runtime.verify_release_script_policy(directory, folder, definition, platform) if variant == 'release' else None
    with (directory / 'typecheck.log').open('wb') as log:
        checked = subprocess.run([node, str(compiler), '--project', str(directory / 'tsconfig.json')], stdout=log, stderr=subprocess.STDOUT)
    if checked.returncode: raise ValueError('Game Cocos API/typecheck failed; inspect ' + str(directory / 'typecheck.log'))
    if (inputs(config, definition) != game_inputs or runtime.producer_inputs() != evidence['producerInputs']
            or runtime.source_identity(config.parent, development) != source or runtime.source_identity(project.ROOT, development) != producer
            or toolchain(config, creator)[2] != tools or native_options(config, platform) != native):
        raise ValueError('Game/tool/toolchain source changed while building; rebuild exact inputs')
    package_definition = dict(definition)
    if development: package_definition['version'] = '0.0.0'
    record = bundle.write_package(folder, package_definition, platform, None, config.parent / '.hjgame/packages')
    record.update(profile='independent', localDevelopment=development, publishable=False, runtimeReady='not-verified',
                  gameSourceCommit=source['sourceCommit'], gameSourceDirty=source['sourceDirty'],
                  producerCommit=producer['sourceCommit'], producerDirty=producer['sourceDirty'],
                  sourceFingerprint=fingerprint, toolchain=tools, nativeExport=native)
    if policy is not None: record['javascriptMinification'] = policy
    workspace.atomic_json(directory / 'package-record.sdk-versioned.json', record)
    return record
