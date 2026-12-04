#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
# Pin the generated diagnostic app to the same lock as the embedded SDK.
export BILLIARDS_ROOT
python3 - <<'PY'
import json, os, re
from pathlib import Path
r = Path(os.environ['BILLIARDS_ROOT'])
p = r / 'game/build/android/proj/gradle.properties'
lock = json.loads((r / 'toolchain.lock.json').read_text())
s = p.read_text()
for key, value in {'PROP_COMPILE_SDK_VERSION': lock['androidCompileSdk'],
                   'PROP_TARGET_SDK_VERSION': lock['androidCompileSdk'],
                   'PROP_MIN_SDK_VERSION': lock['androidMinSdk'],
                   'PROP_BUILD_TOOLS_VERSION': lock['androidBuildTools'],
                   'PROP_NDK_VERSION': lock['androidNdk']}.items():
    s, count = re.subn(r'^' + key + r'=.*$', f'{key}={value}', s, flags=re.MULTILINE)
    if count != 1:
        raise SystemExit(f'Creator template has missing/duplicate {key}')
p.write_text(s)
PY
if [[ -x "$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle" ]]; then
  BILLIARDS_GRADLE="$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle"
else
  BILLIARDS_GRADLE="$BILLIARDS_ROOT/android/gradlew"
fi
"$BILLIARDS_GRADLE" -p "$BILLIARDS_ROOT/game/build/android/proj" assembleDebug --console=plain
echo 'Stock Cocos GameActivity probe APK only. This app is not an SDK embedding example.'
