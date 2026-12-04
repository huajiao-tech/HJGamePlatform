#!/usr/bin/env python3
"""Verify Android Release SDK bytes and independent V2 endpoint configuration."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit
import zipfile


AARS = {f'{module}-release.aar' for module in ('cocos-core', 'billiards-capability', 'gomoku-capability', 'platform-client')}
ENVIRONMENTS = 'assets/game-platform-v2/platform-environments.json'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--origin', required=True, help='Host-configured Demo HTTPS origin')
    args = parser.parse_args()
    origin = urlsplit(args.origin)
    if origin.scheme != 'https' or not origin.hostname or origin.username is not None or args.origin != 'https://' + origin.netloc:
        raise SystemExit('Demo requires an exact HTTPS origin')

    root = args.directory.resolve()
    manifest = json.loads((root / 'manifest.json').read_text())
    if manifest.get('platform') != 'android' or manifest.get('variant') != 'release' or manifest.get('trackedSourceDirty') is not False:
        raise SystemExit('A clean, complete Android Release SDK is required')
    files = manifest.get('files', {})
    if not AARS <= files.keys():
        raise SystemExit('Android Release SDK manifest must contain all four runtime AARs')
    for name, entry in files.items():
        path = root / name
        if not path.is_file() or path.is_symlink() or root not in path.resolve().parents or path.stat().st_size != entry['bytes']:
            raise SystemExit('SDK file size/path mismatch: ' + name)
        digest = hashlib.sha256()
        with path.open('rb') as file:
            for chunk in iter(lambda: file.read(65536), b''):
                digest.update(chunk)
        if digest.hexdigest() != entry['sha256']:
            raise SystemExit('SDK file hash mismatch: ' + name)
    with zipfile.ZipFile(root / 'platform-client-release.aar') as archive:
        if ENVIRONMENTS in archive.namelist():
            raise SystemExit('Expected a V2 SDK with host-configured service endpoints')
    print('SDK bytes verified:', manifest['sourceCommit'], manifest['sdkVersion'], manifest['engineBuildId'])


if __name__ == '__main__':
    main()
