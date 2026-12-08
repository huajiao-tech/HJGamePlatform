# SDK 构建与 Runtime 配套

本页供维护 Core、Launcher、Native 能力或平台客户端的人使用。只修改游戏内容时先看[资源构建](build-and-resources.md)，不要为纯资源变化机械重建 SDK。动态 SDK 构建入口是 [build-dynamic-sdk.py](../../scripts/build-dynamic-sdk.py)，与旧桌球独立 Demo 构建不同；iOS Release 构建在本地生成制品，内容服务、对战服务及数据库按各自入口配置。

## 输入与命令

从干净的精确 SDK 提交构建，使用已安装的[锁定工具](environment.md)。Android 需要已设置的 `ANDROID_SDK_ROOT`、JDK 17 及根锁的 NDK/CMake/Ninja；iOS 需要已有 Xcode、iPhoneOS SDK 和 Creator 3.8.8。脚本不自动安装工具或系统镜像。

以下命令在仓库根执行。0.4.1的服务地址由Native宿主通过ServiceConfig提供，不再接受`--platform-environments`，不把环境表打入新AAR/Framework。新manifest保留`platformConfiguration: null`；源码、引擎身份、签名、模块及文件摘要检查继续执行。正式构建仍要求干净源码，不以源码单测替代最终制品检查。

宿主按业务环境提供自己的可信服务根地址，例如 `https://game-test.example.com` 和 `https://game.example.com`。领码由应用后台处理，SDK 校验宿主传入的服务配置。

历史0.3.x制品曾使用platform-client.prod.json或platform-client.test-prod.json；原始配置、摘要和Pod快照保留用于核验，不能作为0.4.1新服务配置入口。SDK Debug/Release不裁剪服务环境，宿主仍遵守现有环境开关及重启规则。

```sh
python3 scripts/build-dynamic-sdk.py --platform android --variant debug
python3 scripts/build-dynamic-sdk.py --platform android --variant release
python3 scripts/build-dynamic-sdk.py --platform ios --variant debug
python3 scripts/build-dynamic-sdk.py --platform ios --variant release
```

公开 iOS 构建包含四个 V2 Framework。`--jobs` 默认 6，可按机器资源明确调整。

当前 iOS 构建入口仍直接使用仓库 `work/tools/CocosCreator.app` 内的 CMake，并不是每个下游构建都遵循 `COCOS_CREATOR` 覆盖。准备工具时核对实际入口，不用软改全局 Xcode/Node 解决缺工具。Android CMake 主版本允许官方 `-g<hash>` 后缀，Ninja 必须精确匹配根锁，可通过 `HJGAME_NINJA` 指定已有可执行文件。

## 输出与宿主组成

完成分发位于 `dist/dynamic-sdk/<完整源码SHA>/<android|ios>/<debug|release>/`，`manifest.json` 记录 SDK 公开版本、来源、文件大小/哈希、引擎与 Runtime 兼容证明；日志在 `build/dynamic-logs/<SHA>/<platform>-<variant>/`。已有完整 manifest 的分发目录禁止覆盖，应复验/复用原制品，变化后从新的干净提交构建。

### 本地公开候选

