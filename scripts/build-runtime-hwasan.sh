#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
# Developer-only sanitizer target; never copied into the normal SDK output.
BILLIARDS_NDK_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["androidNdk"])' "$BILLIARDS_ROOT/toolchain.lock.json")"
BILLIARDS_SAN_BUILD="$BILLIARDS_ROOT/build/cocos-embedded-hwasan-ndk-$BILLIARDS_NDK_VERSION"
BILLIARDS_SAN_LIBS="$BILLIARDS_ROOT/build/embedded-hwasan-libs/arm64-v8a"
python3 "$BILLIARDS_ROOT/scripts/prepare-embedded-adapter.py"
cmake -S "$BILLIARDS_ROOT/android/runtime" -B "$BILLIARDS_SAN_BUILD" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$ANDROID_SDK_ROOT/ndk/$BILLIARDS_NDK_VERSION/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-29 -DANDROID_STL=c++_shared \
  -DANDROID_SANITIZE=hwaddress -DRES_DIR="$BILLIARDS_ROOT/game/build/android" -DCMAKE_BUILD_TYPE=Debug
cmake --build "$BILLIARDS_SAN_BUILD" --target billiards_cocos -j "${BILLIARDS_JOBS:-6}"
mkdir -p "$BILLIARDS_SAN_LIBS" "$BILLIARDS_ROOT/build/hwasan-resources/lib/arm64-v8a"
cp "$BILLIARDS_SAN_BUILD/libbilliards_cocos.so" "$BILLIARDS_SAN_LIBS/"
cp "$ANDROID_SDK_ROOT/ndk/$BILLIARDS_NDK_VERSION/toolchains/llvm/prebuilt/darwin-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so" "$BILLIARDS_SAN_LIBS/"
cat > "$BILLIARDS_ROOT/build/hwasan-resources/lib/arm64-v8a/wrap.sh" <<'WRAP'
#!/system/bin/sh
LD_HWASAN=1 exec "$@"
WRAP
chmod +x "$BILLIARDS_ROOT/build/hwasan-resources/lib/arm64-v8a/wrap.sh"
"$BILLIARDS_ROOT/work/tools/gradle-8.11.1/bin/gradle" -p "$BILLIARDS_ROOT/android" :demo:assembleDebug :demo:assembleDebugAndroidTest \
  -PbilliardsNativeLibs="$BILLIARDS_ROOT/build/embedded-hwasan-libs" -PbilliardsHwasan \
  -PbilliardsTestRunner=dev.billiards.demo.SdkFailureInstrumentation --console=plain
mkdir -p "$BILLIARDS_ROOT/build/hwasan-apk"
cp "$BILLIARDS_ROOT/android/demo/build/outputs/apk/debug/demo-debug.apk" "$BILLIARDS_ROOT/build/hwasan-apk/demo-debug.apk"
cp "$BILLIARDS_ROOT/android/demo/build/outputs/apk/androidTest/debug/demo-debug-androidTest.apk" "$BILLIARDS_ROOT/build/hwasan-apk/demo-debug-androidTest.apk"
echo 'HWASan debug APKs built. Requires Android 14+ arm64; inspect actual runtime maps and sanitizer logs.'
