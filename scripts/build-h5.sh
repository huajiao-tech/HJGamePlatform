#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
python3 "$BILLIARDS_ROOT/scripts/generate-simulation-id.py" --check
[[ -x "$COCOS_CREATOR" ]] || { echo 'Cocos Creator 3.8.8 is missing.' >&2; exit 1; }
if [[ $# -eq 0 ]]; then
  "$BILLIARDS_ROOT/scripts/build-wasm.sh"
elif [[ $# -ne 1 || "$1" != '--cocos-only' ]]; then
  echo 'Usage: build-h5.sh [--cocos-only]' >&2
  exit 1
fi
python3 "$BILLIARDS_ROOT/scripts/hjgame/billiards_wasm.py" "$BILLIARDS_ROOT/game/assets/resources"
mkdir -p "$BILLIARDS_ROOT/work"
build_options="configPath=$BILLIARDS_ROOT/game/build-h5.json"
if [[ "${1:-}" == '--cocos-only' ]]; then
  build_options+=';engineModulesConfigKey=publicWeb'
fi
set +e
"$COCOS_CREATOR" --project "$BILLIARDS_ROOT/game" --build "$build_options" \
  > "$BILLIARDS_ROOT/work/cocos-h5-export.log" 2>&1
result=$?
set -e
if [[ "$result" != 36 ]]; then
  tail -50 "$BILLIARDS_ROOT/work/cocos-h5-export.log"
  echo "H5 export failed (Creator exit $result)." >&2
  exit 1
fi
if rg -q 'Script .* is missing or invalid|构建.*执行失败' "$BILLIARDS_ROOT/work/cocos-h5-export.log"; then
  echo 'Creator reported a missing scene component or failed plugin; inspect the export log.' >&2
  exit 1
fi
test -f "$BILLIARDS_ROOT/game/build/h5-preview/index.html"
"$BILLIARDS_ROOT/scripts/typecheck-game.sh"
if [[ "${1:-}" == '--cocos-only' ]]; then
  exit 0
fi
export BILLIARDS_ROOT
python3 - <<'PY'
import os, shutil, json, hashlib, subprocess
from pathlib import Path
r = Path(os.environ['BILLIARDS_ROOT'])
source = r / 'game/build/h5-preview'
dest = r / 'dist/h5-preview'
if dest.exists():
    shutil.rmtree(dest)  # Generated output only; avoids stale hashes/assets in packages.
shutil.copytree(source, dest)
shutil.copy2(r / 'build/wasm/billiards-core.wasm', dest / 'billiards-core.wasm')
shutil.copytree(r / 'third_party', dest / 'third_party')
shutil.copytree(r / 'assets/audio', dest / 'audio')
shutil.copy2(r / 'docs/h5-preview.md', dest / 'README.md')
shutil.copy2(r / 'docs/h5-network-preview.md', dest / 'NETWORK.md')
subprocess.run(['python3', str(r / 'scripts/public_license_metadata.py'),
                '--if-public', 'web-billiards', str(dest)], check=True)
manifest={'version':'0.3.0-preview','scope':'Local billiards Web preview',
 'sourceCommit':subprocess.check_output(['git','-C',str(r),'rev-parse','HEAD'],text=True).strip(),
 'trackedSourceDirty':bool(subprocess.check_output(['git','-C',str(r),'status','--porcelain','--untracked-files=no'],text=True).strip()),
 'versions':{'protocol':1,'rules':1,'physics':4,'table':3,'simulationId':json.loads((r/'core/simulation-id.json').read_text())['simulationId'],'cocos':'3.8.8'},'files':{}}
for file in sorted(dest.rglob('*')):
    if file.is_file(): manifest['files'][str(file.relative_to(dest))]={'bytes':file.stat().st_size,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}
(dest/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
shutil.make_archive(str(r / 'dist/billiards-h5-preview'), 'zip', dest)
print('Built dist/h5-preview/ and dist/billiards-h5-preview.zip (local Web preview).')
PY
