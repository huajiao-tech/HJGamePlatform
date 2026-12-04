# Android/iOS Native V2 共用接入

本页是当前 Android/iOS 首次会话直接资源、续码与生命周期的共享权威。端内 API 用法见 [Android](android.md)、[iOS](ios.md)；后台见[应用接入](application-v2.md)。[ADR0009](../architecture/adrs/0009-application-game-direct-resource.md)说明资源选择的取舍，[资源方式比较](../architecture/resource-resolution-comparison.md)保留历史演进。

## 配套制品与初始化

Android 正常 V2 依赖同源同 variant 的 `cocos-core`、`billiards-capability`、`gomoku-capability`、`platform-client`；iOS 对应 `HJGameCore`、`HJBilliardsCapability`、`HJGomokuCapability`、`GamePlatformV2`。只有 Core 包含 Cocos 引擎；两款 Native 库由 Core 固定加载并绑定到每轮新 VM，宿主不逐游戏注册能力。

宿主提供 Native 可信的 `ServiceConfig(baseUrl)`，不提供固定 mgId 清单、mgId→资源映射、目录 URL、releaseId、引擎来源或 ZIP 下载地址。服务基址仅允许 HTTPS 根地址，不含凭据、子路径、查询或片段；SDK 派生同主机、同端口、路径为 `/v2/ws` 的 WSS 地址。0.4.1 不再读取 SDK 环境表，初始化参数移除 environment，三个宿主必须与新 SDK 同步编译；旧初始化签名不保留。历史环境表仅供已冻结旧制品核验。

第一次 `initSDK` 会确保默认 Core 已初始化。宿主若需要自定义缓存/下载/UI 策略，须在这之前完成一次进程级 Core 初始化并保留同一配置对象，之后换账号/游戏不重建 Core 配置。Core 初始化不登录、不领码、不下载或启动游戏；V2 init 才校验应用、真实包名、SDK 版本并取得可展示目录。`getMGList` 可用于展示，`loadMG` 不使用缓存名单提前拒绝；最终授权由首次 session 的 Go 判断。

初始化和首次 session 请求由服务端确定已登记的环境。SDK 使用宿主配置的 HTTPS 基址；资源 URL 来自首次授权的 session。缺少有效 session 或资源授权时会话失败。

宿主切换应用、账号或部署环境时结束当前会话，等待原 Runtime 释放后重新初始化。

## 版本与资源身份

| 身份 | 当前含义 |
| --- | --- |
| 公开 SDK_VERSION / sdk_version | SDK 自报根 `VERSION` 的 M.F.B，例如 `0.3.0`；Debug/Release 不改此值，宿主不手填 |
| 源码 SHA、平台、variant | `dist/dynamic-sdk/<SHA>/<platform>/<variant>/manifest.json` 追溯构建；Maven 坐标可带 SHA，不能当业务 SDK 版本 |
| runtime_version / resource_version 请求字段 | 当前 Android/iOS 门面分别发送 `2.0.0`；与 SDK M.F.B 和 ZIP 包内版本不同 |
| module / module_version | 服务端安装模块及其版本，例如 billiards/1、gomoku/1 |
| content_game_id | 资源 manifest 的游戏 ID，由获准 game 描述给出，不从 mgId 数字猜测 |
| ZIP version、engineBuildId、runtimeApiVersion | 由本次 SHA 绑定的 manifest 读取；Go 不另配置包内 version |
| hostContract / WSS protocol | 当前均为2，但各有职责，不等于桌球 mode.protocol 或计算身份 |

最低 SDK 按三段0..999整数比较，不按 SemVer 主版本推断资源兼容。已安装旧 SDK 的 hash 后缀版本有明确的精确 catalog 路由；新裸 M.F.B 不依赖逐版本 games 白名单。完整版本政策见[版本约定](../delivery/versioning.md)。

## 游戏资源清单与 SDK 版本

本节无平台schema4支持针对更新后的0.4.1制品；此前同版本号制品不因此获得该能力。SDK读取能力与游戏源码迁移分别管理：当前分支两款旧adapter继续使用现有ZIP/legacy，游戏音频、网络和布局实现由主线维护。已有冻结schema4 ZIP仍可读取；线上通用ZIP切换按实际制品覆盖单独验收。

0.4.1 读取 schema 3 和 schema 4，解析后归一化为同一个准备结果，继续复用原会话、Runtime、Launcher 和 Bundle/场景入口。schema 3 保留其历史字段形状和必需平台；schema 4 可省略 platform，不使用 engineBuildId/requiredCapabilities，若声明 platform 仍检查目标一致；未知格式或缺少其他必要资源字段仍失败。

| 包内 minSdkVersion | SDK 行为 |
| --- | --- |
| 字段不存在 | 作为旧包兼容情形，跳过最低版本比较 |
| 合法三段 M.F.B | 与根 VERSION 派生的实际 SDK 版本逐段按整数比较；相等或更高继续，否则报不兼容 |
| 存在但为空、null、类型或格式错误 | 格式错误，不能进入缺字段兼容分支 |

