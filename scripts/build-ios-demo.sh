#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
target="${1:-simulator}"
case "$target" in
  simulator) sdk=iphonesimulator; destination='generic/platform=iOS Simulator' ;;
  device) sdk=iphoneos; destination='generic/platform=iOS' ;;
  *) echo 'Usage: scripts/build-ios-demo.sh [simulator|device]' >&2; exit 2 ;;
esac
cmake_bin="${BILLIARDS_CMAKE:-$(dirname "$COCOS_CREATOR")/../Resources/tools/cmake/bin/cmake}"
[[ -x "$cmake_bin" ]] || { echo 'CMake missing. Set BILLIARDS_CMAKE.' >&2; exit 1; }
xcodebuild -version
xcrun --sdk "$sdk" --show-sdk-path
python3 "$BILLIARDS_ROOT/scripts/prepare-ios-demo.py"
out="$BILLIARDS_ROOT/build/ios-$target"
mkdir -p "$out" "$BILLIARDS_ROOT/work/ios-evidence"
"$cmake_bin" -S "$BILLIARDS_ROOT/game/native/engine/ios" -B "$out" -G Xcode \
  -DAPP_NAME=BilliardsDemo -DRES_DIR="$BILLIARDS_ROOT/game/build/ios" \
  -DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 \
  -DCMAKE_XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED=NO \
  2>&1 | tee "$BILLIARDS_ROOT/work/ios-evidence/configure-$target.log"
xcodebuild -project "$out/BilliardsDemo.xcodeproj" -scheme BilliardsDemo-mobile \
  -configuration Debug -sdk "$sdk" -destination "$destination" \
  -derivedDataPath "$out/DerivedData" -jobs "${BILLIARDS_JOBS:-4}" \
  CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
  build > "$BILLIARDS_ROOT/work/ios-evidence/build-$target.log" 2>&1 || {
    tail -70 "$BILLIARDS_ROOT/work/ios-evidence/build-$target.log"; exit 1;
  }
echo "Built iOS $target demo. See $out and work/ios-evidence/build-$target.log."
echo 'Device builds are unsigned; select your own signing team in Xcode to install on an iPhone.'
