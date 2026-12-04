# 五子棋平台适配

五子棋当前通过 `game-platform-server`、统一 `/v2/ws` 和 Native V2 容器接入。权威玩法和成长仍由 `server/internal/gomoku` 提供，`server/internal/games/gomoku` 只适配平台作用域、生命周期及消息，不调用桌球 Worker，不改变五连、托管或奖励规则。

应用接入和签名、会话创建、授权资源选择以[应用 V2 接入](../../integration/application-v2.md)为准；公开 SDK 的加载、续期、销毁与切换见[Native V2 接入](../../integration/native-v2.md)。本页只补充五子棋差异。玩法和表现分别见[玩法规格](spec.md)与[界面规格](ui.md)。

模块声明、应用登记、资源和设备分别验证。使用[公开部署示例](../../../server/deploy/compose/README.md)接入自己的宿主。

## 模块与能力

[五子棋模块](../../../server/internal/games/gomoku/module.go)声明 `gomoku:1`，默认平台为 Android、iOS 和 Harmony。[独立大厅](../../../demo/standalone/README.md)的 `-standalone` 模式另外装配 Web 支持。每个平台仍需应用授权、匹配的资源和运行验证。

模块按应用登记授权；是否可加载由平台的应用登记、游戏授权、资源和身份校验决定。五子棋保存平台的 `gpu2-` 玩家主体，由 `environment/appId/UID` 唯一确定；同名外部 UID 在不同应用或测试/正式环境中分别保存玩家身份、成长和结算。外部 UID 不再受五子棋内部 ID 字符集限制。Snapshot、历史结果及踢人指令在模块边界转换外部 UID，内部主体不下发客户端。

[游戏配置](../../../games/gomoku/game.config.json)锁定 `gomoku-v1` 适配器、`assets/scenes/Gomoku.scene` 与三项能力：`cocos.lifecycle:1`、`cocos.audio:1`、`game.gomoku.session:1`。该适配器不是普通新游戏的 Native 白名单。默认 Core 模板没有桌球预测或五子棋网络能力，新增能力须升级匹配的 SDK 和宿主。

游戏使用 Cocos 标准 WebSocket。Android 和 iOS 使用配套的五子棋能力与音频制品；Harmony 使用配套 HAR、标准 Cocos WebSocket 和 Bundle 内的 AudioSource/AudioClip。音量、隐藏和销毁遵守宿主约定。

## 房间映射与生命周期

| 标识 | 当前含义 |
| --- | --- |
| `environment/appId/mgId/roomId/userId` | 来自已经认证的平台会话；`roomId`为应用外部房间，由接入方生成 |
| 内部房间键 | 平台按环境、应用、业务游戏、外部房间和房间 generation 生成 `gpr2-` 键，不暴露给宿主；不同应用、游戏或代次分开保存 |
| 五子棋 `instanceId` | 适配器由平台 `RoomGeneration+1` 派生并校验的十进制字符串 |
| `matchId` | 五子棋权威服务生成的 `m-` 加 32 位小写十六进制单局标识；首次等待房间已有初始标识，完成结果后的成功再开生成新标识 |
| `membershipId` | 每次入座生成的成员实例；踢人和连续再开换色以它作为身份围栏 |

[平台身份](../../../server/internal/platform/identity.go)和[五子棋适配](../../../server/internal/games/gomoku/module.go)管理作用域映射。Execute 校验外部房间与实例代次后访问业务房间。房间写入受平台控制行锁约束，结算任务遵循幂等语义。

关闭只影响相符内部房间与代次；活动比赛生成 `status=cancelled, reason=instance_closed`，清席关闭，不产生奖励任务。已完成结果和待结算任务保留。该行为与玩家 `leave` 判负、队长 `end_game` 平局不同。

当前服务单进程运行，房间广播在进程内；事务与结算可并发并不表示可以直接增加副本数。横向扩容需要明确房间路由和跨进程事件。操作账本尚无自动归档，容量与保留策略需单独评估。

## V2 会话与私有桥

通用包络、鉴权、作用域限制和网络期限见[平台 WSS 契约](../../../contracts/game-platform-v2/websocket.md)，公开宿主不直接拼接票据或私有消息。[Session.ts](../../../games/gomoku/assets/scripts/Session.ts)要求 `hostContract=2`、`module=gomoku`，端点精确为 `/v2/ws`；线上使用 WSS，回环开发才允许 WS，不接受 URL 用户名密码、query 或 fragment。