三段各为 0–999，不接受前导零或候选后缀。资源 version、schemaVersion、SDK VERSION、Pod 候选号分别保留原义。最低版本不足在启动脚本前拒绝，旧签名目录加载也不能以另一份 LKG 绕过这一拒绝。包内 engineBuildId 不再与已安装 SDK 作通用能力强配对；旧签名目录仍验证游戏/资源版本/Bundle/场景一致，不再因它的 engineBuildId 或能力列表与 ZIP 不相等独立拒绝；SDK 构建来源、制品完整性及 Native 计算契约证明仍保留。

Native 将根 VERSION 放入可选 context.sdkVersion，游戏可用 `api.context().sdkVersion` 读取；旧 SDK 未提供时得到缺失值，不能伪造 0.0.0 或据此承诺支持所有历史 SDK。该信息出口与 SDK 读取包内 minSdkVersion 是两个方向。只有 iOS Pod 分发链路（包括其 Framework 归档与校验）读取独立候选版本文件；候选号不传入游戏。

游戏脚本如何读取 SDK/资源版本、使用 Cocos 标准 API 识别 Android/iOS/鸿蒙、处理旧 SDK 缺字段，以及完整启动参数与后续消息，统一见[游戏运行信息](../development/game-runtime-context.md)。`context.platform` 是启动配置对象，不是平台名称。

## 可选 Native 调试信息

Android `GamePlatformV2.InitParams`、iOS `GPInitParams`、Harmony `GPInitParams` 均增加最后一个可选/重载 `showinfo`，旧调用默认 false。宿主 Debug 显式传 true；Release 默认 false，显式 true 仍可展示。它只控制信息 View，不启用 USB、不改变授权或游戏启动协议。Android/iOS 旧四参数初始化仍保留；鸿蒙第五参数有 false 默认值。

Native 信息展示实际 VERSION、资源版本、最低 SDK、环境、资源来源/缓存、固定 USB 路径及当前会话缓存 ZIP/Bundle/摘要和加载阶段。最低版本未读与“已经读过且无声明”区分显示。View 不拦截触控，不给游戏增加第二个入口；销毁时清空并沿原流程释放。Android/iOS 可通过会话 `runtimeInfoJSON` 取同源诊断；静态 SDK 版本出口与游戏的 context.sdkVersion 均继续取 VERSION。

三端 USB 根目录的显式 Debug Host 注册独立于该参数，也独立于 SDK 的 Debug/Release 构建类型。详细路径、签名回执和多游戏操作见[USB 本地调试](../development/local-debug.md)。

## 首次会话直接资源

`loadMG(userId, roomId, code, mgId, language)` 向平台提交完整 scope；Go 核实应用/包名/版本、登记游戏/已安装模块、`gp_application_games` 授权与最低版本，再通过应用回调核实用户及房间资格。

首次成功响应中的 `game` 包含模块/内容身份和 resource，以下只是片段：

```json
{
  "game": {
    "mg_id": "20000001",
    "module": "billiards",
    "module_version": "1",
    "content_game_id": "billiards",
    "sdk_version": "0.3.0",
    "resource": {
      "url": "https://cdn.example.invalid/game.zip",
      "size": 123456,
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "platform": "android"
    }
  }
}
```

iOS resource.platform 为 `ios`。这不是可用下载地址；真实字段由服务器返回。新 SDK 首次响应缺 resource 明确失败。

Core 只运行本次授权 SHA 的 ZIP：校验 HTTPS、精确长度和 SHA256，再解析支持的 manifest、核对 gameId/platform、文件清单、路径/链接/可执行内容及最低 SDK 要求。bundle、scene 和资源版本从该 ZIP 内读取。包内 runtimeApiVersion 保留合法正整数，不再要求等于 1；真实 Launcher protocolVersion=1 和业务通信协议保持原义。缓存命中也复验 ZIP、解包文件和版本准入，不能让“本机已有文件”代替会话授权。

首次选择在会话内固定。refresh/reauthenticate 保持 session 和模块/内容身份，响应可省略 resource；不重新读取当前资源列、不换包、不重新下载。发布新资源影响下一次新会话。直接加载失败不能使用其他 SHA 的 LKG 或签名目录回退；缓存仅复用当前授权 SHA。

旧签名目录仍服务已安装旧 SDK 或独立 Core Host，保留固定验签身份、通道/防降级和旧分发路径；其信任模型独立于当前 HTTPS 会话授权资源。不要为直接资源重建第二份目录或设计新的隐式兼容路径。

## 准备、加载状态和启动

SDK 先取得会话再下载；下载期间照常续票或补码。Core 场景 ready 后，控制器只发一次携最新 ticket 的 load，避免下载前初始票过期。WSS 换票会重建连接并同步，旧连接回调受 generation 隔离。

`onGameStarted` 每次 controller 只触发一次，必须同时满足场景 ready、已认证连接和首份权威 state。下载完成、View 已挂载、Core 的 ready 都不单独表示游戏启动成功。load 不自动占座或开局。

Core 进度通过现有 `onGameStateChange("gp_loading", json)` 公开转发：

