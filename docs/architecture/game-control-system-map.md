# 游戏控制层重构系统地图

本文说明现行模块依赖和提交协调；重构前拓扑保留在历史地图。七表的读写时序见[分层设计](game-control-business-layers.md)，实施次序与验收见[Go实施计划](game-control-business-layers.md)。

## 系统边界

本页范围为Go控制层及模块依赖；宿主与内容边界见[系统设计](system-design.md)。源码、应用授权、TEST部署和设备证据分别核实，不能从地图推定开放状态。

外部应用统一使用现有V2 HTTP/WSS契约，用户只凭code/session/ticket访问。应用服务端使用一把双向共享通信密钥；appKey保持非秘密公开标识。应用自行管理宿主登录凭据和业务实例规则。

## 当前系统地图

```mermaid
flowchart TB
  Host[外部应用与Native SDK] --> API[现有V2 HTTP/WSS入口]
  App[外部应用服务端：任意接入系统] <--> CB[双向签名身份/资格回调]
  subgraph Control[游戏控制层：platform]
    API --> Auth[应用授权、会话与票据]
    CB --> Auth
    Auth --> Route[游戏目录与模块路由]
    Route --> Life[外部实例与generation]
    Life --> Commit[通用短事务提交协调]
    Apps[gp_applications]
    Games[gp_games]
    Grants[gp_application_games]
    Rooms[gp_rooms]
    Sessions[gp_sessions]
    Security[gp_nonces / gp_server_request_receipts]
    Auth --> Apps
    Auth --> Sessions
    Route --> Games
    Route --> Grants
    Life --> Rooms
    API --> Security
  end
  Route --> Contract[gamecontract：通用模块接口]
  Commit --> Contract
  subgraph Business[游戏业务层]
    Contract --> Adapter[桌球模块适配器]
    Adapter --> Billiards[原room业务实现]
    Billiards --> BD[四张billiards表]
    Contract --> Gomoku[五子棋适配及规则]
    Gomoku --> GD[gomoku表及成长]
    Billiards --> Worker[原桌球Worker]
    Contract --> Other[其他游戏按接口实现]
    Other --> OD[该游戏自己的业务表]
  end
  Core[客户端既有Core资源加载] --> Catalog[独立内容服务与签名目录]
  Catalog --> ContentDB[既有hj_content表]
```

控制层拥有应用、游戏、授权资源关系、实例、会话及两项通信保障存储，共7表；它不是各游戏共同的局、席位、比分或结果系统。现有真实模块包含桌球与五子棋，图中其他模块表示未来扩展，不表示已验收任意游戏。内容服务独立运行、与桌球在测试环境共库分表，不搬入控制层。

## 所有权与依赖方向

| 组件 | 拥有的数据/规则 | 可以依赖 | 不得承担 |
| --- | --- | --- | --- |
| platform | 应用、游戏目录、外部实例、访问会话、签名/幂等 | gamecontract及自己的存储 | 导入桌球room类型、解读球/两座位、决定胜负 |
| gamecontract | Scope/Access/RoomRef、模块能力、命令/快照信封、提交端口 | 标准库；同库事务边界所需的抽象 | 具体游戏模型、Live字段、秘密凭证、各游戏SQL |
| games/billiards | 控制层与桌球间的身份/状态/错误/能力转换、桌球实时展示扩展 | gamecontract、room、cue等桌球组件 | 实现另一套应用认证或自行查询gp表 |
| room | 原桌球房间、操作幂等、规则推进和结果 | 原业务DAO、Worker接口、注入的通用提交端口 | 导入platform、调用Live、读取gp_* |
| 装配根 | 模块安装、依赖注入、服务与调度启动 | 控制层与具体模块 | 以登记配置动态加载任意Go代码 |
| 内容服务 | 包、签名目录、channel、revision | 既有hj_content存储 | 管理appID/mgId访问权限或运行对局 |

模块注册表按模块标识查找实现。新增游戏实现模块接口并由装配根注册；修改平台目录行本身不能安装一个进程中不存在的模块。目录从gp_games读取，并与已安装模块Descriptor声明的名称、版本、平台和能力核对；release只保留SDK兼容配对，不再维护另一份游戏目录。

## 启动配置与发布入口

Go采用现有环境YAML及镜像打包机制：config.test.yaml/config.prod.yaml → /app/config.yaml → game-platform-server。基础设施配置复用数据库、Worker DNS与mTLS；监听8788，公网HTTPS/WSS由网关终止TLS。V2不依赖旧auth签名密钥，应用通信密钥从gp_applications读取。

platform.release 声明 SDK 兼容策略，并保留可选 release_id 历史输出元数据；后者不参与 Go 配对；游戏名称、mgId、内容映射和启停由gp_games维护。游戏模块Descriptor声明已安装代码及实现能力，配置/数据库登记不能安装未知模块。目录和加载还需与gp_application_games关系及最低SDK取交集，首次session返回该关系的资源。模块声明平台不等于新控制层允许该平台关系。

