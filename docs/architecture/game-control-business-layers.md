# 游戏控制层与游戏业务层

本文说明当前 Go 控制层与各游戏业务的边界。组件关系见[系统地图](game-control-system-map.md)，批准的前后对比和实施顺序见[实施计划](game-control-business-layers.md)，部署及外部接入操作见[通用接入方案](../integration/application-v2.md)。V2已实施并落地TEST；源码、制品、环境与设备证据各自核对，不从旧重构记录推定当前候选通过。

## 控制层实体与授权资源关系

**游戏控制层**负责各款游戏共用的应用授权、游戏登记、外部玩法实例、访问会话和模块路由。**游戏业务层**负责具体游戏的权威状态、玩家操作、规则和结算。桌球业务层继续使用原 `room` 实现、四张 `billiards_*` 表和 Worker；控制层不解读球、两座位或胜负。

| 表 | 一行的含义 | 关联和主要字段 |
| --- | --- | --- |
| gp_applications | 环境中的一个外部应用 | `(environment,app_id)`；document 内含公开 appKey、包、回调、内嵌通信及加密密钥、enabled/revision/release_id |
| gp_games | 平台支持的一款游戏 | `mg_id` 主键、唯一 game_key；document 含模块及版本、contentGameId、名称、平台、能力、enabled/revision |
| gp_application_games | 一应用在一客户端平台对某游戏的授权与当前ZIP | `(app_id,mg_id,platform)`；enabled、min_sdk_version、URL/size/SHA256、revision及审计字段，环境由数据库隔离 |
| gp_rooms | 某应用在某游戏下的外部房号及当前生命周期 | `(environment,app_id,mg_id,room_id)`；内部模块房间键、module、state、generation、关闭事实及更新时间 |
| gp_sessions | 某用户/客户端对一个实例的访问会话 | session_id；应用、原 uid 与 actor_key、ticket 哈希、状态、版本、期限、发布身份、scope 文档及 SS token 密文 |

这是逻辑关联，没有新增数据库外键。一个游戏可供多个应用使用；一个实例可有多个会话；一个桌球实例可连续进行多局。matchId、roomId、sessionId 各有用途。另保留两张通信保障表 `gp_nonces` 和 `gp_server_request_receipts`，分别防签名重放、保存后台关房幂等回执；不将它们解释为游戏业务实体。

共七张控制表。gp_games以mgId为主键，其余六张使用表内自增id；gp_application_games的app_id/mg_id/platform保留为全长业务唯一索引，以符合生产单列主键规范。物理id不参与授权身份、不进入SDK或外部API。文档/密文采用非空VARBINARY：应用/游戏文档及关闭/回执64000字节，会话文档49152字节，SS密文12288字节。Go按JSON实际编码及加密结果检查上限；空文档、坏JSON、非法摘要或密文不授予访问。

完整列、索引和类型以 [control-schema.sql](../../server/internal/platform/control-schema.sql) 为准。二进制字符串列按字节区分大小写，mgId 对外始终是正 int64 的十进制字符串。应用配置和会话扩展字段使用 JSON 文档，不把文档中的凭证列入默认管理输出。

## 每张表何时创建、读取、更新、删除

### gp_applications

1. 接入前，管理员按[初始化SQL](../delivery/game-platform-database-initialization.md)登记一次：指定八位 appID，生成或指定公开 appKey，保存包准入、可信回调、一把双向共享通信密钥和独立 token 加密密钥。每个应用单独分配 appID。用户和房间复用该应用登记。
2. 初始化、目录、加载、刷新、WSS 鉴权及后台签名请求读取它，判断应用状态、授权、配置 revision 和发布身份。业务写入前还在短事务中复核。
3. 应用配置更新必须核对当前revision、递增revision并原子撤销旧会话；Go更新方法使用独占应用行锁，本批手工启停使用带CAS条件的单条多表UPDATE。普通入座和击球不更新应用行。更新密钥也按此策略撤销会话，当前没有无感轮换承诺。
4. 没有物理删除命令或定时删除。停用/退出接入先排空，保留编号和历史关系，不重用 appID。

