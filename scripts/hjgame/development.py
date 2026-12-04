"""Signed, isolated local snapshots. The installed Core still verifies everything."""
import base64
import copy
import json
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit
from . import bundle, project, workspace
import catalog_signing


def canonical_base64(value):
    if not isinstance(value, str): raise ValueError('Base64 must be a string')
    try: raw = base64.b64decode(value, validate=True)
    except (ValueError, UnicodeError) as error: raise ValueError('Invalid standard Base64') from error
    if base64.b64encode(raw).decode('ascii') != value: raise ValueError('Non-canonical Base64')
    return raw


def verify_catalog(raw, trust, channel, *, local_platform=None):
    if not isinstance(trust, dict): raise ValueError('Explicit public trust map required')
    if len(raw) > 512 * 1024: raise ValueError('Catalog exceeds SDK limits')
    envelope = project.strict_json(raw)
    if not isinstance(envelope, dict) or set(envelope) != {'schemaVersion', 'algorithm', 'keyId', 'payloadBase64', 'signatureBase64'} or type(envelope['schemaVersion']) is not int or envelope['schemaVersion'] != 1 or envelope['algorithm'] != 'ECDSA_P256_SHA256':
        raise ValueError('Invalid catalog Envelope')
    public = canonical_base64(trust.get(envelope['keyId']))
    if len(public) != 91 or public[:27].hex() != '3059301306072a8648ce3d020106082a8648ce3d03010703420004':
        raise ValueError('Only P-256 SPKI keys are accepted')
    payload = canonical_base64(envelope['payloadBase64'])
    signature = canonical_base64(envelope['signatureBase64'])
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        (root / 'public.der').write_bytes(public); (root / 'payload').write_bytes(payload); (root / 'signature').write_bytes(signature)
        subprocess.run(['openssl', 'pkey', '-pubin', '-inform', 'DER', '-in', str(root / 'public.der'), '-out', str(root / 'public.pem')], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        result = subprocess.run(['openssl', 'dgst', '-sha256', '-verify', str(root / 'public.pem'), '-signature', str(root / 'signature'), str(root / 'payload')], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if result.returncode: raise ValueError('Catalog signature verification failed')
    value = project.strict_json(payload)
    validate_payload(value, local_platform=local_platform)
    if value.get('catalogChannel') != channel or value['runtimeApiVersion'] != 1:
        raise ValueError('Catalog channel/revision/runtime differs from the expected snapshot')
    return value


def validate_payload(value, *, local_platform=None):
    if local_platform not in (None, 'harmony'): raise ValueError('Unsupported local catalog platform')
    def exact(item, required, optional=()):
        if not isinstance(item, dict) or not set(required) <= set(item) or not set(item) <= set(required) | set(optional):
            raise ValueError('Invalid catalog structure')
    def integer(number, maximum):
        if type(number) is not int or not 1 <= number <= maximum: raise ValueError('Invalid catalog integer')
    def identifier(text):
        if not isinstance(text, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', text) or text in ('.', '..'): raise ValueError('Invalid catalog identifier')
    exact(value, ('catalogRevision', 'runtimeApiVersion', 'games'), ('catalogChannel',))
    integer(value['catalogRevision'], 9007199254740991); integer(value['runtimeApiVersion'], 2147483647)
    if 'catalogChannel' in value:
        channel = value['catalogChannel']
        if not isinstance(channel, str) or channel == 'legacy' or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', channel): raise ValueError('Invalid signed channel')
    if not isinstance(value['games'], list): raise ValueError('Invalid games list')
    seen = set()
    for game in value['games']:
        exact(game, ('gameId', 'version', 'status', 'entryBundle', 'entryScene', 'requiredCapabilities', 'artifacts'), ('displayName', 'description'))
        for name in ('gameId', 'entryBundle', 'entryScene'): identifier(game[name])
        if game['gameId'] in seen: raise ValueError('Duplicate game in signed base catalog')
        seen.add(game['gameId'])
        if not isinstance(game['version'], str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?', game['version']): raise ValueError('Invalid catalog game version')
        if game['status'] not in ('active', 'disabled') or any(not isinstance(game[k], str) for k in ('displayName', 'description') if k in game): raise ValueError('Invalid game status/text')
        caps = game['requiredCapabilities']; ids = set()
        if not isinstance(caps, list): raise ValueError('Invalid capabilities')
        for cap in caps:
            exact(cap, ('id', 'apiVersion'))
            if not isinstance(cap['id'], str) or not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,127}', cap['id']) or cap['id'] in ids: raise ValueError('Invalid capability')
            ids.add(cap['id']); integer(cap['apiVersion'], 2147483647)
        if local_platform == 'harmony': exact(game['artifacts'], ('harmony',))
        else: exact(game['artifacts'], ('android',), ('ios', 'harmony'))
        for platform, item in game['artifacts'].items():
            exact(item, ('platform', 'engineBuildId', 'packageUrl', 'archiveSize', 'archiveSha256'))
            if item['platform'] != platform or not isinstance(item['engineBuildId'], str) or not item['engineBuildId'].strip() or len(item['engineBuildId']) > 256: raise ValueError('Invalid artifact platform/engine')
            if not isinstance(item['archiveSha256'], str) or not re.fullmatch('[a-f0-9]{64}', item['archiveSha256']): raise ValueError('Invalid artifact hash')
            integer(item['archiveSize'], bundle.MAX_ARCHIVE)
            if not isinstance(item['packageUrl'], str): raise ValueError('Invalid artifact URL')
            url = urlsplit(item['packageUrl'])
            if url.scheme != 'https' or not url.hostname or url.username is not None or url.password is not None: raise ValueError('Artifact requires credential-free HTTPS')


def base_snapshot(root, raw=None, trust=None, channel=None):
    """Configure once, then reuse the same verified independent shared snapshot."""
    file = Path(root) / '.hjgame/base-snapshot.json'
    if raw is not None:
        value = verify_catalog(raw, trust, channel)
        if file.exists():
            previous = base_snapshot(root)
            if previous.get('catalogChannel') != channel or previous['catalogRevision'] > value['catalogRevision'] or (previous['catalogRevision'] == value['catalogRevision'] and previous != value):
                raise ValueError('Base catalog channel/revision changed unsafely; use another workspace')
        workspace.atomic_json(file, dict(schemaVersion=1, envelopeBase64=base64.b64encode(raw).decode(), trust=trust, channel=channel))
        return value
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 1024 * 1024: raise ValueError('Configure one verified base catalog/trust/channel before preparing a local catalog')
    saved = project.strict_json(file.read_bytes())
    if not isinstance(saved, dict) or set(saved) != {'schemaVersion', 'envelopeBase64', 'trust', 'channel'} or saved['schemaVersion'] != 1: raise ValueError('Invalid saved base snapshot')
    return verify_catalog(canonical_base64(saved['envelopeBase64']), saved['trust'], saved['channel'])


def sign_catalog(value, *, local_platform=None):
    payload = bundle.encoded(value)
    envelope = catalog_signing.sign(payload)
    raw = bundle.encoded(envelope)
    verify_catalog(raw, catalog_signing.trust(), value['catalogChannel'], local_platform=local_platform)
    return raw


def snapshot(root, records, platform, base=None):
    root = Path(root)
    if platform not in ('android', 'ios', 'harmony') or not records: raise ValueError('Explicit target platform and local packages required')
    by_platform = {item['platform']: item for item in records}
    if platform == 'harmony' and (set(by_platform) != {'harmony'} or base is not None):
        raise ValueError('Harmony V2 local development requires one Harmony artifact and no legacy base catalog')
    if len(by_platform) != len(records) or platform not in by_platform or platform != 'harmony' and 'android' not in by_platform:
        raise ValueError('Wire contract requires a real Android artifact, including for iPhone development')
    runtime = records[0]['runtimeSourceCommit']
    identity = workspace.next_build(root, runtime)
    expected = {(item['gameId'], item['version'], item['entryBundle'], item['entryScene']) for item in records}
    if len(expected) != 1 or any(item['runtimeSourceCommit'] != runtime or item.get('localDevelopment') is not True for item in records):
        raise ValueError('Conflicting local platform packages')
    record = by_platform[platform]
    build_id = bundle.digest(bundle.encoded(dict(workspace=identity['workspaceId'], revision=identity['revision'],
                                                packages={p: r['archiveSha256'] for p, r in by_platform.items()})))
    folder = root / '.hjgame/transfers' / build_id
    if folder.exists(): raise ValueError('Never overwrite a developer snapshot')
    folder.mkdir(parents=True)
    artifacts = {}
    for current_platform, item in by_platform.items():
        file = Path(item['package'])
        if file.is_symlink() or not file.is_file() or file.stat().st_size != item['archiveSize'] or bundle.digest(file.read_bytes()) != item['archiveSha256']:
            raise ValueError('Local package changed after verification')
        url = f'https://{identity["workspaceId"]}.hjgame.invalid/{build_id}/{item["archiveSha256"]}.zip'
        artifacts[current_platform] = dict(platform=current_platform, engineBuildId=item['engineBuildId'], packageUrl=url,
                                           archiveSize=item['archiveSize'], archiveSha256=item['archiveSha256'])
    local_game = dict(gameId=record['gameId'], version=record['version'], status='active', displayName=record['gameId'],
                      entryBundle=record['entryBundle'], entryScene=record['entryScene'],
                      requiredCapabilities=record['requiredCapabilities'], artifacts=artifacts)
    games = copy.deepcopy(base['games']) if base is not None else []
    existing = [item for item in games if item.get('gameId') == record['gameId']]
    if len(existing) > 1: raise ValueError('Duplicate game in base snapshot')
    if existing and existing[0].get('status') != 'active': raise ValueError('A disabled game cannot be enabled by an implicit local override')
    games = [local_game if item.get('gameId') == record['gameId'] else item for item in games]
    if not existing: games.append(local_game)
    payload = dict(catalogRevision=identity['revision'], runtimeApiVersion=1, catalogChannel=identity['channel'], games=games)
    catalog = sign_catalog(payload, local_platform='harmony' if platform == 'harmony' else None)
    (folder / 'catalog.json').write_bytes(catalog)
    local_name = record['archiveSha256'] + '.zip'
    shutil.copyfile(record['package'], folder / local_name)
    relative = 'snapshots/' + build_id + '/'
    profile = dict(schemaVersion=1, mode='hjgame-local', workspaceId=identity['workspaceId'], catalogChannel=identity['channel'],
                   runtimeSourceCommit=runtime, engineBuildId=record['engineBuildId'], platform=platform,
                   keyId=identity['keyId'], publicKeyBase64=identity['publicKeyBase64'], revision=identity['revision'],
                   gameId=record['gameId'], buildId=build_id, catalogPath=relative + 'catalog.json',
                   catalogSha256=bundle.digest(catalog), packages={artifacts[platform]['packageUrl']: relative + local_name})
    workspace.atomic_json(folder / 'profile.json', profile)
    return folder, profile
