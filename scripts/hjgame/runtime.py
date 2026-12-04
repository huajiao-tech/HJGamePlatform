"""Verify a published SDK, then build only independent game assets against it.

The Runtime Git tree is pinned independently from the game/tool Git trees. New
producers cannot change or filter any fixed output except explicit Bundle discovery.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import uuid
from . import bundle, project, workspace, native_contract
from sdk_versions import require as require_sdk
from .creator import executable as creator_executable

ROOT = project.ROOT
spec = importlib.util.spec_from_file_location('hjgame_runtime_compatibility', ROOT / 'scripts/dynamic-runtime-compatibility.py')
legacy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(legacy)
LAUNCHER = '1f8c00fd-a833-4c81-96be-0145cc107b6e'
HARMONY_SPINE_MODULES = frozenset(('spine', 'spine-3.8', 'spine-4.2'))


def git_blob(commit, name):
    if (ROOT / '.hjgame-toolkit.json').exists():
        from .kit import blob
        return blob(ROOT, commit, name)
    return subprocess.check_output(['git', '-C', str(ROOT), 'show', f'{commit}:{name}'], stderr=subprocess.PIPE)


def source_inputs(commit):
    if (ROOT / '.hjgame-toolkit.json').exists():
        from .kit import metadata, runtime_snapshot
        metadata(ROOT)
        return runtime_snapshot(ROOT, commit)['sourceInputs']
    return legacy.source_inputs(ROOT, commit)


def sdk_inventory(path, value):
    """Verify the runtime inventory actually shipped by a host or Git Pod."""
    inventory = value.get('files', {})
    if not isinstance(inventory, dict) or not inventory:
        raise ValueError('Invalid SDK artifact inventory')
    host_path = path.parent / 'host-sdk-manifest.json'
    if host_path.exists():
        # Android hosts commit the four consumed AARs plus the unchanged SDK
        # manifest. Debug symbols, POMs and build-machine reports are not shipped.
        # The host manifest binds that original manifest; every runtime module
        # must still be present and match its original SDK inventory.
        host = project.strict_json(project.relative_file(path.parent, host_path.name).read_bytes())
        modules = ('cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client')
        if (value.get('platform') != 'android' or value.get('variant') != 'release' or
                host.get('schema') != 1 or host.get('hostContract') != 2 or
                host.get('delivery') != 'dynamic-core' or host.get('sourceCommit') != value.get('sourceCommit') or
                host.get('modules') != list(modules) or host.get('variants', {}).get('release') !=
                dict(bytes=path.stat().st_size, sha256=legacy.file_sha256(path))):
            raise ValueError('Published Android host is not bound to the original SDK manifest')
        required = {name + '-release.aar' for name in modules}
        if not required.issubset(inventory): raise ValueError('Incomplete Android host SDK inventory')
        return {name: inventory[name] for name in sorted(required)}
    pod_path = path.parent / 'pod-manifest.json'
    if not pod_path.is_file(): return inventory
    pod = project.strict_json(project.relative_file(path.parent, 'pod-manifest.json').read_bytes())
    if (not isinstance(pod, dict) or value.get('platform') != 'ios' or value.get('variant') != 'release' or
            pod.get('schemaVersion') != 1 or pod.get('sdkSourceCommit') != value.get('sourceCommit') or
            pod.get('engineBuildId') != value.get('engineBuildId')):
        raise ValueError('Published Pod identity differs from the frozen SDK')
    if value.get('sdkDistributionVersion') is not None and pod.get('podVersion') != value['sdkDistributionVersion']:
        raise ValueError('Pod candidate differs from the source SDK')
    if not any('.xcframework/' in name for name in inventory):
        raise ValueError('Pod snapshot has no source SDK Framework files')
    shipped = pod.get('files', {})
    manifest_record = dict(bytes=path.stat().st_size, sha256=legacy.file_sha256(path))
    if not isinstance(shipped, dict) or shipped.get('manifest.json') != manifest_record or shipped.get('source-sdk-manifest.json') != manifest_record:
        raise ValueError('Published Pod is not bound to the original SDK manifest')
    omitted = {'BilliardsSDK.podspec', 'engine-adapter-provenance.json'}
    for name, metadata in inventory.items():
        # Runtime snapshots may omit distribution metadata and reference files.
        if name not in shipped:
            if name not in omitted and not name.startswith(('api/', 'contracts/')):
                raise ValueError('Published Pod omits an SDK artifact: ' + name)
        elif shipped[name] != metadata:
            raise ValueError('Published Pod changed an SDK artifact: ' + name)
    return shipped


def require_package_format(definition, sdk=None):
    mode = bundle.package_mode(definition)
    if mode != 'sdk-versioned' or sdk is None: return
    supported = sdk.get('supportedPackageSchemas', [])
    if not isinstance(supported, list) or any(type(value) is not int for value in supported) or 4 not in supported:
        raise ValueError('The exact target SDK has no schema 4 reader declaration')


def distribution_inventory(path, sdk):
    """Keep toolkit callers on the same host/Pod inventory checks."""
    return sdk_inventory(path, sdk)


def sdk_manifest(definition, platform, variant='debug', sdk_root=None, game_directory=None):
    definition = project.for_platform(definition, platform)
    if platform not in ('android', 'ios', 'harmony') or variant not in ('debug', 'release'): raise ValueError('Unsupported SDK target')
    if not isinstance(definition.get('runtimeSourceCommit'), str) or not re.fullmatch('[a-f0-9]{40}', definition['runtimeSourceCommit']): raise ValueError('An exact published Runtime source commit is required')
    directory = Path(sdk_root) if sdk_root else Path(os.environ.get('HJGAME_SDK_ROOT', ROOT / 'dist/dynamic-sdk'))
    path = directory / definition['runtimeSourceCommit'] / platform / variant / 'manifest.json'
    if path.is_symlink() or not path.is_file(): raise ValueError(f'Published SDK is missing: {path}; prepare the exact SDK artifacts, never substitute another Runtime')
    value = project.strict_json(path.read_bytes())
    if definition.get('adapter') == 'billiards-ts-v1':
        from . import ts_simulation
        ts_simulation.verify(Path(game_directory) if game_directory else ROOT / 'game')
    commit = definition['runtimeSourceCommit']
    toolchain = project.strict_json(git_blob(commit, 'toolchain.lock.json'))
    if platform == 'harmony':
        toolchain = legacy.harmony_toolchain(toolchain, value.get('compileSDK'))
    if not isinstance(value, dict) or value.get('sourceCommit') != commit or value.get('trackedSourceDirty') is not False or value.get('platform') != platform or value.get('variant') != variant or value.get('engineBuildId') != legacy.engine_identity(commit, platform, variant, toolchain):
        raise ValueError('Published SDK identity differs from the locked target')
    if platform == 'harmony' and (value.get('minimumAPI') != toolchain['harmonyMinimumApi'] or
            value.get('compileAPI') != toolchain['harmonyTargetApi'] or value.get('compileSDK') != toolchain['harmonyNativeSdk']):
        raise ValueError('Published Harmony SDK compiler or minimum API differs from the locked target')
    proof = value.get('runtimeCompatibility', {})
    if not isinstance(proof, dict) or proof.get('schemaVersion') != 1 or proof.get('sourceInputs') != source_inputs(commit):
        raise ValueError('Published SDK has no matching immutable Runtime source proof')
    if definition.get('adapter') == 'billiards-v1':
        contract = value.get('nativeContracts', {}).get('game.billiards.core')
        native_contract.verify_game(Path(game_directory) if game_directory else ROOT / 'game', definition, contract)
        expected = native_contract.describe(lambda name: git_blob(commit, name))
        if contract != expected: raise ValueError('Billiards Native contract differs from the pinned Runtime source')
    core = definition.get('adapter', 'core') in ('core', 'billiards-ts-v1', 'billiards-wasm-v1')
    # Published 0.3.5 already supplies standard sockets and audio. Its resource
    # format needs no new capability declaration or Native extension mechanism.
    if platform != 'harmony' and core and value.get('sdkVersion') == '0.3.5':
        native_contract.verify_websocket(lambda name: git_blob(commit, name), platform, value.get('nativeContracts', {}).get('cocos.websocket'))
    # This SDK locks the export inputs, not the outer resource envelope.
    # A new envelope can wrap assets exported against an older verified SDK.
    # Its reader floor is checked by package_mode and the consumer SDK tests.
    require_package_format(definition)
    inventory = distribution_inventory(path, value)
    required = ({'game-platform-v2.har'} if platform == 'harmony' else
        {f'{name}-{variant}.aar' for name in ('cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client')} if platform == 'android' else {'HJGameCore.xcframework/Info.plist'})
    if platform == 'android' and definition.get('adapter') in ('billiards-ts-v1', 'billiards-wasm-v1') and f'gomoku-capability-{variant}.aar' not in inventory:
        # Some frozen Runtimes retired Native Gomoku. Only accept that layout
        # when its immutable Gradle source declares all three runtime modules
        # and no Gomoku module; keep full inventory and socket verification.
        settings = git_blob(commit, 'android/settings.gradle').decode('utf-8')
        modules = set(re.findall(r'''(?m)^\s*include\s+['"]:([a-z-]+)['"]\s*$''', settings))
        runtime_modules = {'cocos-core', 'billiards-capability', 'platform-client'}
        if runtime_modules.issubset(modules) and not re.search(r'''['"]:gomoku-capability['"]''', settings):
            native_contract.verify_websocket(lambda name: git_blob(commit, name), platform,
                                             value.get('nativeContracts', {}).get('cocos.websocket'))
            required = {f'{name}-{variant}.aar' for name in runtime_modules}
    if definition.get('adapter') == 'billiards-v1':
        if platform != 'harmony':
            required.update({f'{name}-{variant}.aar' for name in ('billiards-capability', 'platform-client')} if platform == 'android' else {
                f'{name}.xcframework/Info.plist' for name in ('HJBilliardsCapability', 'GamePlatformV2')})
    if definition.get('adapter') == 'gomoku-v1' and platform != 'harmony':
        native_contract.verify_websocket(lambda name: git_blob(commit, name), platform,
                                         value.get('nativeContracts', {}).get('cocos.websocket'))
    if definition.get('adapter') == 'gomoku-v1' and platform != 'harmony':
        required.add(f'gomoku-capability-{variant}.aar' if platform == 'android' else 'HJGomokuCapability.xcframework/Info.plist')
        if platform == 'ios': required.add('HJGomokuCapability.xcframework/ios-arm64/HJGomokuCapability.framework/HJGomokuCapability')
    if not isinstance(inventory, dict) or not required.issubset(inventory): raise ValueError('Incomplete SDK distribution')
    for relative, metadata in inventory.items():
        if not isinstance(metadata, dict) or type(metadata.get('bytes')) is not int or not isinstance(metadata.get('sha256'), str) or not re.fullmatch('[a-f0-9]{64}', metadata['sha256']): raise ValueError('Invalid SDK artifact inventory')
        file = project.relative_file(path.parent, relative)
        if file.stat().st_size != metadata.get('bytes') or legacy.file_sha256(file) != metadata.get('sha256'):
            raise ValueError('Published SDK artifact integrity failure: ' + relative)
    return path, value


def verify_export(sdk, definition, directory, platform):
    actual = legacy.export_inputs(Path(directory), platform)
    proof = sdk['runtimeCompatibility']
    if proof.get('proofType') == 'published-har-data':
        if platform != 'harmony': raise ValueError('HAR proof cannot admit another platform')
        # This proof binds shipped data directly; it does not claim the original
        # CMake export was retained. Native stays the exact reviewed HAR.
        files = [item for item in actual['files'] if item['path'].startswith('data/')]
        actual = dict(files=files, sha256=bundle.digest(bundle.encoded(files)))
    if actual != proof['exportInputs']:
        raise ValueError('Fixed engine/Launcher/features changed; this game cannot target the installed SDK')
    if platform == 'harmony':
        # The immutable export proof binds these flags to the installed HAR.
        # Harmony games use Cocos audio/transport, not Android/iOS capabilities.
        flags = (Path(directory) / 'build/harmonyos-next/proj/cfg.cmake').read_text()
        for feature in ('USE_AUDIO', 'USE_SOCKET'):
            if not re.search(r'(?m)^set\(' + feature + r'\s+ON\s*\)$', flags):
                raise ValueError('Harmony Runtime requires standard Cocos audio and WebSocket')
        if sdk.get('creatorFeatures', {}).get('spine') is False:
            verify_harmony_without_spine(directory)
    data = Path(directory) / 'build' / legacy.creator_platform(platform) / 'data'
    launcher = project.strict_json((data / 'assets/main/cc.config.json').read_bytes())
    if launcher.get('name') != 'main' or 'db://assets/launcher/Launcher.scene' not in launcher.get('scenes', {}):
        raise ValueError('Fixed Launcher entry is missing')
    return data / 'assets' / definition['gameId']


def harmony_compiler(toolchain):
    """Check the existing SDK/API requirement, allowing an unpinned build suffix."""
    sdk = Path(os.environ.get('OHOS_SDK_ROOT', '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony')).resolve()
    if not (sdk / 'native/build/cmake/ohos.toolchain.cmake').is_file():
        raise ValueError('The locked Harmony native SDK is not installed; set OHOS_SDK_ROOT')
    compiler = None
    for component in ['native', 'ets']:
        metadata = project.strict_json(project.relative_file(sdk, component + '/oh-uni-package.json').read_bytes())
        if str(metadata.get('apiVersion')) != str(toolchain['harmonyTargetApi']):
            raise ValueError('Installed Harmony SDK differs from the compile API: ' + str(toolchain['harmonyTargetApi']))
        actual = legacy.harmony_toolchain(toolchain, metadata.get('version'))
        if component == 'native': compiler = actual
    return sdk, compiler


def harmony_creator_settings(toolchain, variant='debug', compile_toolchain=None):
    """Keep target Runtime settings while selecting the producer's compile SDK."""
    sdk, compiler = harmony_compiler(compile_toolchain if compile_toolchain is not None else toolchain)
    legacy.engine_identity('0' * 40, 'harmony', variant,
                           dict(toolchain, harmonyNativeSdk=compiler['harmonyNativeSdk']))
    return dict(name='HJGameLauncher', platform='harmonyos-next', debug=variant == 'debug',
        buildPath='project://build', startScene=LAUNCHER,
        scenes=[dict(url='db://assets/launcher/Launcher.scene', uuid=LAUNCHER)],
        packages={'harmonyos-next': dict(packageName='dev.billiards.sdkhost',
            orientation=dict(landscapeRight=False, landscapeLeft=False, portrait=True, upsideDown=False),
            deviceTypes=dict(phone=True, tablet=False, pc_2in1=False, tv=False, wearable=False, car=False, default=False),
            sdkPath=str(sdk), ndkPath=str(sdk / 'native'), apiLevel=toolchain['harmonyMinimumApi'],
            appABIs=[toolchain['harmonyAbi']], renderBackEnd=dict(gles3=True),
            jsEngine='JSVM', useAotOptimization=False, useGamepad=False)},
        mainBundleCompressionType='merge_dep')