通信密钥严格存于本行 document.communication_key.secret_base64，不含方向、key_id、有效期或 secret_ref；旧 keys 文档及未知字段拒绝读取。通信与 token 加密的32字节原值不同。外部应用自己的登录/JWT 密钥留在外部系统，Go 不接收它。应用与会话的 release_id 仅保留历史 JSON/列兼容，不再约束 Go 准入。环境内全部应用运行同一代；切代前持久撤销旧会话、关闭 open 实例并停止旧 Go/后台。重新启用应用仍拒绝已撤销票据，依据是 state/version、应用 revision 和房间 generation，而非发布字符串。

### gp_games

1. 安装一种游戏后，内部管理员按SQL登记稳定mgId（当前桌球20000001）、game_key、模块/版本和 contentGameId。另一应用使用同款桌球、或桌球更新资源，不另分配 mgId。
2. 目录和新加载读取登记，与应用授权、客户端兼容配置及已安装模块Descriptor取交集；业务游戏授权另由gp_application_games决定；目录元数据对获准应用可见，管理表和写权限不公开。
3. 游戏配置用revision比较更新名称、平台、能力、是否允许新加载等。模块、模块版本或内容映射变更要求该游戏没有 open 实例；不能把活动实例换到另一游戏。停用阻止新加载，既有玩法收尾用关房/排空。
4. 不自动删除或回收编号。不保存球、玩家、比分、局结果或资源 ZIP。

历史内容服务继续管理 `hj_content_*`、签名目录、channel和目录revision，服务旧SDK/独立Host/离线工具；新Android/iOS首次会话从关系表直接选择资源，见[共用接入](../integration/native-v2.md)。

### gp_application_games

1. 先有应用与游戏登记，再明确建立app×mg×platform关系，配置enabled、最低SDK M.F.B及有效HTTPS ZIP的大小和SHA256。当前平台枚举只接受android/ios，不把Descriptor的Harmony/Web声明当作可用关系。
2. 此表是业务游戏授权唯一来源。应用document.games只是历史字段，目录、首次加载和后续提交检查不由宿主固定清单授予权限。
3. 首次加载读取资源并固定到会话；refresh/reauthenticate不重选包。资源更新在下一次加载生效，不热换运行中的Bundle；目标下载失败不使用其他SHA的旧资源。
4. `PutApplicationGame` 在游戏行锁下创建/更新关系，新关系继承同游戏同平台当前资源。`PublishGameResource` 批量原子更新该游戏该平台所有应用关系。测试环境的单应用资源更新范围见[应用游戏关系与会话直接资源选择](adrs/0009-application-game-direct-resource.md)。
5. 结构、CAS和锁定规则见[application_games.go](../../server/internal/platform/application_games.go)及DDL；当前公开CLI没有grant/publish-resource子命令，登记与迁移按[初始化说明](../delivery/game-platform-database-initialization.md)执行。

### gp_rooms

1. 外部应用自行分配不透明 roomId，无需先调用 CreateRoom。首位用户加载时先完成身份与房间授权，控制层在短事务中复核应用、游戏配置及先前捕获的 generation，创建或复用该完整scope的映射。新行先预留非空唯一的roomKey(scope,0)，module为空表示未绑定业务实体。
2. 将完整 scope 和 generation 编码成 `gpr2-` 命名空间内的确定性房间键，在完整准入复核后固定对应模块，再委派模块创建空房。预留ID本身不算模块绑定，不能通过CommitGuard获得游戏写权限。映射、模块空房、会话是三个可重试的提交阶段；中途失败可能留下映射/空房，但没有成功访问票。
3. 后续用户加载复用映射；鉴权、刷新、路由、业务写入许可和后台查询/关闭读取它。不能只凭外部 roomId 路由。
4. `room_close` 可先于首次加载创建这行关闭事实，此时internal_id是唯一预留值、module为空，不创建或调用游戏业务房间；`room_info` 从不创建记录。关闭委派业务层收敛，再在同一事务将 state 置 closed、generation 加一并保存稳定结果。普通游戏操作不改映射和 generation。已有生命周期在短事务中通过完整主键 `FOR UPDATE` 获取当前行，不反复执行空 UPSERT；确认存在的普通读取不承担授权判断。仅首次创建走原插入路径，以避免高频房间提交的插入意向／next-key 锁死锁，锁序和代次复核保持不变。
5. 新的完整授权可以在同一外部房号上建立下一生命周期，使用新 generation 和内部键。关闭前的授权、旧会话及旧回执不能授权或再次关闭新生命周期。要求一次性业务实例的接入方，应自己拒绝已结束实例的新授权，并在再开时分配新 roomId。
6. 第一阶段不物理删除。单用户退出、会话到期、一局胜负均不删这行；关闭事实保留供补偿查询。未来清理需同时处理历史关系、旧票和在途请求，不能套用 nonce TTL。

