#!/usr/bin/env python3
"""Generate a private read-only verifier from the exact SDK source; no cache/session internals."""
import argparse
import json
from pathlib import Path
import subprocess
ROOT = Path(__file__).resolve().parents[1]
def generate(platform, sdk, output, source_commit=None):
    commit = source_commit or json.loads((Path(sdk) / 'debug/manifest.json').read_bytes())['sourceCommit']
    output = Path(output); output.mkdir(parents=True, exist_ok=True)
    names = ['ContentJson', 'CanonicalBase64', 'PublicKeys', 'CatalogVerifier', 'CatalogModels'] if platform == 'android' else ['ContentJSON', 'CatalogVerifier', 'ContentModels']
    prefix = 'android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/' if platform == 'android' else 'ios/sdk/Core/Sources/HJGameCore/'
    suffix = '.kt' if platform == 'android' else '.swift'
    for name in names:
        raw = subprocess.check_output(['git', 'show', commit + ':' + prefix + name + suffix], cwd=ROOT).decode()
        raw = raw.replace('package dev.gameplatform.sdk.internal', 'package example.hjgame.host.preview') if platform == 'android' else 'import HJGameCore\n' + raw
        (output / (name + suffix)).write_text('// Generated from SDK ' + commit + '; Demo preview only.\n' + raw)
    if platform == 'ios':
        raw = subprocess.check_output(['git', 'show', commit + ':ios/sdk/Core/Sources/HJGameCore/HJGameError.swift'], cwd=ROOT).decode()
        (output / 'PreviewError.swift').write_text('import Foundation\nimport HJGameCore\n' + raw[raw.index('struct GameError:'):])
if __name__ == '__main__':
    p = argparse.ArgumentParser(); p.add_argument('--platform', choices=['android', 'ios'], required=True); p.add_argument('--sdk-directory'); p.add_argument('--source-commit'); p.add_argument('--output', required=True)
    a = p.parse_args(); generate(a.platform, a.sdk_directory, a.output, a.source_commit)
