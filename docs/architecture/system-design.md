# 游戏平台系统设计

平台由外部应用后端、宿主SDK、游戏控制层和独立游戏业务组成。V2已实施并落地TEST，0.3.0生产发布仍需核对制品、环境和执行条件。产品预期见[平台规格](../../SPEC.md)，精确字段见[契约](../../contracts/game-platform-v2/README.md)。

> 长连接接入与多 Pod 的后续演进见Gateway 初期架构设计及迁移方案与实施计划。这些内容尚未实现，方案与计划等待批准；本文继续描述当前实现。

## 系统边界

```mermaid
flowchart TB
  App[接入应用后端] <-->|code兑换、资料、资格、关房| Control[Go V2控制层]
  Host[宿主 Native与H5] --> SDK[平台客户端 / Core]
  SDK -->|HTTPS会话、首次资源| Control
  SDK -->|授权ZIP下载与校验| ZIP[资源存储]
  SDK --> Launcher[固定Runtime / Launcher / 游戏Bundle]
  Launcher <-->|V2 WSS| Control
  Control --> Tables[七张控制表]
  Control --> Contract[gamecontract模块接口]
  Contract --> B[桌球模块 / room业务]
  Contract --> G[五子棋模块 / gomoku业务]
  B --> BT[billiards表]
  B --> Worker[C++ Worker / 共享核心]
  G --> GT[gomoku表 / 成长账号]
```

- **应用后端**拥有用户登录、业务准入、房间标识和可靠关闭。平台通过登记的双向签名回调换取身份/资格，不接收外部登录JWT密钥。
- **控制层**负责应用、游戏、客户端平台、版本与资源授权，隔离 `(environment,appId,mgId,roomId)` 及用户会话；不理解球、棋子、座位数或输赢。
- **游戏模块**适配通用访问上下文，业务层保存各自权威状态并通过注入的短事务校验端口提交。桌球调用Worker，五子棋不使用桌球计算；登记配置不能安装进程未编译的Go模块。
- **SDK/Core**处理会话续期、下载/校验/安装/缓存、单活动Runtime与真实释放；游戏Bundle承担本游戏的场景、协议处理及交互。宿主仍控制容器、RTC与音频路由。

现行装配根为 [game-platform-server](../../server/cmd/game-platform-server/main.go)，已安装模块见[modules.go](../../server/cmd/game-platform-server/modules.go)。[分层设计](game-control-business-layers.md)详述数据与时序，[模块地图](game-control-system-map.md)详述依赖和提交协调。

## 数据与资源授权

`gp_applications`、`gp_games`、`gp_application_games`、`gp_rooms`、`gp_sessions`、`gp_nonces` 和 `gp_server_request_receipts` 共7张控制表，以[DDL](../../server/internal/platform/control-schema.sql)为准。应用表保留应用和通信密钥，游戏表保留模块登记，关系表保留授权、最低SDK和当前资源；旧application document.games不再授予业务权限。

新Android/iOS首次 `/v2/sdk/session` 完成应用/关系/SDK/用户/房间检查后返回本次 `game.resource`。Core只安装URL/size/SHA256授权的ZIP，复验manifest、身份、Runtime和安全解包；续期不查询或重选资源。新会话才读取更新后的资源。历史签名目录仍服务已安装旧SDK、独立Host和离线工具，不是新平台会话的前置。

## 进入、操作和结束

1. 宿主以外部应用登录态取得code，SDK申请完整scope的session。外部应用房号可在首次加载前存在，平台按授权创建/复用内部映射和模块空房；加载不入座。
2. 下载期间继续续票；场景ready后以最新有效ticket联网，首份有效权威state才触发启动成功。平台包络与各游戏payload分开，见[V2 WSS](../../contracts/game-platform-v2/websocket.md)。
3. 平台房间的交互、操作和期限推进写入经过 `CommitGuard`，在短事务内复核应用revision、实例generation与发布身份；交互写入还核对用户会话版本/期限，再比较游戏快照。网络回调和慢Worker不占这些锁。已生成不可变结果驱动的五子棋成长结算使用自身幂等任务事务，不因房间已关闭或用户票到期而丢弃奖励。
4. `session/destroy` 只撤销用户访问；离座遵守游戏收据与租约。整场关闭由应用先停止新授权，再调用签名 `room_close`；业务收敛、实例closed/generation及稳定回执同事务提交。旧会话/迟到计算不能写入下一生命周期。
5. 关房不删除历史结果。新授权能在同一外部房号创建下一代次；一次性业务实例的应用需在自己后台拒绝旧实例新授权。

## 原生运行与可扩展性

[运行层](v2-core-runtime.md)负责控制器/Core/Launcher边界与释放屏障。同进程一次只活动一个游戏；切换等待旧游戏清理与新Launcher握手，不以隐藏或超时伪造释放。桌球预测配套只对[桌球架构](../games/billiards/architecture.md)成立。

五子棋成长与存储按环境、应用和用户隔离。Harmony存在独立HAR及旧模型设备证据，当前直接资源关系只支持Android/iOS，Harmony/Web加载兼容需核实，不能从模块Descriptor枚举推定可用。见[支持目录](../games/README.md)。

当前固定Native制品依赖两款游戏。通用动态加载方案尚未实施；新增普通游戏能否只更新Bundle取决于真实Runtime能力，权威玩法仍需服务端业务与授权配置。

## 发布、故障与证据

当前精简模型不提供持久全局maintenance、outbox/report/notify或maintain/resume命令。平台 release_id 只保留历史兼容元数据，不再参与应用/会话准入或派生 epoch；模块 Ensure 使用已有房间 generation。切代前持久撤销全部目标应用会话并停止旧 Go/后台，重新启用不得复活旧票据。发布采用已确认的停服、关房排空、成套迁移和验证后恢复原则，具体可执行入口和生产缺项见发布手册。

数据库/依赖故障、无效授权或坏包必须明确失败，不能用旧票、其他SHA缓存或新旧协议混用兜底。测试/容量/设备结果均绑定对应构建和环境，见[验证导航](../verification/README.md)。原V1和早期完整平台模型保留在历史导航。