def disable_harmony_spine(directory):
    profile = Path(directory) / 'settings/v2/packages/engine.json'
    configuration = project.strict_json(profile.read_bytes())
    modules = configuration.setdefault('modules', {})
    config = modules.setdefault('configs', {}).setdefault(modules.setdefault('globalConfigKey', 'defaultConfig'), {})
    cache = config.setdefault('cache', {})
    for name in sorted(HARMONY_SPINE_MODULES):
        cache.setdefault(name, {})['_value'] = False
    cache['spine'].setdefault('_option', 'spine-3.8')
    if 'includeModules' in config:
        config['includeModules'] = [name for name in config['includeModules'] if name not in HARMONY_SPINE_MODULES]
    if 'flags' in config:
        config['flags'].pop('LOAD_SPINE_MANUALLY', None)
    profile.write_bytes(bundle.encoded(configuration))


def verify_harmony_without_spine(directory):
    export = Path(directory) / 'build/harmonyos-next'
    flags = (export / 'proj/cfg.cmake').read_text()
    for name in ('USE_SPINE_3_8', 'USE_SPINE_4_2'):
        if re.findall(r'(?m)^set\(' + name + r'\s+(\w+)\s*\)$', flags) != ['OFF']:
            raise ValueError('Harmony public export must disable ' + name)
    data = export / 'data'
    for path in data.rglob('*'):
        if not path.is_file():
            continue
        relative = path.relative_to(data).as_posix()
        spine_file = re.search(r'(^|[/._-])spine([/._-]|$)', relative, re.I)
        spine_code = path.suffix == '.js' and re.search(
            rb'sp\.Skeleton|jsb\.SkeletonAnimation|spine\.(?:wasm|asm\.js)', path.read_bytes())
        if spine_file or spine_code:
            raise ValueError('Spine must be absent from the Harmony public export: ' + relative)


