#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
python3 "$BILLIARDS_ROOT/scripts/generate-simulation-id.py" --check
[[ -x "$COCOS_CREATOR" ]] || { echo 'Cocos Creator 3.8.8 missing. Set COCOS_CREATOR.' >&2; exit 1; }
python3 - "$COCOS_CREATOR" <<'PY'
import plistlib,sys
from pathlib import Path
p=Path(sys.argv[1]).resolve().parents[1]/'Info.plist'
if plistlib.loads(p.read_bytes()).get('CFBundleShortVersionString')!='3.8.8':
    raise SystemExit('Expected the pinned Creator 3.8.8; refusing an unreviewed engine upgrade')
PY
mkdir -p "$BILLIARDS_ROOT/work"
set +e
"$COCOS_CREATOR" --project "$BILLIARDS_ROOT/game" --build "configPath=$BILLIARDS_ROOT/game/build-ios.json" > "$BILLIARDS_ROOT/work/cocos-ios-export.log" 2>&1
result=$?
set -e
if [[ "$result" != 36 ]]; then
  tail -60 "$BILLIARDS_ROOT/work/cocos-ios-export.log"
  echo "Creator iOS export failed ($result)." >&2; exit 1
fi
if grep -Eq 'Script .* is missing or invalid|构建.*执行失败' "$BILLIARDS_ROOT/work/cocos-ios-export.log"; then
  echo 'Creator reported invalid scripts; inspect work/cocos-ios-export.log.' >&2; exit 1
fi
test -f "$BILLIARDS_ROOT/game/build/ios/data/main.js"
echo 'iOS resources exported. Native build and device validation are separate steps.'