### gp_sessions

1. 身份兑换与资格通过、模块空房可用后，创建随机 sessionId 和 ticket，写 active 会话。记录完整 scope、客户端、内部 actor/房间、应用 revision、实例 generation、发布身份和期限。ticket 保存 SHA-256，SS token 使用本应用 AES-256-GCM 密钥及 sessionId 关联数据加密。只在提交成功后返回 ticket。
2. WSS 认证/交互、刷新/重新认证、销毁读取它。普通游戏鉴权不解密 SS token；只有控制层的续期或入座资格回调按需解密。模块访问参数和注入的提交证明不携带 ticket、SS token 或应用密钥。
3. 刷新成功更新原行：轮换 ticket_hash，version 加一，更新 expires_ms、资格、必要的资料/SS token 密文。sessionId、scope、模块房间和当前对局不变。join 资格还可收紧期限，不通过心跳无限延长授权。
4. 需要补码可标记 needs_auth；销毁或应用更新标 revoked。读取时直接按 expires_ms 判断过期，不依赖扫描任务先把 state 改为 expired。关闭后 generation 不匹配也使所有旧会话失效，不扫描逐行撤销。
5. 第一阶段不自动删除，会话元数据保留用于内部 actor → 外部 uid 的历史反查。索引为 `(environment,app_id,actor_key)`；相同 actor 对应不同 uid 时拒绝，不能任取一条。日后物理清理必须先保护仍被业务结果引用的身份关系。

它不记录每条 TCP 连接开始/断开，也不按每次心跳更新。当前没有独立 created_ms/updated_ms 列；这些不是本轮访问判断所需字段。桌球座位租约仍属于业务层，和访问票期限分开。

## 一次业务按顺序怎样运行

### 接入准备、加载、首次状态

管理员完成gp_games、gp_applications及gp_application_games授权/资源登记。外部系统开启自己的玩法并分配 roomId，此时可以没有任何 Go 房间或会话。宿主用真实登录态向自己的服务端领取短期 code，再将完整身份交给 SDK。

SDK 向 `/v2/sdk/session` 发送 app/env/mgId/roomId/uid、code、包、客户端和版本。控制层读取应用、游戏及现有实例代次；事务外调用 `get_sstoken`，必要时补查 `get_user_info`，并执行 `authorize_room(load)`。返回 uid 必须等于请求 uid。随后分别建立映射、模块空房和会话，每个写阶段再次检查权限，网络/Worker 不占数据库锁。

SDK得到ticket和本次game.resource后，Core验证并准备mgId/contentGameId对应资源；下载期间继续续期。场景就绪后使用当前票连接 `/v2/ws`，收到首次权威状态才算游戏启动。加载不自动入座。

```mermaid
sequenceDiagram
  participant A as 外部应用服务端
  participant S as 宿主与SDK
  participant C as 游戏控制层
  participant P as 控制层表
  participant B as 游戏业务层
  participant D as 该游戏的表
  S->>A: 登录态 GetCode(scope)
  A-->>S: 短期 code
  S->>C: session(app,env,mg,room,uid,code)
  C->>P: 读应用、游戏、实例代次
  C->>A: 换SS token、核对用户、资格(load)
  A-->>C: 身份及资格期限
  C->>P: 短事务复核并建立gp_rooms
  C->>B: Ensure(Access,发布身份)
  B->>D: 幂等建立空房
  C->>P: 复核并INSERT gp_sessions
  C-->>S: sessionId/ticket/期限/刷新时间/game.resource
  S->>S: 准备资源，期间续期
  S->>C: WSS auth(当前票)
  C->>B: Hint/Snapshot
  B-->>S: 首次权威状态，经通用包络发送
```