def source_identity(directory, development):
    if Path(directory).resolve() == ROOT.resolve() and (ROOT / '.hjgame-toolkit.json').exists():
        from .kit import metadata
        return {'sourceCommit': metadata(ROOT)['producerCommit'], 'sourceDirty': False}
    try:
        root = Path(subprocess.check_output(['git', '-C', str(directory), 'rev-parse', '--show-toplevel'], stderr=subprocess.PIPE, text=True).strip())
        commit = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
        dirty = bool(subprocess.check_output(['git', '-C', str(root), 'status', '--porcelain', '--untracked-files=all'], text=True).strip())
    except subprocess.CalledProcessError:
        if not development: raise ValueError('Release packages require a clean, committed game repository')
        return {'sourceCommit': None, 'sourceDirty': True}
    if dirty and not development: raise ValueError('Release packages require a clean exact game commit')
    return {'sourceCommit': commit, 'sourceDirty': dirty}


def game_inputs(config, definition):
    inputs = []
    if definition.get('adapter') == 'billiards-ts-v1':
        contract = project.relative_file(config.parent, 'simulation-ts-contract.json')
        inputs.append({'path': contract.name, 'sha256': legacy.file_sha256(contract)})
    generated = {'assets/resources/billiards-core.json', 'assets/resources/billiards-core.json.meta'} if definition.get('gameId') == 'billiards' else set()
    for file in sorted((config.parent / 'assets').rglob('*')):
        if file.relative_to(config.parent).as_posix() in generated: continue
        if file.is_symlink(): raise ValueError('Game asset symlinks are forbidden')
        if definition.get('adapter') in ('billiards-v1', 'billiards-ts-v1', 'billiards-wasm-v1') and (file == config.parent / 'assets/launcher.meta' or (config.parent / 'assets/launcher') in file.parents): continue
        if file.is_file(): inputs.append({'path': file.relative_to(config.parent).as_posix(), 'sha256': legacy.file_sha256(file)})
    sound = config.parent.parent / 'assets/audio'
    if definition.get('adapter') in ('billiards-v1', 'billiards-ts-v1', 'billiards-wasm-v1'):
        for file in sorted(sound.rglob('*')):
            if file.is_symlink(): raise ValueError('Billiards audio symlinks are forbidden')
            if file.is_file(): inputs.append({'path': 'sdk-audio/' + file.relative_to(sound).as_posix(), 'sha256': legacy.file_sha256(file)})
    inputs += [{'path': config.name, 'sha256': legacy.file_sha256(config)}, {'path': 'package.json', 'sha256': legacy.file_sha256(config.parent / 'package.json')}]
    for relative in ('package-lock.json', 'toolchain.lock.json', 'hjgame', 'hjgame.tools.json'):
        if relative in ('hjgame','hjgame.tools.json') and not (config.parent / relative).exists(): continue
        file = project.relative_file(config.parent, relative)
        inputs.append({'path': relative, 'sha256': legacy.file_sha256(file)})
    for file in sorted((config.parent / 'tests').rglob('*')):
        if file.is_symlink(): raise ValueError('Game test symlinks are forbidden')
        if file.is_file(): inputs.append({'path': file.relative_to(config.parent).as_posix(), 'sha256': legacy.file_sha256(file)})
    return inputs


