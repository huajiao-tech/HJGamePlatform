#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
case "${1:-}" in
  ''|--prepare-config-only) ;;
  *) echo 'Usage: export-cocos-android.sh [--prepare-config-only]' >&2; exit 2 ;;
esac
python3 "$BILLIARDS_ROOT/scripts/generate-simulation-id.py" --check
[[ -x "$COCOS_CREATOR" ]] || { echo "Cocos Creator 3.8.8 missing; run scripts/doctor.py" >&2; exit 1; }
mkdir -p "$BILLIARDS_ROOT/work"
export BILLIARDS_ROOT
python3 - <<'PY'
import json, os
from pathlib import Path
r = Path(os.environ['BILLIARDS_ROOT'])
config = json.loads((r / 'game/build-android.json').read_text())
android = config['packages']['android']
lock = json.loads((r / 'toolchain.lock.json').read_text())
android['sdkPath'] = os.environ['ANDROID_SDK_ROOT']
android['ndkPath'] = str(Path(android['sdkPath']) / 'ndk' / lock['androidNdk'])
android['apiLevel'] = lock['androidCompileSdk']
if os.environ.get('JAVA_HOME'):
    android['javaHome'] = os.environ['JAVA_HOME']
    android['javaPath'] = str(Path(os.environ['JAVA_HOME']) / 'bin/java')
(r / 'work/cocos-build-android.json').write_text(json.dumps(config, indent=2))
PY
# Toolchain probes can use Creator directly without running image post-processing.
if [[ "${1:-}" == --prepare-config-only ]]; then exit 0; fi
set +e
"$COCOS_CREATOR" --project "$BILLIARDS_ROOT/game" --build "configPath=$BILLIARDS_ROOT/work/cocos-build-android.json" > "$BILLIARDS_ROOT/work/cocos-android-export.log" 2>&1
result=$?
set -e
# Creator documents 36 as successful export (not successful APK or SDK validation).
if [[ "$result" != 36 ]]; then
  tail -50 "$BILLIARDS_ROOT/work/cocos-android-export.log"
  echo "Creator export failed with exit $result" >&2
  exit 1
fi
if rg -a -q 'Script .* is missing or invalid|构建.*执行失败|Error EFX[0-9]+' "$BILLIARDS_ROOT/work/cocos-android-export.log"; then
  echo 'Creator returned success but reported an invalid scene/plugin/shader. See work/cocos-android-export.log.' >&2
  exit 1
fi
test -f "$BILLIARDS_ROOT/game/build/android/data/main.js"
"${BILLIARDS_PNG_PYTHON:-$BILLIARDS_ROOT/work/tools/png-python/bin/python3}" \
  "$BILLIARDS_ROOT/scripts/optimize-game-png.py" export \
  --report "$BILLIARDS_ROOT/work/png-compression/export.json" \
  --backup-dir "$BILLIARDS_ROOT/work/png-compression/export-before"
echo 'Creator Android export complete. Native compilation and embedding acceptance are separate.'
