# 应用与宿主接入

各平台接入条件见下列对应文档，候选与设备验证从[验证资料](../verification/)进入。

接入方提供应用登录、业务房间资格和玩法的开启/结束；游戏平台提供游戏目录、授权会话、资源选择、游戏模块和权威状态。宿主通过公开 SDK 承载游戏 View，游戏操作随后直接连接游戏平台。

## 从哪里开始

| 任务 | 入口 |
| --- | --- |
| 业务平台接入、后台/H5/Native分工与玩法关闭 | [应用 V2 接入](application-v2.md) |
| Android/iOS 共用的资源、续码、加载与真实释放 | [Native V2 接入](native-v2.md) |
| 集成公开 API 和平台包 | [Android](android.md)、[iOS](ios.md) |
| 核实 Harmony 当前实现与发布边界 | [Harmony](harmony.md) |
| 从本地数据库启动平台并运行三个 Web 游戏 | [独立大厅](../../demo/standalone/README.md) |
| 测试资源交付 Core、USB 或离线示例 | [独立 Host 与 Demo](demo-host.md) |
| 开发新游戏、构建 SDK 或资源 | [开发指南](../development/README.md) |
| 大西瓜平台适配、观战和动态更新 | [专项适配](../games/watermelon/platform-adapter.md) |

HTTP 字段以 [OpenAPI](../../contracts/game-platform-v2/openapi.json) 为准；后台签名以[签名规范](../../contracts/game-platform-v2/signing.md)与[固定向量](../../contracts/game-platform-v2/signature-vectors.json)为准；WSS 通用包络以[实时契约](../../contracts/game-platform-v2/websocket.md)为准。游戏状态和命令在[各游戏文档](../games/README.md)，不要把桌球的物理 mode、两座或击球命令当作所有游戏的协议。

## 最短接入路径

1. 由平台管理员在目标环境登记应用、真实包名、回调和游戏，建立 `gp_application_games` 中的应用×游戏×平台授权及资源；步骤见[数据库初始化](../delivery/game-platform-database-initialization.md)。
2. 应用后台实现登录态领 code 以及 `get_sstoken`、`update_sstoken`、`get_user_info`；私密房策略还需 `authorize_room`。两个通信方向共用一把后台密钥，严格配置为 communication_key.secret_base64；会话加密和应用JWT密钥各自独立。
3. 宿主安装同源配套 SDK，调用 `initSDK`，从 `getMGList` 展示可选游戏；用户选择玩法后，以真实登录态取得 code 和完整业务身份，调用 `loadMG`。
4. SDK 建立授权会话，从首次响应中的 `game.resource` 下载并验证内容；场景 ready 后用最新私有 ticket 连接 WSS。`onGameStarted` 还需连接认证和首份权威状态。
5. 响应 `onExpireCode`，给同一 controller 补 code。切换游戏、房间、账号或环境，先销毁旧 controller，等待真实 `onGameDestroyed`。
6. 用户退出销毁单个会话；业务玩法结束由应用后台持久化关闭意图，签名调用 `room_close`，不以移除 View 代替共享房间关闭。

## 平台与游戏范围

| 实现 | 当前接入边界 |
| --- | --- |
| Android | 当前 V2 首次会话直接资源路径；交付目标 API29+、arm64。Core 的 API24 声明不等于双游戏交付支持低版本 |
| iOS | 当前 V2 首次会话直接资源路径；iOS15+、真机 arm64 |
| Harmony | 0.4.2 候选 HAR 只接受 Schema 4 游戏资源 ZIP。候选、配套资源及服务器的真机验证按实际制品核对。见 [0.4.2 接口文档](harmony-api.md)。 |
| 桌球 | 已安装真实服务端模块与 Native 能力；实际应用和端由授权、资源及验收共同决定 |
| 五子棋 | 默认模块声明 Android、iOS、Harmony。独立大厅模式另外提供 Web，加载仍需应用授权与匹配资源。见[五子棋适配](../games/gomoku/platform-adapter.md)。 |

完整维度与游戏入口见[游戏目录](../games/README.md)。接入端需要核对模块声明、应用授权、配套资源和实际设备行为。

## 身份、版本与信任

- `appId`、`environment`、用户、`mgId`、业务游戏房间共同确定会话作用域。外部房间 ID 不自动等于直播间 ID。
- `appKey` 是公开客户端应用标识；code 是应用的短期登录凭证，SS token 只在后台间交换，平台 ticket 由 SDK 私有持有。后台签名密钥不进入 App/H5。
- 新 Android/iOS SDK 自报根 `VERSION` 中的 M.F.B，例如 `0.3.0`。不可变制品 SHA/variant、runtime/resource 请求版本、ZIP 内版本和游戏规则身份分别使用，详见[共用版本与资源语义](native-v2.md#版本与资源身份)。
- 宿主不注册逐游戏 Native 能力，不配置固定 mgId 清单、目录 URL、引擎来源或 ZIP 下载地址。宿主提供可信服务根地址，服务端决定本次授权资源。
- 旧 SDK 的签名目录路由和独立 Core Host 仍有明确用途；它们不构成新 PlatformSession 的接入前置，也不提供失败后跨 SHA 回退。
