# 应用后台 V2 接入

本页面向接入游戏平台的应用后台、App 和 H5。自部署服务及配套资源参见[独立大厅](../../demo/standalone/README.md)和[单机部署](../../server/deploy/compose/README.md)。

业务平台接入复用同一套登录、房间生命周期和 Native 容器，游戏规则与网络由游戏 Bundle 直连统一服务。新游戏模块如何开发见[新增游戏](../development/new-game.md)；大西瓜差异及开发分支状态见[公共房适配](../games/watermelon/platform-adapter.md)。可信初始化和定向流已落入代码与契约；目标环境需配套服务、授权、资源与匹配 SDK，实际可用性由该环境的完整链路和设备证据确认。

## 分工与接入准备

直接资源准入覆盖 Android、iOS、Harmony 和 Web：每个应用×游戏×平台独立授权，使用规范 M.F.B 客户端版本及 `host_contract=2`，签名目录查询不依赖旧 `combinations`。首次 session 返回该授权的 `game.resource`，续票保持初始选择。Web 接入方自行核验并加载其发行资源；Native ZIP 校验规则不变。共享环境必须先部署并验证完整 Web 兼容版本，再登记 Web 授权（包括 disabled 行），旧实现会因 Web 行拒绝读取该应用的全部授权。
大西瓜使用模块 `watermelon/1`。接入方在创建玩法时保存开启者，资格回调根据已保存的身份提供可信初始化信息。固定果园图片随游戏 Bundle 交付。

| 参与方 | 负责的边界 |
| --- | --- |
| 平台管理员 | 应用、真实包名、回调/密钥、游戏和模块登记，应用×游戏×平台授权、资源及部署配套 |
| 应用后台 | 登录态领 code、身份资料与房间资格回调；开启业务玩法；保存关闭意图和处理关房恢复 |
| App 宿主 | 登录网络栈、公开 appKey、SDK/controller、View、补码、切换及退出 |
| H5（如有） | 业务入口、页面订阅及公开业务身份；不持有后台密钥、SS token 或平台 ticket |
| Go 控制层 | 应用/包名/版本准入、会话、身份隔离、房间生命周期、资源选择及模块路由 |
| 游戏模块 | 该游戏的座位、准备、对局、命令、结果及业务持久化 |

