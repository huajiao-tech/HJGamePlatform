# 游戏平台数据库准备与应用登记

当前控制层要求 **7 张表**，以 [control-schema.sql](../../server/internal/platform/control-schema.sql)和 [Store.Validate/Migrate](../../server/internal/platform/store.go)为准。`gp_application_games` 是应用×游戏×平台的唯一业务授权及直接资源来源；只插入应用和游戏、修改应用 document.games 或发布旧目录均不足以让新 SDK 加载游戏。

本页说明自部署数据库的初始化、校验及升级。全新实例参见[单机部署](../../server/deploy/compose/README.md)。

## 结构、数据和运行配置分别准备

| 表 | 当前职责与关键约束 |
| --- | --- |
| `gp_games` | 稳定 `mg_id` 主键、唯一 game_key、完整登记 JSON；module/module_version、content_game_id、平台和能力须与已安装 Descriptor 配对 |
| `gp_applications` | 物理自增 id，environment/app_id 联合唯一；完整应用 JSON 含公开 appKey、包名、回调、共享通信密钥、独立会话加密密钥、enabled/revision/release_id |
| `gp_application_games` | 自增 `id` 主键，`uniq_application_game_platform(app_id,mg_id,platform)` 业务唯一索引和 `idx_game_platform`；enabled、min_sdk_version、当前 ZIP 的 HTTPS URL/大小/SHA256、revision、时间及操作者；环境通过数据库隔离，无 environment 列 |
| `gp_rooms` | env/app/mg/外部玩法 room 联合唯一，非空唯一 internal_id，module、generation、open/closed、关闭结果 |
| `gp_sessions` | session_id/ticket_hash 唯一，应用/用户/票据状态、版本与有效期，JSON 和加密 token；由平台生成与续期 |
| `gp_nonces` | env/app/direction/nonce 唯一及过期索引；签名防重放 |
| `gp_server_request_receipts` | env/app/path/request_id 唯一，正文哈希和稳定响应；后台关房幂等回执 |

`gp_games` 保留数值 mg_id 主键；其他六张表使用自增 id 物理主键，关系授权仍以三列唯一索引保证业务身份；应用、游戏、会话等文档列使用受限的非空二进制字节。新增关系表不使用 document 字段。`gp_applications` 的 document 上限 64000 字节，session JSON 49152 字节、密文 12288 字节，具体列/默认值/索引不能只按表名检查。

业务表由游戏自身维护。保留现有桌球四表和全部 `hj_content` 表、过程、触发器、通道及 revision；五子棋有自己的八表与自增计数要求。控制层迁移不会初始化或更改这些业务/内容表。旧完整模型的 `gp_runtime`、`gp_subjects`、`gp_rounds`、`gp_room_lifecycle` 和 outbox 不是当前运行依赖，不把旧完整模型 DDL 混入本次初始化。

## 先确定目标与保存恢复材料

1. 核对明确的 TEST/PROD 配置、数据库名、实际 MySQL 版本、执行账号和授权；配置中的 DSN/密码不复制到报告。确认环境数据库隔离，不能将 TEST 关系资源写入生产或混用同一关系表。
2. 按停服顺序停止新业务并关闭活动玩法，保存备份、表结构、已有登记/授权和资源指针、内容高水位及业务结果摘要。运行中的库不能套用“首次四张运行表应为空”的旧断言，更不能为了达到空表而清理数据。
3. 检查 7 表的列/类型/默认值/索引及游戏业务表。把候选源码的 DDL 与目标实库逐项比较，区分全新、当前兼容结构缺表、已有不兼容结构三种情况。
4. 确认恢复程序、密钥与数据备份配对，保留执行工单、精确 SQL/哈希和前后回读；未知结果先查实际状态，不能盲重放首次 INSERT。

初始化使用 `init-standalone-schema`。它从自部署配置读取专用数据库，并在空库创建控制层和已启用游戏的表。

## 可用迁移与校验入口

使用匹配候选的已构建 `game-platform-server` 可执行文件，配置须指向本次明确目标；以下命令以 `GAME_PLATFORM_SERVER` 指向该文件：

```sh
"$GAME_PLATFORM_SERVER" -config /绝对路径/目标配置.yaml -command verify-schema
"$GAME_PLATFORM_SERVER" -config /绝对路径/目标配置.yaml -command verify-runtime-schema
```

`verify-schema` 校验控制层七表。`verify-runtime-schema` 同时校验已启用游戏的业务表。检查与启动使用同一模块配置。

