#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
python3 "$BILLIARDS_ROOT/scripts/doctor.py" --profile android
"$BILLIARDS_ROOT/scripts/export-cocos-android.sh"
"$BILLIARDS_ROOT/scripts/build-embedded-runtime.sh"
# Pin SDK location locally; this file is ignored.
printf 'sdk.dir=%s\n' "$ANDROID_SDK_ROOT" > "$BILLIARDS_ROOT/android/local.properties"
if [[ -x "$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle" ]]; then
  BILLIARDS_GRADLE="$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle"
else
  BILLIARDS_GRADLE="$BILLIARDS_ROOT/android/gradlew"
fi
"$BILLIARDS_GRADLE" -p "$BILLIARDS_ROOT/android" \
  :sdk:assembleDebug :runtime:assembleDebug :demo:assembleDebug \
  :sdk:assembleRelease :runtime:assembleRelease \
  :sdk:lintDebug :runtime:lintDebug :demo:lintDebug \
  :sdk:lintRelease :runtime:lintRelease --console=plain
python3 "$BILLIARDS_ROOT/scripts/package-android-preview.py"
python3 "$BILLIARDS_ROOT/scripts/verify-android-isolation.py" --variant debug
python3 "$BILLIARDS_ROOT/scripts/verify-android-isolation.py" --variant release
echo 'Cocos eight-ball preview built with local and explicitly configured online modes. Device/network acceptance is separate.'
