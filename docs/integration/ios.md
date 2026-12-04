# iOS 宿主接入

当前 V2 使用 iOS15+；本分支交付目标为真机与 Apple Silicon 模拟器 arm64 双切片。公开 API 包括 `GamePlatformV2`、`GPServiceConfig`、`GPInitParams`、`GPLoadParams`、`GPGameController`。资源/版本/续期和真实释放的共享语义见 [Native V2](native-v2.md)，端内头文件见 [GamePlatformV2.h](../../ios/sdk/Platform/GamePlatformV2.h)。

0.4.1由宿主通过`GPServiceConfig(baseURL)`传入可信服务根地址。宿主按业务环境传入各自的受信地址，例如测试用 `https://game-test.example.com`，生产用 `https://game.example.com`，并遵守进程环境锁定及重启规则。SDK不读宿主DEBUG宏，也不内置环境表；HTTP/WSS使用同一服务配置，运行上下文environment取初始化响应。非法服务配置返回2001，响应环境缺失/非法返回2013，不自动切换环境。历史v0.3.1和v0.3.1-2分别为仅prod/双环境表制品，其不可变快照保持原样。

## 组装与初始化

安装同源同 variant 的四个 XCFramework：`HJGameCore`、`HJBilliardsCapability`、`HJGomokuCapability`、`GamePlatformV2`。只有 Core 含 Cocos；两款 Native 库由 Core 加载并绑定每轮新 VM，宿主不注册能力。准确依赖、哈希、签名和 engineBuildId 以 `dist/dynamic-sdk/<SHA>/ios/<debug|release>/manifest.json` 及验证脚本为准，见[SDK 构建](../development/sdk-build.md)。双切片、来源签名和宿主验收见 [iOS Framework 构建](../development/sdk-build.md#ios-framework-构建与分发基准)。

标准 V2 使用上列四个 Framework。外部引擎由宿主独立持有，切换时须等待前一引擎真实释放。

`initSDK:completion:` 在成功前调用 `HJGameSDK.ensureInitializedAndReturnError`，完成 SDK 内部的 Core 准备；宿主无需另加一次 Core 初始化。Core 初始化、平台 HTTP 初始化、场景 ready 和首份权威状态分别处理，只有完整启动后才触发 `onGameStarted`。SDK 自行读取真实 bundle identifier。

## 调用公开门面

宿主持有 `GamePlatformV2` 和 controller，在主线程创建并调用；下面展示 Objective-C API。传入值必须属于同一次登录和同一目标玩法。

```objc
self.gameSDK = [GamePlatformV2 new];
GPInitParams *init = [[GPInitParams alloc] initWithAppId:appId
                                              appKey:appKey
                                              userId:userId
                                             service:[[GPServiceConfig alloc] initWithBaseURL:baseURL]];
[self.gameSDK initSDK:init completion:^(NSInteger code, NSString *message) {
    if (code != 0) return;
    // getMGList 用于目录展示；使用应用登录网络栈为选定玩法领 code。
    // 回调后再次校验账号/房间/游戏与宿主当前代次，再执行下段 load。
}];

GPLoadParams *load = [[GPLoadParams alloc] initWithUserId:userId
                                                roomId:gameRoomId
                                                  code:appCode
                                                  mgId:mgId
                                              language:@"zh-CN"];
self.gameController = [self.gameSDK loadMG:load listener:self];
UIView *view = [self.gameController getGameView];
view.frame = self.gameContainer.bounds;
view.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
[self.gameContainer addSubview:view];
```

上面两段必须由实际异步领码流程连接，不能 init 尚未成功就 load。`mgId` 是 int64_t；H5/JSON 使用精确十进制字符串，不经 NSNumber/JavaScript 浮点中转。

宿主实现 `GPGameListener` 的必需方法：`onGameStarted`、`onExpireCode`、`onGameDestroyed`、`onGameStateChange:dataJson:`、`onPlayerStateChange:state:dataJson:`、`onError:message:`。所有回调均在主线程；listener 应归属于当前会话，避免旧页面回调被新页面接管。

`onExpireCode` 后从应用后台为原 scope 领新 code，调用同一 controller 的 `updateCode:`。初次领码和每轮补码都要有有界等待，并丢弃销毁/换身份后的结果。`onGameStarted` 只在场景、认证和首次权威状态齐备后一次触发。

## 状态、暂停与退出

`notifyStateChange:dataJson:completion:` 交给游戏 Bundle；completion 只确认本地桥接受，业务结果由状态/错误回调给出。`getGameState:` 与 `getPlayerState:state:` 读取投影，`gp_loading`、`gp_session` 的语义见[共用契约](native-v2.md)。

`pauseMG/playMG` 影响游戏展示，不接管 AVAudioSession、宿主路由、麦克风或直播状态。宿主前后台管理与业务资格仍由宿主承担。

账号、roomId、mgId、environment 改变，页面退房或切换到其他游戏引擎前，调用 `destroyMG`，等待原 listener 的 `onGameDestroyed` 再创建下一会话。移除 UIView 或方法返回不能代替 Core 的实际 VM/Runtime、异步任务及资源租约清理。8秒未确认时门面报 `2104 destroy_not_confirmed`，保持占槽；宿主不能伪造销毁完成。单用户 destroy 不关闭整个共享玩法。

## 验证与源码

[iOS SDK 内部入口](../../ios/sdk/README.md)列出本地 Core/Facade 检查；物理设备操作约束安装和签名。Core 单元、语法编译通过不证明真机渲染、网络、声音共存或真实业务接入通过。以精确 XCFramework/资源/服务验收宿主冷加载、重开、续码、桌球↔五子棋及外部引擎切换。
