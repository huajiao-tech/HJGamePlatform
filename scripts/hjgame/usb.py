"""V2 per-game USB resources. Authorization remains the live V2 session's job."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import uuid
import zipfile
import zlib
from . import bundle, devices, project, workspace
import catalog_signing
from sdk_versions import parse as parse_sdk_version

MAX_PACKAGE = 64 * 1024 * 1024
PAYLOAD_FIELDS = {'schemaVersion', 'mode', 'workspaceId', 'revision', 'gameId', 'version', 'platform', 'archiveSize', 'archiveSha256'}


def inspect_package(filename, platform):
    try: return _inspect_package(filename, platform)
    except (zipfile.BadZipFile, RuntimeError, OverflowError, KeyError, TypeError, zlib.error) as error:
        raise ValueError("Invalid USB ZIP or manifest") from error


def _inspect_package(filename, platform):
    path = Path(filename)
    if platform not in ('android', 'ios', 'harmony') or path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= MAX_PACKAGE:
        raise ValueError('USB requires a regular bounded ZIP and an explicit platform')
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        if not 1 < len(entries) <= 1024 or sum(e.file_size for e in entries) > MAX_PACKAGE:
            raise ValueError('USB ZIP exceeds SDK limits')
        names = [e.filename for e in entries]
        bundle.validate_names(names)
        for e in entries:
            if e.is_dir() or e.flag_bits & 1 or e.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) or (e.external_attr >> 16) & 0o170000 not in (0, 0o100000) or e.file_size > 16 * 1024 * 1024:
                raise ValueError('USB ZIP contains unsupported entries')
        if 'manifest.json' not in names or archive.getinfo('manifest.json').file_size > 512 * 1024:
            raise ValueError('USB ZIP manifest is missing or too large')
        manifest = project.strict_json(archive.read('manifest.json'))
        common = {'schemaVersion', 'gameId', 'version', 'runtimeApiVersion', 'bundleName', 'entryScene', 'files'}
        schema = manifest.get('schemaVersion') if isinstance(manifest, dict) else None
        required = common | ({'platform', 'engineBuildId'} if schema == 3 else set())
        optional = {'minSdkVersion', 'requiredCapabilities'} if schema == 3 else {'platform', 'minSdkVersion'}
        if type(schema) is not int or schema not in (3, 4) or set(manifest) - optional != required:
            raise ValueError('USB ZIP has an unsupported manifest shape')
        identity = project.game_id(manifest['gameId'])
        if manifest['bundleName'] != identity or not isinstance(manifest['version'], str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', manifest['version']):
            raise ValueError('USB ZIP identity/version is invalid')
        if 'platform' in manifest and manifest['platform'] != platform:
            raise ValueError('USB ZIP platform differs from the selected device')
        if 'minSdkVersion' in manifest: parse_sdk_version(manifest['minSdkVersion'])
        if type(manifest['runtimeApiVersion']) is not int or manifest['runtimeApiVersion'] < 1 or not isinstance(manifest['entryScene'], str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', manifest['entryScene']):
            raise ValueError('USB ZIP runtime/scene metadata is invalid')
        if schema == 3 and (not isinstance(manifest['engineBuildId'], str) or not 0 < len(manifest['engineBuildId']) <= 256):
            raise ValueError('USB legacy ZIP engine metadata is invalid')
        rows = manifest['files']
        if not isinstance(rows, list): raise ValueError('USB ZIP has no file inventory')
        inventory = {}
        for row in rows:
            if not isinstance(row, dict) or set(row) != {'path', 'size', 'sha256'} or not isinstance(row['path'], str) or not row['path'].startswith('bundle/') or row['path'] in inventory or type(row['size']) is not int or not 0 <= row['size'] <= 16 * 1024 * 1024 or not isinstance(row['sha256'], str) or not re.fullmatch('[a-f0-9]{64}', row['sha256']):
                raise ValueError('USB ZIP inventory is invalid')
            inventory[row['path']] = row
        if set(names) != {'manifest.json', *inventory} or not {'bundle/index.js', 'bundle/cc.config.json'} <= set(inventory):
            raise ValueError('USB ZIP entries differ from its inventory')
        for name, row in inventory.items():
            if archive.getinfo(name).file_size != row['size']: raise ValueError('USB ZIP file size differs from its inventory')
            raw = archive.read(name)
            if hashlib.sha256(raw).hexdigest() != row['sha256'] or raw[:4] in bundle.MAGIC:
                raise ValueError('USB ZIP file integrity failure')
    return dict(gameId=identity, version=manifest['version'], platform=platform, archiveSize=path.stat().st_size,
                archiveSha256=bundle.digest(path.read_bytes()), package=str(path.resolve()))


def verify_receipt(raw, platform=None, game_id=None):
    if not raw or len(raw) > 65536: raise ValueError('Invalid USB receipt size')
    envelope = project.strict_json(raw)
    if not isinstance(envelope, dict) or set(envelope) != {'schemaVersion', 'algorithm', 'keyId', 'payloadBase64', 'signatureBase64'}:
        raise ValueError('Invalid USB signed envelope')
    identity = catalog_signing.identity()
    if type(envelope['schemaVersion']) is not int or envelope['schemaVersion'] != 1 or envelope['algorithm'] != identity['algorithm'] or envelope['keyId'] != identity['keyId']:
        raise ValueError('USB signing identity differs from the trusted key')
    try:
        payload = base64.b64decode(envelope['payloadBase64'], validate=True)
        signature = base64.b64decode(envelope['signatureBase64'], validate=True)
    except (ValueError, TypeError) as error: raise ValueError('Invalid USB signature encoding') from error
    if base64.b64encode(payload).decode() != envelope['payloadBase64'] or base64.b64encode(signature).decode() != envelope['signatureBase64']:
        raise ValueError('Noncanonical USB signature encoding')
    with tempfile.TemporaryDirectory(prefix='hjgame-usb-verify-') as temporary:
        root = Path(temporary)
        key = root/'public.der'; key.write_bytes(base64.b64decode(identity['publicKey']))
        sig = root/'signature.der'; sig.write_bytes(signature)
        check = subprocess.run(['openssl','dgst','-sha256','-verify',str(key),'-keyform','DER','-signature',str(sig)],input=payload,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        if check.returncode: raise ValueError('USB receipt signature is invalid')
    value = project.strict_json(payload)
    if not isinstance(value, dict) or set(value) != PAYLOAD_FIELDS or type(value['schemaVersion']) is not int or value['schemaVersion'] != 2 or value['mode'] != 'hjgame-usb':
        raise ValueError('Unsupported USB receipt format')
    project.game_id(value['gameId'])
    if not isinstance(value['workspaceId'], str) or not re.fullmatch('[a-f0-9]{32}', value['workspaceId']) or type(value['revision']) is not int or not 1 <= value['revision'] <= 9007199254740991:
        raise ValueError('Invalid USB workspace/revision')
    if not isinstance(value['version'], str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', value['version']) or type(value['archiveSize']) is not int or not 0 < value['archiveSize'] <= MAX_PACKAGE or not isinstance(value['archiveSha256'], str) or not re.fullmatch('[a-f0-9]{64}', value['archiveSha256']):
        raise ValueError('Invalid USB resource identity')
    if value['platform'] not in ('android', 'ios', 'harmony') or platform is not None and value['platform'] != platform or game_id is not None and value['gameId'] != game_id:
        raise ValueError('USB receipt differs from the selected game/platform')
    return value


def next_revision(root, game_id):
    directory = Path(root)/'.hjgame/usb-v2'/project.game_id(game_id)
    if any(p.is_symlink() for p in (directory, *directory.parents)): raise ValueError('Unsafe USB state directory')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    state = directory/'owner.json'
    with workspace.lock(directory/'owner.lock'):
        if state.exists():
            if state.is_symlink() or state.stat().st_size > 16384: raise ValueError('Invalid USB owner state')
            value=project.strict_json(state.read_bytes())
            if not isinstance(value,dict) or set(value) != {'workspaceId','revision'} or not isinstance(value['workspaceId'],str) or not re.fullmatch('[a-f0-9]{32}',value['workspaceId']) or type(value['revision']) is not int or not 1 <= value['revision'] < 9007199254740991:
                raise ValueError('Invalid USB owner state; do not reset trusted revisions')
            value['revision']+=1
        else: value=dict(workspaceId=uuid.uuid4().hex,revision=1)
        workspace.atomic_json(state,value)
    return value


def push(packages, platform, device, application, root=project.ROOT):
    devices.safe_identifier(device); devices.safe_identifier(application)
    records=[inspect_package(path,platform) for path in packages]
    identities=[r['gameId'] for r in records]
    if not records or len(set(identities)) != len(identities):
        raise ValueError('Pass one ZIP per distinct gameId; duplicate games are rejected before device writes')
    # Verify/sign every input and check existing ownership before the first write.
    prepared=[]
    for record in records:
        owner=next_revision(root,record['gameId'])
        value=dict(schemaVersion=2,mode='hjgame-usb',**owner,**{k:v for k,v in record.items() if k!='package'})
        raw=bundle.encoded(catalog_signing.sign(bundle.encoded(value)))
        verify_receipt(raw,platform,record['gameId'])
        for marker in ('current.json','pending.json'):
            existing=devices.usb_read(platform,device,application,f'games/{record["gameId"]}/{marker}',optional=True)
            if existing:
                previous=verify_receipt(existing,platform,record['gameId'])
                if previous['workspaceId'] != owner['workspaceId'] or previous['revision'] >= owner['revision']:
                    raise ValueError('USB game belongs to another workspace or has a newer revision: '+record['gameId'])
        prepared.append((record,raw))
    results=[]
    for record,raw in prepared:
        try:
            devices.usb_stage(platform,device,application,record,raw)
            results.append(dict(gameId=record['gameId'],status='pending',version=record['version'],sha256=record['archiveSha256'],path=f'{devices.usb_root_path(platform)}/games/{record["gameId"]}/game.zip'))
        except (ValueError,OSError,subprocess.SubprocessError):
            results.append(dict(gameId=record['gameId'],status='transfer-failed',currentPackage='unchanged'))
            return dict(games=results,complete=False,database='not-accessed')
    try:
        devices.usb_write_mode(platform,device,application,'usb')
    except (ValueError,OSError,subprocess.SubprocessError):
        return dict(games=results,complete=False,modeStatus='write-failed',database='not-accessed')
    return dict(games=results,complete=True,mode='usb',database='not-accessed',nextStep='Enter each authorized game; SDK verifies and accepts its pending ZIP before launch. Other games remain selected independently.')


def mode(platform,device,application,value=None):
    if value is not None:
        if value not in ('usb','network'): raise ValueError('Invalid USB mode')
        devices.usb_write_mode(platform,device,application,value)
    raw=devices.usb_read(platform,device,application,'mode.json',optional=True)
    if raw is None: selected='network'
    else:
        data=project.strict_json(raw)
        if not isinstance(data,dict) or set(data)!={'mode'} or data['mode'] not in ('usb','network'):
            raise ValueError('Invalid local mode configuration')
        selected=data['mode']
    return dict(mode=selected,configured=raw is not None,appliesTo='next-session',database='not-accessed')


def listing(platform,device,application):
    results=[]
    for game_id in devices.usb_games(platform,device,application):
        item=dict(gameId=game_id,path=f'{devices.usb_root_path(platform)}/games/{game_id}/game.zip')
        for marker,status in [('current.json','accepted'),('pending.json','pending')]:
            raw=devices.usb_read(platform,device,application,f'games/{game_id}/{marker}',optional=True)
            if raw:
                try:
                    receipt=verify_receipt(raw,platform,game_id)
                    item.update(status=status,version=receipt['version'],sha256=receipt['archiveSha256'],revision=receipt['revision'])
                except ValueError: item.update(status='invalid-local-receipt')
        results.append(item)
    return dict(games=results,database='not-accessed')
