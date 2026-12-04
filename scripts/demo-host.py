#!/usr/bin/env python3
"""Build Demo-only presets and signed, isolated bundled examples. No uploads or DB writes."""
import argparse
import copy
import importlib.util
import json
from pathlib import Path
import shutil
import stat
import subprocess
import zipfile
from urllib.parse import urlsplit, parse_qs
from hjgame import bundle, development, project, runtime
from sdk_versions import require as require_sdk_version

ROOT = Path(__file__).resolve().parents[1]
CAPABILITIES = {'cocos.lifecycle': 1, 'cocos.audio': 1, 'game.billiards.core': 1, 'game.gomoku.session': 1}


def validate(record, manifest):
    file = Path(record['package'])
    if not file.is_absolute(): file = ROOT / file
    if file.is_symlink() or not file.is_file() or file.stat().st_size != record['archiveSize'] or not 0 < file.stat().st_size <= bundle.MAX_ARCHIVE:
        raise ValueError('Missing or oversized explicit package')
    if bundle.digest(file.read_bytes()) != record['archiveSha256']: raise ValueError('Archive hash mismatch')
    with zipfile.ZipFile(file) as archive:
        infos = archive.infolist()
        bundle.validate_names([i.filename for i in infos])
        if len(infos) > 1024 or sum(i.file_size for i in infos) > bundle.MAX_ARCHIVE: raise ValueError('Archive expansion limit')
        for i in infos:
            if i.file_size > bundle.MAX_FILE or stat.S_ISLNK(i.external_attr >> 16) or i.flag_bits & 1: raise ValueError('Unsafe archive entry')
        if archive.getinfo('manifest.json').file_size > 512 * 1024: raise ValueError('Oversized manifest')
        body = project.strict_json(archive.read('manifest.json'))
        schema, api = body.get('schemaVersion'), body.get('runtimeApiVersion')
        if type(schema) is not int or schema not in (3, 4) or type(api) is not int or api != 1:
            raise ValueError('Unsupported manifest')
        for name, key in [('gameId', 'gameId'), ('version', 'version'), ('entryScene', 'entryScene'), ('bundleName', 'entryBundle')]:
            if body[name] != record[key]: raise ValueError('Manifest differs from record')

        runtime_fields = dict(engineBuildId=manifest['engineBuildId'], runtimeSourceCommit=manifest['sourceCommit'])
        if schema == 4:
            common = {'schemaVersion', 'gameId', 'version', 'runtimeApiVersion', 'bundleName', 'entryScene', 'files', 'minSdkVersion'}
            if set(body) - {'platform'} != common or body.get('platform', record['platform']) != record['platform']:
                raise ValueError('Invalid schema 4 manifest or platform')
            minimum = body['minSdkVersion']
            if record.get('packageFormat') != 'sdk-versioned' or record.get('minSdkVersion') != minimum or record.get('requiredCapabilities', []):
                raise ValueError('Schema 4 manifest differs from record')
            runtime.require_package_format({'packageFormat': 'sdk-versioned', 'minSdkVersion': minimum}, manifest)
            require_sdk_version(manifest['sdkVersion'], minimum)
            if any(record.get(field, value) != value for field, value in runtime_fields.items()):
                raise ValueError('Package does not target the published Runtime')
            # Only the local catalog targets this SDK. The resource ZIP stays platform-neutral.
            runtime_fields['requiredCapabilities'] = []
        else:
            if any(record.get(field) != value for field, value in runtime_fields.items()):
                raise ValueError('Package does not target the published Runtime')
            if body['engineBuildId'] != record['engineBuildId'] or body['platform'] != record['platform']:
                raise ValueError('Manifest differs from record')
            capabilities = record['requiredCapabilities']
            if any(CAPABILITIES.get(c['id']) != c['apiVersion'] for c in capabilities):
                raise ValueError('Unsupported capability')
            if record['platform'] == 'android':
                if capabilities or 'requiredCapabilities' in body:
                    raise ValueError('Android manifests do not declare Native capabilities')
            elif body['requiredCapabilities'] != capabilities:
                raise ValueError('Manifest differs from record')
        expected = {'manifest.json'} | {i['path'] for i in body['files']}
        if expected != set(archive.namelist()) or len(expected) != len(infos) or len(expected) != len(body['files']) + 1: raise ValueError('Undeclared or duplicate archive entries')
        if schema == 4 and not {'bundle/index.js', 'bundle/cc.config.json'} <= expected:
            raise ValueError('Schema 4 manifest is missing the Cocos Bundle entry points')
        for item in body['files']:
            raw = archive.read(item['path'])
            if not item['path'].startswith('bundle/') or len(raw) != item['size'] or bundle.digest(raw) != item['sha256'] or raw[:4] in bundle.MAGIC:
                raise ValueError('Invalid manifest file')
    return dict(record, **runtime_fields, package=str(file.resolve()), localDevelopment=True)