平台服务与 Worker 自部署参见[单机部署](../../server/deploy/compose/README.md)。`/healthz` 提供进程健康，`/v2/readyz` 检查数据库和已启用模块所需的 Worker。

## 通用模块边界

必需接口为Name、Descriptor、Ensure、Hint、Snapshot、Execute、CloseRoom、Revision；业务登记来自gp_games，安装元数据来自模块Descriptor。结果读取、Presence、期限推进和实时展示采用可选能力接口；不要求所有游戏提供Worker、球杆、两座位、回合或结果推送。现有公开包络不变，具体游戏payload由模块解释。

| 调用 | 传入 | 返回/副作用 |
| --- | --- | --- |
| Ensure | 模块房间引用、受信初始化上下文 | 幂等取得空房；不自动入座 |
| Snapshot/Hint | 已验证访问范围和模块房间引用 | 通用revision等元信息及模块快照；模块负责身份投影 |
| Execute | 受信Access、RoomRef、命令信封 | 业务ACK/快照变化；不接收HMAC、JWT、ss_token或ticket |
| CloseRoom | RoomRef、受控关闭原因和共享提交上下文 | 收敛运行状态、返回真实取消局；不编造胜负 |
| Result（可选） | Access、RoomRef、模块结果标识 | 模块定义的结果及外部身份投影 |
| Realtime（可选） | 已鉴权上下文和模块事件payload | 模块自己的有界、合并、TTL、乱序及所属scope检查 |
| Scheduled/Presence（可选） | 系统或连接上下文 | 模块自己的到期推进/断线宽限；不是通用人数统计 |

控制层不再判断module==billiards/lobby-probe。球杆的actor/turn/revision/租约/TTL判断归桌球模块实时扩展；控制层只维护通用连接、权限和发送边界，保持现有cue_pose包络。测试替身仅用于证明抽象，不以probe替代第二款生产游戏验收。

Messages是游戏账号消息的可选接口，模块自行允许消息种类且使用已鉴权身份；五子棋成长/结算消息不成为通用规则。

## 提交协调与关房竞态

只在HTTP入口检查会话是不够的：命令可能先通过认证，再在Worker计算期间被撤权或关房。平台房间状态、操作及期限推进写入必须经过控制层注入的短事务校验端口；这不包括游戏已生成结果驱动的独立账号结算。

顺序为：事务外准备/计算 → 开短事务 → 按应用/实例/业务房间/会话的统一锁序复核访问证明 → 比较原业务快照 → 写业务状态及结果 → 提交。证明包含应用revision、实例generation和发布身份；交互写入还检查会话版本/期限，系统期限推进不依赖用户票。业务代码无需知道这些字段的存储位置。五子棋既有不可变结果驱动的成长结算由自身幂等事务继续完成，关房不抹掉已生成奖励。

关闭使用相同协调器和锁序，实例关闭事实、业务收敛和稳定回执在同一提交内完成。无模块房间时仍能保存关闭事实。关房不等待慢Worker完成，迟到结果提交时必须被拒绝。网络回调、Worker计算不占用上述数据库锁。第一期采用现有同库事务前提，不假设已经支持跨库分布式提交。

```mermaid
sequenceDiagram
  participant C as 游戏控制层
  participant A as 模块适配器
  participant B as 桌球业务层
  participant W as Worker
  participant T as 通用提交协调器
  participant D as 共享数据库
  C->>A: Execute(已验证访问上下文)
  A->>B: 原桌球命令
  B->>W: 事务外计算
  W-->>B: 待提交结果
  B->>T: 请求短事务写入许可
  T->>D: 复核应用、实例、会话与代次
  alt 访问仍有效且业务快照一致
    T-->>B: 同事务提交上下文
    B->>D: 仅写本游戏表
    D-->>C: 提交成功
  else 已关闭、撤销、过期或快照变化
    T-->>B: 拒绝或按原冲突规则重试
    B-->>C: 不提交迟到结果
  end
```

## 代码落点

```text
server/cmd/game-platform-server/       装配、显式管理命令
server/internal/platform/             游戏控制层与自身DAO
  app / game / session / room         按职责拆分文件；不为目录数量新增服务
  signing / callback / commit         通信与通用事务协调
  control-schema.sql                 7张控制表的当前结构，包含授权资源关系
server/internal/gamecontract/         通用接口、上下文、错误与能力边界
server/internal/games/billiards/      桌球适配、状态/身份/结果投影、实时扩展
server/internal/room/                 保留原桌球业务路径，移除平台存储耦合
server/internal/compute/              保留原Worker调用
server/tests/...                     隔离集成与独立模块替身
```

可以移动适配和测试，不搬动C++/Native/游戏资源，也不为统一名称大规模重命名原桌球核心。字段与运行入口以当前DDL、源码和[初始化说明](../delivery/game-platform-database-initialization.md)为准；旧实施计划保留历史依据，不作新环境操作清单。