def producer_inputs():
    files = [p for p in (ROOT / 'scripts/hjgame').iterdir() if p.suffix in ('.py', '.js')]
    files.append(ROOT / 'scripts/sdk_versions.py')
    files.extend(ROOT / relative for relative in ('scripts/build-wasm.sh', 'core/simulation-id.json', 'core/src/match.cpp', 'core/src/web_client.cpp')
                 if (ROOT / relative).is_file())
    return [{'path': p.relative_to(ROOT).as_posix(), 'sha256': legacy.file_sha256(p)} for p in sorted(files)]


def install_release_script_policy(destination, definition):
    """Disable dynamic Bundle minification, not Release engine flags or ZIP compression."""
    extension = destination / 'extensions/hjgame-resource-scripts'
    extension.mkdir(parents=True)
    (extension / 'package.json').write_bytes(bundle.encoded(dict(
        name='hjgame-resource-scripts', version='1.0.0', package_version=2,
        contributions=dict(builder='./builder.js'))))
    (extension / 'builder.js').write_text("exports.configs = {'*': {hooks: './hooks.js'}};\n")
    shutil.copyfile(ROOT / 'scripts/hjgame/creator-script-policy.js', extension / 'hooks.js')
    (extension / 'policy.json').write_bytes(bundle.encoded(dict(gameId=definition['gameId'])))


