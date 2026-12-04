# V2 与资源交付 Core 的运行边界

Android/iOS 当前资源路径是[首次会话直接资源](../integration/native-v2.md)，平台不再要求宿主注册游戏能力、设置catalog或固定mg清单。Core仍有旧签名目录能力供已安装旧SDK及独立Host使用，两条路径不能混作默认回退。

## 谁管理什么

| 层 | 负责 | 不接管 |
| --- | --- | --- |
| 宿主 | 登录/业务身份、code请求、真实View容器、页面订阅、账号/房间切换和自身音频路由 | SS token、ticket、后台密钥、资源信任配置 |
| V2 controller | app/env/mg/room/user/session、code兑换、ticket续期、最新票联网、公开回调与代次隔离 | 游戏规则、资源下载实现、宿主窗口/麦克风 |
| Core GameSession | 当前资源校验、下载/缓存/安装、加载UI、任务取消、资源租约和实际释放 | Live L/I/G业务、账号登录、后台房间资格 |
| Launcher / Runtime | 唯一Native引擎、本轮新VM、场景和事件桥、VM/Surface清理 | 平台凭证签发和权威结算 |
| 游戏Bundle/Native模块 | 本游戏命令/状态投影、渲染和已有原生能力 | 代替Go发布最终规则结果 |

Android为cocos-core、billiards-capability、gomoku-capability、platform-client；iOS为HJGameCore、HJBilliardsCapability、HJGomokuCapability、GamePlatformV2。只有Core包含Cocos，两款Native库由Core固定装载、对每轮新VM重新绑定；引擎可常驻不等于VM、用户或游戏状态跨会话复用。通用解耦方案尚未实施，现状不能承诺冻结SDK后任意游戏只发Bundle。

## 初始化和授权资源

公开Core配置是进程级缓存、传输和UI策略；V2第一次init会确保默认Core已初始化。自定义策略须先初始化同一配置对象，之后不随load/换账号重建。SDK自有schema3环境表包含公开HTTPS/WSS及测试制品限制，不含应用密钥、游戏名单或ZIP；参数和实际构建入口见[SDK构建](../development/sdk-build.md)。

V2首次session从Go拿到模块/内容身份与`game.resource`，通过内部PlatformSessions/HJResolvedContent边界创建Core GameRequest。宿主不能构造这个私有授权边界来替换Go决策。Core按URL/size/SHA下载，验证完整ZIP及manifest，再选择bundle/scene。HTTP会话授权的SHA绑定整个manifest，不再需要新建签名catalog。

首次resource固定在session内，refresh/reauthenticate省略resource仍合法；控制器核对返回session、用户、room/mg、模块、内容ID和SDK身份保持一致。直接资源失败只可重试/使用同SHA已复验缓存，不使用其他SHA LKG。目录路径的验签、channel/revision高水位和LKG策略仍属于目录路径，详细差异见[资源方式比较](resource-resolution-comparison.md)。

公开版为 USB 本地调试提供独立开发信任配置。V2 的 HTTPS 会话授权直接提供资源 URL、大小和 SHA-256。

## 一轮load到release

```mermaid
sequenceDiagram
    participant V as V2 controller
    participant P as Go平台
    participant C as Core
    participant R as Runtime / 新VM
    V->>P: session(code, scope, SDK身份)
    P-->>V: ticket + game.resource
    V->>C: 本次授权GameRequest
    C->>C: ZIP验证/缓存/安装
    C->>R: 启动场景
    R-->>C: ready
    C-->>V: 场景ready
    V->>R: load(完整context, 当前ticket)
    R->>P: WSS认证、同步
    P-->>V: 连接与首份权威state
    V-->>V: 一次onGameStarted
    V->>C: destroy completion
    C->>R: 真实销毁VM/Runtime
    R-->>C: released
    C-->>V: 任务/资源租约均已释放
    V-->>V: 释放占槽，onGameDestroyed
```

下载期间续票/补码不停止。控制器只有场景ready且认证有效时才发一次load，使用最新ticket；换票让原NetworkSession重建WSS、同步当前状态，旧socket回调按generation丢弃。`onGameStarted`还需首份权威state，不以下载百分比代替。

Core公开stage/字节数通过gp_loading转发，宿主只看公开字段，不能读取私有票据、文件或下载地址。真实网络断线、正常票轮换、资源ready和业务connected有不同状态，不通过假进度掩盖认证失败。

## 并发、销毁与安全隔离

V2使用进程安全递增generation；私有schema2桥context同时含generation/environment/appId/mgId/roomId/userId/sessionId。Core另有launch/session身份、runtimeEpoch/seq。网络、下载、UI、补码和bridge迟到结果必须命中当前身份，不能仅比较roomId或View是否存在。

一个进程只允许一个活动controller/Core session/Runtime。destroy先使旧代次失效、取消工作和续期，尽力撤销服务会话，再等待底层VM/Runtime、I/O任务及资源租约实际释放。Facade八秒超时报告destroy_not_confirmed并继续占槽；底层真实释放才是onGameDestroyed依据，不以删除View/固定延时/超时放行。Core清理抛错或Runtime释放未确认时保持隔离。

pause/play仅影响呈现，不代替leave或整个玩法结束。声音只作用于游戏输出，不改宿主音频路由和麦克风。业务关闭由应用后台签名room_close，单controller退出不得关闭其他用户共享房间。

## Harmony边界

Harmony保留单HAR、ArkTS系统网络、页面/Surface/输入及常驻worker/service-loop，未接入本次Android/iOS直接资源Core。其schema2/本地modules和当前Go的Android/iOS-only授权/资源路径存在待核实兼容点，详见[Harmony接入](../integration/harmony.md)。旧API26设备证据仅证明对应旧HAR/后端组合，不能用于当前release全端可用声明。

## 源码与验证入口

- Android：[门面](../../android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java)、[Core会话](../../android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/GameSessionImpl.kt)、[Runtime](../../android/cocos-core/src/main/kotlin/dev/gameplatform/runtime/CocosRuntimeFactory.kt)。
- iOS：[门面](../../ios/sdk/Platform/GamePlatformV2.mm)、[Core会话](../../ios/sdk/Core/Sources/HJGameCore/HJGameSession.swift)、[资源分路](../../ios/sdk/Core/Sources/HJGameCore/DeliveryEngine.swift)。
- [V2 WSS/私有桥](../../contracts/game-platform-v2/websocket.md)、[独立Host](../integration/demo-host.md)、[外部测试边界](../verification/game-platform-v2-external-tests.md)。

Core/Facade离线测试验证取消、信任、缓存与生命周期，不证明设备渲染、Surface/声音共存和真实业务接线。构建门禁与精确manifest核对见[SDK构建](../development/sdk-build.md)，设备结果单独绑定制品。

## 0.3.5 通用 Cocos 音频增量

Core 编入标准 AudioSource/AudioClip 播放能力；桌球、五子棋原 Native 模块、音频及网络桥保持。固定 Launcher 在原有会话消息上把宿主静音、音量和暂停状态应用到通用音源，不增加公开 RuntimeApi。宿主音量与音源音量相乘；静音、暂停、隐藏、销毁和失败释放停止当前通用音源，恢复不补播旧声音。iOS Cocos 仅恢复自身音频上下文，不设置宿主 AVAudioSession；Android 不接管音频焦点、路由或麦克风。schema 3、初始化接口和桌球计算身份不随本增量变化。自动化及构建检查不代表真机听音或直播、麦克风共存验收。

Harmony V2 使用公开 HAR 和独立 Bundle。以目标 SDK、资源摘要和设备联机结果核对兼容范围。
