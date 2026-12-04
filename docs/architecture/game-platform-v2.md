# 游戏平台 V2 当前架构

V2 控制层负责应用接入、游戏授权和实例生命周期。已安装的游戏模块处理各自规则。

## 系统和信任边界

```mermaid
flowchart LR
    H[App宿主 / H5业务入口] --> N[公开V2 SDK]
    H --> A[应用后台登录 / 业务玩法]
    N --> C[Go平台控制层]
    C --> A
    C --> M[gamecontract.Module]
    M --> B[游戏业务服务与存储]
    C --> D[gp_*控制表]
    C --> R[授权的ZIP元数据]
    N --> P[资源交付Core / 单活动Runtime]
    P --> Z[本次SHA的资源ZIP]
    M --> W[桌球专用Worker]
```

- 应用后台拥有外部用户登录、业务房间资格和整个玩法的开启/结束。Go 只认可已登记回调返回的身份，客户端 uid/roomId 不是授权证明。
- 控制层绑定 app/env/mg/room/user、SDK/包名、发布与房间代次，验证当前票并向已安装模块分派；它不解释桌球击球或五子棋棋盘规则。
- Core 负责当前授权资源的校验、缓存、启动和实际释放；V2 controller 负责登录 code、私有会话/ticket、续期和公开回调。宿主不取得 ticket 或 SS token，不管理下载信任配置。
- 游戏模块负责 Ensure/Hint/Snapshot/Execute/CloseRoom/Revision 及可选 Presence/Results/Scheduled/Realtime/Messages。接口定义见 [gamecontract/module.go](../../server/internal/gamecontract/module.go)。后台不通过 push_event 代替玩家命令。

HTTP DTO 在 [OpenAPI](../../contracts/game-platform-v2/openapi.json)，签名在[GP2规范](../../contracts/game-platform-v2/signing.md)，实时包络在[WSS契约](../../contracts/game-platform-v2/websocket.md)。整体部署/业务分层见[系统设计](system-design.md)和[控制层与业务层](game-control-business-layers.md)。

## 身份、隔离与存储

外部游戏房间 scope 为 `environment/app_id/mg_id/room_id`；用户 subject 由 `environment/app_id/uid` 形成内部隔离标识。外部 roomId 和 uid 为 opaque UTF-8，不能依赖字符串前缀解释身份。客户端只看到外部用户/房间，内部 subject/internalRoom 不作为公开业务参数。

当前 [control-schema.sql](../../server/internal/platform/control-schema.sql) 有七张控制表：

| 表 | 持久边界 |
| --- | --- |
| gp_applications | 应用、包名、回调、公开appKey、共享通信及独立会话加密密钥、启停/revision与release配对 |
| gp_games | 业务mgId、game_key、安装模块/版本、内容ID、游戏状态 |
| gp_application_games | 唯一应用×游戏×平台授权、最低SDK及当前ZIP URL/size/SHA；环境由数据库隔离 |
| gp_rooms | 外部scope到内部实例绑定、generation、open/closed和稳定关闭事实 |
| gp_sessions | 会话scope、票摘要、SS token密文、续期/撤销和并发version |
| gp_nonces | 已验签后台请求的防重放nonce，独立过期清理 |
| gp_server_request_receipts | 关房requestId、原文摘要与稳定结果的事务幂等收据 |

`gp_applications.document.games` 是历史可读字段，新授权不读取它；目录、load和续票均检查关系表。`gp_games` 登记模块也不等于应用获准。游戏业务表和历史内容分发 `hj_content_*` 各有自己的存储职责，不由控制层 migrate 顺带初始化。

环境由目标部署数据库隔离，不能让同库的关系表承担未定义的跨环境授权。`Store.Runtime` 保留环境检查，release_id 仅为历史兼容元数据，不再参与应用/会话准入或计算 epoch；模块 Ensure 使用已有房间 generation。切代先持久撤销全部应用旧会话并停止旧 Go/后台，当前没有持久全局维护状态或 maintain/resume 管理命令；不能用历史18表模型核对这套七表服务。

## 会话与资源选择

1. init 校验应用、appKey、环境、真实包名和 SDK 版本，列出模块已安装且应用获准的游戏；它不读取资源列，也不证明真实用户已登录。
2. 首次 session 重新检查游戏/关系/最低SDK，选择本次 `game.resource`，通过 get_sstoken、必要资料补查和 authorize_room(load) 核实身份与资格，绑定内部房间并创建加密会话。
3. SDK Core 验证该 HTTPS ZIP 的大小、SHA和 manifest/文件安全，创建新VM/场景；期间保持续票。ready 后用当前 ticket 连接 `/v2/ws`，等待首次权威状态。
4. refresh/reauthenticate 保留首次选择，响应可省略resource；不读取新资源、不换包。资源更新在下次新会话选择。关系撤销、最低版本、应用/游戏状态等授权限制仍会重新核实。