### 入座、准备、击球、胜负

SDK 通过已认证 WSS 发命令。控制层确认会话/完整 scope，按模块路由；桌球声明 join 需额外资格，控制层回调 `authorize_room(join)` 并可缩短会话期限。桌球业务判断座位、准备、回合和击球，必要时请求 Worker，在事务外准备结果。

平台房间状态、操作及期限推进写入经过注入的 `CommitGuard.Lock/Validate`，由控制层复核应用revision、发布和实例代次；用户交互另核会话version/期限，再比较原业务快照并写该游戏表。关房不等慢 Worker；计算期间关闭、换票、撤销或到期，迟到写入即被拒绝。定时推进也经过同一实例/发布边界，不按用户票维持系统任务。

正常胜负只更新桌球状态及 `billiards_results`。控制层不再写通用 gp_rounds/outbox/人数投影，也不判定胜负。同一外部实例中的下一局继续由桌球处理，不另建 gp_rooms。五子棋已生成结果的成长结算在独立账号/日桶/任务事务内幂等完成，不以用户ticket或房间仍open为条件；实例关闭不取消既有奖励事实。内部用户键由模块适配器借助保留会话元数据投影为原 uid。

### 自动续期和补码

code 是外部系统给宿主的短期兑换凭证；SS token 留在 Go，用于外部系统身份服务；ticket 是 Go 给 SDK 的访问票。它们不能互换。

```text
expire_date = min(当前时间 + 2小时, SS token到期, 房间资格到期)
refresh_after_ms = TTL - min(60秒, TTL / 3)
```

callback 策略每次资格最多 2 小时，仍取回调返回期限和 SS token 期限的较短值。回调授权有效期较短时，服务端按实际期限安排续期。authenticated_app_user 策略使用 SS token 期限，不做房间成员授权，私密/受运营控制场景应选择 callback。上述上限为服务端代码常量；SDK 按实际响应刷新，不需要重打客户端或资源包。

延长授权会延长仅通过 Live 回调感知的资格变化复核间隔；平台已持久化的关房、撤销、应用停用和发布代次检查继续独立生效，不等待两小时到期。混合版本发布时，旧 Go 的 30 秒截断或旧 Live 的 30 秒返回仍可能产生约 20 秒续票，须待两侧部署完成并取得新授权后核验实际间隔。

1. SDK 携原 sessionId 和 Bearer ticket 调用 `/v2/sdk/session/refresh`。
2. Go 校验会话、应用、发布和实例。SS token 剩余超过一分钟时复用；临近到期调用 `update_sstoken`，再查 `get_user_info` 核对同一 uid。
3. callback 策略重新询问 `authorize_room(refresh)`。拒绝、超时或依赖错误不会延长访问。
4. 短事务再次复核，以 version 比较更新原会话并轮换 ticket。SDK 采用新票重新认证/同步，不重新创建房间、对局或下载资源。
5. 成功提交但响应丢失时，保留前一票哈希及现票密文，在不超过一分钟且不超过现票期限的 HTTPS 恢复窗口内取回相同新票；旧票不能用于 WSS。并发刷新只有对应旧 version 的一个写入可成功。
6. `/refresh` 或 `/reauthenticate` 最多允许在旧会话到期后 60 秒内恢复处理；不是允许过期票继续游戏。超过窗口、撤销、关闭代次或发布不匹配均拒绝。
7. 需要重新证明身份时，SDK 通知宿主 `onExpireCode`；宿主用有效登录态、相同 scope 重新 GetCode，再 `updateCode`。Go 经 `/reauthenticate` 重新核对原 uid 和资格，更新原会话。新 code 不能恢复已撤销的会话或换用户、换房。

