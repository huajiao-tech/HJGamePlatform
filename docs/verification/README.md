# 验证入口

验收记录应注明完整源码提交、实际 SDK、资源摘要、服务配置与设备。

| 范围 | 方法 |
| --- | --- |
| Web 体验 | [独立大厅](../../demo/standalone/README.md#验证三款游戏)覆盖双玩家开局、结算和关房 |
| 服务与数据库 | [服务验证](../../server/README.md#验证)、[V2 接入夹具](game-platform-v2-external-tests.md)、[结构校验](../delivery/game-platform-database-initialization.md) |
| 桌球计算 | [计算身份](../architecture/computation-identity.md)和[回归入口](../../tests/simulation/README.md) |
| 五子棋 | [模块与验证](../games/gomoku/platform-adapter.md) |
| 合成大西瓜 | [客户端构建和验证](../../cocos-watermelon/README.md)、[本地 Go 服务](../../watermelon-server/README.md) |
| 原生宿主 | 设备验证、[示例宿主](../integration/demo-host.md) |

按实际运行的范围记录验证结果。构建、应用授权、真实资源加载和设备行为分别核对。
