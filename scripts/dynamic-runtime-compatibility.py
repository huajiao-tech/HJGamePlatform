"""Bind resource releases to a verified, already-built Native/Launcher SDK.

This is a conservative build gate, not a replacement for client admission or a
signature on SDK artifacts. Only game assets/audio and non-build documentation
or tests may change without a new Runtime. Generated fixed engine/Launcher bytes
and Native feature flags must still match the published SDK exactly.
"""
import hashlib
import json
import re
import subprocess
from pathlib import Path, PurePosixPath

DYNAMIC_BUNDLES = frozenset(('billiards', 'core-smoke'))


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def resource_only(path):
    # Unknown paths are build inputs by default. In particular game/settings,
    # Launcher, all native sources, build scripts and the entire lock are pinned.
    if path.startswith('game/assets/'):
        return path != 'game/assets/launcher.meta' and not path.startswith('game/assets/launcher/')
    return path.startswith(('games/gomoku/', 'cocos-watermelon/', 'assets/audio/', 'tests/', 'docs/')) or path in (
        'README.md', 'SPEC.md', 'game/game.config.json', 'game/game.harmony.config.json')


def source_inputs(root, commit):
    if not re.fullmatch(r'[a-f0-9]{40}', commit):
        raise ValueError('An exact Runtime source commit is required')
    tree = subprocess.check_output(['git', '-C', str(root), 'ls-tree', '-rz', '--full-tree', commit])
    files = []
    for entry in tree.split(b'\0'):
        if not entry:
            continue
        header, raw_path = entry.split(b'\t', 1)
        mode, kind, blob = header.decode().split()
        path = raw_path.decode('utf-8')
        if resource_only(path):
            continue
        if kind != 'blob' or mode not in ('100644', '100755'):
            raise ValueError('Unsupported Runtime build input: ' + path)
        files.append(dict(path=path, mode=mode, blob=blob))
    if not files:
        raise ValueError('Runtime build inputs are missing')
    return dict(sha256=sha256(encoded(files)), files=files)


def creator_platform(platform):
    return 'harmonyos-next' if platform == 'harmony' else platform


def export_inputs(project, platform, dynamic_bundles=None):
    target = creator_platform(platform)
    data = project / 'build' / target / 'data'
    settings_path = data / 'src/settings.json'
    cfg_path = project / 'build' / target / 'proj/cfg.cmake'
    if not (data / 'main.js').is_file() or not settings_path.is_file() or not cfg_path.is_file():
        raise ValueError('Incomplete fixed Runtime export')
    if dynamic_bundles is None:
        # Project bundles are downloadable content; builtin/Launcher stay fixed.
        names = json.loads(settings_path.read_bytes()).get('assets', {}).get('projectBundles', [])
        dynamic_bundles = set(names) - {'main', 'internal', 'resources', 'start-scene'}
    files = []
    for path in sorted(data.rglob('*')):
        if path.is_symlink():
            raise ValueError('Runtime export symlinks are forbidden')
        if not path.is_file():
            continue
        relative = path.relative_to(data)
        if len(relative.parts) >= 2 and relative.parts[0] == 'assets' and relative.parts[1] in dynamic_bundles:
            continue
        raw = path.read_bytes()
        if path == settings_path:
            settings = json.loads(raw)
            assets = settings.get('assets', {})
            # Bundle discovery is not Native capability. All other settings,
            # including builtin assets, effects, plugins and preload, stay pinned.
            if 'projectBundles' in assets:
                assets['projectBundles'] = [name for name in assets['projectBundles'] if name not in dynamic_bundles]
            raw = encoded(settings)
        files.append(dict(path='data/' + relative.as_posix(), sha256=sha256(raw)))
    if cfg_path.is_symlink():
        raise ValueError('Runtime feature configuration symlink is forbidden')
    cfg = cfg_path.read_text()
    # Installed editor location is not a feature; no other CMake line is erased.
    cfg = re.sub(r'(?m)^set\(COCOS_X_PATH [^\n]*\)$', 'set(COCOS_X_PATH "<pinned-creator>")', cfg)
    files.append(dict(path='proj/cfg.cmake', sha256=sha256(cfg.encode())))
    return dict(sha256=sha256(encoded(files)), files=files)


def proof(root, commit, project, platform):
    return dict(schemaVersion=1, sourceInputs=source_inputs(root, commit), exportInputs=export_inputs(project, platform))


def harmony_toolchain(toolchain, sdk):
    """Resolve an SDK build against its source requirement; old exact locks stay exact."""
    required = toolchain.get('harmonyNativeSdk')
    if not isinstance(sdk, str) or required not in (sdk, sdk.rsplit('.', 1)[0]):
        raise ValueError('Harmony SDK differs from the source SDK version: ' + str(required))
    return dict(toolchain, harmonyNativeSdk=sdk)


