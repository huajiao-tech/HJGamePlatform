"""Deterministic resource-only ZIP writer shared by local and release builds."""
import hashlib
import json
from pathlib import Path
import re
import tempfile
import unicodedata
import zipfile
from .project import strict_json, is_independent
from sdk_versions import parse as parse_sdk_version, require as require_sdk_version

MAX_ARCHIVE = 64 * 1024 * 1024
MAX_FILE = 16 * 1024 * 1024
FORBIDDEN = {'.so', '.dex', '.jar', '.apk', '.class', '.wasm', '.dylib', '.framework', '.a', '.o'}
MAGIC = {b'\x7fELF', b'\x00asm', b'\xfe\xed\xfa\xce', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca'}


def digest(value): return hashlib.sha256(value).hexdigest()
def encoded(value): return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def validate_names(names):
    seen = set()
    for name in names:
        if not name or name.startswith('/') or '\\' in name or ':' in name or any(ord(c) < 32 or ord(c) == 127 for c in name):
            raise ValueError('Unsafe package path')
        if any(part in ('', '.', '..') or Path(part).suffix.lower() in FORBIDDEN for part in name.split('/')):
            raise ValueError('Unsafe or Native package path')
        collision = unicodedata.normalize('NFC', name).lower()
        if collision in seen: raise ValueError('Aliasing package paths')
        seen.add(collision)


def package_mode(definition):
    if definition.get('packageFormat', 'sdk-versioned') != 'sdk-versioned':
        raise ValueError('Game resources require sdk-versioned packaging (schema 4)')
    if 'minSdkVersion' not in definition or parse_sdk_version(definition['minSdkVersion']) < (0, 4, 1):
        raise ValueError('Schema 4 builds require minSdkVersion >= 0.4.1')
    return 'sdk-versioned'


def require_schema4_sdk(sdk, minimum):
    supported = sdk.get('supportedPackageSchemas', [])
    if not isinstance(supported, list) or any(type(value) is not int for value in supported) or 4 not in supported:
        raise ValueError('The exact target SDK has no schema 4 reader declaration')
    require_sdk_version(sdk.get('sdkVersion'), minimum)


def write_package(folder, definition, platform, engine, output):
    if platform not in ('android', 'ios', 'harmony'): raise ValueError('Unsupported resource package platform')
    package_format = package_mode(definition)
    folder, output = Path(folder), Path(output)
    if folder.is_symlink() or not folder.is_dir(): raise ValueError('Bundle directory must be a real directory')
    config = strict_json((folder / 'cc.config.json').read_bytes())
    identity = definition['gameId']
    scene = Path(definition['entryScene']).stem
    entry = 'db://assets/' + identity + '/' + definition['entryScene'].removeprefix('assets/')
    if config.get('name') != identity or config.get('deps') or entry not in config.get('scenes', {}) or not config.get('hasPreloadScript') or not (folder / 'index.js').is_file():
        raise ValueError('Missing entry/scripts or external Bundle dependency')
    if definition.get('adapter') == 'gomoku-v1' and platform != 'harmony':
        for number in range(1, 11):
            sound = folder / 'sound' / f'SFX{number:03}.wav'
            if sound.is_symlink() or not sound.is_file():
                raise ValueError('Missing Gomoku Native sound: ' + sound.name)
            raw = sound.read_bytes()
            if len(raw) <= 44 or raw[:4] != b'RIFF' or raw[8:12] != b'WAVE':
                raise ValueError('Invalid Gomoku Native WAV: ' + sound.name)
    entries = []
    for file in sorted(folder.rglob('*')):
        if file.is_symlink(): raise ValueError('Bundle symlinks are forbidden')
        if file.is_dir(): continue
        if not file.is_file() or file.stat().st_size > MAX_FILE: raise ValueError('Invalid or oversized Bundle file')
        raw = file.read_bytes()
        if raw[:4] in MAGIC: raise ValueError('Native/Wasm content is forbidden')
        entries.append(('bundle/' + file.relative_to(folder).as_posix(), raw))
    validate_names([name for name, _ in entries])
    manifest = dict(schemaVersion=4, gameId=identity, version=definition['version'], runtimeApiVersion=1,
                    bundleName=identity, entryScene=scene, minSdkVersion=definition['minSdkVersion'],
                    files=[dict(path=name, size=len(data), sha256=digest(data)) for name, data in entries])
    raw_manifest = encoded(manifest)
    if len(entries) + 1 > 1024 or len(raw_manifest) > 512 * 1024 or sum(len(raw) for _, raw in entries) + len(raw_manifest) > MAX_ARCHIVE:
        raise ValueError('Resource package exceeds SDK limits')
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temporary:
        candidate = Path(temporary) / 'package.zip'
        with zipfile.ZipFile(candidate, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for name, raw in [('manifest.json', raw_manifest), *entries]:
                info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED; info.external_attr = 0o100644 << 16
                archive.writestr(info, raw)
        raw = candidate.read_bytes()
        if len(raw) > MAX_ARCHIVE: raise ValueError('Compressed package exceeds SDK limits')
        sha = digest(raw)
        destination = output / f'{identity}-{definition["version"]}-common-{sha}.zip'
        if destination.exists():
            if destination.is_symlink() or destination.read_bytes() != raw: raise ValueError('Immutable package collision')
        else: candidate.rename(destination)
    record = dict(gameId=identity, version=definition['version'], platform=platform,
                  entryBundle=identity, entryScene=scene, packageFormat=package_format,
                  minSdkVersion=definition['minSdkVersion'], archiveSize=len(raw), archiveSha256=sha,
                  package=str(destination.resolve()))
    if not is_independent(definition):
        record.update(engineBuildId=engine, requiredCapabilities=[])
    return record
