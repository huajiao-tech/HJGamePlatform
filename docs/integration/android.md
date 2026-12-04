# Android 宿主接入

当前 V2 的资源、版本、续期、状态和真实释放语义见 [Native 共用契约](native-v2.md)。本页只补 Android API 和组装差异；业务后端见[应用接入](application-v2.md)。

## 依赖与进程配置

正常双游戏交付使用 API29+、arm64，安装同一次构建、同 variant 的四个模块：`cocos-core`、`billiards-capability`、`gomoku-capability`、`platform-client`。单个模块声明 minSdk=24 不等于完整双游戏包可在 API24–28 正常运行，不用 manifest override 掩盖不支持。

准确 Maven 坐标、AAR 路径、依赖、哈希和 engineBuildId 从 `dist/dynamic-sdk/<SHA>/android/<debug|release>/manifest.json` 读取，按发布包提供的依赖组装；不要混用历史静态 AAR、重复引擎或旧 index.js。构建/审计入口见[SDK 构建](../development/sdk-build.md)。

第一次 `initSDK` 自动确保默认 Core 初始化。需要定制 Core 缓存/下载/UI 时，在此之前调用一次公开 `HJGameSdk.initialize` 并保留同一配置；不为每次 load 注册能力、固定目录、配置游戏列表或重建 Core。应用实际包名由 SDK 从 Context 读取，必须在服务端登记。

## 初始化与挂载

以下代码在 Activity 主线程执行，`appId/appKey/userId/baseUrl` 来自应用可信上下文，`appCode/gameRoomId/mgId` 来自同一目标玩法。SDK 与 controller 应由宿主会话对象持续持有，不能仅保存局部 View。

```java
GamePlatformV2 sdk = new GamePlatformV2(activity);
sdk.initSDK(new GamePlatformV2.InitParams(appId, appKey, userId, new GamePlatformV2.ServiceConfig(baseUrl)),
    new GamePlatformV2.InitListener() {
        @Override public void onSuccess() {
            // sdk.getMGList() 用于目录展示。
            // 真实登录态领 code 完成后，在仍有效的同一业务身份上调用下方 loadMG。
        }
        @Override public void onError(int code, String message) {
            // 展示失败、升级或业务拒绝。
        }
    });

GamePlatformV2.GameController controller = sdk.loadMG(activity,
    new GamePlatformV2.LoadParams(userId, gameRoomId, appCode, mgId, "zh-CN"),
    new GamePlatformV2.GameListenerAdapter() {
        @Override public void onGameStarted() { /* 首次场景/认证/权威状态已齐备 */ }
        @Override public void onExpireCode() { /* 对同 scope 异步领码，交回 controller.updateCode */ }
        @Override public void onGameDestroyed() { /* 真实释放，允许开始下一会话 */ }
        @Override public void onGameStateChange(String state, String json) {
            // gp_loading / gp_session，以及游戏定义的状态。
        }
        @Override public void onError(int code, String message) { /* 按当前代次处理 */ }
    });
container.addView(controller.getGameView(),
    new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                               ViewGroup.LayoutParams.MATCH_PARENT));
```

上面两个片段按顺序异步连接：只在 init 成功、领码成功、身份仍匹配且已有真实容器后执行 load。`mgId` 使用 Java long，不经过 JavaScript Number；跨 H5 边界始终保留十进制字符串，到 SDK 边界才严格转换。

## controller API

| 方法 | 用途 |
| --- | --- |
| `getGameView()` | 获取可嵌入 View，宿主决定布局；挂载不等于启动成功 |
| `updateCode(code)` | 重新认证同一 scope，不返回 ticket；旧领码回调先检查当前账号/房间/代次 |
| `notifyStateChange(state,json,listener)` | 提交当前 Bundle 允许的公开命令，listener 只表示桥接受 |
| `getGameState(state)` / `getPlayerState(uid,state)` | 查询已接收状态快照 |
| `pauseMG()` / `playMG()` | 展示暂停/恢复，不离座或结束共享玩法 |
| `destroyMG()` | 取消并释放此 controller，等待 onGameDestroyed 后切换 |
| `uninitSDK()` | 结束该 SDK 的初始化状态；仍不能跳过旧 controller 真实释放屏障 |

所有公开调用/回调均在主线程。Activity 销毁也会触发 Core 清理，但业务切换仍应显式 destroy 并等待确认；宿主不能因 View 已移除就把 Runtime 视作空闲。初始化时本 SDK 仍有活动 controller 会报 invalid_state；进程中另一个活动 controller 会导致 load 返回 busy。

## 宿主边界与验证

SDK 不接管宿主窗口、音频路由、麦克风或登录。Android 生命周期会影响 Core 暂停/恢复，宿主自己处理后台业务资格、页面退出和业务结束。声音开关只影响游戏输出。

使用物理设备核验真实宿主冷下载/缓存、首次状态、补码、退房、账号切换以及桌球↔五子棋连续加载/销毁；精确 AAR/资源/服务和包名必须配套。源码入口是 [GamePlatformV2.java](../../android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java)，Core 状态和释放在 [GameSessionImpl.kt](../../android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/GameSessionImpl.kt)。本地 Facade 测试不代替这些设备场景。
