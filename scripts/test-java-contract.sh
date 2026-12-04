#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
mkdir -p "$BILLIARDS_ROOT/build/java-contract"
javac --release 17 -d "$BILLIARDS_ROOT/build/java-contract" \
  "$BILLIARDS_ROOT/android/sdk/src/main/java/dev/billiards/sdk/internal/CallbackGate.java" \
  "$BILLIARDS_ROOT/tests/android/CallbackGateTest.java"
java -cp "$BILLIARDS_ROOT/build/java-contract" CallbackGateTest
