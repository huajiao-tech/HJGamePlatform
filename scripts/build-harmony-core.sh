#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
platform_sdk="${OHOS_SDK_ROOT:-/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony}"
native_sdk="${OHOS_SDK_NATIVE:-$platform_sdk/native}"
if [[ ! -f "$native_sdk/build/cmake/ohos.toolchain.cmake" ]]; then
  echo 'HarmonyOS native SDK missing; set OHOS_SDK_ROOT or OHOS_SDK_NATIVE.' >&2
  exit 2
fi
cmake -S "$root/harmony/core" -B "$root/build/harmony-core-sdk-arm64" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$native_sdk/build/cmake/ohos.toolchain.cmake" \
  -DOHOS_ARCH=arm64-v8a -DOHOS_PLATFORM=OHOS -DOHOS_PLATFORM_LEVEL=14 \
  -DCMAKE_CXX_FLAGS=-Qunused-arguments
cmake --build "$root/build/harmony-core-sdk-arm64" --target billiards_core -j "${BILLIARDS_JOBS:-4}"
