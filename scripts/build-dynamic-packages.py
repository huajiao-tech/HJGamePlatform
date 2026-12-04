#!/usr/bin/env python3
"""Package a platform ZIP from a clean Cocos export and its matching SDK manifest."""
import argparse
import base64
import hashlib
import importlib.util
import io
import json
import re
import stat
import subprocess
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

import catalog_signing
from hjgame.bundle import package_mode, require_schema4_sdk

ROOT = Path(__file__).resolve().parent.parent
export_spec = importlib.util.spec_from_file_location('dynamic_export', ROOT / 'scripts/export-dynamic-cocos.py')
exporter = importlib.util.module_from_spec(export_spec)
export_spec.loader.exec_module(exporter)
runtime_spec = importlib.util.spec_from_file_location('dynamic_runtime', ROOT / 'scripts/dynamic-runtime-compatibility.py')
runtime = importlib.util.module_from_spec(runtime_spec)
runtime_spec.loader.exec_module(runtime)
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_FILE = 16 * 1024 * 1024
FORBIDDEN = {'.so', '.dex', '.jar', '.apk', '.class', '.wasm', '.dylib', '.framework', '.a', '.o'}
NATIVE_MAGIC = {b'\x7fELF', b'\xfe\xed\xfa\xce', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca', b'\x00asm'}

def digest(data): return hashlib.sha256(data).hexdigest()
def encoded(value): return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()
def clean_commit():
    if subprocess.check_output(['git', '-C', str(ROOT), 'status', '--porcelain', '--untracked-files=all']).strip():
        raise ValueError('Distribution requires a clean exact SDK source commit')
    return subprocess.check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip()

def engine_identity(commit, platform, variant):
    toolchain = json.loads(subprocess.check_output(['git', '-C', str(ROOT), 'show', f'{commit}:toolchain.lock.json']))
    return runtime.engine_identity(commit, platform, variant, toolchain)

def package(project, version, output, include_smoke=False, sdk_manifest=None):
    commit = clean_commit()
    source = json.loads((project / 'hjgame-source.json').read_text())
    if source['sourceCommit'] != commit or source['dirtyProbe']:
        raise ValueError('Export does not match the clean source commit')
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', version):
        raise ValueError('Use an explicit release SemVer')
    platform, variant = source['platform'], source['variant']
    exporter.validate_export(project, platform, include_smoke)
    target = runtime.verify_target(ROOT, sdk_manifest, commit, project, platform, variant)
    minimum = '0.4.1'
    require_schema4_sdk(target, minimum)
    engine = target['engineBuildId']
    records = []
    output.mkdir(parents=True, exist_ok=True)
    for game, scene in [('billiards', 'EmbeddingProbe')] + ([('core-smoke', 'Smoke')] if include_smoke else []):
        bundle = project / 'build' / platform / 'data/assets' / game
        config = json.loads((bundle / 'cc.config.json').read_text())
        if config.get('name') != game or config.get('deps') or not (bundle / 'index.js').is_file():
            raise ValueError('Game Bundle must be independently loadable')
        entries = []
        for path in sorted(bundle.rglob('*')):
            if path.is_symlink(): raise ValueError('Bundle symlink is forbidden')
            if path.is_dir(): continue
            relative = path.relative_to(bundle)
            data = path.read_bytes()
            if any(Path(part).suffix.lower() in FORBIDDEN for part in relative.parts) or data[:4] in NATIVE_MAGIC:
                raise ValueError(f'Native/Wasm content is forbidden: {relative}')
            if len(data) > MAX_FILE: raise ValueError('Oversized Bundle file')
            entries.append(('bundle/' + relative.as_posix(), data))
        manifest = dict(schemaVersion=4, gameId=game, version=version, minSdkVersion=minimum,
                        runtimeApiVersion=1, bundleName=game, entryScene=scene,
                        files=[dict(path=name, size=len(data), sha256=digest(data)) for name, data in entries])
        manifest_bytes = encoded(manifest)
        if len(manifest_bytes) > 512 * 1024 or len(entries) + 1 > 1024 or sum(len(data) for _, data in entries) + len(manifest_bytes) > MAX_ARCHIVE:
            raise ValueError('Package exceeds the client safety limits')
        with tempfile.TemporaryDirectory(dir=output) as directory:
            temporary = Path(directory) / 'game.zip'
            with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
                for name, data in [('manifest.json', manifest_bytes)] + entries:
                    info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
                    info.compress_type = zipfile.ZIP_DEFLATED; info.external_attr = 0o100644 << 16
                    archive.writestr(info, data)
            raw = temporary.read_bytes()
            if len(raw) > MAX_ARCHIVE: raise ValueError('Oversized ZIP')
            sha = digest(raw)
            destination = output / f'{game}-{version}-{platform}-{variant}-{sha}.zip'
            if destination.exists() and destination.read_bytes() != raw: raise ValueError('Immutable package collision')
            if not destination.exists(): temporary.rename(destination)
        records.append(dict(gameId=game, version=version, entryBundle=game, entryScene=scene,
                            requiredCapabilities=[], packageFormat='sdk-versioned', minSdkVersion=minimum,
                            sourceCommit=commit, gameSourceCommit=commit,
                            runtimeSourceCommit=target['sourceCommit'], runtimeCompatibilitySha256=runtime.sha256(runtime.encoded(target['runtimeCompatibility'])),
                            platform=platform, variant=variant,
                            engineBuildId=engine, archiveSize=len(raw), archiveSha256=sha, package=str(destination)))
    index = output / f'packages-{platform}-{variant}-{version}.json'
    index.write_bytes(encoded(records) + b'\n')
    print(json.dumps({'index': str(index), 'engineBuildId': engine, 'packages': records}, indent=2))

def catalog(records_path, revision, key_id, private_key, output, channel=None):
    fixed = catalog_signing.identity()
    if key_id != fixed['keyId'] or private_key.resolve() != catalog_signing.private_key().resolve():
        raise ValueError('Catalog signing must use the repository fixed keyId and paired private key')
    records = json.loads(records_path.read_text())
    if not records or len({item['variant'] for item in records}) != 1:
        raise ValueError('Catalog platforms must use the same build variant')
    engines = {}
    for item in records:
        if item['platform'] not in ('android', 'ios', 'harmony'):
            raise ValueError('Unsupported artifact platform')
        if engines.setdefault(item['platform'], item['engineBuildId']) != item['engineBuildId']:
            raise ValueError('A Runtime channel requires one exact engine per platform')
    if channel is not None and (not isinstance(channel, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', channel) or channel == 'legacy'):
        raise ValueError('Invalid named catalog channel')
    if revision < 1 or revision > 9007199254740991 or not re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', key_id):
        raise ValueError('Invalid revision/key ID')
    if private_key.is_symlink() or stat.S_IMODE(private_key.stat().st_mode) != 0o600:
        raise ValueError('Signing key must be a private, non-symlink 0600 file')
    games = {}
    for item in records:
        url = urlsplit(item['packageUrl'])
        if url.scheme != 'https' or not url.hostname or url.username or url.password or url.fragment:
            raise ValueError('Immutable HTTPS URL without credentials is required')
        raw = Path(item['package']).read_bytes()
        if len(raw) != item['archiveSize'] or digest(raw) != item['archiveSha256']: raise ValueError('Package changed after registration')
        package_mode(item)
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            manifest = json.loads(archive.read('manifest.json'))
            fields = {'schemaVersion', 'gameId', 'version', 'runtimeApiVersion', 'bundleName', 'entryScene', 'minSdkVersion', 'files'}
            if (not isinstance(manifest, dict) or type(manifest.get('schemaVersion')) is not int or manifest['schemaVersion'] != 4 or
                    set(manifest) - {'platform'} != fields or manifest.get('platform', item['platform']) != item['platform']):
                raise ValueError('Catalog packages require a schema 4 manifest')
            for field in ('gameId', 'version', 'entryScene', 'minSdkVersion'):
                if manifest[field] != item[field]: raise ValueError('Package record differs from manifest')
            if manifest['bundleName'] != item['entryBundle']: raise ValueError('Package record differs from manifest')
        game = games.setdefault(item['gameId'], dict(gameId=item['gameId'], version=item['version'], status='active',
            displayName='桌球' if item['gameId']=='billiards' else '独立资源游戏验证', description='Internal SDK verification only',
            entryBundle=item['entryBundle'], entryScene=item['entryScene'], requiredCapabilities=item['requiredCapabilities'], artifacts={}))
        if any(game[key] != item[key] for key in ['version', 'entryBundle', 'entryScene', 'requiredCapabilities']) or item['platform'] in game['artifacts']:
            raise ValueError('Conflicting game/platform versions')
        game['artifacts'][item['platform']] = {key: item[key] for key in ['platform','engineBuildId','packageUrl','archiveSize','archiveSha256']}
    if not games or any('android' not in game['artifacts'] for game in games.values()): raise ValueError('Wire v1 requires Android artifacts')
    body = dict(catalogRevision=revision, runtimeApiVersion=1, games=list(games.values()))
    if channel is not None: body['catalogChannel'] = channel
    payload = encoded(body)
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory); (work/'payload').write_bytes(payload)
        subprocess.run(['openssl','pkey','-in',str(private_key),'-pubout','-outform','DER','-out',str(work/'public.der')],check=True,stdout=subprocess.DEVNULL)
        public = (work/'public.der').read_bytes()
        if len(public)!=91 or public[:27].hex()!='3059301306072a8648ce3d020106082a8648ce3d03010703420004': raise ValueError('Only P-256 SPKI keys are accepted')
        subprocess.run(['openssl','dgst','-sha256','-sign',str(private_key),'-out',str(work/'signature'),str(work/'payload')],check=True)
        subprocess.run(['openssl','pkey','-pubin','-inform','DER','-in',str(work/'public.der'),'-out',str(work/'public.pem')],check=True)
        subprocess.run(['openssl','dgst','-sha256','-verify',str(work/'public.pem'),'-signature',str(work/'signature'),str(work/'payload')],check=True)
        envelope = encoded(dict(schemaVersion=1, algorithm='ECDSA_P256_SHA256', keyId=key_id,
            payloadBase64=base64.b64encode(payload).decode(), signatureBase64=base64.b64encode((work/'signature').read_bytes()).decode()))
    if len(envelope)>512*1024: raise ValueError('Catalog exceeds safety limit')
    if output.exists(): raise ValueError('Never overwrite a published Envelope; choose a new revision/output')
    output.parent.mkdir(parents=True,exist_ok=True); output.write_bytes(envelope+b'\n')
    print(json.dumps({'catalog':str(output),'revision':revision,'sha256':digest(output.read_bytes())}))

def main():
    parser=argparse.ArgumentParser(description=__doc__); sub=parser.add_subparsers(dest='command',required=True)
    build=sub.add_parser('package'); build.add_argument('--project',type=Path,required=True); build.add_argument('--version',required=True)
    build.add_argument('--output',type=Path,required=True); build.add_argument('--include-smoke',action='store_true')
    build.add_argument('--sdk-manifest',type=Path,required=True,help='Verified target Native SDK distribution manifest; never a hand-filled engine ID')
    args=parser.parse_args()
    package(args.project,args.version,args.output,args.include_smoke,args.sdk_manifest)
if __name__=='__main__': main()