平台管理和数据库入口见[V2 自部署](../../server/README.md#v2-自部署配置)及[数据库初始化](../delivery/game-platform-database-initialization.md)。控制层有七张表，唯一业务游戏授权来自 `gp_application_games`，不是 `gp_applications.document.games`。新授权需要准确的 `(app_id,mg_id,platform)`、最低 SDK 版本及资源元数据；客户端缓存和目录展示不能授予业务权限。

接入方需提供目标环境的应用登记、真实包名、应用登录入口、可访问的 HTTPS 回调、双方签名密钥及游戏房间语义。服务器不根据客户端传来的用户或房号直接放行私密房。

## 一次接平台与每次接游戏

| 接入层次 | 应完成的内容 | 新增普通游戏时的变化 |
| --- | --- | --- |
| 应用后台 | 登记应用/包名/密钥，实现登录态领 code、同步回调、业务实例及可靠关闭 | 配置游戏准入和应用×游戏×平台授权；按玩法补充可信初始化数据 |
| Native | 安装通用 SDK/Core、真实容器，接登录领码、补码、公开状态与真实释放 | Runtime 能力已满足时复用现有 controller，不增逐游戏网络/音效 Bridge |
| H5（如有） | 展示业务目录，发起开启/结束，按完整实例身份订阅 Native | 展示服务端新目录项和业务文案，不维护 mgId→资源地址或硬编码游戏名单 |
| 游戏平台 | 已安装模块、游戏登记、授权资源、最低 SDK 和运行能力 | 安装新规则模块及完整 Bundle；不能只往数据库添加一个游戏名 |

接平台时交接应用/环境、双端真实包名、回调 URL、密钥用途、业务实例生成/关闭规则及配套 SDK；接游戏时另交接已登记 mgId、内容 gameId、模块版本、双端资源摘要、最低 SDK 和实际开放策略。全部敏感值由受控配置保存，本页不提供可复制的测试密钥或生产凭据。

## 业务身份

| 参数 | 语义 |
| --- | --- |
| appId | 平台分配的八位十进制字符串，范围 10000000..99999999 |
| appKey | `pk_` 前缀公开应用标识，从宿主可信配置或登录态校验后的业务响应取得；不是后台通信密钥 |
| environment | `test` 或 `prod`，应用与平台进程的环境必须一致；两环境独立登记、存储和验收 |
| userId / uid | 应用认可的 opaque UTF-8 用户标识，最多200字节；必须与 code 兑换结果一致 |
| mgId | 已登记的正 signed-int64 游戏 ID；HTTP/JSON/ArkTS 使用规范十进制字符串，Android long、iOS int64_t |
| roomId | 应用分配的游戏房间标识，最多128个 UTF-8 字节；不能用直播间号替代本应独立的玩法实例 |
| code | 应用后台通过真实登录态签发的短期凭证，最多8192字节；不复用其他平台凭证 |
| language | 当前公开 Native API 仅支持 `zh-CN`，其他值返回2014 |

应用和游戏房间以 `environment + app_id + mg_id + room_id` 隔离，用户以 `environment + app_id + uid` 隔离；同一业务玩法的参与者使用同一个 roomId。应用自行维护直播房、订单或活动与游戏房间的映射，Go 不解析其中业务前缀。

默认 `room_policy=authenticated_app_user` 允许该应用内已认证用户。私密准入使用登记的 `authorize_room`：应用后台核实其真实资格，并在关闭、撤权或实例改变后拒绝旧目标。

## 公共房实例与用户退出

同一玩法的参与者与观众共用一个 `roomId`。应用后台在创建新玩法时分配新的实例标识，并维护业务房间与游戏房间的映射。局内 `matchId` 由游戏模块维护。

单用户退出或断线时清理其会话，游戏按自身离线期限收敛。应用后台决定整场玩法结束的业务条件，并在条件成立后对精确实例调用[关房接口](#整个玩法关闭与恢复)。

## 登录态领 code 与四个同步回调

平台不定义应用自己的 GetCode URL。应用从登录上下文确定 uid，核实目标游戏、房间和业务资格后签发 code。公开 appKey 可以一同交给 Native；签名密钥、SS token 和平台 ticket 均不随此响应下发。

平台调用登记的精确 HTTPS URL；下表路径只是接口角色，不要求应用使用固定前缀。全部是签名 POST JSON，请求对象没有额外 `data` 包装。

| 回调 | 请求字段 | 成功 `data` |
| --- | --- | --- |
| get_sstoken | `code` | `ss_token`、Unix毫秒 `expire_date`，可附完整 `user_info` |
| update_sstoken | `ss_token` | 新 `ss_token`、Unix毫秒 `expire_date` |
| get_user_info | `ss_token` | `uid`、`nick_name`、`avatar_url`、`gender` |
| authorize_room | `uid`、`ss_token`、`mg_id`、`room_id`、`action` | `allow`、Unix毫秒 `expire_date` |

成功包络形如：

```json
{"ret_code":0,"ret_msg":"success","data":{"allow":true,"expire_date":1893456000000}}
```

资料四字段必须齐全且非 null；显示字段可为空，gender 限 `""`、`male`、`female`。`get_sstoken` 可整体省略 user_info，平台随后补查 `get_user_info`；不能把 `nickname/avatar` 等旧拼写当作本接口字段。完整限制以 [OpenAPI](../../contracts/game-platform-v2/openapi.json) 和[当前 DTO](../../server/internal/platform/contract.go)为准。

`authorize_room.action` 为 `load`、`refresh` 或 `join`，业务拒绝使用 HTTP200、ret_code=0、allow=false。返回过期时间必须在未来；Go 取回调期限、SS token 期限和两小时房间授权上限的较早值。凭证失败使用 HTTP200 业务包络：2008 为 code_invalid，2009 为 code_expired，或 sdk_error_code=1005 要求新 code；2015 为限流。其他非零码、非2xx、坏包络和超时按上游故障处理，不依赖任意自定义错误透传。

每次兑换及必要资料/资格查询共享三秒平台预算。回调不跟随重定向，默认拒绝私网地址；确需内网入口时由平台管理员配置明确网段与 TLS 信任。可信资料服务故障不能伪造资料成功，暂时失败也不能一律解释为用户应重新登录。

### 可信房间初始化上下文（本分支扩展）

此前发布基线的 `authorize_room` 成功对象只有 `allow/expire_date`，模块 `Access` 没有开启者信息。本分支已补充以下后台与模块契约，实现大西瓜“开启者自动成为初始房主”；首个加载者或 H5/Native 提交的 owner 参数不作为可信来源：

- 应用后台在 Begin 成功创建业务实例时保存不可变开启者 UID；签名 `authorize_room` 回调为需要该能力的游戏附加 `room_context`，目标形状为 `{"schema":1,"initial_owner_user_id":"应用确认的UID"}`。
- 控制层在首次创建该 scope/代次的平台房间时持久化上下文；后续 load/refresh/join 核对一致性，不能覆盖开启者或重置游戏模块已经发生的房主移交。
- 模块从认证 `Access` 的新增只读上下文取得该值，再转换为平台主体；不向宿主开放写入权。缺少、非法或相同实例返回冲突上下文时拒绝大西瓜初始化，不回退为“谁先进入谁是房主”。
- 其他不需要初始化上下文的游戏继续按既有回调工作；旧平台严格解码会拒绝新增字段，因此须先升级平台，再启用对应游戏的应用回调和授权。本分支已同步 OpenAPI、DTO、房间存储和模块接口；部署时仍须保证该顺序。

上下文只解决初次创建，不是每次续票重授房主权限。后续参赛、模式选择、房主移交和观战资格由模块判断；详细幂等及竞争边界见[大西瓜设计](../games/watermelon/platform-adapter.md#可信初始化与房主归属)。

## 两个签名方向

签名的唯一规范是 [GP2-HMAC-SHA256-SHARED-V1](../../contracts/game-platform-v2/signing.md)，接入前先独立验证[固定向量](../../contracts/game-platform-v2/signature-vectors.json)。向量的 `app_fixture` 是算法夹具，业务应用仍用分配的八位 appId。

应用与平台共用一把恰好32字节通信密钥，配置严格为 `communication_key.secret_base64`，标准带填充 Base64，解码后再计算 HMAC。通信配置不含 key_id、方向或有效期；旧 keys 结构和未知字段均拒绝。平台会话加密密钥只属于平台，应用自己的 JWT 密钥只属于应用，二者都不能与通信密钥混用。

签名绑定应用、环境、POST 路径、requestId 和实际发送的原始 body，不含方向或通信keyId。请求重试保留逻辑 requestId 与 body 原字节，重建 nonce、毫秒时间及签名；时间窗为 ±300000毫秒，nonce 验签后占用十分钟。相同逻辑身份兑换也需要安全重试/回执策略，不能因一次响应丢失而重复消费身份或绕过当次房间资格。完整9行原文、字符限制、重复头和密钥更换规则以唯一签名规范为准。

## 会话与 SDK 加载

```mermaid
sequenceDiagram
    participant Host as App宿主
    participant SDK as V2 SDK / Core
    participant P as Go控制层
    participant App as 应用后台
    Host->>SDK: initSDK(appId, appKey, env, uid)
    SDK->>P: init，SDK自报版本和真实包名
    P-->>SDK: 获准游戏目录（不选ZIP）
    Host->>App: 登录态领取目标玩法code
    App-->>Host: code及完整业务身份
    Host->>SDK: loadMG(uid, roomId, code, mgId, language)
    SDK->>P: session
    P->>App: get_sstoken；必要时get_user_info / authorize_room(load)
    P-->>SDK: session/ticket + game.resource
    SDK->>SDK: 下载、验证ZIP，等待场景ready
    Note over SDK,App: 下载期间仍续票，缺code时请求宿主补码
    SDK->>P: 用当前ticket建立WSS并认证
    P-->>SDK: authenticated + 首份权威state
    SDK-->>Host: onGameStarted
```

宿主调用[公开 Android/iOS API](native-v2.md)，不自行填写版本或拼接 HTTP/WSS 认证。协议诊断时注意：init 的用户字段是 `user_id`，首次 session 是 `uid`；首次响应的资源在 `game.resource`，不是 init，也不是顶层 resource。`sdk_version` 是 SDK 自报 M.F.B，不能把 runtime/resource 的 `2.0.0` 复制过去。

SDK 在首次会话固定本次 ZIP，续票不重新选择资源。场景、WSS 认证和首份权威状态齐备后才启动；load 不自动入座、准备或开局。Native 命令 completion 只确认桥接受，游戏业务成功以权威状态/错误为准。

SDK 按 `refresh_after_ms` 续票；SS token 临期时平台调用 update_sstoken 并核实用户。需要新 code 时触发 `onExpireCode`，宿主对原 scope 领码后调用同一 controller 的 `updateCode`。平台 ticket 最多两小时，并受 SS token 和房间资格的较早期限限制。SDK 不让补码无限等待；未在30秒内恢复认证会失败，应销毁后重新加载。

H5 只接公开业务身份和 Native 状态。Native 使用真实登录网络栈领取 code、核对账号及完整实例身份，再创建/复用当前 controller；游戏 Bundle 用 Cocos 网络处理业务命令和观战，不能经 H5 或宿主逐条代理 WSS。公开事件中不透传 ticket、资源私有路径或他人私有棋盘；Bridge 的通用边界见[新增游戏](../development/new-game.md#cocos-游戏与最小-bridge)。

Debug USB 是三端 SDK 的可选本地交付入口：宿主显式启用后，首次正常 session 按 `content_game_id` 选择一个本地快照，原始服务端 launch/resource 保留用于续票核对。它不创建应用、游戏或房间授权，也不允许 H5 注入文件路径。更新只对真实释放后的新会话生效；启停或切目标/工作区/Runtime 后重启，详见 [USB 调试](../development/local-debug.md)。

首次应用×游戏×平台授权通过运维命令 `put-application-game` 写入，显式提供 enabled、最低 SDK 和预期 revision；首次没有可继承资源时提供真实 HTTPS ZIP/大小/SHA。命令复用 Store 事务，仅修改目标授权，详见[数据库登记](../delivery/game-platform-database-initialization.md#登记顺序与授权资源)。已有授权的单应用资源调整使用对应资源更新流程。

完整游戏资源更新只影响新会话，下载期间仍续票；失败只能重试或复用同 SHA 已验证缓存。SDK/引擎能力变化先升级宿主依赖并设置最低版本。本分支 Android/iOS 的通用 Core 解耦及音频适配、Harmony 的 websocket 能力校验及模块平台声明已进入本地候选；制品、应用授权和设备验收仍须分别核对。现有双游戏能下载不能证明当前安装包已支持大西瓜。

大西瓜复用公开 SDK 的入座/离座、准备、开始命令和权威 `game-state/player-state` 回调。命令投递成功不表示服务端已接受；宿主只有观察到相应玩家状态才能确认离座。个人结束时 playing 为 false，即使本局其他玩家仍在进行。模式、下一局和观战交给游戏 UI，业务宿主不传棋盘、随机状态或道具操作。

当前票刚过期的最多60秒 HTTPS 恢复窗口与票轮换丢响应时的前票恢复是有界恢复机制。前票不能登录 WSS 或执行游戏操作；关房、撤销、应用/版本限制仍优先拒绝。SDK 私有处理这些细节，外部业务不扫描平台会话表代替续期。

## 应用后台接口

以下 POST 使用共享通信密钥签名，不使用 SDK ticket。响应为 `ret_code/ret_msg/data`，同时检查 HTTP 状态和可选 sdk_error_code。

| 路径 | 最短正文示例 | 用途 |
| --- | --- | --- |
| `/v2/server/mg_list` | `{"platform":"android"}` | 应用当前获准目录 |
| `/v2/server/mg_info` | `{"platform":"android","mg_id":"20000001"}` | 获准游戏元数据 |
| `/v2/server/room_close` | `{"mg_id":"20000001","room_id":"application-room","reason":"host_ended"}` | 结束该游戏房间生命周期 |
| `/v2/server/room_info` | `{"mg_id":"20000001","room_id":"application-room"}` | 查询 open/closed/not_found |

`push_event` 当前返回2014；subscriptions 必须为空，不支持 report/notify 异步投递。OpenAPI 中保留的异步字段是历史合同，不能用作当前结果/奖励回调承诺。后台接口不代理玩家入座、准备或游戏操作。

## 整个玩法关闭与恢复

单个用户的 destroy 只撤销会话并清理本地容器，不关闭共享玩法。整个玩法结束由应用后台执行：先保存 closing、目标 mgId/roomId、稳定 requestId 及可重现的原始 body，停止该实例发码/授权，再调用 room_close。

reason 限 `host_ended`、`empty_mic`、`business_room_closed`、`start_compensated`、`release_drained`。成功 `data` 包含精确目标、state=closed、稳定 close_operation_id、正整数 Unix毫秒 closed_at 及 cancelled_round_ids 数组。closed 表示权威关闭事务已提交，旧代次会话和在途操作不能继续提交；TCP 物理断开可以随后完成。尚无用户加载也应关闭，平台会保存关闭事实。

```mermaid
flowchart TD
    A[保存closing和请求原文] --> B[签名room_close]
    B --> C{有效closed且目标一致?}
    C -- 是 --> D[保存关闭事实并收尾业务实例]
    C -- 响应未知 --> E[room_info查询同一目标]
    E --> F{state}
    F -- closed --> D
    F -- open或not_found --> G[保留closing，用原requestId和body重新签名重试]
    G --> B
```

`not_found` 不是关闭证明。相同 requestId 同文回放原结果，异文返回409/2007；不同 requestId 重复关闭同一已关闭生命周期仍返回稳定事实。原 requestId 在后继生命周期出现后仍回放原关闭操作，不得用新请求误关新实例。收据与 nonce 分开保存，不按 nonce TTL 清理业务关闭事实。

应用停用或游戏移出新开目录后，有效登记后台密钥仍可关闭/查询本应用 scope；未知应用、坏签名、失效密钥和重放仍拒绝。关房的内部预算为两秒，查询为一秒，应用网络预算还需留传输余量。维护前先停止新玩法入口，通过业务关房结束存量玩法，再排空连接。

应用后台需在关闭调用前持久化原始请求与业务状态，重启后检查同一实例并恢复关闭。

## 联调需要覆盖的边界

Native 宿主使用[布局协议 1](game-view-layout.md)传入完整 View、业务避让边距和输入开关；H5 的麦位、聊天等覆盖层继续由业务平台管理。游戏按自己的设计尺寸缩放内容并覆盖完整背景，宿主不应根据单款游戏裁剪引擎 Surface。布局回执、场景 ready、权威联网状态和真实释放分别验收；收到 `insufficient_space` 时会话保留、游戏输入关闭。

接入验证应分别绑定登记配置、精确 SDK/资源/服务版本和真实业务环境：先校验双向固定向量、TLS、包名/授权，再验证登录领码、四回调、冷下载/缓存、WSS 和首份游戏状态；继续检查普通续期、补码、丢响应恢复、资格拒绝、账号和游戏切换、关闭与在途操作并发。

跨应用同名 uid/roomId、错误游戏或包名必须隔离，用户退出不能结束其他用户，旧房间不得因重连复活。独立 Mock、Go/MySQL/Worker 本地集成与真实业务 App 验收分别记录；工具入口见[外部测试方案](../verification/game-platform-v2-external-tests.md)。

联调应覆盖单用户退出、整个玩法关闭、关闭与下一局竞争以及关闭后的旧会话重连。
