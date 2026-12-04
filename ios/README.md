# iOS SDK 与独立 Demo

可嵌入 SDK 已于 2026-09-21 获准开发。入口、构建、打包和兼容边界见 [SDK 接入说明](../docs/integration/ios.md)，源代码位于 `ios/sdk/`。

以下保留独立全屏本地 Demo 的历史使用说明；Demo 与 SDK 的验证不能互相替代。


The user reopened iOS demo work on 2026-09-16. The demo uses the existing
Cocos Creator 3.8.8 scene, Metal and the shared C++17 physics/eight-ball rules.
It targets iOS 15+ and local two-player play on one device.

```sh
python3 scripts/doctor.py --profile ios
scripts/export-cocos-ios.sh
scripts/build-ios-demo.sh simulator
```

Open `build/ios-simulator/BilliardsDemo.xcodeproj`, scheme `BilliardsDemo-mobile`.
For a physical iPhone, run `scripts/build-ios-demo.sh device`, open
`build/ios-device/BilliardsDemo.xcodeproj` and configure your signing team.

Setup, controls, verification and limitations: iOS demo guide.
This is a standalone native app with one engine per process. A reusable embedded
SDK/XCFramework, repeated engine destruction/recreation and online host APIs remain
separate work; this demo does not claim they are complete. Xcode is not downloaded.
