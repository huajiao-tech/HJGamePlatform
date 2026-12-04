#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
./hjgame errors check
out=work/ios-sdk/platform-unit
mkdir -p "$out"
cat > "$out/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.gameplatform.platform.unit-tests</string></dict></plist>
PLIST
xcrun clang++ -fobjc-arc -fblocks -std=c++17 -Wall -Wextra -Werror -Wno-unused-parameter -Wno-nullability-completeness -Wno-incompatible-pointer-types -framework Foundation -framework CoreGraphics -Wl,-sectcreate,__TEXT,__info_plist,"$out/Info.plist" \
  -I ios/sdk/Tests/Stubs -I ios/sdk/Platform -I ios/sdk/Host \
  ios/sdk/Platform/GamePlatformV2.mm ios/sdk/Host/PlatformV2Tests.mm ios/sdk/Tests/PlatformUnitTests.mm -o "$out/platform-tests"
"$out/platform-tests" "$out/result.json"
