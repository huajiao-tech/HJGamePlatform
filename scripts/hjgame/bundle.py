"""Deterministic resource-only ZIP writer shared by local and release builds."""
import hashlib
import json
from pathlib import Path
import re
import tempfile
import unicodedata
import zipfile
from .project import strict_json, is_independent
from sdk_versions import parse as parse_sdk_version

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
    independent = is_independent(definition)
    mode = definition.get('packageFormat', 'sdk-versioned' if independent else 'legacy')
    if independent and mode != 'sdk-versioned':
        raise ValueError('Independent Bundle cannot use legacy packaging without a pinned 0.3.5 export baseline')
    if mode not in ('legacy', 'sdk-versioned'): raise ValueError('Unknown resource package format')
    if 'minSdkVersion' in definition: parse_sdk_version(definition['minSdkVersion'])
    if mode == 'sdk-versioned':
        if 'minSdkVersion' not in definition: raise ValueError('SDK-versioned builds require minSdkVersion')
        # Platform-neutral schema 4 requires the 0.4.1 reader on every adapter.
        minimum = (0, 4, 1)
        if parse_sdk_version(definition['minSdkVersion']) < minimum:
            raise ValueError('This resource profile requires minSdkVersion at least ' + '.'.join(map(str, minimum)))
    return mode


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
    if package_format == 'legacy' and definition.get('adapter') == 'gomoku-v1' and platform != 'harmony':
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
    # V2 uses the authenticated session for game admission on all three platforms.
    # Retain the iOS/Harmony wire field without making it another authorization list.
    capabilities = []
    manifest = dict(schemaVersion=3, gameId=identity, version=definition['version'], platform=platform, engineBuildId=engine,
                    runtimeApiVersion=1, bundleName=identity, entryScene=scene, requiredCapabilities=capabilities,
                    files=[dict(path=name, size=len(data), sha256=digest(data)) for name, data in entries])
    if platform == 'android': manifest.pop('requiredCapabilities')
    if package_format == 'sdk-versioned':
        manifest['schemaVersion'] = 4
        manifest['minSdkVersion'] = definition['minSdkVersion']
        manifest.pop('platform')
        manifest.pop('engineBuildId')
        manifest.pop('requiredCapabilities', None)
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
        package_target = 'common' if package_format == 'sdk-versioned' else platform
        destination = output / f'{identity}-{definition["version"]}-{package_target}-{sha}.zip'
        if destination.exists():
            if destination.is_symlink() or destination.read_bytes() != raw: raise ValueError('Immutable package collision')
        else: candidate.rename(destination)
    record = dict(gameId=identity, version=definition['version'], platform=platform, engineBuildId=engine,
                entryBundle=identity, entryScene=scene, requiredCapabilities=capabilities,
                archiveSize=len(raw), archiveSha256=sha, package=str(destination.resolve()))
    if package_format == 'sdk-versioned':
        record.update(packageFormat=package_format, minSdkVersion=definition['minSdkVersion'])
        if is_independent(definition):
            record.pop('engineBuildId')
            record.pop('requiredCapabilities')
    return record
