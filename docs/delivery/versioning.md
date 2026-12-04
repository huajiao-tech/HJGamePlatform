# 游戏平台版本约定

仓库使用项目自定义三段版本号 `M.F.B`：重大更新、功能发布、bugfix 发布。它沿用三段数字的外形，但各段含义由本页定义；不按严格 SemVer 的公共 API 兼容性规则升位。

各重要版本已经交付的内容和发布实物见版本发布历史。当前版本的范围、排期和依赖在对应事项或 MR 中协作。

## 各段含义与范围

| 段 | 含义 | 示例 |
| --- | --- | --- |
| M | 重大更新系列；重大玩法变化、架构升级等由发版计划决定升位 | `1.x.x → 2.0.0` |
| F | 当前重大更新系列中的功能发布序号 | `1.199.x → 1.200.0` |
| B | 当前功能版本的 bugfix 发布序号 | `1.200.0 → 1.200.1` |

- 每一段均为 `0–999` 的十进制整数，禁止负数、前导零、缺段和超过 999 的数字。
- `M=0` 是测试版本系列；`1.0.0` 是首个正式版本，后续重大更新递增 M。这里的测试/正式是版本系列含义，不表示该提交已经部署到某个环境；正式系列也要先经过测试环境验收。
- 功能发布递增 F，并将 B 归零；重大更新递增 M，并将 F、B 归零；单纯 bugfix 发布只递增 B。
- 修复序号表示第几次 bugfix 发布，不表示该版本只修复了几个缺陷。
- 每次发布依据实际变更类别选段；任一段下一值超过 999 时必须重新明确版本规划，不能发布 1000、静默回绕或自动把 bugfix 改称重大更新。
- 版本按三段整数逐段比较，不能按字符串排序，例如 `1.200.1 > 1.20.999`。

| 版本 | 含义 |
| --- | --- |
| `0.1.0` | 测试系列的第一个功能版本；建立版本制度时的 main 代码基线 |
| `0.2.0` | 建立版本制度时规划的下一个功能版本；当前结果另见发布记录 |
| `1.0.0` | 第一个正式版本 |
| `1.200.1` | 正式第 1 个重大更新系列中的第 200 个功能版本，第 1 次 bugfix 发布 |
| `2.0.0` | 新的重大更新，例如重大玩法或架构升级 |

合法值包括 `0.0.0`、`0.1.0`、`1.200.1` 和 `999.999.999`；`01.2.3`、`1.1000.0`、`1.2`、`-1.2.3` 非法。`0.0.0` 仅说明格式合法，不代表已有对应发布。

## 版本来源、分支与 tag

- 根目录 [VERSION](../../VERSION) 是该分支的发布目标版本，文件仅保存一行 `M.F.B`。main 保存最近已纳入发布线的版本目标；`release/M.F.B` 中的 VERSION 与分支版本一致，新周期创建后先更新该文件。
- 版本分支统一为 `release/M.F.B`，例如 `release/0.2.0`。本期 feature/fix 从它创建，MR 目标仍为它；具体协作规则见[协同开发与发布](release-workflow.md)。
- 版本 tag 统一为带注释的 `vM.F.B`，例如 `v0.1.0`；`v` 是 Git tag 前缀，不写入 VERSION。正常发布时 tag 的数字必须等于对应提交中的 VERSION。
- iOS 私有 Git Pod `HJGameSDK` 的 podspec 读取独立 `SDK_DISTRIBUTION_VERSION`，宿主按完整候选号的不可变 tag 安装，SDK 公开版本仍取 `VERSION`；源码构建 SHA 与包含 Release 快照的 tag 提交 SHA 分别记录，详见 iOS Pod 分发。SDK 内部运行层版本不代替该发布版本。
- 已保存 tag 不移动、不覆盖；新内容需要新的提交与版本记录。只有用户明确要求记录的版本才创建 tag，不为每次开发提交造一个发布版本。
- 开发候选序号、完整 Git SHA、流水线 ID、平台打包 build 号、资源和镜像摘要分别记录，不加进 VERSION 的三段数字中。候选未通过不表示发布成功。

`v0.1.0` 是版本制度建立前的 main 源码快照，精确指向 `d00817dd8d98e704f62320fd121cc29905905424`。该历史提交尚无 VERSION 文件；版本初始化文档和文件在后续提交引入，不移动基线 tag 以伪造历史。保存该 tag 不表示重新构建、部署或完成新的提测验收。

## 兼容性与制品身份

发布号用于表达更新层级，不自动承诺 SDK、网络协议、资源或数据库兼容。功能版本也可能涉及不兼容改动；必须明确受影响的宿主/客户端组合、停服与升级要求，再按既定流程成套验证和发布。

WebSocket 外层协议、房间/Worker 的 `versions.protocol`、physics/rules/table 版本及数据库迁移各有自己的含义，不能替换为 M、F 或 B。宿主 App 版本也不跟随平台发布号强行统一；桌球和五子棋的内容版本独立于 SDK。

