# iOS SDK 隐私声明对应关系

这些清单随 Dynamic 构建进入各自 framework 根目录。它们描述本仓库 SDK 和固定 Cocos 运行时的用途；宿主、实际游戏资源和服务端数据处理仍须核对。字段名使用 Apple 的 [Required Reason API](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype) 和[数据类型](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacycollecteddatatypes/nsprivacycollecteddatatype)。

| 模块 | Required Reason API 与代码用途 | 联网数据 |
| --- | --- | --- |
| HJGameCore | `C617.1`：ContentDisk 的 lstat/fstat、PackageStore 缓存及固定引擎的应用容器文件读写；`35F9.1`：固定 V8/libuv 与引擎计时。文件信息仅用于本地资源校验/缓存，启动时钟用于进程内计时。 | 内容传输请求签名 catalog 和游戏包 URL，不主动附加宿主用户资料。清单不声明收集用户数据。 |
| HJBilliardsCapability | `35F9.1`：声音任务使用 systemUptime 丢弃过期音效。 | 桌球连接传输用户 ID、入座/准备/操作、对局及结果；申报关联用户的 UserID 和 GameplayContent，用于 AppFunctionality。 |
| HJGomokuCapability | `35F9.1`：同上。 | 五子棋连接传输用户 ID、入座/准备/落子、对局及结果；申报关联用户的 UserID 和 GameplayContent，用于 AppFunctionality。 |
| GamePlatformV2 | 未直接调用 Required Reason API。 | init、会话创建/续期/销毁向配置的 SDK 服务传输 user_id、room_id、会话身份、游戏 ID、语言、App 标识和版本。申报关联用户的 UserID，用于 AppFunctionality；不把 App 标识当成设备 ID。 |

固定引擎 `System.mm` 原先通过 NSUserDefaults 读取系统 `AppleLanguages`；生成器现改用 `NSLocale.preferredLanguages`，不以“应用私有 defaults”理由声明系统键访问。引擎 localStorage 使用应用容器内 SQLite。Demo 自己使用的 UserDefaults 不属于上述 framework。禁用的 Cocos 音视频、WebView、输入框和原生 Socket 不应通过其他构建开关重新进入此交付。

SDK 未实现广告归因、跨 App 跟踪、通讯录、照片、位置、设备广告 ID 或麦克风采集，所以清单的 Tracking 为 false，TrackingDomains 为空。游戏声音由模块播放，语音和音频路由由宿主控制。系统音效时钟和缓存元数据不作为设备指纹或遥测发送。

## 收件方与数据生命周期

- 实际接收域名来自宿主可信 `ServiceConfig` 的 HTTP/WSS 基址、既有固定签名 catalog 的 HTTPS 地址及授权响应中的资源地址；发布时必须提供该候选版本的域名清单，不能用示例域名作为披露。
- 初始化和会话接口见 `ios/sdk/Platform/GamePlatformV2.mm`；游戏操作的最终字段、权威保存和回放以房间/接口契约及相应服务实现为准。身份凭据用于鉴权，不写入公开日志或交付清单。
- 本地缓存位于 Core 配置的应用私有目录，由资源缓存策略清理；销毁游戏会释放连接和内存中的会话身份，不等于删除服务端对局或宿主账号。
- 服务端访问日志（包括网络 IP）、对局记录的保存期限、账号删除后的处理及运营接收方尚未由这些客户端清单证明。正式交付前须由对应服务核对并补入宿主数据披露；不能据此文件声称服务端“不保存数据”。

修改网络字段、游戏资源、固定引擎依赖或 Required Reason API 用法时，复核相应模块清单。构建和暂存校验只能检查清单结构和二进制，不能证明用途描述、服务端保存策略或 App Store 审核已经通过。