SDK 私有传入 `sessionId/ticket/clientId` 和完整作用域。认证后返回的外部 userId、roomId 必须匹配；票据的 `expiresAt` 为 Unix 毫秒。认证本身不报告游戏已经连通，首份有效权威 state 才成为 connected 基线。票据接近到期时向 SDK 请求续期；当前实现提前量为剩余期限的三分之一、最多 60 秒。凭证只保存在运行进程内，不进入日志、URL、持久化偏好或资源包。

[PlatformBridge.ts](../../../games/gomoku/assets/scripts/PlatformBridge.ts)处理统一 `platform` 消息 `load/ticket/command/sync/destroy`，context 绑定 generation、environment、appId、mgId、roomId、userId、sessionId；迟到旧作用域消息拒绝。`ticket` 只更新当前会话凭证，不允许换账号、房间或实例。销毁停止 Session、Socket、监听、音源和异步回调，完成 Runtime 释放确认后才可加载另一游戏。

公开宿主状态、准备、加入等指令由 SDK 映射。五子棋的私有桥当前支持 `app_common_self_in` → join/leave、`app_common_self_ready` → ready、`app_common_self_playing` → start；也支持下表列出的精确游戏命令。桥接受本地发送不等于权威服务成功，结果仍需 ACK 和 state。

[Host.ts](../../../games/gomoku/assets/scripts/Host.ts)与 [Gomoku.ts](../../../games/gomoku/assets/scripts/Gomoku.ts)承接生命周期和状态提示。当前还保留游戏的 `credential-required`、`match`、`settlement`、`exit-complete` 事件，以及带 requestId 的显式离座结果 `left`。公开 V2 宿主应按共用 SDK 生命周期处理，不以旧 `GomokuCapability.configure(endpoint, roomId, instanceId, token)` 或旧 host-demo 作为当前初始化示例。

## 五子棋命令与读取消息

外层包络为 `hostContract=2/protocol=2`，五子棋 `gameRuleVersion=1` 和 `growthRuleVersion=1` 是独立版本轴。当前模块的 Hint mode 为 `{"gameRuleVersion":1}`，不使用桌球 physics/table/simulationId。

写操作使用 `command`，五子棋主体仍含实例围栏，例如：

```json
{
  "type": "command",
  "requestId": "g-2",
  "hostContract": 2,
  "command": {
    "roomId": "room-1",
    "instanceId": "1",
    "matchId": "m-0123456789abcdef0123456789abcdef",
    "operationId": "m-0123456789abcdef0123456789abcdef.01234567-89ab-4def-8123-456789abcdef",
    "expectedRevision": 12,
    "turnId": 1,
    "kind": "select",
    "row": 7,
    "column": 7
  }
}
```

示例只展示契约形状；标识、revision 和 turn 必须取当前会话权威状态。所有写操作都有 roomId、instanceId、matchId、operationId、expectedRevision，存在回合时附当前 turnId；operationId 为本局 matchId 加点号与小写 UUID。

| `command.kind` | 附加字段与效果 |
| --- | --- |
| `join`、`start`、`leave`、`cancel_autoplay` | 无额外业务字段；分别执行入座、队长开始、明确离座、取消托管，不相互隐含 |
| `ready` | `ready:boolean`，只设置本人准备 |
| `kick` | `targetUserId`、`targetMembershipId`；不能只按座位移除 |
| `select` | `row`、`column`、当前 `turnId`，预选未落子 |
| `commit_move` | 同一坐标、当前 `turnId`、当前 `selectionId`；无预选不接受确认 |
| `end_game` | 无额外业务字段；仅当前已入座队长在 `starting/turn` 可用，作用于整局；结果为 `completed/captain_end_draw`，无赢家或胜利线，双方基础各 +2 |

读取通过外层 type 发送，不能藏在 command 或载荷中改用户：

| 外层 `type` | 作用域与响应 |
| --- | --- |
| `watch`、`sync` | 带外部 `roomId`，读取完整 state 并续 Presence，不自动占座；当前 V2 不使用独立服务的 `enter` |
| `result` | 带 `roomId`、`matchId`；只允许读取本人参与的冻结历史结果。观众可从当前 state.result 查看本房终局，不能越权读历史结果或成长 |
| `growth_get` | 不带 roomId/matchId，返回当前认证账号的 `growth`，不可指定其他用户 |
| `settlements_get` | 不带 roomId/matchId，返回本账号最多 50 个未展示结算 matchId，包含 pending，用于重进恢复 |
| `settlement_get` | 只带 `matchId`，返回本人该局 `pending/settled` 凭证 |
| `settlement_seen` | 只带 `matchId`，仅 settled 标记展示完成；不删除结果或流水、不改变奖励 |

