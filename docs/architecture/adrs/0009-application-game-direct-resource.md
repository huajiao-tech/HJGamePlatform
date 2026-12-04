# 应用游戏关系与会话直接资源选择

维护者确认 Android/iOS 新 SDK 使用已有首次 `/v2/sdk/session` 的 `game.resource` 下载 ZIP。此决定替代 [Android SDK 发布发现决定](0008-android-sdk-release-game-delivery.md)中按 SDK 的 games 白名单、hash 公共 SDK 版本及新 SDK 签名目录加载要求；旧安装的签名目录兼容继续保留。

业务授权只保存在 `gp_application_games(app_id,mg_id,platform)`。应用表仅负责应用信息，旧 document.games 作为历史字段读取；游戏表负责通用登记、模块及状态。数据库环境已隔离，新表没有 environment。同关系直接保存最低 SDK M.F.B、启用状态、当前 ZIP URL/size/SHA256 与配置审计，不建立独立资源表、显式资源版本或通道列。同游戏同平台的资源发布批量更新所有应用，并与新授权共享游戏行锁，避免分叉。

Go 在应用/游戏/关系/SDK/用户/房间准入后返回资源元信息。HTTPS 响应与授权 SHA256 绑定完整 ZIP，客户端再从被验证的 manifest 取 bundle/scene/追溯版本；无须另造签名目录或重复业务版本配置。Core 保留大小、摘要、身份、runtime API、安全 ZIP、缓存租约及实际释放屏障。资源跨 SDK 兼容由真实 Native/Launcher 契约及构建验证确定，不能从 SemVer 主版本推断。

公开 SDK 版本使用当前发布线 VERSION，双端一致。制品 SHA/平台/variant 单独记录并禁止覆盖。新 SDK init 不依赖 catalog 映射，load 不用 init 缓存名单代替 Go 授权。旧 SDK 的精确版本到目录映射仅服务旧字段，映射内历史 games 不再形成第二份授权。

资源仅在首次加载选择，后续换票不查资源、不切包。新 SDK 首次缺 resource 明确失败，直接资源失败不切到其他 SHA 或旧目录。旧会话保留原目录身份与流程，旧 SDK 容忍新增字段；迁移期间旧渠道发布同一兼容 ZIP，并保留旧 document，先 DDL/迁移授权再切 Go 和 SDK。该兼容范围已获维护者授权；部署和物理设备结果不能由源码/离线测试替代。


测试资源更新另有维护者明确选择的单应用入口：随仓skill只更新指定appid/mgid/platform现有关系，默认保留最低SDK；这是TEST工具的范围，不是把`PublishGameResource`的所有应用批量更新改成单记录。两种入口不混用，运行中session均不换包。
