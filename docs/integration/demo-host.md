# 独立 Host 与 Demo

[Android 资源验证宿主](#android-资源验证宿主)支持验证签名目录、USB、包内资源及 Runtime 生命周期。需要完整 V2 会话和联网对局时，使用 [Android/iOS/Harmony 接入指南](native-v2.md)或[三游戏 Web 独立大厅](../../demo/standalone/README.md)。iOS 独立宿主的构建见 [iOS Demo](../../demo/ios/README.md)。

## Android 资源验证宿主

Debug 支持网络目录、USB 和包内示例。Release 使用与 SDK 匹配的网络预设。首次选择资源来源后，从已验签目录选择兼容游戏。切换游戏须等待会话与 Runtime 实际释放。包内资源可用于验证场景加载，游戏联网需要 V2 宿主提供业务会话。

先按[构建指南](../development/sdk-build.md)生成同一来源的 Android SDK 和完整 manifest。Host 会验证 SDK 及文件摘要。Debug 包内示例使用同一游戏配置生成的 Android/iOS 资源记录，例如 `hjgame build --platform all --variant debug` 的产物。独立 Bundle 使用 schema 4，SDK 清单须声明支持该格式并达到资源的 `minSdkVersion`。schema 3 记录仍需要匹配目标 SDK 的 Runtime 身份。

按 [USB 调试](../development/local-debug.md#固定路径与传送事务)配置与 SDK 信任公钥配套的开发私钥，通过 `CONTENT_KEY_FILE` 提供给打包工具。资源 ZIP 原样打包。以下命令在 `android/` 目录执行。

```sh
./gradlew :dynamic-demo:assembleDebug :dynamic-demo:testDebugUnitTest \
  -PhjGamePublishedSdk=/absolute/path/to/SDK/android \
  -PhjDemoRecords=/absolute/path/android-records.json,/absolute/path/ios-records.json
./gradlew :dynamic-demo:assembleRelease \
  -PhjGamePublishedSdk=/absolute/path/to/SDK/android
```

使用项目锁定的 JDK、Android SDK 和 NDK，目标为 API 29+、arm64。Debug 默认内置桌球和五子棋。用 `-PhjDemoExamples=minimal` 构建只验证生命周期的示例，或用 `-PhjDemoExamples=all` 打包本次兼容记录中的所有游戏。双端记录的游戏、版本和入口须一致。Release 索引只提供匹配的网络预设。

从源码根目录运行 `python3 -m unittest discover -s tests -p test_demo_host.py`。测试用临时签名密钥校验 schema 4 资源进入 Android Demo 的流程，也验证 schema 3、双端记录匹配和资源摘要。
