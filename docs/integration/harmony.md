# Harmony V2 接入

SDK 0.4.4 的 ArkTS 方法、参数、回调、调用示例和错误码见 [0.4.4 接口文档](harmony-api.md)。游戏资源 ZIP 使用 Schema 4，旧资源须重建，并更新平台上的文件大小与 SHA-256 登记。

用 `ohpm install @hj-live/hjgame-platform@0.4.4` 安装。HAR 仅声明 `ohos.permission.INTERNET`。

按 [独立鸿蒙 Demo](../../demo/harmony/README.md) 准备同一候选的 HAR、资源与宿主。按 [共用 Native V2 契约](native-v2.md) 实现应用登记、领码、续票、关闭和关房。

宿主先向用户展示 [SDK 隐私说明](harmony-sdk-privacy.md)，由宿主保存和执行用户的选择。使用 `GPInitParams.forApplication(appId, appKey, new GPServiceConfig(baseUrl))` 配置可信 HTTPS 根地址。用户同意后调用 `GamePlatformV2.initSDK` 和 `getMGList`，目录请求不传 UID。升级时先更新平台服务，再更新 HAR。现有构造函数仍可用于宿主本地锁定用户，旧参数中的 UID 不会随目录请求发送。

用户选择进入联机房间时，宿主领对应用户、游戏和房间的短期 `code`，然后将应用内 UID、房间号和 `code` 传给 `loadMG`。将 controller 的 `GPGameViewModel` 挂载到一个 `GamePlatformView`，在 UI 线程处理公开回调。准备页继续展示宿主回调提供的昵称和头像。

用户拒绝时留在可重新选择的说明页面。用户撤回时，停掉宿主的房间列表、领码和自动续连，移除游戏视图并调用 `destroyMG`、`uninitSDK`。已有会话可以发送一次销毁请求，等待实际的 `onGameDestroyed` 后才允许重新进入联机流程。尚在初始化时调用 `uninitSDK` 会取消初始化请求。

首次 session 返回带大小和 SHA-256 的游戏 ZIP 地址。SDK 校验平台、库存和版本后加载 Bundle。同一会话续票时继续使用原有资源。场景 ready、联网、首份权威状态须分别验证。

宿主切换游戏、账号或会话时先调用 destroyMG，等真实释放回调后再加载。视口和输入使用[通用布局能力](game-view-layout.md)。应用后台通过 [V2 关房](application-v2.md#整个玩法关闭与恢复) 管理整个玩法的生命周期。

本地构建和端到端验收见 [SDK 构建](../development/sdk-build.md) 与 [真机流程](../../demo/harmony/README.md#双机验收)。
