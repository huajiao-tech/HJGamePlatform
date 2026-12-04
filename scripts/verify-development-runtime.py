#!/usr/bin/env python3
"""Verify immutable installed-SDK inputs without changing their Native identity."""
import argparse
from pathlib import Path
from hjgame import project, runtime

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--platform', choices=('android', 'ios'), required=True)
parser.add_argument('--directory', type=Path, required=True)
args = parser.parse_args()
directory = args.directory.resolve(strict=True)
for variant in ('debug', 'release'):
    value = project.strict_json((directory / variant / 'manifest.json').read_bytes())
    root = directory.parent.parent
    verified, _ = runtime.sdk_manifest({'runtimeSourceCommit': value['sourceCommit']}, args.platform, variant, root)
    if verified.parent.parent != directory: raise SystemExit('SDK directory does not belong to its declared immutable source commit')
print('Immutable SDK manifests and inventory: OK')