def verify_release_script_policy(directory, folder, definition, platform):
    receipt = Path(directory) / 'hjgame-script-policy.json'
    if receipt.is_symlink() or not receipt.is_file():
        raise ValueError('Release game script minification policy was not applied')
    expected = dict(schemaVersion=1, gameId=definition['gameId'], platform=legacy.creator_platform(platform),
                    runtimeDebug=False, gameScriptMinified=False, scriptSha256=legacy.file_sha256(folder / 'index.js'))
    if project.strict_json(receipt.read_bytes()) != expected:
        raise ValueError('Release game script policy receipt differs from the actual output')
    return expected


def require_committed_inputs(config, inputs):
    root = Path(subprocess.check_output(['git','-C',str(config.parent),'rev-parse','--show-toplevel'],text=True).strip()).resolve()
    tracked = set(subprocess.check_output(['git','-C',str(root),'ls-files','-z']).decode().split('\0'))
    for item in inputs:
        source = config.parent.parent / 'assets/audio' / item['path'].removeprefix('sdk-audio/') if item['path'].startswith('sdk-audio/') else config.parent / item['path']
        try: relative = source.resolve().relative_to(root).as_posix()
        except ValueError: raise ValueError('Formal game inputs must belong to the exact committed game repository')
        if relative not in tracked: raise ValueError('Formal game input is ignored or uncommitted: ' + item['path'])


def game_protocol_types(protocol):
    """Game-only optional metadata; never alter the pinned Launcher implementation."""
    declarations = protocol.split('\nfunction object(')[0]
    declarations, count = re.subn(r'\bexport\s+type\s+LaunchContext\s*=',
                                  'type NativeLaunchContext =', declarations, count=1)
    if count != 1: raise ValueError('Pinned Launcher has no reviewed LaunchContext type')
    return declarations + '\nexport type LaunchContext = NativeLaunchContext & Readonly<{ sdkVersion?: string }>;\n'


