# V2 WSS 通用包络与私有原生桥

本页定义游戏平台共享认证、scope和消息路由。游戏业务payload分别见[桌球](../../docs/games/billiards/websocket-contract.md)、[五子棋适配](../../docs/games/gomoku/platform-adapter.md)；桌球mode、shot、球杆姿态及操作ID格式不能成为其他游戏的强制字段。

对应实现：[HTTP/WSS入口](../../server/internal/platform/http.go)、[会话服务](../../server/internal/platform/service.go)、[模块接口](../../server/internal/gamecontract/module.go)。宿主使用公开GamePlatformV2门面，不自行拼ticket、URL或私有桥。

## 网络入口与时限

SDK从配套环境表读取与HTTPS同源的`wssEndpoint`，路径固定`/v2/ws`，不带query、fragment或编码路径别名。V2进程不会把`/ws`、V1 token或旧独立游戏鉴权自动转为V2。

服务端握手预算三秒；升级后五秒内必须认证。客户端消息上限16KiB，服务端每15秒发Ping，Pong/消息维持35秒读期限；写预算五秒。连接数受配置限制。无Origin的Native请求可用；与当前TLS Host精确同源的Origin可用，其他Origin必须命中明确允许列表，不信任Forwarded来放宽它。

首包示例：

```json
{"type":"auth","requestId":"req-1","hostContract":2,"sessionId":"private-session","token":"private-ticket","clientId":"sdk-client-id"}
```

requestId为1–128个`[A-Za-z0-9_.-]`字符，hostContract必须为2。auth不混入roomId/matchId/command/cue。SDK持有的session和ticket已绑定用户、app/env/mg/room、包名/SDK、clientId及房间/发布代次；auth里的clientId不授予新身份，服务端使用会话中可信clientId。

同连接再次auth只能是同一session/scope。不能靠重新auth跨应用、用户、房间或游戏。非法/未知字段、重复JSON键、尾随JSON及非法UTF-8均拒绝。

## 服务端公共包络

服务端响应包含`type`、`requestId`、`protocol:2`、`hostContract:2`、`serverTimeMs`。主动广播requestId可为空；桌球实时姿态保留实际产生时间，不因排队重放刷新TTL。

| type | 通用字段 | 语义 |
| --- | --- | --- |
| authenticated | userId、roomId、matchId、revision、expiresAt、mode | 票认证成功；mode是所选模块Hint的JSON，不固定为桌球物理字段 |
| state | roomId、matchId、revision、state | 模块给出的权威状态；state内部结构归游戏 |
| ack | ack | 模块返回的操作收据，结构归游戏；不替代独立state |
| result | roomId、result | 可选Results模块的持久结果 |
| error | code | 平台或模块错误名称 |
| 模块专有消息 | 模块定义 | 只在对应可选接口和白名单下提供 |

认证后立即发送首份state。SDK启动必须同时等待场景ready、认证连接和首份权威state；authenticated本身不代表已入座、准备或开局。

`expiresAt/serverTimeMs`为Unix毫秒。WSS外层protocol=2、hostContract=2、HTTP接入V2、游戏Hint/规则版本和桌球计算身份是不同轴。当前桌球Hint含完整物理mode；五子棋Hint为`{"gameRuleVersion":1}`。客户端由选中游戏解释Hint，不用桌球版本检查拒绝其他游戏。

## 客户端消息与模块路由

```json
{"type":"watch","requestId":"req-2","hostContract":2,"roomId":"application-room"}
```

watch/sync用于观察、恢复已有状态和席位，不自动占座。roomId必须匹配认证scope，不得额外带command；game state和席位恢复语义归模块。result额外带模块自己的matchId，只有实现Results的模块才支持。

游戏命令的公共外形为：

```json
{
  "type": "command",
  "requestId": "req-3",
  "hostContract": 2,
  "command": {"kind":"join","roomId":"application-room"}
}
```

这是包络示意，不是可直接发送到所有游戏的完整join。模块严格解码command原始对象，并定义额外必需身份、版本、revision、幂等ID及操作字段；控制层只提取kind/roomId并保持Raw，检查目标roomId与scope，将可信Access传入模块。桌球所需matchId/operationId/turn等见其业务契约，五子棋所需instanceId/row/column等见其适配；不能通过放宽模块字段来模拟兼容。