每次提测/发布记录完整源码 SHA、各端 SDK 与资源摘要、Go/Worker 镜像 digest、环境配置和数据迁移版本。只说“都是 0.2.0”不足以证明两个开发快照或制品可配套。

## SDK 对外版本与各类身份

Android `HJGameSdk.sdkVersion()`（内部构建常量）与 iOS `HJGameSDK.sdkVersion` 从根 `VERSION` 派生，对外公开当前发布线 `M.F.B`，例如本线 `0.4.1`。不再手工填写另一份 SDK 版本，也不把 Git SHA 后缀作为新公开版本。Android Maven 制品坐标、分发路径和 manifest 仍包含精确源码/平台/variant 以区分不可变制品，同一冻结分发禁止覆盖。

| 身份 | 表达什么 | 不能替代什么 |
| --- | --- | --- |
| 根 VERSION / SDK sdk_version | 平台发布目标及三端 SDK 公开版本；自定义 M.F.B 规则 | 源码与二进制唯一身份、协议或资源兼容证明 |
| 完整 Git SHA、构建 pipeline、制品 SHA256 / 镜像 digest | 实际源码与不可变输出 | 对外 SDK 最低版本、游戏编号 |
| runtimeSourceCommit / engineBuildId / platform / variant | Native/Launcher 导出基线及制品追溯；0.4.1 资源读取不作独立 engine/hash 相等门槛 | 游戏内容版本或公开 SDK 最低要求 |
| 游戏 package manifest 的 version / gameSourceCommit / archiveSha256 | 某游戏资源版本、源码和完整 ZIP 身份 | 仓库 VERSION、Native Runtime 身份 |
| module / module_version | Go 已安装实现及 Descriptor 版本；当前桌球/五子棋模块均为1 | SDK 版本、mgId 或包版本 |
| mgId / contentGameId | 平台稳定游戏编号 / 内容侧 gameId | 模块版本、宿主菜单类型或房间实例 |
| release_id | 历史配置、JSON 和 init/health 的兼容元数据；Go 不再据此配对或准入 | 实际兼容性、会话撤销、M.F.B、源码 SHA 或资源包哈希 |
| host_contract、V2包络及游戏/Worker协议 | 各自接口/消息的契约版本 | SDK 发布号或互相替代的兼容证明 |
| catalog channel/revision（旧目录） | 签名内容通道与单调更新高水位 | 新会话关系授权 revision 或仓库版本 |

当前 Android/iOS V2 请求的 `sdk_version` 为真实 SDK 公开版本，但 `runtime_version` 和 `resource_version` 仍是协议中保留的 `2.0.0`，`host_contract=2`；这些字段不是实际游戏 ZIP 版本，也不表示 SDK 公开版本仍是 2.0.0。控制层直接资源关系中的 `min_sdk_version` 只接受 M.F.B 三段，每段0..999，按整数逐段比较，不从主版本推定资源兼容。

历史 `M.F.B-SHA-platform-variant` SDK 保留其既有精确 catalog 路由；最低版本比较取 M.F.B 前缀。新 SDK 使用首次 session 的 URL/大小/SHA256，续票不重新选包，见[Native V2](../integration/native-v2.md)。公开版本相同仍可能对应不同开发制品，必须同时核对 manifest、Runtime 和资源身份。平台关系资源更新不自动升级 Runtime，最低 SDK 也不从 engineBuildId 或源码 SHA 自动生成。

服务日志/容器继续以完整源码 SHA、镜像和实际运行元数据追踪。VERSION 已注入上述 SDK 公开版本，不能再写成“尚未注入任何组件”；也不能反向推断所有服务、日志或宿主 App 都统一展示 VERSION。构建与资源配套见[SDK 构建](../development/sdk-build.md)。

### SDK 候选分发版本

iOS Pod 分发候选采用 `M.F.B-x`，其中 x 是同一基础版本递增的正整数。根 VERSION 保存三端公开 SDK 版本及最低版本比较使用的三段值；只有 iOS Pod 分发链路读取根 SDK_DISTRIBUTION_VERSION，含其 Framework 归档、暂存、校验和候选 tag。Framework 短版本为 M.F.B、构建号为 x，Pod 保留完整候选号。Android 和 Harmony 使用 VERSION；Harmony 不再维护独立候选文件。游戏 context.sdkVersion 也只使用 VERSION。

0.4.1 开发目标为 VERSION=0.4.1、Pod 候选=0.4.1-1；这是源码目标，不表示已发布。历史候选及已保存快照身份不改写，已存在 tag 不覆盖。包内 minSdkVersion 与 SDK VERSION 比较；schema3/4 缺声明走兼容读取，有声明但非法报格式错误。构建端的 legacy 模式继续输出旧 schema3 字段集合，显式 sdk-versioned 模式输出 schema4 且必须声明最低版本。详见[构建与资源交付](../development/build-and-resources.md)。
