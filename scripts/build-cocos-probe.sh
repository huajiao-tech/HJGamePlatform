#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
if [[ ! -f "$BILLIARDS_ROOT/game/build/android/data/main.js" ]]; then
  echo 'Run scripts/export-cocos-android.sh first.' >&2
  exit 1
fi
BILLIARDS_NDK_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["androidNdk"])' "$BILLIARDS_ROOT/toolchain.lock.json")"
BILLIARDS_PROBE_BUILD="$BILLIARDS_ROOT/build/cocos-probe-arm64-ndk-$BILLIARDS_NDK_VERSION"
cmake -S "$BILLIARDS_ROOT/game/native/engine/android" -B "$BILLIARDS_PROBE_BUILD" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$ANDROID_SDK_ROOT/ndk/$BILLIARDS_NDK_VERSION/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-29 -DANDROID_STL=c++_shared \
  -DRES_DIR="$BILLIARDS_ROOT/game/build/android" -DCMAKE_BUILD_TYPE=Debug
cmake --build "$BILLIARDS_PROBE_BUILD" --target cocos -j "${BILLIARDS_JOBS:-6}"
echo 'Stock Cocos native probe compiled. It still uses GameActivity; this is not the embedded SDK.'