```mermaid
sequenceDiagram
  participant S as SDK
  participant C as 游戏控制层
  participant P as gp_sessions等
  participant A as 外部应用服务端
  S->>C: refresh(sessionId,Bearer ticket)
  C->>P: 读会话、应用、实例
  opt SS token临近到期
    C->>A: update_sstoken + get_user_info
  end
  C->>A: authorize_room(refresh)，callback策略
  A-->>C: 资格及到期
  C->>P: 再复核、CAS更新同一会话
  C-->>S: 新票、新期限和刷新时间
  S->>C: 当前票认证/重连同步
```

### 单用户退出、整场结束

单用户退出调用 session/destroy 撤销本会话；显式离座、异常断线宽限交给游戏业务层。桌球目前沿用座位租约，不把 ticket 到期等同于立即判负。外部房间和其他用户不因此删除。

整场结束时，外部系统先持久化 closing、停止为该业务实例发新 code/资格，再发送签名 room_close。控制层锁定请求收据、应用和实例，委派业务模块关闭。在同一事务保存业务关闭/取消结果、gp_rooms 的 closed/generation 和稳定回执，成功后才返回 closed。正常终局保留，未完成局取消，无房间实体时只保存关闭事实。外部系统确认 closed 后完成自己的清理；超时先 room_info，未知时按原 requestId/body 重试并换 nonce/签名。

```mermaid
sequenceDiagram
  participant A as 外部应用
  participant C as 游戏控制层
  participant P as 控制层存储
  participant B as 游戏业务层
  A->>A: 持久化closing并拒绝新授权
  A->>C: 签名room_close(mg,room,reason)
  C->>P: 锁收据、应用、实例
  opt 已有模块房间
    C->>B: CloseRoom(同一SQL事务)
    B->>B: 关闭并保留终局/写取消结果
  end
  C->>P: closed + generation递增 + 稳定回执
  Note over P,B: 同库原子提交
  C-->>A: closed / close_operation_id
  A->>A: 归档和自身清理
```

## 通用接口与代码组织

[gamecontract](../../server/internal/gamecontract/module.go) 的必需接口是 Name、Descriptor、Ensure、Hint、Snapshot、Execute、CloseRoom、Revision。gp_games提供mgId、名称、内容关联及业务开放配置；Descriptor由模块代码声明名称、实现版本、平台及能力，不包含外部mgId。release仅保留客户端兼容配对，YAML不重复游戏目录。可选接口为 Presence、Results、Scheduled、Realtime、Admission和Messages。当前没有通用断线回调；断线不续租，桌球按自身租约收敛。其他游戏需要额外语义时明确扩展接口，不伪称已有能力。

```text
server/cmd/game-platform-server/    具体模块的装配根、管理CLI
server/internal/platform/          游戏控制层、七表DAO、回调、提交协调
server/internal/gamecontract/      游戏无关类型与能力端口
server/internal/games/billiards/   桌球适配、身份/状态投影、cue实时扩展
server/internal/room/              原桌球游戏业务层与四张业务表
server/internal/compute/           原桌球Worker调用
server/internal/games/gomoku/     五子棋 V2 适配和成长账号
server/internal/gomoku/           五子棋规则、成长与结算
```

控制层只面向 gamecontract，不导入 room/compute/cue；业务层不导入 platform、不读 gp_*。装配根安装具体模块，登记一个模块名不会动态加载 Go 代码。接口不包含两座位、球、比分或 Worker；counter是证明通用路由的测试替身；当前装配另有真实五子棋模块。其玩法与成长规则见[五子棋适配](../games/gomoku/platform-adapter.md)。

关键实现：[应用/会话](../../server/internal/platform/store.go)、[游戏登记](../../server/internal/platform/games.go)、[加载/续期/路由](../../server/internal/platform/service.go)、[通用提交校验](../../server/internal/platform/journal.go)、[关闭](../../server/internal/platform/room_control.go)、[桌球适配](../../server/internal/games/billiards/module.go)、[业务提交](../../server/internal/room/external.go)。