def prepare(config, platform, variant='debug', development=False, sdk_root=None, attempt=1, operation=None, definition=None):
    config = Path(config).resolve(strict=True)
    definition = dict(definition) if definition is not None else project.for_platform(project.load(config), platform)
    manifest_path, sdk = sdk_manifest(definition, platform, variant, sdk_root, config.parent)
    provenance = source_identity(config.parent, development)
    producer = source_identity(ROOT, development)
    inputs = game_inputs(config, definition)
    if not development: require_committed_inputs(config, inputs)
    evidence = dict(definition=definition, inputs=inputs, platform=platform, variant=variant, gameSource=provenance,
                    producer=producer, producerInputs=producer_inputs(), sdkManifestSHA256=legacy.file_sha256(manifest_path))
    fingerprint = bundle.digest(bundle.encoded(evidence))
    if attempt not in (1, 2, 3): raise ValueError('Invalid isolated Creator attempt')
    if operation is not None and not re.fullmatch('[a-f0-9]{32}',operation): raise ValueError('Invalid export operation identity')
    suffix = ('-' + operation[:16]) if operation else ''
    # Keep generated projects in the game's ignored cache, not inside the
    # deeply nested tool/SDK capsule. The full identity remains in the marker.
    destination = config.parent / '.hjgame/exports' / (fingerprint[:32] + '-' + platform + '-' + variant + suffix + '-a' + str(attempt))
    marker = destination / 'hjgame-build.json'
    if destination.exists():
        if destination.is_symlink() or not marker.is_file() or project.strict_json(marker.read_bytes()) != evidence:
            raise ValueError('Export directory has unknown ownership; refusing to overwrite it')
        return destination, definition, sdk, evidence
    destination.mkdir(parents=True)
    commit = definition['runtimeSourceCommit']
    # Only the exact target Runtime contributes settings, Launcher and Native flags.
    if (ROOT / '.hjgame-toolkit.json').exists():
        from .kit import runtime_snapshot
        names = [name for name in runtime_snapshot(ROOT, commit)['blobs'] if name.startswith(('game/settings/', 'game/assets/launcher/')) or name in ('game/assets/launcher.meta', 'game/package.json')]
    else:
        names = subprocess.check_output(['git', '-C', str(ROOT), 'ls-tree', '-r', '--name-only', commit, '--',
                                         'game/settings', 'game/assets/launcher', 'game/assets/launcher.meta', 'game/package.json'], text=True).splitlines()
    for name in names:
        target = destination / name.removeprefix('game/')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(git_blob(commit, name))
    if platform == 'harmony' and sdk.get('creatorFeatures', {}).get('spine') is False:
        disable_harmony_spine(destination)
    target = destination / 'assets' / definition['gameId']
    ignored = shutil.ignore_patterns('launcher', 'launcher.meta') if definition.get('adapter') in ('billiards-v1', 'billiards-ts-v1', 'billiards-wasm-v1') else None
    shutil.copytree(config.parent / 'assets', target, ignore=ignored)
    if definition.get('adapter') == 'billiards-wasm-v1':
        from . import billiards_wasm
        billiards_wasm.stage(target / 'resources')
    if definition.get('adapter') in ('billiards-v1', 'billiards-ts-v1', 'billiards-wasm-v1', 'gomoku-v1'):
        # Existing game-only type import; target Launcher remains the published
        # one outside this Bundle. Never copy a mutable project Launcher here.
        types = target / 'launcher'
        types.mkdir()
        protocol = git_blob(commit, 'game/assets/launcher/LauncherProtocol.ts').decode('utf-8')
        (types / 'LauncherProtocol.d.ts').write_text(game_protocol_types(protocol))
    # The project's resources directory becomes part of this one independent Bundle.
    resources = target / 'resources.meta'
    if resources.exists():
        value = project.strict_json(resources.read_bytes()); value['userData'] = {}; resources.write_bytes(bundle.encoded(value))
    meta = dict(ver='1.2.0', importer='directory', imported=True, uuid=str(uuid.uuid5(uuid.NAMESPACE_URL, 'hjgame:' + definition['gameId'])),
                files=[], subMetas={}, userData=dict(isBundle=True, bundleName=definition['gameId'], priority=8, bundleConfigID='default'))
    (destination / 'assets' / (definition['gameId'] + '.meta')).write_bytes(bundle.encoded(meta))
    lock = project.strict_json(git_blob(commit, 'toolchain.lock.json'))
    settings = (harmony_creator_settings(lock, variant,
        project.strict_json(project.relative_file(ROOT, 'toolchain.lock.json').read_bytes())) if platform == 'harmony'
        else project.strict_json(git_blob(commit, f'game/build-{platform}.json')))
    settings.update(name='HJGameLauncher', debug=variant == 'debug', startScene=LAUNCHER,
                    scenes=[dict(url='db://assets/launcher/Launcher.scene', uuid=LAUNCHER)])
    if variant == 'release': install_release_script_policy(destination, definition)
    if platform == 'android':
        sdk_path = Path(os.environ.get('ANDROID_HOME', os.environ.get('ANDROID_SDK_ROOT', str(Path.home() / 'Library/Android/sdk'))))
        ndk = sdk_path / 'ndk' / lock['androidNdk']
        if not sdk_path.is_dir() or not ndk.is_dir(): raise ValueError('The pinned Android SDK/NDK is not installed')
        settings['packages']['android'].update(sdkPath=str(sdk_path), ndkPath=str(ndk), apiLevel=lock['androidCompileSdk'], packageName='dev.gameplatform.launcher')
        if os.environ.get('JAVA_HOME'):
            settings['packages']['android'].update(javaHome=os.environ['JAVA_HOME'], javaPath=str(Path(os.environ['JAVA_HOME']) / 'bin/java'))
    (destination / 'package.json').write_bytes(git_blob(commit, 'game/package.json'))
    (destination / 'hjgame-creator.json').write_bytes(bundle.encoded(settings))
    (destination / 'tsconfig.json').write_bytes(bundle.encoded(dict(extends='./temp/tsconfig.cocos.json',
        compilerOptions=dict(strict=True, skipLibCheck=True, noEmit=True, target='ES2020'), include=['assets/' + definition['gameId'] + '/**/*.ts'])))
    workspace.atomic_json(marker, evidence)
    return destination, definition, sdk, evidence


