# 桌球 Cocos 工程

[HJGamePlatform](../README.md) 内置的双人八球游戏。玩家击打白球，让己方球组的目标球入袋，清完球组后按规则打进 8 号球获胜。

[从大厅试玩](../demo/standalone/README.md#准备环境) · [玩法规则](../docs/games/billiards/spec.md) · [服务端模块](../server/internal/games/billiards/)

本目录包含桌球的 Cocos 场景、交互和素材。按 [game.config.json](game.config.json) 构建 schema 4 客户端资源，联机击球由服务端的 C++ Worker 计算。

按[开发环境](../docs/development/environment.md)准备 Creator、Node 和目标平台工具链。先在当前目录执行 `npm ci`，再从源码根目录运行以下命令。

```sh
./hjgame doctor --config game/game.config.json --platform all-native
./hjgame build --config game/game.config.json --platform all-native --variant release
```

目标 SDK、Go 平台、桌球 Worker 和资源包应使用各自的制品记录核对。资源登记见[独立应用接入](../docs/integration/application-v2.md)。

构建前安装 WASI SDK 27.0 并设置 `WASI_SDK_PATH`，桌球 Bundle 使用 C++ 编译的 WebAssembly。
