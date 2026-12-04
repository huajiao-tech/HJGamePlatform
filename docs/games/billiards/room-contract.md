# 桌球房间与持久化契约

本页描述桌球业务，不代表平台所有游戏。V2实例生命周期由gp_rooms管理，桌球业务使用内部gpr2房间键。网络字段与时序见 [WebSocket 协议 2](websocket-contract.md)，长期取舍见 ADR 0004。

`billiards_rooms.document` 是唯一当前权威状态，`revision` 是该房间的可见状态版本；成功但不改变状态的动作可保持同一 revision。`turnId` 标识可出杆机会，Worker 的 `stateVersion` 是另一个计数。`expectedRevision` 必须等于客户端已观察的版本。`join` 也必须检查；等待阶段座位租约到期可能使 enter 后的 join 过期。

## 业务操作

- `EnsureExternalRoom` 为已授权的 V2 实例创建或复用空座房间。`Watch` 读取权威状态。
- `Apply` 处理 `join/ready/start/shot/place/resign/leave/rematch/end_match`。入座、阶段、席位会话、参数、局和 revision 均在服务端检查。成功的用户动作、状态和结果在同一数据库事务提交；失败、冲突及重试尝试只记带 `BILLIARDS_OPERATION` 标签的结构化 stdout。
- `Get` 供有座位的成员同步，读取不写用户动作。调度器按数据库期限推进播放结束、超时和租约。

动作 ID 绑定操作前局，格式为 `matchId.UUID`。在热表中匹配原收据可重放已提交结果；无法恢复的旧局动作返回 `operation_expired`。

## 表与归档

| 表 | 作用 |
| --- | --- |
| `billiards_rooms` | 自增 id 主键、唯一 room_id、revision、到期索引和完整权威文档。 |
| `billiards_operations` | `(room_id,operation_id)` 唯一的成功动作热表；用户/系统来源、kind、所属 matchId、前后 revision、规范化请求及 SHA-256 摘要、轻量收据、时间。系统来源以 `actor_type='system'` 和空字符串 `user_id` 区分，目标表结构保持 `user_id NOT NULL`。普通元数据 NOT NULL；首次 create/系统建房的 revision_before=0。未知收据版本拒绝返回。 |
| `billiards_operations_archive` | 已非当前局且超过宽限期的动作副本；线上命令不回查它。与热表一样使用 NOT NULL 元数据，系统 user_id 为空字符串；归档 id 独立分配，不参与业务副本核验。归档运行账号需具备 INSERT/SELECT 权限，热表需 DELETE；不使用外键。 |
| `billiards_results` | 自增 id 为主键，以 match_id 唯一存储不可变比赛结果；room_id 是普通索引，允许一房多局。 |

收据为 `{operationId,acceptedRevision}`，跨局操作可附另一侧 `matchId`。同 ID、同用户、同参数时重放保存的收据，异参或异用户拒绝。`request_body` 和 `request_hash` 用于审计及精确比较。

`-archive-grace` 控制归档宽限期，值为零时关闭。归档仅处理已离开当前局且超过宽限期的热行。每批锁定房间并复核，逐行复制及比对后在同一事务删除热行；核验失败回滚。

四表均为 InnoDB、utf8mb4/utf8mb4_general_ci；room/operation/user/match 标识使用 VARBINARY(128)，比较及唯一约束区分大小写。`request_hash` 是显式写入的 32 字节 SHA-256；所有载荷 BLOB/LONGBLOB 因公司 DDL 审核规则允许 NULL，但读取 NULL、空值或损坏内容一律报错，不生成空 ACK 或空结果。无外键后，房间、热收据和结果仍在原事务内提交，错误整体回滚。

热表索引为 uniq_room_operation(room_id,operation_id)、idx_operation_match(match_id,created_ms,operation_id)、idx_operation_archive_match(match_id,room_id,created_ms,operation_id)；归档按 idx_archive_match 查询，结果表 uniq_match_id 和非唯一 idx_result_room。归档候选 JSON matchId 以二进制比较，仍保留房间锁、宽限期与每批 100 行，复制/比较显式业务列，跳过自增 id。

桌球表与 V2 控制表分别维护。新部署按[数据库初始化](../../delivery/game-platform-database-initialization.md)准备空库；服务启动校验桌球表、必要索引和引擎。已有数据库按与其结构匹配的迁移处理。

## 播放与故障恢复

playing 的 snapshot 已是本杆未来停稳结果，客户端只播放 trajectory，不能提前按 snapshot 开启出杆或结算。播放结束、下一回合、超时均由服务端时钟推进。客户端可从本地预测或已接收轨迹第0秒展示，在同一展示秒数切入权威；普通下一阶段延到展示完成。展示落后只损失对应瞄准时间，不延长服务端期限。已提交动作与收据同事务，提交结果未知时客户端保持原 operationId 重试；服务重启从 MySQL 的状态、轨迹、期限和热表去重记录恢复，Worker 不保存房间。

房间 `versions` 包含 `simulationId`，Go 和 Worker 使用它校验可信起点及轨迹结果。已保存轨迹按其原始数据回放。轻量 ACK 确认已提交状态。
