#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
if [[ $# != 1 ]]; then
  echo 'Usage: scripts/test-android-device.sh <adb-serial> (installs only this project’s debug APKs)' >&2
  exit 2
fi
BILLIARDS_SERIAL="$1"
if [[ -x "$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle" ]]; then
  BILLIARDS_GRADLE="$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle"
else
  BILLIARDS_GRADLE="$BILLIARDS_ROOT/android/gradlew"
fi
"$BILLIARDS_GRADLE" -p "$BILLIARDS_ROOT/android" :demo:assembleDebug :demo:assembleDebugAndroidTest --console=plain
adb -s "$BILLIARDS_SERIAL" install -r "$BILLIARDS_ROOT/android/demo/build/outputs/apk/debug/demo-debug.apk"
adb -s "$BILLIARDS_SERIAL" install -r "$BILLIARDS_ROOT/android/demo/build/outputs/apk/androidTest/debug/demo-debug-androidTest.apk"
mkdir -p "$BILLIARDS_ROOT/work"
adb -s "$BILLIARDS_SERIAL" shell am instrument -w -r dev.billiards.demo.test/dev.billiards.demo.SdkLifecycleInstrumentation \
  | tee "$BILLIARDS_ROOT/work/android-instrumentation-result.log"
rg -q 'INSTRUMENTATION_CODE: -1' "$BILLIARDS_ROOT/work/android-instrumentation-result.log"
rg -q 'PASS: 100 real Cocos load/destroy cycles' "$BILLIARDS_ROOT/work/android-instrumentation-result.log"
echo 'Cocos load/destroy, native touch/physics and lifecycle checks passed on the selected Android target. Inspect memory samples and remaining acceptance limits.'
