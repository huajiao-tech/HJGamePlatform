#!/usr/bin/env python3
"""Validate the shared build-time environment table and stage Android resources.

This file is a platform build input, never a host API parameter. No default
addresses, certificate exceptions or production credentials are synthesized.
"""
import argparse
import hashlib
import ipaddress
import json
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
FIELDS = {'schema','releaseId','sdkVersion','runtimeVersion','resourceVersion','hostContract','testArtifact','environments','games'}


def validate(value, dynamic=False, client=False):
    fields = {'schema','hostContract','testArtifact','environments'} if client else FIELDS
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError('Unexpected platform environment fields')
    if value['schema'] != (3 if client else 2) or value['hostContract'] != 2 or type(value['testArtifact']) is not bool:
        raise ValueError('Unsupported platform contract')
    if not client:
        if not isinstance(value['releaseId'], str) or not value['releaseId'] or len(value['releaseId']) > 128:
            raise ValueError('Invalid release identity')
        if any(value[k] != '2.0.0' for k in ('sdkVersion','runtimeVersion','resourceVersion')):
            raise ValueError('Unsupported platform version combination')
    if not isinstance(value['environments'], dict) or not value['environments'] or set(value['environments']) - {'test','prod'}:
        raise ValueError('Invalid environments')
    for name, entry in value['environments'].items():
        if not isinstance(entry, dict) or set(entry) != {'httpsOrigin','wssEndpoint'}:
            raise ValueError('Invalid endpoint entry')
        h, w = urlsplit(entry['httpsOrigin']), urlsplit(entry['wssEndpoint'])
        if h.scheme != 'https' or w.scheme != 'wss' or not h.hostname or (h.hostname,h.port or 443) != (w.hostname,w.port or 443):
            raise ValueError('HTTPS and WSS must share their origin')
        if h.path not in ('','/') or w.path != '/v2/ws' or any(x.username or x.password or x.query or x.fragment for x in (h,w)):
            raise ValueError('Endpoint paths or credentials are invalid')
        if any(c.isspace() for c in entry['httpsOrigin']+entry['wssEndpoint']):
            raise ValueError('Endpoint whitespace')
        try: local = not ipaddress.ip_address(h.hostname).is_global
        except ValueError: local = h.hostname == 'localhost' or h.hostname.endswith('.localhost')
        if (local and not value['testArtifact']) or (name == 'prod' and value['testArtifact']):
            raise ValueError('Test endpoints cannot be included in production artifacts')
    if client: return value
    ids = set()
    if not isinstance(value['games'], list) or not value['games']:
        raise ValueError('Empty modules')
    for game in value['games']:
        if not isinstance(game, dict) or set(game) != ({'mgId','module','version','contentGameId'} if dynamic else {'mgId','module','version'}):
            raise ValueError('Invalid module')
        game_id = game['mgId']
        if not isinstance(game_id,str) or not game_id.isascii() or not game_id.isdigit() or str(int(game_id)) != game_id or not 0 < int(game_id) < 2**63 or game_id in ids:
            raise ValueError('Invalid game ID')
        if game['module'] not in ('billiards','lobby-probe') or not isinstance(game['version'], str) or not __import__('re').fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', game['version']):
            raise ValueError('Unsupported game module')
        if dynamic and (not isinstance(game['contentGameId'], str) or not __import__('re').fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',game['contentGameId'])):
            raise ValueError('Explicit contentGameId mapping is required')
        ids.add(game_id)
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('validate','validate-client','stage-android','stage-dynamic','stage-client'))
    parser.add_argument('--environment-file', type=Path, default=ROOT/'work/platform-v2/platform-environments.json')
    parser.add_argument('--destination', type=Path)
    parser.add_argument('--game-script', type=Path, default=ROOT/'game/build/android/data/assets/main/index.js')
    args = parser.parse_args()
    client = args.action in ('validate-client','stage-client')
    value = validate(json.loads(args.environment_file.read_text()), dynamic=args.action=='stage-dynamic', client=client)
    if args.action in ('validate','validate-client'):
        print('Platform environment table valid; network reachability is not asserted.')
        return
    if not args.destination:
        raise ValueError('Android staging requires its generated asset destination')
    destination = args.destination.resolve()
    if not (ROOT/'android/runtime/build' in destination.parents or args.action in ('stage-dynamic','stage-client') and ROOT/'build' in destination.parents):
        raise ValueError('Asset output must be below android/runtime/build')
    data = b''
    if args.action not in ('stage-dynamic','stage-client'):
        data = args.game_script.read_bytes()
        if any(marker not in data.replace(b'\\/', b'/') for marker in (b'gamePlatformV2',b'hostContract',b'/v2/ws')):
            raise ValueError('Re-export the V2 Cocos script before staging')
    raw = (json.dumps(value,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode()
    destination.mkdir(parents=True, exist_ok=True)
    (destination/'platform-environments.json').write_bytes(raw)
    manifest = {k:value[k] for k in ('schema','hostContract','testArtifact')}
    manifest.update({'compileOnly':False,'environmentSHA256':hashlib.sha256(raw).hexdigest(),
                     'delivery':'dynamic-core' if args.action in ('stage-dynamic','stage-client') else 'static-har',
                     **({} if args.action in ('stage-dynamic','stage-client') else {'gameExportSHA256':hashlib.sha256(data).hexdigest()})})
    (destination/('platform-build-info.json' if client else 'sdk-manifest.json')).write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
    print('Staged matched V2 Android configuration and game export hashes.')


if __name__ == '__main__':
    main()