上述读取命令经模块消息端口处理，身份取自认证上下文。外层鉴权、保活和连接限制见 [V2 WebSocket](../../../contracts/game-platform-v2/websocket.md)。

### 幂等、竞争和异常

ACK 只含 `operationId`、`acceptedRevision`，新开局可附 `nextMatchId`，不含棋盘；画面只接受完整 state。客户端串行写操作并合并快速选点。请求结果不确定时，沿用同一个 operationId 和原始参数重发，不能以新 revision 改写同一操作。账本保留原收据，重试同时返回当前状态。ACK 到达但 state 未到达时同步或重试；只有状态至少达到 acceptedRevision，才能解除下一手的状态依赖。

`end_game`、调度与行棋共用房间锁和幂等账本，先推进到期动作。到期已经五连、满盘或托管结束时不能覆盖原结果。旧 revision 先同步；旧 match 或旧成员快照不能结束新局。确认框绑定打开时的 matchId/membershipId，确认时允许普通换手，但重新核对队长和阶段。终局与双方结算任务在同一事务落库，断线或重复操作不能重复发奖。

`end_game` 仅在当前局和成员身份校验通过后关闭比赛，并按对应规则产生 `captain_end_draw`。对局和资源须使用支持该指令的服务端与 Bundle。

游戏错误包括 `invalid_request`、`not_found`、`forbidden`、`stale_state`、`operation_expired`、`conflict`、`invalid_phase`、`game_closed`、`room_full` 和 `target_changed`。遇暂时故障先同步再判断是否重试原操作；凭证过期按 SDK 会话恢复。

## 成长与持久化

`gomoku_rooms.document` 保存完整玩法快照，`gomoku_operations` 保存幂等操作；终局事务写唯一 `gomoku_results` 和双方 `gomoku_settlement_jobs`。后台逐任务事务锁定账号及比赛结束日额度，写唯一 `gomoku_settlements`，同时更新总杯/成长版本、日桶/日桶版本和任务状态。任务失败整笔回滚，延迟 5 秒重试；零奖励也写凭证。查询、重连、换设备和重复结果不发奖。V2 账号键为 `SHA-256(tenant + ":" + gpu2主体)`；独立部署使用 `platform` 存储命名空间；同名外部用户仍按应用隔离。

基础奖励、日额度和段位以[玩法规格](spec.md#成长与奖励)为准。当前快照由 `growth_get` 单独读取，历史凭证带该次 before/after 和奖励；客户端按成长版本、业务日、日桶版本防旧响应覆盖。[State.ts](../../../games/gomoku/assets/scripts/State.ts)维护这一合并边界。结果授权、成长读取、结算查询及展示确认都使用同一个认证主体；跨应用同名 UID 无权读取对方结果或确认对方结算。外部踢人目标以与登录相同的主体算法转换，即使目标已离座，原操作重试仍可命中幂等回执。

成长存储以平台内部主体为键，对外按认证用户读取。

五子棋的数据库结构和已启用模块一起由 `verify-runtime-schema` 校验。迁移已有库前先备份、停写并核对实际表结构及自增计数，使用适用于目标结构的迁移脚本。

## 验证与本地工具

当前游戏工程入口为 [games/gomoku/README.md](../../../games/gomoku/README.md)。通用工程、SDK、资源构建和 USB/TEST 区别见[开发入口](../../development/README.md)及[本地调试](../../development/local-debug.md)。构建资源不会自动上传、更新平台资源记录或部署服务；双端资源、精确 SDK、真实身份、下载、切换与释放分别留证。

从源码根目录运行游戏测试和构建工具检查。类型检查使用实际导出的 Creator 工程：

```sh
npm --prefix games/gomoku ci
npm --prefix games/gomoku test
python3 scripts/test-dynamic-tooling.py
python3 scripts/test-dynamic-runtime-compatibility.py
node scripts/typecheck-gomoku.cjs "/绝对路径/导出的Creator项目"
```

通过[独立大厅](../../../demo/standalone/README.md)验证五子棋 V2 的加入、开局、落子、终局和关房。真实数据库测试使用隔离 MySQL，覆盖结算、权限隔离及结构升级与回退。