def importer_startup_failed(directory):
    return any('Can not find the importer' in path.read_text(errors='replace')
               for path in (Path(directory) / 'temp/asset-db/log').glob('*.log'))


def creator_lock(creator):
    # Different worktrees/tool capsules still use one installed editor. Do not
    # race its per-user importer initialization with another hjgame invocation.
    key=hashlib.sha256(str(Path(creator).resolve()).encode()).hexdigest()
    return Path(tempfile.gettempdir())/('hjgame-creator-locks-'+str(os.getuid()))/(key+'.lock')


def export_environment(node, platform):
    env=dict(os.environ,PATH=str(Path(node).resolve().parent)+os.pathsep+os.environ.get('PATH',''))
    if platform=='ios':
        # Creator's CMake generation must not inherit a macOS SDKROOT from
        # another tool. Resolve the installed target SDK; never install one.
        env['SDKROOT']=subprocess.check_output(['xcrun','--sdk','iphoneos','--show-sdk-path'],text=True).strip()
        if not Path(env['SDKROOT']).is_dir(): raise ValueError('Installed iPhoneOS SDK required')
    else: env.pop('SDKROOT',None)
    return env


def stage_native_audio(config, definition, folder, platform=None):
    # Modern packages preserve the exported Cocos Bundle as-is.
    if bundle.package_mode(definition) != "legacy": return
    if definition.get('adapter') == 'billiards-v1':
        shutil.copytree(Path(config).resolve().parent.parent / 'assets/audio', folder / 'sound', dirs_exist_ok=True)
    elif definition.get('adapter') == 'gomoku-v1':
        if platform == 'harmony': return  # AudioClip assets are already inside this Bundle.
        # Creator renames imported WAVs to UUIDs. The published Native players
        # read stable paths relative to the installed Bundle instead.
        sources = [project.relative_file(Path(config).resolve().parent, f'assets/sound/SFX{i:03}.wav') for i in range(1, 11)]
        (folder / 'sound').mkdir(exist_ok=True)
        for source in sources:
            shutil.copyfile(source, folder / 'sound' / source.name)