代码也提供下列**有数据库写入**的操作；仅在目标、变更及执行权限均已明确后使用，不能把它当作服务启动的一部分：

```sh
"$GAME_PLATFORM_SERVER" -config /绝对路径/目标配置.yaml \
  -command migrate-control -actor 明确操作者
```

`migrate-control` 取得 `game-control-schema` 数据库锁，先严格校验全部已存在目标表，再依当前 DDL 创建缺表，最后校验七表。它不 ALTER 已有不兼容结构、不转换旧数据，也不登记应用/游戏/授权，不初始化游戏或内容表。若六表已是兼容结构而只缺关系表，现有实现能补建缺表；仍须事前审阅目标差异、备份和审批范围。若任一既有表不兼容，停止并另备审核过的增量方案，不能靠 `IF NOT EXISTS`、删表或跳过 Validate 继续。

已有数据库需逐表核对结构，以候选源码中的 DDL 为准。升级先备份并停写，再按适用迁移执行，最后运行结构校验。
## 登记顺序与授权资源

安装并校验模块和业务表后，依次登记游戏、登记停用的应用、准备逐端资源、写入应用×游戏×平台授权，然后核对并启用。

游戏与应用 JSON 结构来自 [registry.go](../../server/internal/platform/registry.go)。可执行文件提供 `register-game`、`update-game`、`register`、`update-app`、`list-games`、`show-app`，写命令使用 `-input <0600私密JSON> -actor <操作者>`；show 使用 `-app-id`。例如只读查看：

```sh
"$GAME_PLATFORM_SERVER" -config /绝对路径/目标配置.yaml -command list-games
"$GAME_PLATFORM_SERVER" -config /绝对路径/目标配置.yaml -command show-app -app-id "$APP_ID"
```

`show-app` 返回脱敏摘要，不是可直接回写的完整注册文件。`update-app` 使用实际 revision 比较并递增，同事务撤销旧会话；不能只改 JSON 中一个字段。公开 appKey 不作通信密钥，也不能在更新时任意替换。游戏 module/module_version 与已装配 Descriptor 一致，登记平台/能力不能超过实现；五子棋按实际模块声明和逐端授权接入；玩家与成长按 environment/appId/UID 的内部主体隔离，旧 UID 数据不自动迁移，见[五子棋适配](../games/gomoku/platform-adapter.md)。

关系表每条需有明确的 appid/mgid/platform、enabled、三段最低 SDK、有效 HTTPS ZIP URL、字节数、小写 SHA256、revision/时间/操作者。平台须与游戏 Descriptor 和实际 SDK 能力配对，ZIP 大小须 `0 < size <= 64 MiB`；资源 URL 无 userinfo/fragment。ZIP 与真实平台、Runtime/variant、gameId 和完整 manifest 配套，不能填样例 URL 或为缺失平台造包。

`put-application-game` 是首次登记及调整单条授权的运维入口，使用现有 `Store.PutApplicationGame` 的游戏锁与 revision 校验：

```sh
"$GAME_PLATFORM_SERVER" -config /绝对路径/目标配置.yaml \
  -command put-application-game -input /绝对路径/授权.private.json -actor 明确操作者
```

输入文件权限为0600，字段为 `app_id`、`mg_id`、`platform`、显式 `enabled`、`min_sdk_version`、显式 `revision` 和可选 `resource`；resource 为 `url/size/sha256/platform`，平台须与授权相同。首次写入使用 revision 0，没有同游戏/平台资源时必须提供已下载复验的真实 ZIP；已有该游戏/平台资源时由事务继承。更新传回读的实际 revision，可以省略 resource，保留当前资源。命令返回实际资源、新 revision 和操作者，重复旧 revision 冲突，不将未知结果自动重放。`updated_by` 由 `-actor` 提供，不接收输入伪造。

此命令写入目标应用的单条授权。应用和游戏登记须已存在。

新 SDK 首次 session 固定关系资源，续票不重新选包；关系更新影响后续新会话。旧目录兼容和新直接资源的授权关系见[Native V2](../integration/native-v2.md)与[资源比较](../architecture/resource-resolution-comparison.md)。

## 密钥、启停与验收

应用的共享 HMAC 密钥和独立会话 AES-GCM 加密密钥存 `gp_applications.document`。通信配置严格为 `"communication_key":{"secret_base64":"..."}`，只含一个字段，双向共用32字节原值；拒绝旧 keys、通信 key_id、direction、secret_ref 和 not_before/not_after。token_encryption_key_id/base64 保留，token encryption 只在平台，32字节原值必须与通信密钥不同。两者均为规范标准带填充 Base64，使用前解码。Live JWT、数据库密码、内容签名私钥与 Worker TLS 私钥各自独立，不发给客户端。

