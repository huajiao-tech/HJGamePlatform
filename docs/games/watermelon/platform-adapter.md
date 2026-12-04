# 合成大西瓜的平台接入

模块和内容标识均为 `watermelon`。自部署登记示例使用游戏编号 `20000003`。部署方为自己的应用配置游戏登记、逐平台授权、最低 SDK 版本及匹配的资源 ZIP。浏览器可通过[独立大厅](../../../demo/standalone/README.md)体验；宿主接入见[应用 V2 接入](../../integration/application-v2.md)。

## 运行组件

| 组件 | 职责 |
| --- | --- |
| [Cocos 游戏](../../../cocos-watermelon/README.md) | 在 Bundle 中以固定步长计算本人棋盘，提交动作及棋盘快照，播放观战画面 |
| [Go 大西瓜模块](../../../server/internal/games/watermelon/module.go) | 管理房间、身份、比赛与成员，校验动作顺序、期限和提交状态 |
| [Go 业务及 MySQL](../../../server/internal/watermelon/game/client_simulation.go) | 提交已接受的快照、操作收据和结果，按房间版本隔离并发写入 |

Go 按已接受的状态结算，并限制动作、快照形状、序号和时间。物理计算由客户端完成，服务器不逐帧重算。大西瓜模块使用 Go 和 MySQL。[单机部署](../../../server/deploy/compose/README.md)中的 C++ Worker 仅处理桌球。

## 身份与房间

应用后台分配外部游戏房间，参与者共用该实例。每局以 `matchId` 隔离动作、棋盘和结果。需要指定初始房主时，应用保存实例开启者，通过签名资格回调提供 `room_context`，见[初始化上下文](../../integration/application-v2.md#可信房间初始化上下文本分支扩展)。

单人和多人由房主显式开局；全部结束后可进入下一局。离开、退出 SDK 和应用后台关闭整场玩法有各自的生命周期。规则和操作见[玩法规格](../../../cocos-watermelon/docs/gameplay-rules.md)。

## 会话与游戏流

客户端通过 V2 会话加载已授权的资源。连接地址由 `POST /v2/sdk/session/connection` 返回；网关转发示例见[单机部署](../../../server/deploy/compose/README.md)。同一会话续票保持初次选择的资源。

房间状态声明 `authority=client`、`gameRuleVersion=5`、`checkpointSchema=3`、`presentationVersion=4` 及 `coreId`。外层消息格式和授权规则见 [V2 WebSocket](../../../contracts/game-platform-v2/websocket.md)。

- 玩法动作使用 `command` 和操作 ID。未知提交按原 ID 和内容重试；ACK 确认的是已接受的操作。
- 客户端通过 `game_message` 提交本人的 `checkpoint`，包含 `matchId`、`stateSeq`、`includedActionSeq`、`tick` 和 `state`。`checkpoint_ack` 返回确认的状态序号。
- 本人通过 `self_board` 恢复。授权观众使用 `watch_player` 选择对象，接收带 `subscriptionId` 和 `targetUserId` 的 `watch_board`。该流可以包含所选玩家确认的基线状态及动作；公开比分不附带所有玩家的棋盘。服务端在发送时校验订阅权限。
- `committedTick` 给出可播放的确认进度。同一连接续票且返回 `streamRetained` 时可继续播放；新连接、换局或增量缺失时按基线恢复。终局比分与观战播放进度分别更新。

## 构建与验证

按[游戏工程](../../../cocos-watermelon/README.md)构建，保持资源清单、SDK Runtime 与实际宿主配对。模块声明 Web、Android、iOS 和 Harmony，发布某一组合前应使用对应制品验证领码、开局、动作确认、恢复、结果与释放。

独立开发服务使用[本地接口](../../../watermelon-server/PROTOCOL.md)，便于调试棋盘和连接。本地身份仅用于回环开发环境。