def build(config, platform, variant='debug', development=False, sdk_root=None, package_format=None):
    creator = creator_executable()
    definition = project.for_platform(project.load(config), platform)
    if package_format is not None: definition['packageFormat'] = package_format
    require_package_format(definition)
    if definition.get('packageFormat') == 'sdk-versioned' and definition.get('adapter') in ('billiards-v1', 'gomoku-v1'):
        raise ValueError(definition['adapter'] + ' requires legacy packaging: its reviewed game sources still use Native audio; use legacy or an existing verified ZIP')
    if project.is_independent(definition):
        from . import independent
        if sdk_root is not None: raise ValueError('Independent Bundle does not consume --sdk-root')
        return independent.build(config, definition, platform, variant, development)
    sdk_manifest(definition, platform, variant, sdk_root, Path(config).resolve().parent)
    node = os.environ.get('HJGAME_NODE', shutil.which('node') or '')
    if not node: raise ValueError('Project-locked Node is missing')
    toolchain = project.strict_json(project.relative_file(Path(config).resolve().parent, 'toolchain.lock.json').read_bytes())
    version = subprocess.check_output([node, '--version'], text=True).strip()
    if not version.startswith('v' + str(toolchain.get('nodeMajor')) + '.') or toolchain.get('typescript') != '5.9.3' or toolchain.get('cocosCreator') != '3.8.8':
        raise ValueError('Project Node/TypeScript/Creator differs from its locked toolchain')
    operation=uuid.uuid4().hex
    env=export_environment(node,platform)
    with workspace.lock(creator_lock(creator)):
        for attempt in (1, 2, 3):
            # Failed startups can rewrite valid .meta files as '*'. A later
            # command must not reuse that corrupted attempt or its logs.
            directory, definition, sdk, evidence = prepare(config, platform, variant, development, sdk_root, attempt, operation, definition)
            if attempt == 1:
                with (directory / 'game-tests.log').open('wb') as output:
                    tested = subprocess.run(['npm', '--prefix', str(Path(config).resolve().parent), 'test', '--ignore-scripts'], env=env, stdout=output, stderr=subprocess.STDOUT)
                if tested.returncode: raise ValueError('Game tests failed; inspect ' + str(directory / 'game-tests.log'))
            log = directory / 'creator.log'
            with log.open('wb') as output:
                result = subprocess.run([str(creator), '--project', str(directory), '--build', 'configPath=' + str(directory / 'hjgame-creator.json')],
                                        cwd=directory, env=env, stdout=output, stderr=subprocess.STDOUT)
            if not importer_startup_failed(directory): break
            if attempt == 3: raise ValueError('Creator importers unavailable after three isolated attempts; inspect ' + str(log))
        if result.returncode != 36: raise ValueError('Creator export failed; inspect ' + str(log))
    folder = verify_export(sdk, definition, directory, platform)
    script_policy = verify_release_script_policy(directory, folder, definition, platform) if variant == 'release' else None
    stage_native_audio(config, definition, folder, platform)
    compiler = Path(config).resolve().parent / 'node_modules/typescript/bin/tsc'
    package = compiler.parent.parent / 'package.json'
    if compiler.is_symlink() or not compiler.is_file() or project.strict_json(package.read_bytes()).get('version') != '5.9.3':
        raise ValueError('Install the project-locked TypeScript 5.9.3 with npm ci before building; no compiler is installed implicitly')
    with (directory / 'typecheck.log').open('wb') as output:
        checked = subprocess.run([node, str(compiler), '--project', str(directory / 'tsconfig.json')], stdout=output, stderr=subprocess.STDOUT)
    if checked.returncode: raise ValueError('Game typecheck failed; inspect ' + str(directory / 'typecheck.log'))
    if (game_inputs(Path(config).resolve(), definition) != evidence['inputs'] or producer_inputs() != evidence['producerInputs'] or
        source_identity(Path(config).resolve().parent, development) != evidence['gameSource'] or
        source_identity(ROOT, development) != evidence['producer']):
        raise ValueError('Game/tool source changed while building; rebuild the exact inputs')
    package_definition = dict(definition)
    if package_format is not None: package_definition['packageFormat'] = package_format
    if development: package_definition['version'] = '0.0.0'
    record = bundle.write_package(folder, package_definition, platform, sdk['engineBuildId'], Path(config).resolve().parent / '.hjgame/packages')
    record.update(runtimeSourceCommit=definition['runtimeSourceCommit'], localDevelopment=development,
                  publishable=False, runtimeReady='not-verified',
                  gameSourceCommit=evidence['gameSource']['sourceCommit'], gameSourceDirty=evidence['gameSource']['sourceDirty'],
                  producerCommit=evidence['producer']['sourceCommit'], sdkManifestSHA256=evidence['sdkManifestSHA256'],
                  runtimeCompatibilitySha256=bundle.digest(bundle.encoded(sdk['runtimeCompatibility'])))
    if script_policy is not None: record['javascriptMinification'] = script_policy
    output = directory / ('package-record.sdk-versioned.json' if package_definition.get('packageFormat') == 'sdk-versioned' else 'package-record.json')
    workspace.atomic_json(output, record)
    return record


def export_packages(config, records, variant):
    """Public local build outputs; never include local trust or signing state."""
    config = Path(config).resolve()
    definition = project.load(config)
    if project.is_independent(definition):
        destination = config.parent / 'dist/hjgame/independent' / variant / definition['version']
    else:
        destination = config.parent / 'dist/hjgame' / definition['runtimeSourceCommit'] / variant / definition['version']
        if records and all(row.get('packageFormat') == 'sdk-versioned' for row in records): destination = destination / 'sdk-versioned'
    if any(path.is_symlink() for path in (destination,*destination.parents)): raise ValueError('Symlinked output directory refused')
    destination.mkdir(parents=True,exist_ok=True)
    exported=[]
    for record in records:
        source=Path(record['package'])
        target=destination/source.name
        if target.exists():
            if target.is_symlink() or legacy.file_sha256(target)!=record['archiveSha256']: raise ValueError('Immutable output package collision')
        else: shutil.copyfile(source,target)
        exported.append(dict(record,package=str(target)))
    marker=destination/'records.json'
    if marker.exists():
        previous=project.strict_json(marker.read_bytes())
        old={row['platform']:row for row in previous}
        common=('gameSourceCommit','producerCommit','gameId','version','requiredCapabilities')
        for row in exported:
            if any(prior.get(key)!=row.get(key) for prior in previous for key in common) or row['platform'] in old and old[row['platform']]!=row:
                raise ValueError('Immutable source record exists; bump the resource version or use its original source/tools')
            old[row['platform']]=row
        exported=list(sorted(old.values(),key=lambda row:row['platform']))
    workspace.atomic_json(marker,exported)
    return {'packages':exported,'records':str(marker)}
