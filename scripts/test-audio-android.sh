#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
[[ $# == 1 ]] || { echo 'Usage: scripts/test-audio-android.sh <adb-serial>' >&2; exit 2; }
BILLIARDS_SOUND_SERIAL="$1"
BILLIARDS_GRADLE="$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle"
[[ -x "$BILLIARDS_GRADLE" ]] || BILLIARDS_GRADLE="$BILLIARDS_ROOT/android/gradlew"
"$BILLIARDS_GRADLE" -p "$BILLIARDS_ROOT/android" \
  :demo:assembleDebug :demo:assembleDebugAndroidTest \
  -PbilliardsTestRunner=dev.billiards.demo.SoundInstrumentation --console=plain
adb -s "$BILLIARDS_SOUND_SERIAL" install -r "$BILLIARDS_ROOT/android/demo/build/outputs/apk/debug/demo-debug.apk"
adb -s "$BILLIARDS_SOUND_SERIAL" install -r "$BILLIARDS_ROOT/android/demo/build/outputs/apk/androidTest/debug/demo-debug-androidTest.apk"
adb -s "$BILLIARDS_SOUND_SERIAL" shell am instrument -w -r \
  dev.billiards.demo.test/dev.billiards.demo.SoundInstrumentation \
  | tee "$BILLIARDS_ROOT/work/audio-android-test.log"
rg -q 'INSTRUMENTATION_CODE: -1' "$BILLIARDS_ROOT/work/audio-android-test.log"
rg -q 'PASS 3 real runtime cycles' "$BILLIARDS_ROOT/work/audio-android-test.log"