| 字段 | 语义 |
| --- | --- |
| stage | checking/downloading/verifying/installing/launching/ready/retryable_error/terminal_error |
| completedBytes / totalBytes | 实际计数；总量未知时不伪造百分比 |
| retryable | 是否为可重试资源错误 |

回调不包含 URL、私有目录、code 或 ticket。宿主可按自己的当前身份/代次保留最近快照供 H5 查询；ready 映射为 synchronizing，只有 onGameStarted 才是 connected。Core/Native 已承担下载 UI，H5 不再叠加一套下载遮罩。失败重试先真实销毁旧 controller，迟到下载和领码结果不能挂到新身份。

## 续码、命令与错误

SDK 自动续 ticket。`onExpireCode` 要求宿主使用原 app/env/mg/room/user 重新领 code 并调用同一 controller 的 `updateCode`；传入 code 不代表认证已成功，30秒截止时间保持到真实认证恢复。普通 refresh 不带 code；需要重新登录或永久拒绝时不能无限补码。

公开 `notifyStateChange` 将获准命令交给当前游戏 Bundle；completion 仅确认本地桥接受，业务结果等待权威回调。`getGameState/getPlayerState` 读取已有投影，不触发后台操作。当前 Android/iOS 支持游戏声音开关/音量，影响游戏输出，不接管宿主音频路由或麦克风；具体玩法支持哪些 self_* 操作由游戏定义，见[游戏文档](../games/README.md)。

平台错误保留2001–2019；Native 本地错误2101 busy、2102 invalid_state、2103 transport、2104 runtime。`onError` 可能只是一次非法 updateCode/命令等操作错误；终态检查 SDK 的 `gp_session` failed/error_code。`needs_auth` 等待原 scope 补码；应用/房间拒绝、版本不匹配或关房需要收敛退出，不能一律当作网络可重试。

## 单活动 Runtime 与真实释放

所有公开 API 和回调在宿主主线程。每进程只允许一个活动 controller/Core session/游戏 Runtime，Cocos 引擎可常驻，每次会话使用新 VM 和独立上下文。Native 库不因引擎常驻而继承上一游戏的用户/房间/票据。

切账号、房间、环境、游戏或与其他引擎交接时：

1. 使宿主原身份与领码/订阅回调失效；对旧 controller 调用 `destroyMG`。
2. SDK 取消续票/下载/异步回调、撤销平台会话并销毁 Core；Core 等待任务、资源租约和 Runtime/VM 的实际释放。
3. 收到原 controller 的 `onGameDestroyed` 后再创建下一会话。移除 View、destroy 方法返回、固定延时和超时都不能代替该屏障。

平台门面8秒未确认清理会报2104 `destroy_not_confirmed`，仍保留占槽；不能伪造 onGameDestroyed 或强行开始下一局。后续是否收到真实完成取决于底层清理；宿主取消该次切换并保留故障信息。

`pauseMG` 或隐藏 View 只暂停展示，不等于服务端离座。主动退座由游戏允许的 leave/self_in:false 完成；destroy 尽力撤销单会话，不关闭其他用户的共享房间，也不伪造离座/结果。整个玩法由应用后台 [room_close](application-v2.md#整个玩法关闭与恢复) 处理。

## 验证入口

离线 Core/Facade 测试覆盖信任、ZIP/缓存、取消、续期与真实释放状态；真实渲染、网络、宿主窗口、业务登录、多游戏切换和声音共存需用精确配套产物在实际设备验证。检查入口与构建参数见[SDK 构建](../development/sdk-build.md)，历史 TEST/设备记录不能转作新包的通过结果。


## 可选错误报告（SDK 0.4.1）

`gp_loading` 的错误阶段、`gp_session` 的 failed 状态可带 `error_report`：
`schemaVersion=1/key/category/message/phase/catalogSha256`，可选 `sourceRetryable`。
报告来自编入 SDK 的三端代码，不读取运行时 JSON；现有数字码、reason 和 onError 签名/消息含义保持。
sourceRetryable只记录底层提示，不开放新的资源重试。Native仅依据本次failed终态中的合法已知资源／能力报告保存本身份内的失败并返回retryable=false；缺失、未知版本、非法详情或未识别错误保留旧SDK策略，原有认证重试不变。

Android/iOS 平台层在同一失败回调链内合并错误阶段及具体原因；宿主须先保存当前身份/代次的报告，再执行原终态/销毁路径。
缺少、版本未知或格式错误的详情只丢弃详情，继续原状态；普通操作 onError 不等于整会话失败。
业务关闭/身份失效提示优先，旧代次报告不可更新新会话。报告不得转发异常正文、URL、路径或票据。
资源加载失败后，在当前会话身份内保留失败状态。宿主在 SDK 确认完成销毁后按正常会话流程发起后续合法加载。业务身份结束、切换账号或销毁宿主时按 SDK 生命周期清理会话。

定义唯一源为 `contracts/game-platform-v2/error-catalog.json`，生成源码纳入正常编译；流程见[SDK 构建](../development/sdk-build.md#原生错误目录与制品检查)。
