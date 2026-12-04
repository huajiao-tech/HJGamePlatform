#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
[[ $# == 1 ]] || { echo 'Usage: scripts/test-runtime-hwasan.sh <adb-serial>' >&2; exit 2; }
BILLIARDS_SERIAL="$1"
BILLIARDS_EVIDENCE="$BILLIARDS_ROOT/work/runtime-hwasan"
mkdir -p "$BILLIARDS_EVIDENCE"
: > "$BILLIARDS_EVIDENCE/maps.txt"
: > "$BILLIARDS_EVIDENCE/logcat.txt"
adb -s "$BILLIARDS_SERIAL" install -r "$BILLIARDS_ROOT/build/hwasan-apk/demo-debug.apk"
adb -s "$BILLIARDS_SERIAL" install -r "$BILLIARDS_ROOT/build/hwasan-apk/demo-debug-androidTest.apk"
shasum -a 256 "$BILLIARDS_ROOT/build/hwasan-apk/"*.apk > "$BILLIARDS_EVIDENCE/apk-sha256.txt"
adb -s "$BILLIARDS_SERIAL" shell am instrument -w -r dev.billiards.demo.test/dev.billiards.demo.SdkFailureInstrumentation > "$BILLIARDS_EVIDENCE/instrumentation.txt" 2>&1 &
BILLIARDS_RUN_PID=$!
BILLIARDS_APP_PID=''
for ((attempt=0;attempt<100;attempt++)); do
  BILLIARDS_APP_PID=$(adb -s "$BILLIARDS_SERIAL" shell pidof dev.billiards.demo | tr -d '\r' || true)
  [[ -n "$BILLIARDS_APP_PID" ]] && break
  kill -0 "$BILLIARDS_RUN_PID" 2>/dev/null || break
  sleep .1
done
if [[ -n "$BILLIARDS_APP_PID" ]]; then
  adb -s "$BILLIARDS_SERIAL" shell run-as dev.billiards.demo cat "/proc/$BILLIARDS_APP_PID/maps" > "$BILLIARDS_EVIDENCE/maps.txt" || true
fi
wait "$BILLIARDS_RUN_PID"
if [[ -n "$BILLIARDS_APP_PID" ]]; then
  adb -s "$BILLIARDS_SERIAL" logcat -d --pid="$BILLIARDS_APP_PID" > "$BILLIARDS_EVIDENCE/logcat.txt"
fi
cat "$BILLIARDS_EVIDENCE/instrumentation.txt"
rg -q 'libclang_rt.hwasan-aarch64-android.so' "$BILLIARDS_EVIDENCE/maps.txt"
rg -q 'INSTRUMENTATION_CODE: -1' "$BILLIARDS_EVIDENCE/instrumentation.txt"
rg -q 'PASS runtime failure/timeout isolation and recovery' "$BILLIARDS_EVIDENCE/instrumentation.txt"
if rg -q 'ERROR: HWAddressSanitizer|SUMMARY: HWAddressSanitizer' "$BILLIARDS_EVIDENCE/logcat.txt"; then
  echo 'HWASan reported a memory error; inspect evidence.' >&2; exit 1
fi
echo 'PASS runtime fault suite with HWASan loaded; scope is instrumented SDK/Cocos sources on this target.'