命令成功发送ack后另发当前state。ack只确认权威操作处理结果，画面/玩法依最新state；Native completion又只是本地桥接受，三者不是同一确认。

非auth消息不得附sessionId/token/clientId；不能通过任何payload改变app/env/mg/user或房间代次。每次受保护操作重验票和实例，关房提交屏障还会拒绝在途旧generation写入。

可选接口提供以下扩展：

- Realtime：例如桌球cue_pose，带roomId/cue且需对应peer；姿态是有界展示流，不是通用操作收据或Worker计算。
- Messages：例如五子棋growth/settlement查询，类型由模块白名单决定，用户取当前Access，不信任payload另给身份。
- Streams：`game_message` 携 `roomId/payload`，不能同时带外层 `matchId/command/cue`；模块严格验证 payload。输出为 `game_event`，含当前 `roomId`、模块 `payload` 与发送时 `serverTimeMs`。逐连接保存展示游标，仅成功写入后推进；auth、显式 watch/sync 重建基线，断开释放订阅。未实现 Streams 的模块拒绝此类型，旧消息不得夹带 payload。

Streams 每连接最多接收 20 次 game_message/秒；每 100ms 至多发送两条、每条 payload 不超过 256KiB。发送前重验当前会话和房间，超时/撤销不继续投递。该通道承载模块允许的瞬时订阅、成员租约保活和定向展示；投放、入座、模式等玩法写操作仍走 command 与事务收据。大西瓜的 `heartbeat` payload 只带 `kind/matchId`，续租不重置展示游标；显式 sync 才重建基线。watch_player、本人状态及观战白名单见[适配](../../docs/games/watermelon/platform-adapter.md)。

未安装的扩展返回不支持，不把桌球cue、两座或物理mode伪造给其他游戏。真实第二游戏是gomoku；lobby-probe仅为历史/测试模块，不是当前第二生产游戏。

## 续期、撤销与关闭

SDK通过HTTPS refresh/reauthenticate换取新票，保持初选资源和scope；收到新票后关闭旧WSS，用同一可信clientId新建连接、认证并同步。旧socket迟到回调按本地generation丢弃，不污染新会话。

当前票过期最多60秒可走HTTPS恢复；票轮换响应丢失时，前一票在最多60秒短窗可取回同一当前票，不能长期继续轮换、登录WSS或执行命令。服务器保存摘要和用于短窗恢复的当前票密文，不保存明文票。应用/游戏/SDK限制、release与房间generation、撤销均优先于恢复窗口。

失去认证时，error可要求needs_auth，连接最多给30秒认证恢复；room_denied在WSS上收敛为game_closed并关闭。常见错误还包括invalid_argument、identity_mismatch、app_disabled、game_not_allowed、upgrade_required、capability_unsupported、rate_limited及upstream_unavailable。游戏自己的错误由模块给出，宿主不能把所有错误都当作无限补码。

destroy尽力撤销session并真实释放本地Runtime/VM，它不关闭整间外部房间、不伪造成功离座或结果。显式退座走游戏允许的命令；断网/销毁后的席位由模块自己的离线策略收敛。整个玩法结束由应用后台签名room_close，平台以事务和generation拒绝旧会话及在途提交。切游戏先等真实onGameDestroyed，不复用旧票、操作或回调。

## Native ↔ Cocos私有桥

入口`gamePlatformV2.dispatch`接收`{schema:2,type,context,payload}`；type为load/ticket/command/sync/destroy。context固定七字段：generation、environment、appId、mgId、roomId、userId、sessionId；mgId为十进制字符串，generation为进程安全递增整数。

load携SDK已校验的私有NetworkConfig。后续消息必须完整匹配当前context；Cocos回调使用schema2和相同七字段，旧context丢弃。桥不提供公开取票、越权切scope或任意URL接口。命令发送completion仅说明桥接受，业务成功等待权威回调。

当前Android/iOS用Core新VM/真实释放屏障，Harmony仍是不同HAR链路且当前授权兼容待核实，见[运行层](../../docs/architecture/v2-core-runtime.md)与[Harmony边界](../../docs/integration/harmony.md)。
