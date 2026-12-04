# 游戏目录与支持范围

平台管理授权、会话和实例。各游戏定义自己的规则、参与状态及结算。

| 游戏 | 自部署示例编号 / gameId | 当前实现 | 文档 |
| --- | --- | --- | --- |
| 桌球 | `20000001` / `billiards` | Go 房间业务与 C++ Worker，客户端使用配套计算身份 | [玩法](billiards/spec.md)、[架构](billiards/architecture.md)、[协议](billiards/websocket-contract.md)、[工程](../../game/README.md) |
| 五子棋 | `20000002` / `gomoku` | Go 裁决和成长结算，按应用隔离账号 | [玩法](gomoku/spec.md)、[平台适配](gomoku/platform-adapter.md)、[工程](../../games/gomoku/README.md) |
| 合成大西瓜 | `20000003` / `watermelon` | Cocos 客户端计算棋盘，Go 校验提交并结算 | [玩法](../../cocos-watermelon/docs/gameplay-rules.md)、[平台适配](watermelon/platform-adapter.md)、[工程](../../cocos-watermelon/README.md) |

三款游戏均有[独立 Web 大厅](../../demo/standalone/README.md)示例。接入原生宿主时，按目标制品、应用×游戏×平台授权和设备验证判断可用范围。按[应用 V2](../integration/application-v2.md)接入宿主，按[新增游戏](../development/new-game.md)扩展模块。
