# 新增游戏与独立 V2 Bundle

游戏在自己的 Cocos 工程中开发。应用、用户、游戏与房间共同确定会话范围。宿主提供身份、容器和视口，平台负责授权与资源选择，游戏模块负责玩法状态。接入数据见 [V2 应用契约](../integration/application-v2.md)。

## 创建和构建

用锁定的 Creator 版本和目标平台工具链安装项目依赖。从源码根目录运行下列命令。

```sh
./hjgame init --directory ./new-game --game-id new-game --min-sdk-version 0.4.1
npm --prefix ./new-game ci
./hjgame doctor --config ./new-game/game.config.json --platform all-native
./hjgame build --config ./new-game/game.config.json --platform all-native --variant release
```

game.config.json 声明 gameId、version、entryScene 和 minSdkVersion。构建产物提供 Bundle、文件级完整性清单和最低 SDK 版本。由签名会话提供目标平台已授权的下载地址、大小和 SHA-256。

## 接入和验证

- 在服务端安装并注册游戏模块，登记各端资源和 SDK 下限。持久数据按应用和实例隔离。
- 宿主复用 V2 初始化、领码、加载、续票和释放接口。游戏界面通过通用视口能力处理布局。
- USB 调试影响下一次正常授权的会话，可按 [本地调试](local-debug.md) 传包。联机验收覆盖首帧、首份状态、观战、结算、关房和连续切换。
- 支持范围以目标 SDK、资源、服务和设备的实际验证为准。Web 示例可验证独立应用后台流程。
