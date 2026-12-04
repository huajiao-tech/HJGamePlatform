"""Checksummed, self-contained tool/SDK capsules; no private worktree dependency."""
import base64
import io
import json
import os
import re
from pathlib import Path
import subprocess
import tarfile
from . import bundle, project

MARKER = '.hjgame-toolkit.json'


def metadata(root):
    root = Path(root).resolve()
    path = Path(root) / MARKER
    if not path.exists(): return None
    if path.is_symlink() or path.stat().st_size > 8 * 1024 * 1024: raise ValueError('Invalid toolkit manifest')
    value = project.strict_json(path.read_bytes())
    if value.get('schemaVersion') != 1 or not isinstance(value.get('files'), dict):
        raise ValueError('Unsupported toolkit distribution')
    for name, expected in value['files'].items():
        path = project.relative_file(Path(root), name)
        if path.stat().st_size != expected['bytes'] or bundle.digest(path.read_bytes()) != expected['sha256']:
            raise ValueError('Toolkit integrity failure: ' + name)
    return value


def runtime_snapshot(root, commit):
    path = project.relative_file(Path(root).resolve(), 'runtime-sources/' + commit + '.json')
    value = project.strict_json(path.read_bytes())
    if value['sourceCommit'] != commit: raise ValueError('Runtime source snapshot identity mismatch')
    return value


def build(output, runtime_commit=None, sdk_root=None, platforms=('android', 'ios'), profile='independent'):
    from . import runtime
    if not platforms or len(set(platforms)) != len(platforms) or any(p not in ('android', 'ios', 'harmony') for p in platforms):
        raise ValueError('Explicit supported toolkit platforms required')
    if profile not in ('legacy','independent'): raise ValueError('Unknown toolkit profile')
    if profile == 'legacy' and (not isinstance(runtime_commit,str) or not re.fullmatch('[a-f0-9]{40}',runtime_commit)):
        raise ValueError('Legacy toolkits require an exact published Runtime source commit')
    if profile == 'independent' and (runtime_commit is not None or sdk_root is not None):
        raise ValueError('Independent toolkits do not take --runtime or --sdk-root')
    source = runtime.source_identity(project.ROOT, False)['sourceCommit']
    if Path(output).exists(): raise ValueError('Never overwrite a toolkit distribution')
    sdk_root = Path(sdk_root) if sdk_root is not None else project.ROOT / 'dist/dynamic-sdk'
    entries = {}
    names = subprocess.check_output(['git', '-C', str(project.ROOT), 'ls-tree', '-r', '--name-only', source, '--',
        'hjgame', 'scripts/hjgame', 'toolchain.lock.json', 'contracts/game-platform-v2/error-catalog.json', 'scripts/catalog_signing.py', 'scripts/sdk_versions.py', 'content/internal/catalogidentity/catalog-signing.json', 'scripts/dynamic-runtime-compatibility.py', 'templates/game-v1', 'schemas', 'docs/game-development.md',
        'ios/sdk/DynamicHost', 'android/dynamic-demo/src/main/kotlin/example/hjgame/host',
        'core/include', 'core/src', 'core/simulation-id.json', 'core/simulation-policy.json', 'server/worker/service.cpp',
        'game/assets/scripts/SimulationIdentity.ts', 'server/internal/simulation/identity.go',
        'scripts/build-wasm.sh', 'scripts/generate-simulation-id.py'], text=True).splitlines()
    for name in names: entries[name] = runtime.git_blob(source, name)
    if profile == 'legacy':
        snapshots = subprocess.check_output(['git', '-C', str(project.ROOT), 'ls-tree', '-r', '--name-only', runtime_commit, '--',
            'game/settings', 'game/assets/launcher', 'game/assets/launcher.meta', 'game/package.json',
            'game/build-android.json', 'game/build-ios.json', 'harmony/har/bootstrap.js', 'toolchain.lock.json', 'core/simulation-id.json',
            'core/simulation-policy.json', 'core/src', 'core/include', 'server/worker/service.cpp',
            'android/runtime/src/main/cpp/EmbeddedGame.cpp'], text=True).splitlines()
        snapshot = dict(sourceCommit=runtime_commit, sourceInputs=runtime.legacy.source_inputs(project.ROOT, runtime_commit),
            blobs={name: base64.b64encode(runtime.git_blob(runtime_commit, name)).decode() for name in snapshots})
        entries['runtime-sources/' + runtime_commit + '.json'] = bundle.encoded(snapshot)
        for platform in platforms:
            for variant in ('debug', 'release'):
                manifest, sdk = runtime.sdk_manifest({'runtimeSourceCommit': runtime_commit}, platform, variant, sdk_root)
                prefix = f'dist/dynamic-sdk/{runtime_commit}/{platform}/{variant}/'
                entries[prefix + 'manifest.json'] = manifest.read_bytes()
                for name in sdk['files']:
                    entries[prefix + name] = project.relative_file(manifest.parent, name).read_bytes()
    # Only the explicitly enumerated source and SDK files. No .git history,
    # work/, app data, test credentials or private keys are swept into a kit.
    inventory = {name: {'bytes': len(raw), 'sha256': bundle.digest(raw)} for name, raw in entries.items()}
    identity = dict(schemaVersion=1, producerCommit=source, files=inventory)
    if profile == 'legacy': identity['runtimeSourceCommit'] = runtime_commit
    else: identity['profile'] = 'independent'
    entries[MARKER] = bundle.encoded(identity)
    output = Path(output); output.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(output, 'w:gz') as archive:
        for name, raw in sorted(entries.items()):
            info = tarfile.TarInfo(name); info.size = len(raw); info.mtime = 0
            info.mode = 0o755 if name == 'hjgame' else 0o644
            archive.addfile(info, io.BytesIO(raw))
    record = {'archive': str(output.resolve()), 'sha256': bundle.digest(output.read_bytes()),
              'bytes': output.stat().st_size, 'toolsCommit': source}
    if profile == 'legacy': record['runtimeSourceCommit'] = runtime_commit
    else: record['profile'] = 'independent'
    return record


def blob(root, commit, name):
    value = runtime_snapshot(root, commit)
    if name not in value['blobs']: raise ValueError('Missing pinned Runtime source input: ' + name)
    raw = base64.b64decode(value['blobs'][name], validate=True)
    import hashlib
    expected = next((entry['blob'] for entry in value['sourceInputs']['files'] if entry['path'] == name), None)
    # Game/package.json is metadata outside a compiler proof only in future wire
    # revisions. Current snapshots require it in the published source proof.
    actual = hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()
    if expected != actual: raise ValueError('Runtime snapshot blob differs from SDK source proof: ' + name)
    return raw