已有旧应用不由普通 update-app 或启动逻辑自动升级；维护窗口使用已审核的完整 UPDATE SQL 转换 document，与匹配的 Go/后台代码和完整配置配对。保留 appKey、token 加密材料、授权资源及其他字段，使用旧文档摘要/身份/revision 条件保护写入，并在同事务递增 revision、撤销旧会话；重复执行不覆盖新状态。回退亦须匹配旧代码/配置并保留递增 revision。该转换不修改表结构，不变更原建表基线或历史 SQL。

启停、回调、白名单和密钥变更保留应用行锁、实际 revision CAS、递增与旧会话撤销的同事务语义。数据库外置修改不会直接发进程通知，空闲 WSS 在有界缓存窗口失效，交互事务仍复核持久状态；不能把“等连接自己断”作为排空证明。变更加密密钥前处理有效会话和 60 秒恢复窗口；变更发布配对或游戏模块/内容绑定前排空 open 实例。

停用应用撤销访问。使用有效后台签名的 room_close/room_info 或审核后的 drain-app 关闭有效玩法并核实结果。

运行前还须准备 YAML 的环境、DSN、Worker 发现/mTLS、SDK 兼容策略、回调 CA、Origin、连接上限等；数据库 INSERT 无法代替运行配置。当前 Android/iOS SDK 公开版本来自 VERSION，runtime_version/resource_version 仍是协议字段 `2.0.0`，host_contract 为 2；不能沿用旧文将三个字段均写成固定 2.0.0。release_id 作为可选历史兼容字段保留，不再要求应用/会话与 Go 配对；已有非空值及 init/health 输出不随普通 Go 发布变化。本次保留物理列和 JSON，无需 DDL、回填或清洗旧文档。

最后回读结构、游戏登记、应用状态/revision/包名、回调方向、逐端授权/资源与最低 SDK，确认原业务/内容数据保持。再从真实应用完成 init/领码/认证、首次资源、续期/补码、完整玩法、退出和关房。数据库校验成功、授权登记成功、资源回读成功和设备运行成功分别报告，任何一项不能代替其他项。

## 大西瓜物理主键与迁移

大西瓜 V4 首次安装使用 [SQL08](../../server/db/game-control/08-watermelon-tables.sql) 的四表结构，保留房间、入座、操作回执和结算。已有环境在首次切换时保留 `watermelon_presentation_frames` 供旧版本回退，V4 停止读写。各表均用自增 `BIGINT UNSIGNED id` 作内部主键，调用方不读写行号；房间、玩家、结算表的 `id` 追加在原业务列之后，避免迁移时重排原列。

| 表 | 业务唯一约束 | 保留的查询索引 |
| --- | --- | --- |
| `watermelon_rooms` | `uniq_room_id(room_id)`、`uniq_room_code(code)` | 邀请码唯一索引 |
| `watermelon_players` | `uniq_user_id(user_id)` | `idx_player_room(room_id)` |
| `watermelon_operations` | `uniq_player_operation(user_id,operation_id)` | 现有自增主键和幂等键不变 |
| `watermelon_results` | `uniq_match_id(match_id)` | `idx_result_room(room_id)` |

业务标识仍须显式写入，不新增空串默认值；状态、回执 BLOB 的非空约束保持不变。此调整不修改协议、身份作用域、房间版本 CAS、幂等语义、客户端或资源 ZIP，也不代表已经证明性能收益。

### 已有表升级

1. 按停服升级停止新入口、关房排空，并停止统一服务的**全部 Go 写入者**；仅关闭大西瓜入口不能代替停写。保存三表结构、业务记录摘要和受控备份，确认 DBA 正逆 DDL 执行通道、表量、磁盘空间和维护窗口。ALTER 可能重建表；实际耗时不能由本地小库结果推算。
2. 若回执表仍是旧复合主键，先执行原 [SQL09](../../server/db/game-control/09-watermelon-operation-primary-key.sql)。再在同一连接上执行 [SQL10](../../server/db/game-control/10-watermelon-business-primary-keys.sql)。全新库直接使用 SQL08，无需人为创建旧态再升级。
3. SQL10 先检查全部三表的引擎、列顺序/类型/非空/默认值/自增和完整索引，仅允许精确旧态或精确新态。输出各表 `legacy/current/unknown`；未知结构在第一条 ALTER 前以 `watermelon_primary_key_schema_mismatch`（MySQL 1054）拒绝。该错误是显式防护，不能忽略。执行端必须遇错停止，禁止 `mysql --force`。
4. 每表通过一条 ALTER 切换主键并新增业务唯一索引，不修改业务列或记录。多表 DDL 不属于同一事务；中途失败后保持停写，先回读状态，完整重跑 SQL10 可校验并跳过已完成表。未知结构需先查明，不按“已有 id”直接跳过。
5. 用匹配候选执行 `verify-runtime-schema`，确认三表业务数据/行数及回执保持，再启动新 Go 版本。启动只接受最终结构并执行只读校验，绝不自动迁移。经业务验证后恢复入口。

