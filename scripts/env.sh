#!/usr/bin/env bash
# Source this file. Use an explicitly configured shared Creator installation.
BILLIARDS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if ! BILLIARDS_CREATOR="$(python3 "$BILLIARDS_ROOT/scripts/hjgame/creator.py")"; then
  return 1 2>/dev/null || exit 1
fi
export HJGAME_CREATOR="$BILLIARDS_CREATOR"
export COCOS_CREATOR="$BILLIARDS_CREATOR"
unset BILLIARDS_CREATOR
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$BILLIARDS_ROOT/work/android-sdk}"
BILLIARDS_CMAKE_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["cmake"])' "$BILLIARDS_ROOT/toolchain.lock.json")"
export PATH="$ANDROID_SDK_ROOT/cmake/$BILLIARDS_CMAKE_VERSION/bin:$ANDROID_SDK_ROOT/platform-tools:$PATH"
if [[ -z "${JAVA_HOME:-}" ]]; then
  for BILLIARDS_JDK in "$BILLIARDS_ROOT"/work/tools/amazon-corretto-17.jdk/Contents/Home /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home; do
    if [[ -x "$BILLIARDS_JDK/bin/java" ]]; then export JAVA_HOME="$BILLIARDS_JDK"; break; fi
  done
fi
if [[ -n "${JAVA_HOME:-}" ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