授权资源在 `gp_application_games`，当前只接受 Android/iOS。同库同游戏同平台共享当前资源，发布与新关系创建均锁相同 gp_games 行，防止新授权继承分歧资源。Core 只复用当次授权 SHA；直接资源失败不回退其他 SHA 或旧目录。决定见[ADR0009](adrs/0009-application-game-direct-resource.md)，实现行为见[Native V2](../integration/native-v2.md)。

新 Android/iOS 自报根 VERSION 的 M.F.B；最低版本按整数 M.F.B 比较，不按 SemVer 推导资源兼容。hash后缀旧SDK保留精确 catalog URL/channel 路由，历史 delivery.games 不再授权。runtime/resource请求版本、ZIP内版本、模块版本和桌球计算身份与公开SDK版本是独立轴。

## 续码操作错误与销毁确认

code 是应用签给 SDK 的短期凭证，SS token 在后台间流转，平台 ticket 只供 SDK 会话。服务器保存票摘要和有界恢复所需当前票密文，不存明文票；SS token 独立加密。双向共用一把HMAC通信密钥，平台会话加密密钥和应用JWT密钥各自独立；通信配置与9行原文以[签名契约](../../contracts/game-platform-v2/signing.md)为准。

普通refresh必要时调用update_sstoken并重新核实资料/房间资格；新code通过reauthenticate更新同一session。ticket最长两小时并取身份/资格较早期限。当前票过期和前票轮换恢复有最多60秒HTTPS窗口，前票不能登录WSS/操作。发布、应用、房间代次或撤销门禁不能由恢复窗口绕过。

Native `onError` 可表示单次非法命令/补码等操作失败，不能一律解释为整局终止；`gp_session` 的 failed/error_code 是SDK终态。需要code时只对原scope领码，30秒内未认证成功失败，迟到回调不得进入后继会话。

每进程只允许一个活动 controller/Core session/游戏Runtime。Cocos引擎和Native库可常驻，各次load有新VM和独立generation；旧异步、网络、下载和页面订阅不得改变新身份。destroy取消任务、尽力撤销会话并等待Core真实释放后才发onGameDestroyed；8秒超时只报错、保持占槽。删除View、固定延时或方法返回不构成释放证据，详见[运行层](v2-core-runtime.md)。

## 权威提交与整场关闭

WSS每次操作验证当前session/房间代次，并把已授权Access交模块；模块严格解码本游戏命令。平台 CommitGuard 与业务事务共享锁顺序和提交时校验，关房、定时写入、在途游戏命令不能在旧generation上提交成功。这里的定时写入指平台房间状态与期限推进；五子棋已生成结果的成长结算使用独立幂等任务事务，不依赖用户票或房间仍open，关房后仍应完成。

应用后台签名 room_close，关房收据、gp_rooms关闭事实、模块CloseRoom和会话撤销在事务边界收敛。相同requestId同文回放原结果、异文冲突；不同requestId重复关同一已关闭生命周期返回稳定关闭事实。room_info查询当前事实，not_found不等于closed。关闭无需已有用户load，物理socket可在事务确认后再断开。

单会话destroy不关闭共享玩法；应用后台须保存closing及恢复信息，再调用room_close并核实事实后收尾自己的实例。通用要求见[应用后台](../integration/application-v2.md#整个玩法关闭与恢复)。

## 模块、平台及未支持能力

平台依据安装的模块及应用授权提供游戏。桌球和五子棋各有独立规则版本，详见[游戏目录](../games/README.md)。

Harmony保留schema2 HAR和旧模型历史设备证据，但当前grant/resource仅Android/iOS的路径与HAR存在静态兼容疑点；当前release支持需独立核实，见[Harmony](../integration/harmony.md)。Descriptor枚举或历史probe切换不能证明新后端全端可用。

当前只支持同步认证/资格回调、目录、会话、关房和游戏模块操作。subscriptions=[]；不投递report/notify，不提供push_event、outbox dispatcher/replay/skip或全局maintain/resume。OpenAPI保留相关历史合同只为检索，不能被运行手册列为现行步骤。上线/排空使用当前操作手册，不能以文档补齐尚未实现的运维能力。

现有Native模块仍按两游戏固定组装；通用动态加载是尚未实施的目标，新增Native需求需改SDK并重新交付。


## 空闲连接检查与缓存边界

当前[空闲检查](../../server/internal/platform/idle.go)配合WSS每250ms循环：metadata/policy缓存最长750ms，同房revision缓存250ms，依赖的原始读取期限不会被滑动延长；同键读取合并，缓存项/在途记录受4096上限约束。上限是配置/实现边界，不是4096连接或并发容量的验收证明。

缓存只用于空闲检查，不缓存明文ticket或SS token，不以旧值作为异常回退。正常数据库/网络/调度下跨进程撤销约一秒内可见，但该时间不是放行命令的保证；命令仍现场鉴权，join等Admission单独取其必要SS token。发布/应用/实例变化以当前持久状态和提交围栏为准，不据旧完整模型推导存在全局maintenance开关。