在解压后的公开源码目录建立干净的 Git 来源记录，按[源码归档说明](build-and-resources.md#源码归档)操作。公开导出提供与 `VERSION` 对应的 iOS 本地候选号。将公开源码 ZIP 注释中的完整提交号传给构建入口。交付清单的 `sourceCommit` 表示本地构建树的提交，许可清单的 `sourceArchiveCommit` 追溯到公开导出的原提交。

```bash
export GAME_PLATFORM_PUBLIC_DISTRIBUTION=1
export GAME_PLATFORM_PUBLIC_SOURCE_COMMIT="$(unzip -z /absolute/path/to/public-source.zip | tail -n 1)"
python3 scripts/build-dynamic-sdk.py --platform android --variant release
python3 scripts/build-dynamic-sdk.py --platform ios --variant release
python3 scripts/build-harmony-har.py --variant release
```

公开候选 Harmony HAR 在包根目录提供 `LICENSE`、`README.md`、`CHANGELOG.md` 和 `API.md`。包元数据的 `repository` 指向项目仓库，`author.url` 指向项目反馈页。已有同一候选的公开对应源码归档时，在鸿蒙构建命令追加 `--source-url` 和该 HTTPS 地址，构建会将此地址写入 README。公开分发须按实际链接结果提供完整对应源码，并确认 Creator 专用片段的公开再分发授权。Android 和 iOS 交付目录也为桌球能力附上 GPLv3 许可材料。[桌球制品分发范围](../../LICENSE-SCOPE.md#桌球制品分发)

保留交付目录里的 `licenses/`、制品清单及现有依赖声明。接收方使用同一源码 ZIP、工具链锁和本页构建步骤重建 SDK。验证适用的静态链接场景时，在示例宿主中重新链接使用对应源码修改并重建的库。验证共享库替换时，使用接口兼容的新库重新打包并运行示例。将实际验证的方法和结果与制品 SHA-256 一同保存。

资源构建也可消费 Android 宿主提交的 Release SDK 集合：保留原 `sdk-distribution-manifest.json` 字节作为 `manifest.json`，宿主原 `manifest.json` 另存为 `host-sdk-manifest.json`。工具验证后者记录的 SDK 清单大小、摘要、来源及四模块声明，再逐个核对全部四个 AAR；不要求宿主未分发的调试符号、POM 或构建报告。原 Runtime 源码证明、固定导出及网络契约仍照常验证，不能通过改写清单迁就缺失的 Runtime 文件。

| 分发组件 | 职责 |
| --- | --- |
| Android `cocos-core` / iOS `HJGameCore` | 固定引擎（含标准 WebSocket）、Launcher、资源验证/准备与单 Runtime 生命周期 |
| Android `platform-client` / iOS `GamePlatformV2` | V2 init、code/会话、凭证续期、平台包络与游戏路由 |
| `billiards-capability` / `HJBilliardsCapability` | 当前桌球 Native 预测、网络及桥能力 |
| `gomoku-capability` / `HJGomokuCapability` | 当前五子棋 Native 音效能力；网络使用 Core 的标准 WebSocket |

当前脚本构建两款能力；具体宿主的链接要求以[Android](../integration/android.md)和[iOS](../integration/ios.md)为准。尤其 iOS Runtime 仍固定关联现有游戏 Framework，不要把上表理解成任意删除能力库后依然可链接。Bundle 不打进 AAR/XCFramework，资源单独交付；动态 ZIP 不承载新增 Native/Wasm。iOS Demo `.app` 默认未签名；分发 XCFramework 则由构建脚本自动选择有效 Apple 身份签名，编译成功不证明真机安装成功。

Android 宿主可以沿用其 NDK 23，但须检查最终 APK 的实际 Native 依赖、打包的 `libc++_shared.so`、所需符号和设备加载；单纯 `pickFirst` 重复库不能证明兼容。SDK ABI 当前为 arm64-v8a，Native 加载前须拒绝 API24–28；动态 SDK iOS 为真机和 Apple Silicon 模拟器 arm64 / iOS15+，以独立 CMake 缓存构建后合并；双切片和签名见 [iOS Framework 构建与分发基准](#ios-framework-构建与分发基准)。

## Runtime 与资源来源

`runtimeSourceCommit` 是已发布 SDK 的完整源码 SHA，`engineBuildId` 从真实构建生成，platform/variant 不同则身份不同。游戏资源可以来自另一份干净提交，但必须针对完整 SDK manifest 构建，逐项复验哈希和兼容证明；不能手填身份、替换同名文件或跳过旧 manifest 缺失的证明。

SDK manifest 的 `runtimeCompatibility` 固定 Native、Launcher、能力模块、构建脚本、设置和整个工具链锁的 Git 输入；新导出仍逐文件比对固定引擎、Launcher、共享脚本、效果及 Native 功能开关，仅忽略动态 Bundle 的发现列表和编辑器安装路径。只有游戏脚本/资源、音频、非构建文档及测试等允许的变化才能复用目标 Runtime；新增引擎功能、共享脚本或 Native 能力需要新 SDK。


### 五子棋网络与资源独立更新

五子棋与桌球 Android 一样，使用 `Session.ts` 默认的 `new WebSocket(...)`。鉴权、消息格式、路径校验、心跳、重连、大小限制和销毁后的回调隔离由游戏 TypeScript 管理，随 Bundle 更新；不再经过 `GomokuBridge` 的 socket 队列或 iOS `gomokuHost` 的 socket 方法。Native 音效桥仍然保留，不能因此移除五子棋能力库。

iOS Core 启用 Cocos 3.8.8 Apple WebSocket 后端，生成器从固定输入生成适配源码：隔离 SocketRocket 类、分类、选择子及导出符号，保留系统 TLS 校验与主线程回调，透传自定义关闭码/原因，并在 VM 清理时同步隔离旧连接回调。Android 沿用 Core 已有的 Cocos WebSocket，并在生成的通用 Java 客户端中禁止重定向及底层自动重试，保留原五子棋传输限制，由 TypeScript 统一处理重连；不会修改已安装 Creator。

此切换需要先成套构建并升级一次 SDK，再把游戏 `runtimeSourceCommit` 固定到该已构建提交，递增资源版本后打包。SDK manifest 的 `nativeContracts.cocos.websocket` 绑定实际平台的 Runtime 构建输入；五子棋工具拒绝缺少该证明的旧 SDK，新 SDK 与新资源必须成套升级。本仓库旧的游戏配置提交指针不会自动替换成未发布的工作树或旧制品。

升级后，纯画面、资源和现有 WebSocket 能力范围内的业务协议变化可独立更新资源包。改变引擎网络实现、TLS、Native 音效能力或固定 Launcher 仍需新 SDK。连接关闭只是网络与生命周期清理，离座继续使用现有显式业务命令。

`python3 scripts/test-ios-websocket.py` 在 macOS 编译固定 Apple 后端，使用回环服务验证收发、关闭码、失败、TLS 拒绝、主线程和销毁；同时检查两种 iOS SDK 的语法。准备 Core Java 依赖后，`python3 scripts/test-android-websocket.py` 使用生成的客户端配置和隔离后的真实 OkHttp JAR 验证重定向拒绝。二者不连接业务环境，也不替代配套 SDK/资源的双端设备验收。

桌球预测还要求 `nativeContracts.game.billiards.core` 包含由 Native 源码生成的计算身份、Bridge 命令和源码哈希。构建核对编译后 Capability；`hjgame doctor/build/dev` 对照固定 Runtime 和游戏 `SimulationIdentity.ts`，要求命令 34–38 与身份匹配。缺证明的旧 SDK 在导出/同步前拒绝，不能靠改元数据补齐。纯 Core 模板不要求桌球元数据。修改计算输入后按[计算身份约束](../architecture/computation-identity.md)生成和检查，并保持 Worker、Native 与资源配套。

底层已有导出工程可用 `scripts/build-dynamic-packages.py package --project <目录> --sdk-manifest <精确manifest.json> --version <资源版本> --output <目录>` 打包；普通游戏开发优先用 `hjgame build`，它还保留工程来源与隔离导出检查。两者不能用新 package manifest 给旧 Native 冒充升级。

公开版 SDK 构建可使用 [USB 本地调试](local-debug.md)配置独立的开发信任。

## 固定信任与验证边界

Android、iOS 和 Harmony 构建从开发信任配置读取 P-256 公钥和 key ID。独立 V2 通过 HTTPS 会话取得资源 URL、大小和 SHA-256，并按 [Native V2](../integration/native-v2.md) 校验。

SDK 单测、`scripts/test-dynamic-runtime-compatibility.py`、`scripts/test-dynamic-tooling.py`（包括 iOS 方向和 macOS Objective-C++ 行为矩阵）、游戏测试、公开 API/制品隔离与宿主编译各有边界；真实首装、慢网、更新、退出重进和游戏切换需另以精确制品在设备验收。依赖清单/SBOM 不能替代 Cocos 再分发、素材、隐私或安全审核。运行验证按[验证入口](../verification/README.md)选择。

## iOS Framework 构建与分发基准

全部 SDK Framework Target 以当前 Xcode Framework 模板及 Apple 分发要求为基准，包含四个独立 V2 模块。CMake 保留 Cocos/C++ 依赖及 Xcode 工程生成职责；最终 Framework、plist、模块和归档由 Xcode 构建系统产生。公共配置集中在 `ios/sdk/Dynamic/FrameworkSettings.cmake`，SDK 目录中新增的 Framework Target 自动采用这套设置，必须同时提供对应公开头文件、隐私清单及必要资源。

模块之间使用框架名和 Xcode 产品搜索路径链接，并保留显式 Target 依赖；不能将 `Release-iphoneos` 等普通构建目录中的绝对 Framework 路径用作归档链接输入。真实归档回归覆盖模块间链接及资源安装路径。

`GENERATE_INFOPLIST_FILE=YES` 使用 Xcode 的标准字段生成逻辑；共同 plist 输入为空字典，避免 CMake 默认模板中的空版本覆盖 Xcode 设置。各 Target 保留独立 Bundle Identifier；共同设置包括模块定义、库分发接口、安装路径、iOS 15 部署目标和 dSYM。Launcher 和平台配置 Bundle 作为 Xcode Resources 构建输入，不能仅用 `POST_BUILD` 修改构建目录，否则 Archive 的安装产物可能缺资源。平台、SDK、编译器与 Xcode 字段来自实际工具链，不手填 `DT*` 值。参见 [Apple XCFramework 分发指南](https://developer.apple.com/documentation/xcode/creating-a-multi-platform-binary-framework-bundle)。

| 字段或身份 | 唯一来源 |
| --- | --- |
| `CFBundleShortVersionString` / `MARKETING_VERSION` | 根 `VERSION`，例如 `0.3.1` |
| `CFBundleVersion` / `CURRENT_PROJECT_VERSION` | `SDK_DISTRIBUTION_VERSION` 的正整数候选序号，例如 `0.3.5-4` 的 `4` |
| 完整分发身份 | 构建清单的 `sdkVersion`、`sdkDistributionVersion`、`bundleVersion` 和精确源码 SHA |

Release 使用统一的 `HJGameSDKDistribution` Scheme，分别对真机与模拟器执行一次 `xcodebuild archive`，在同一依赖图中构建各模块，避免按模块重复编译 Cocos 引擎。使用 `BUILD_LIBRARY_FOR_DISTRIBUTION=YES`、分发 Target 的 `SKIP_INSTALL=NO`，从各 `.xcarchive/Products/Library/Frameworks` 和 `dSYMs` 提取每个模块独立的 Framework 与符号，再执行 `xcodebuild -create-xcframework`。Debug 保留 `build` 便于日常开发，仍使用相同字段及文件配置。公开构建入口、`scripts/build-ios-sdk.sh` 和 `scripts/package-ios-sdk.sh` 均汇入这条链路；不得另行拼装目录或补写已签名产物绕过门禁。

每次构建校验归档/构建目录中的真实 Framework，将 Bundle 的全部资源与输入逐文件比对，并将 UUID 和资源摘要写入 `build-toolchain.json`。合并、供应商签名完成后再次校验交付包；失败不保留表示构建完成的 `manifest.json`。独立审计、Pod 暂存及发布使用相同完整性校验，核对标准字段、冻结版本、真机/模拟器平台、Mach-O 最低系统与安装名、公开头文件、模块、Swift 分发接口、隐私清单、Launcher及实际资源清单、dSYM UUID 及完整清单。审计以包内冻结身份为准，不从执行时的分支版本猜测。

```sh
python3 scripts/test-ios-framework-build.py
python3 scripts/build-dynamic-sdk.py --platform ios --variant release
python3 scripts/verify-ios-sdk.py --package /absolute/path/to/ios/release
python3 scripts/verify-ios-sdk.py --package /absolute/path/to/ios/release \
  --host-archive /absolute/path/to/living.xcarchive
```

`test-ios-framework-build.py` 在 macOS 使用真实 Xcode 对轻量 Framework 执行双平台归档及 XCFramework 封装，并对照原生 Xcode Framework Target 的生成字段；Linux CI 执行可移植的缺字段、错版本、缺文件等拒绝用例，不宣称完成 Apple 工具链验证。新增模块或升级 Xcode 后须重跑对应配置、模板基准和实物检查。

`--host-archive` 检查签名真机 App 归档中实际嵌入的 SDK：版本、标识、二进制 UUID、依赖、平台、资源字节和各 Framework 签名必须与候选匹配。Xcode 可正常裁剪宿主包中的 Headers/Modules，这些分发接口只在 SDK 包中要求。实际宿主仍须通过适用的 Organizer **Validate App**；本工具不会代替或自动执行 Apple 验证。宿主签名、账号或归档证据缺失时标记未验收，SDK 构建或 Pod 候选可安装不等于正式验收。

## iOS 本地制品

构建用根 `VERSION` 记录 SDK 基础版本，用 `SDK_DISTRIBUTION_VERSION` 的候选序号填写 Framework 归档和分发字段。通过签名与文件核验后的 SDK 仍须配套实际宿主、资源和系统版本验证。

## 原生错误目录与制品检查

错误定义、来源绑定、文案、排查说明统一编辑 `contracts/game-platform-v2/error-catalog.json`。
该文件仅是生成/校验基准，不是 SDK 运行时资源，也不是游戏 manifest。运行时仅使用正常编译的 Kotlin、私有 Objective-C++ include 与 ArkTS 源码。

```sh
./hjgame errors generate
./hjgame errors check
./hjgame errors list
./hjgame errors show RESOURCE_NETWORK
./hjgame errors find --platform android --legacy-code 2104
```

生成源码版本化，禁止手改。CI `scripts/ci/run-ci-checks.sh`、Android preBuild、iOS/HAR 准备及分发构建只校验，不自动生成。
CLI errors 子命令只使用 Python 标准库，无需 Creator。目录生成和源码一致性校验在完整 SDK 源码 checkout 执行；离线工具包包含开发目录，可执行 list/show/find，不把目录作为 SDK 运行资源。检查覆盖重复/冲突、Core 定义、三端平台固定失败来源、鸿蒙资源来源（含动态消息的固定来源标识）、数字码及生成源码漂移。
已有发布目录可通过 `errors check --baseline-catalog <同批历史文件>` 检查旧标识/分类/绑定保持；语义变化仍须审阅。

最终制品补充检查：

```sh
python3 scripts/verify-error-artifacts.py --platform android --path <仅含同批Core及平台AAR的目录> --report <报告路径>
python3 scripts/verify-error-artifacts.py --platform ios --path <SDK交付目录> --report <报告路径>
python3 scripts/verify-error-artifacts.py --platform harmony --path <实际HAR> --report <报告路径>
```

检查读取实际交付字节并核对目录摘要及实现引用，不用源码存在性替代打包结果；其 `runtimeValidated=false` 不代表已运行设备。
Android `ErrorCatalogArtifactTest` 独立加载模块 Release AAR 的类，测试全部绑定及已知/未知报告，编译实现只接收标量参数，不读取 JSON。模块 AAR 的 JVM 验证不等于包含 Native 库／Launcher 的完整 SDK 分发包；正式分发构建另检查完整载荷及错误实现。
iOS 发布构建会使用 `verify-ios-sdk.py --error-catalog`，既有旧包审计默认不强制新目录。
HAR 构建检查新增必需源码；`python3 scripts/test-error-har-consumer.py --har <实际HAR> --output <本地输出目录>` 编译消费同一 HAR 的最小 HAP，并执行包内纯错误表的全部绑定及未知错误测试。该夹具沿用 SDK 锁定 API，不安装、不开启网络或游戏；ArkTS 在真实设备上的报告行为仍须真机验收。
iOS Foundation 单测执行全部目录绑定及真实 Facade 的已知/未知错误链；它不代表最终 Framework 链接验收。
源码及目录一致性失败、代码未打入制品均不得以 UNKNOWN 掩盖。正式 SDK 构建继续遵守干净源码、版本冻结及原分发门禁，不因本功能放宽。