def engine_identity(commit, platform, variant, toolchain):
    if platform not in ('android', 'ios', 'harmony') or variant not in ('debug', 'release'):
        raise ValueError('Unsupported Runtime platform/variant')
    suffix = 'ios-arm64'
    if platform == 'android':
        ndk = toolchain.get('androidNdk') if isinstance(toolchain, dict) else None
        if not isinstance(ndk, str) or not re.fullmatch(r'\d+\.\d+\.\d+', ndk):
            raise ValueError('Runtime source requires an exact Android NDK version')
        # The source commit/proof pins the full version; keep the established
        # major.minor label so existing NDK 23.1 distributions remain verifiable.
        suffix = 'android-ndk' + '.'.join(ndk.split('.')[:2])
    elif platform == 'harmony':
        sdk = toolchain.get('harmonyNativeSdk') if isinstance(toolchain, dict) else None
        api = toolchain.get('harmonyTargetApi') if isinstance(toolchain, dict) else None
        minimum = toolchain.get('harmonyMinimumApi') if isinstance(toolchain, dict) else None
        abi = toolchain.get('harmonyAbi') if isinstance(toolchain, dict) else None
        if not isinstance(sdk, str) or not re.fullmatch(r'\d+\.\d+\.\d+\.\d+', sdk) or type(api) is not int or type(minimum) is not int or not 14 <= minimum <= api or abi != 'arm64-v8a':
            raise ValueError('Runtime source requires an exact Harmony SDK, compile/minimum API and arm64-v8a ABI')
        suffix = f'harmony-sdk{sdk}-compile{api}-min{minimum}-{abi}'
    return f'cocos-3.8.8-{commit[:16]}-{suffix}-{variant}'


def verify_target(root, manifest_path, game_commit, project, platform, variant):
    if manifest_path is None:
        raise ValueError('Supply the published SDK manifest; a hand-filled engine ID is not accepted')
    manifest_path = manifest_path.resolve(strict=True)
    manifest = json.loads(manifest_path.read_bytes())
    runtime_commit = manifest.get('sourceCommit', '')
    if not re.fullmatch(r'[a-f0-9]{40}', runtime_commit) or manifest.get('trackedSourceDirty') is not False:
        raise ValueError('Target SDK requires a clean exact Runtime source commit')
    if manifest.get('platform') != platform or manifest.get('variant') != variant:
        raise ValueError('Target SDK platform/variant differs from game export')
    toolchain = json.loads(subprocess.check_output(['git', '-C', str(root), 'show', f'{runtime_commit}:toolchain.lock.json']))
    if platform == 'harmony':
        toolchain = harmony_toolchain(toolchain, manifest.get('compileSDK'))
    if manifest.get('engineBuildId') != engine_identity(runtime_commit, platform, variant, toolchain):
        raise ValueError('Target SDK engine identity differs from its Runtime source')
    if platform == 'harmony' and (manifest.get('minimumAPI') != toolchain['harmonyMinimumApi'] or
            manifest.get('compileAPI') != toolchain['harmonyTargetApi'] or manifest.get('compileSDK') != toolchain['harmonyNativeSdk']):
        raise ValueError('Target Harmony SDK compiler or minimum API differs from its Runtime source')
    target = manifest.get('runtimeCompatibility', {})
    if target.get('schemaVersion') != 1 or target.get('sourceInputs') != source_inputs(root, runtime_commit):
        raise ValueError('Target SDK has no verified Runtime build-input proof; rebuild it first')
    if target['sourceInputs'] != source_inputs(root, game_commit):
        raise ValueError('Runtime/Launcher/Capability/toolchain build inputs changed; release a new SDK')
    if target.get('exportInputs') != export_inputs(project, platform):
        raise ValueError('Fixed engine/Launcher/Native features changed in the game export; release a new SDK')
    files = manifest.get('files')
    if not isinstance(files, dict) or not files:
        raise ValueError('Target SDK artifact inventory is missing')
    required = ({'game-platform-v2.har'} if platform == 'harmony' else
        {f'{name}-{variant}.aar' for name in ('cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client')} if platform == 'android' else {
        f'{name}.xcframework/Info.plist' for name in ('HJGameCore', 'HJBilliardsCapability', 'HJGomokuCapability', 'GamePlatformV2')})
    if not required.issubset(files):
        raise ValueError('Target SDK distribution is incomplete')
    for relative, metadata in files.items():
        name = PurePosixPath(relative)
        if name.is_absolute() or not name.parts or any(part in ('', '.', '..') for part in relative.split('/')) or '\\' in relative:
            raise ValueError('Unsafe target SDK artifact path')
        path = manifest_path.parent / relative
        if any(part.is_symlink() for part in (path, *path.parents)) or not path.is_file():
            raise ValueError('Target SDK artifact is missing or symlinked: ' + relative)
        if path.stat().st_size != metadata.get('bytes') or file_sha256(path) != metadata.get('sha256'):
            raise ValueError('Target SDK artifact hash mismatch: ' + relative)
    return manifest
