#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Game Platform contributors
# SPDX-License-Identifier: LGPL-2.1-only
set -euo pipefail

if [[ $# != 3 ]]; then
    echo 'Usage: bash demo/harmony/build-resources.sh PUBLIC_SOURCE_GIT SDK_ARTIFACT_DIR OUTPUT_DIR' >&2
    exit 2
fi
source_repo=$(cd "$1" && pwd -P)
sdk_artifacts=$(cd "$2" && pwd -P)
output=$3
if [[ $(git -C "$source_repo" rev-parse --show-toplevel) != "$source_repo" ||
      -n $(git -C "$source_repo" status --porcelain --untracked-files=all) ||
      -e "$source_repo/server/internal/auth/company_environment.go" ]]; then
    echo 'PUBLIC_SOURCE_GIT must be a clean checkout of the public source.' >&2
    exit 2
fi

runtime_commit=$(python3 - "$sdk_artifacts/manifest.json" <<'PY'
import json
from pathlib import Path
import re
import sys

manifest = json.loads(Path(sys.argv[1]).read_bytes())
commit = manifest.get('sourceCommit', '')
if (not re.fullmatch('[a-f0-9]{40}', commit) or manifest.get('platform') != 'harmony'
        or manifest.get('variant') != 'release' or manifest.get('trackedSourceDirty') is not False):
    raise SystemExit('Expected the original manifest of a clean Harmony Release HAR.')
print(commit)
PY
)
if [[ $(git -C "$source_repo" rev-parse --verify HEAD) != "$runtime_commit" ]]; then
    echo 'The public source checkout HEAD must match the Harmony HAR manifest sourceCommit.' >&2
    exit 2
fi

export HJGAME_NODE=${HJGAME_NODE:-$(command -v node)}
export HJGAME_CREATOR=${HJGAME_CREATOR:-/Applications/CocosCreator.app/Contents/MacOS/CocosCreator}
if [[ ! -x "$HJGAME_CREATOR" ]]; then
    echo 'Set HJGAME_CREATOR to the installed Cocos Creator 3.8.8 executable.' >&2
    exit 2
fi
export PATH="$(dirname "$HJGAME_NODE"):$PATH"

mkdir "$output"
output=$(cd "$output" && pwd -P)
stage=$(mktemp -d "${output}.build.XXXXXX")
trap 'echo "Build records and diagnostics are in $stage" >&2' ERR
git clone --quiet --local --no-hardlinks "$source_repo" "$stage/source"
cd "$stage/source"

for binding in billiards:game gomoku:games/gomoku watermelon:cocos-watermelon; do
    game=${binding%%:*}
    folder=${binding#*:}
    npm --prefix "$folder" ci --prefer-offline --no-audit --no-fund >&2
    ./hjgame build --config "$folder/game.config.json" \
        --platform harmony --variant release > "$stage/$game.json"
done

python3 - "$stage" "$sdk_artifacts/manifest.json" "$output" <<'PY'
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import sys
import zipfile

stage, sdk_path, output = map(Path, sys.argv[1:])
sdk_bytes = sdk_path.read_bytes()
sdk = json.loads(sdk_bytes)
sdk_hash = hashlib.sha256(sdk_bytes).hexdigest()
packages = {}
for game in ('billiards', 'gomoku', 'watermelon'):
    record, = json.loads((stage / f'{game}.json').read_bytes())['packages']
    source = Path(record['package'])
    archive = source.read_bytes()
    if (record.get('gameSourceCommit') != sdk['sourceCommit'] or record.get('producerCommit') != sdk['sourceCommit']
            or record.get('gameSourceDirty') is not False or record.get('producerDirty') is not False):
        raise SystemExit(f'Resource source or build tool differs from the target HAR: {game}')
    if (record['gameId'] != game or record['platform'] != 'harmony' or record['profile'] != 'independent'
            or len(archive) != record['archiveSize']
            or hashlib.sha256(archive).hexdigest() != record['archiveSha256']):
        raise SystemExit(f'Inconsistent build record for {game}')
    with zipfile.ZipFile(source) as package:
        manifest = json.loads(package.read('manifest.json'))
        minimum = tuple(int(part) for part in manifest['minSdkVersion'].split('.'))
        sdk_version = tuple(int(part) for part in sdk['sdkVersion'].split('.'))
        if (manifest['schemaVersion'] != 4 or manifest['gameId'] != game or minimum > sdk_version
                or 'engineBuildId' in manifest or 'platform' in manifest
                or manifest['version'] != record['version'] or manifest['entryScene'] != record['entryScene']):
            raise SystemExit(f'Resource archive does not match the target HAR: {game}')
        inventory = {item['path']: item for item in manifest['files']}
        if sorted(package.namelist()) != sorted(['manifest.json', *inventory]) or len(inventory) != len(manifest['files']):
            raise SystemExit(f'Invalid resource inventory for {game}')
        for name, item in inventory.items():
            if not name.startswith('bundle/') or '..' in PurePosixPath(name).parts:
                raise SystemExit(f'Invalid resource member for {game}: {name}')
            data = package.read(name)
            if len(data) != item['size'] or hashlib.sha256(data).hexdigest() != item['sha256']:
                raise SystemExit(f'Resource integrity check failed for {game}: {name}')
        record['verifiedPayloadMembers'] = len(inventory)
    packages[game] = record
for game, record in packages.items():
    source = Path(record['package'])
    shutil.copyfile(source, output / f'{game}.zip')
    record['package'] = f'{game}.zip'
shutil.copyfile(sdk_path, output / 'sdk-manifest.json')
(output / 'records.json').write_text(json.dumps(packages, indent=2) + '\n')
checksums = ''.join(f"{record['archiveSha256']}  {record['package']}\n" for record in packages.values())
(output / 'SHA256SUMS').write_text(checksums + f'{sdk_hash}  sdk-manifest.json\n')
print(output)
PY
cd "$output"
rm -rf -- "$stage"