def choose(rows, mode, selected):
    if mode not in ('minimal', 'selected', 'all'): raise ValueError('Unknown example selection')
    by_game = {}
    for row in rows:
        project.game_id(row['gameId'])
        key = (row['gameId'], row['platform'])
        if key in by_game: raise ValueError('Duplicate game/platform input; provide one explicit version')
        by_game[key] = row
    games = sorted({key[0] for key in by_game})
    chosen = ['core-smoke'] if mode == 'minimal' else sorted(set(selected)) if mode == 'selected' else games
    if not chosen or any(game not in games for game in chosen): raise ValueError('Selected examples missing from explicit input')
    if any((game, p) not in by_game for game in chosen for p in ('android', 'ios')): raise ValueError('Both platform records required')
    return by_game, chosen


def prepare(sdk, platform, output, mode='minimal', selected=(), inputs=(), variant='debug'):
    sdk, output = Path(sdk).resolve(), Path(output).resolve()
    subprocess.run(['python3', str(ROOT / 'scripts/demo-delivery-sdk.py'), 'verify', '--platform', platform, '--directory', str(sdk)], check=True)
    manifest = project.strict_json((sdk / variant / 'manifest.json').read_bytes())
    preset_file = ROOT / 'config/demo-host.json'
    presets = project.strict_json(preset_file.read_bytes()) if preset_file.is_file() else {}
    preset = presets.get(manifest['sourceCommit'])
    if preset is None: preset = {}
    output.mkdir(parents=True, exist_ok=True)
    network = preset.get('networks', {}).get(variant, preset.get('network') if variant == 'debug' else None)
    if network is not None:
        url = urlsplit(network['url'])
        if url.scheme != 'https' or not url.hostname or url.username or url.password or url.fragment or parse_qs(url.query) != {'channel': [network['channel']]}:
            raise ValueError('Network preset must use credential-free HTTPS and its exact signed channel')
        if set(network) != {'url', 'channel'}: raise ValueError('Demo network accepts URL/channel only; catalog trust is embedded in the SDK')
    # Release is network-only; neither local importer nor local example trust is generated.
    if variant == 'release':
        (output / 'index.json').write_bytes(bundle.encoded(dict(schemaVersion=1, engineBuildId=manifest['engineBuildId'], network=network, games=[])))
        return
    rows = []
    sources = inputs or preset.get('records', [])
    if not sources: raise ValueError('Supply explicit matching example records; no network preset or old resources are substituted')
    for source in sources:
        path = Path(source)
        if not path.is_absolute(): path = ROOT / path
        value=project.strict_json(path.read_bytes())
        if isinstance(value,dict) and set(value)<= {'packages','records'} and 'packages' in value: value=value['packages']
        if not isinstance(value,list): raise ValueError('Explicit package-record array or hjgame build output required')
        rows.extend(value)
    by_game, chosen = choose(rows, mode, selected)
    verified=[]
    for game in chosen:
        for p in ('android', 'ios'):
            sibling = sdk if p == platform else sdk.parent / p
            other = project.strict_json((sibling / variant / 'manifest.json').read_bytes())
            verified.append(validate(by_game[game,p],other))
    identity=bundle.digest(bundle.encoded(verified))
    spec=importlib.util.spec_from_file_location('demo_bundles',ROOT/'scripts/demo-bundles.py')
    writer=importlib.util.module_from_spec(spec);spec.loader.exec_module(writer)
    index=writer.write(output,ROOT/'work/demo-host'/identity/platform,verified,platform)
    (output / 'index.json').write_bytes(bundle.encoded(dict(schemaVersion=1, engineBuildId=manifest['engineBuildId'],
        network=network, games=index, selection=mode)))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--sdk-directory', required=True, type=Path); p.add_argument('--platform', choices=['android', 'ios'], required=True)
    p.add_argument('--output', type=Path, required=True); p.add_argument('--variant', choices=['debug', 'release'], default='debug')
    p.add_argument('--examples', choices=['minimal', 'selected', 'all'], default='minimal'); p.add_argument('--game', action='append', default=[])
    p.add_argument('--records', action='append', default=[])
    a = p.parse_args()
    if a.output.exists() and any(a.output.iterdir()): raise ValueError('Output must be a fresh, empty generated directory')
    prepare(a.sdk_directory, a.platform, a.output, a.examples, a.game, a.records, a.variant)
    print(json.dumps({'output': str(a.output), 'platform': a.platform, 'examples': a.examples}))


if __name__ == '__main__': main()
