#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
python3 "$BILLIARDS_ROOT/scripts/prepare-embedded-adapter.py"
BILLIARDS_NDK_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["androidNdk"])' "$BILLIARDS_ROOT/toolchain.lock.json")"
BILLIARDS_NATIVE_BUILD="$BILLIARDS_ROOT/build/cocos-embedded-arm64-ndk-$BILLIARDS_NDK_VERSION"
cmake -S "$BILLIARDS_ROOT/android/runtime" -B "$BILLIARDS_NATIVE_BUILD" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$ANDROID_SDK_ROOT/ndk/$BILLIARDS_NDK_VERSION/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-29 -DANDROID_STL=c++_shared \
  -DRES_DIR="$BILLIARDS_ROOT/game/build/android" -DCMAKE_BUILD_TYPE=Debug
cmake --build "$BILLIARDS_NATIVE_BUILD" --target billiards_cocos -j "${BILLIARDS_JOBS:-6}"
mkdir -p "$BILLIARDS_ROOT/build/embedded-libs/arm64-v8a"
cp "$BILLIARDS_NATIVE_BUILD/libbilliards_cocos.so" "$BILLIARDS_ROOT/build/embedded-libs/arm64-v8a/"

"$ANDROID_SDK_ROOT/ndk/$BILLIARDS_NDK_VERSION/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-strip" \
  --strip-unneeded "$BILLIARDS_ROOT/build/embedded-libs/arm64-v8a/libbilliards_cocos.so"
