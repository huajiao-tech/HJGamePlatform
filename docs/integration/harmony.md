# Harmony V2 接入

按 [独立鸿蒙 Demo](../../demo/harmony/README.md) 准备同一候选的 HAR、资源与宿主。按 [共用 Native V2 契约](native-v2.md) 实现应用登记、领码、续票、关闭和关房。

宿主创建 GPServiceConfig(baseUrl)，使用可信的 HTTPS 根地址。调用 GamePlatformV2.initSDK 初始化；getMGList 展示授权目录；取得对应应用、用户、游戏和房间的 code 后调用 loadMG。将 controller 的 GPGameViewModel 挂载到一个 GamePlatformView，在 UI 线程处理公开回调。

首次 session 返回带大小和 SHA-256 的游戏 ZIP 地址。SDK 校验平台、库存和版本后加载 Bundle。同一会话续票时继续使用原有资源。场景 ready、联网、首份权威状态须分别验证。

宿主切换游戏、账号或会话时先调用 destroyMG，等真实释放回调后再加载。视口和输入使用[通用布局能力](game-view-layout.md)。应用后台通过 [V2 关房](application-v2.md#整个玩法关闭与恢复) 管理整个玩法的生命周期。

本地构建和端到端验收见 [SDK 构建](../development/sdk-build.md) 与 [真机流程](../../demo/harmony/README.md#双机验收)。
