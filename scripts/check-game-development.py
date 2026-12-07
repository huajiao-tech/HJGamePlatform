#!/usr/bin/env python3
"""Static CI gate. Does not claim GPU/phone ready, or enable publication."""
import argparse
import json
from pathlib import Path
import sys
import tempfile
from hjgame import project

if sys.version_info < (3, 9): raise SystemExit('The game tooling requires Python 3.9+; no host tool is installed implicitly')

def check_project(filename, kind):
    definition = project.load(filename)
    package = project.strict_json((filename.parent / 'package.json').read_bytes())
    lock = project.strict_json((filename.parent / 'package-lock.json').read_bytes())
    tools = project.strict_json((filename.parent / 'toolchain.lock.json').read_bytes())
    if package.get('devDependencies', {}).get('typescript') != '5.9.3' or lock.get('packages', {}).get('node_modules/typescript', {}).get('version') != '5.9.3':
        raise SystemExit('The project TypeScript dependency/lock is inconsistent: ' + definition['gameId'])
    if tools.get('cocosCreator') != '3.8.8' or tools.get('typescript') != '5.9.3' or tools.get('nodeMajor') != 20:
        raise SystemExit('The game toolchain is inconsistent: ' + definition['gameId'])
    if not isinstance(package.get('scripts', {}).get('test'), str) or not any((filename.parent / 'tests').glob('*.test.cjs')):
        raise SystemExit('A game must carry its actual tests: ' + definition['gameId'])
    result = {'kind': kind, 'gameId': definition['gameId']}
    field = 'minSdkVersion' if project.is_independent(definition) else 'runtimeSourceCommit'
    result[field] = definition[field]
    return result


def main():
    parser = argparse.ArgumentParser(description='Check the generic template and explicitly selected external game projects')
    parser.add_argument('configs', nargs='*', type=Path, help='Optional external game.config.json paths; no bundled game is required')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='hjgame-template-check-') as temporary:
        template = project.initialize(Path(temporary) / 'sample-game', 'sample-game', minimum='0.4.1')
        results = [check_project(template, 'template')]
    results.extend(check_project(filename.resolve(strict=True), 'external-project') for filename in args.configs)
    print(json.dumps({'projects': results, 'runtimeReady': 'not-executed', 'publicationAllowed': False}, indent=2))


if __name__ == '__main__':
    main()
