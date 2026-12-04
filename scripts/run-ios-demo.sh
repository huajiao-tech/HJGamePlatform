#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
device="${1:-booted}"
app="$ROOT/build/ios-simulator/Debug-iphonesimulator/BilliardsDemo-mobile.app"
[[ -f "$app/BilliardsDemo-mobile" ]] || { echo 'Build the simulator demo first.' >&2; exit 1; }
mkdir -p "$ROOT/work/ios-evidence"
xcrun simctl install "$device" "$app"
xcrun simctl launch --terminate-running-process \
  --stdout="$ROOT/work/ios-evidence/runtime-stdout.log" \
  --stderr="$ROOT/work/ios-evidence/runtime-stderr.log" \
  "$device" dev.billiards.iosdemo
echo 'Demo launched. Open Simulator to play; runtime logs are in work/ios-evidence/.'
