# 跨系统契约地图

V2 多应用、多游戏接口、WebSocket 包络、宿主契约和各游戏规则分别版本化。外部应用接入使用本页链接的 V2 契约。

## 接口权威与失败边界

| 边界 | 生产方 / 消费方 | 权威契约 | 成功/失败语义 |
| --- | --- | --- | --- |
| 应用登录态领code | 应用后台 → Native | [通用接入](../integration/application-v2.md) | 核实真实用户及目标业务实例；完整身份不匹配或迟到响应丢弃 |
| 双向后台通信 | 应用后台 ↔ Go控制层 | [签名](../../contracts/game-platform-v2/signing.md)、[固定向量](../../contracts/game-platform-v2/signature-vectors.json)、[OpenAPI](../../contracts/game-platform-v2/openapi.json) | 身份/资格同步回调与目录、关房/查询；原始body签名和nonce防重放；report/notify/push_event当前不支持 |
| SDK HTTPS | SDK ↔ Go控制层 | OpenAPI及[当前DTO](../../server/internal/platform/contract.go) | init只校验/目录，首次session返回game.resource，续票不换资源；会话票私有且scope固定 |
| SDK WSS | 游戏网络层 ↔ Go控制层 | [V2通用包络](../../contracts/game-platform-v2/websocket.md) | 当前票认证、首份权威state、命令路由；包络不定义某个游戏的payload |
| Go控制层 ↔ 游戏模块 | platform ↔ 安装模块 | [gamecontract.Module](../../server/internal/gamecontract/module.go) | 已授权Access、独立Snapshot/Command、CloseRoom和提交屏障；规则由模块严格校验 |
| Native ↔ Core/Runtime/Bundle | V2门面 ↔ 单活动运行层 | [Native共用契约](../integration/native-v2.md)、[运行边界](v2-core-runtime.md) | 当前SHA资源、代次隔离、真实释放；命令completion只确认桥接受 |
| 游戏业务持久化 | 模块 ↔ MySQL | [桌球房间](../games/billiards/room-contract.md)、[五子棋适配](../games/gomoku/platform-adapter.md) | 权威事务成功后发布state；玩法/席位/结果不由客户端播放完成决定 |
| 大西瓜棋盘 | Cocos 客户端 ↔ Go 大西瓜模块 | [平台适配](../games/watermelon/platform-adapter.md)、[V2 WebSocket](../../contracts/game-platform-v2/websocket.md) | 客户端计算并提交快照，Go 校验提交、权限、期限及结果 |
| 桌球计算 | Go桌球业务 ↔ C++ Worker | [worker.proto](../../server/proto/worker.proto)、下节约束 | 私有计算服务，无玩家认证和业务幂等账本；失败不提交可信快照 |

新游戏扩展见[开发指南](../development/new-game.md)。游戏共用生命周期不意味着共用桌球两座、16球、shot或操作ID格式。

## 桌球Worker计算边界

本节只适用于桌球，不是所有游戏平台模块必须实现的协议。`PhysicsWorker.Initialize`返回固定版本的16球初始停稳快照，初始state_version=1；房间准备阶段归Go。`Execute`接收match/operation/turn/expected-version、可信before及oneof操作，Worker只回显操作身份，不认证用户，不保存幂等收据。

非法参数为INVALID_ARGUMENT，轮次/阶段为FAILED_PRECONDITION，忙为RESOURCE_EXHAUSTED，取消为CANCELLED，超预算失败；Go不提交失败计算。停稳恢复原子校验配置、16球位置/活动状态/零速度，失败保持原计算状态；这是私有RPC，SDK没有提交可信物理状态的入口。

轨迹观察在每次碰撞后和逻辑步结束通知借用的只读状态，同时间按sequence顺序，不经有限音效队列；观察器取消使计算失败。每杆最多12000逻辑步（50秒）、最多4096输出帧，普通样本60Hz；Worker接收上限64KiB、发送上限8MiB。开发监听默认127.0.0.1:50051，不是公开鉴权服务。

Frame只有球位和active；相邻帧插值球位，active仅在事件端点切换。同时间多碰撞按sequence应用到最后一帧，不能跨碰撞做平滑或把缺帧当成功结果。

Go compute.Client限制三秒调用和8MiB响应，并校验操作身份、版本、有限球位、帧顺序、起止快照及落袋一致性。任一失败返回nil结果、不改变可信房间。duration取共享核心停稳帧time，不再按steps/240另算后做精确浮点比较；该重复计算曾出现1 ULP偏差。

Go持久化操作ID和成功小收据，同ID同文重试返回原收据并另行同步当前state，同ID异参拒绝；Worker纯计算重试不承担业务账本。桌球计算身份和预测/服务端配套见[计算身份](computation-identity.md)，本机RPC/数据库验证不代表目标集群容量或精确宿主包验收，见压测方法。

## 持久事实与发布

控制层七表负责应用、授权、实例、会话及通信保障，详见[当前V2架构](game-platform-v2.md)；游戏自己的房间/操作/结果由相应业务服务维护。关房与模块提交共用CommitGuard，旧代次不能在关闭后继续写入。数据库验证、资源发布、SDK包和业务宿主的版本须逐一配套，不以旧文档测试数字代替当前证据。

五子棋按环境、应用和玩家隔离房间与成长。默认模块声明 Android、iOS、Harmony；Web 由独立大厅模式装配。见[五子棋适配](../games/gomoku/platform-adapter.md)。
