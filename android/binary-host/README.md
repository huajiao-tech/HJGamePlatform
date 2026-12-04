# 独立二进制宿主

本项目只引用 libs 内两个 AAR，不引用 SDK 源码、Cocos 工程、引擎安装目录或 NDK。
生成完整可携带工程：在主仓库先构建 SDK，再执行 `scripts/build-binary-host.sh`。
该脚本输出 `dist/billiards-binary-host.zip`（包含 AAR、源码与 Gradle wrapper）。

解压后配置 JDK 17 和 Android SDK 35（local.properties 的 sdk.dir），执行
`./gradlew :app:assembleDebug`，安装 app/build/outputs/apk/debug/app-debug.apk。
点击“开始对局”或两侧玩家分别准备后可轮流击球；底部可认输、导出回放或重新开始。
宿主保存回放到应用私有 files/billiards-replay.json。已包含高低杆/侧旋、球桌2袋角和短音效；顶部按钮可控制宿主静音。本例尚无联网。

旧桌球 Demo 和测试 APK 的 SDK 连接地址默认为 `ws://127.0.0.1:8788/ws`。需要联调时，把已选设备的 8788 端口通过 `adb -s <设备> reverse tcp:8788 tcp:8788` 转发到本机。也可在 `am start` 中用 `--es billiardsWebSocketUrl <ws/wss地址>`，或在 `am instrument` 中用 `-e billiardsWebSocketUrl <ws/wss地址>` 指定地址。