### 配套回退

迁移前的大西瓜二进制要求原字符串主键，不能直接在新结构上启动。回退仍先排空并停止全部 Go 写入者，再在同一连接执行独立 [SQL10 回退](../../server/db/game-control/rollback/10-watermelon-business-primary-keys.sql)。该文件不属于前向迁移序列：它恢复原业务主键、移除新加的唯一索引和无外部引用的内部 `id`，保留全部业务列、记录和原有索引；不删除业务表或回执，不逆向处理 SQL09。

回退同样全表预检、遇错停止，支持已回退表及新旧混合态的重复执行。确认旧结构、业务摘要和原版本校验后才恢复原 Go 版本；不支持新旧大西瓜程序混跑。Git 回退不等于数据库回退，不能用重建库或恢复旧备份替代日常结构恢复。

### 验证入口与规范例外

真实 MySQL 用例 `TestMySQLWebSocketLifecycle/business-primary-key-migration` 在专用测试库串行执行，覆盖首次建表定义一致性、已有 JSON/成员/结果/回执保真、正逆迁移重放、断开执行连接后的部分完成续跑、业务查询和唯一性，以及未知索引、自增缺失和业务键默认值异常。它纳入本地 MySQL 脚本与完整 CI 的必跑清单；完整服务验证仍使用仓库的 Linux 集成入口。

部署者应分别复核首次建表、升级和回退，并用隔离 MySQL 验证条件脚本和数据保真。

## 大西瓜活跃房间索引

[SQL12](../../server/db/game-control/12-watermelon-active-room-index.sql) 在 SQL11 之后，为 `watermelon_rooms` 增加虚拟生成列 `is_playing` 及覆盖索引 `(is_playing, room_id)`。标记由权威 `document.phase` 自动派生，缺失或 JSON null 为 0，不额外维护业务状态。旧式房间 INSERT/UPDATE 也会更新索引；调度查询分别读取成员索引和在玩索引，再按房间去重排序。有成员的等待/结束房间、无人但仍在玩的房间继续纳入，无对应房间的残留成员不纳入。

已有库升级前先停止 Go 写入者，在同一连接执行完整 SQL12，并在首个错误处停止。建索引会读取既有 JSON，需为表扫描、DDL 锁及索引空间安排窗口。脚本只接受新对象均不存在或二者完整匹配的状态，重复执行不改业务数据，未知表达式、前缀/逆序/不可见索引或部分安装会拒绝。候选 `verify-runtime-schema` 通过后再启动匹配 Go；启动不执行 DDL，也不回退到 JSON 全表扫描。新建空库直接使用 SQL08，无需重放历史迁移。

旧二进制的结构校验不接受新列和索引。回退前停止 Go 写入者，在同一连接执行独立 [SQL12 回退](../../server/db/game-control/rollback/12-watermelon-active-room-index.sql)，再使用 SQL12 之前的匹配二进制。回退只移除派生列和索引，保留全部权威 JSON、版本、成员、帧、结算与回执。若继续回退 SQL10，必须先回退 SQL12；历史 SQL10 的严格结构前提保持不变，不能在 SQL12 结构上重复执行。

真实 MySQL 回归复用 `TestMySQLWebSocketLifecycle/active-room-index` 的独占库，覆盖首装、已有数据升级、正逆重放、派生索引随 JSON/事务变化、CAS 失败、候选集合及结构漂移拒绝。`watermelon_load` 下的 `TestMySQLActiveRoomListHistory` 和 `TestMySQLActiveRoomIndexWrites` 分别使用各自空库，对照历史增长后的查询扫描量和索引写入代价。它们不访问共享 TEST，不代表公网 ACK、Linux 配额或容量通过。
