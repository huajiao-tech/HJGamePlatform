# 五子棋 Cocos 工程

[HJGamePlatform](../../README.md) 内置的双人联网五子棋。双方在 15×15 棋盘上轮流落子，先在任一方向连成至少五子的一方获胜。

[从大厅试玩](../../demo/standalone/README.md#准备环境) · [玩法规则](../../docs/games/gomoku/spec.md) · [服务端模块](../../server/internal/games/gomoku/)

本目录包含五子棋的 Cocos 场景、交互和素材。入口场景、schema 4 资源版本和最低 SDK 版本见 [game.config.json](game.config.json)。平台侧的房间、身份和成长数据职责见[五子棋 V2 适配](../../docs/games/gomoku/platform-adapter.md)。

在本目录安装锁定的 npm 依赖。从源码根目录执行以下命令。

```sh
./hjgame doctor --config games/gomoku/game.config.json --platform all-native
./hjgame build --config games/gomoku/game.config.json --platform all-native --variant release
```

资源构建独立于宿主。使用目标 SDK 和统一平台登记的资源完成联机、结算、关房与切换验证。
