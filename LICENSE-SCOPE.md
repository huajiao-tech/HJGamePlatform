# 游戏平台授权范围

**Cocos Creator 专用模板和专用引擎片段的公开再分发授权待确认。** 桌球 C++ 物理内核及其受覆盖的组合按 GNU GPL 第 3 版分发，范围见[桌球物理内核](#桌球物理内核)。

[REUSE.toml](REUSE.toml) 标记各文件适用的许可证。平台、独立大厅、部署示例、游戏项目及原创素材中标记 `LGPL-2.1-only` 的文件沿用该许可。桌球 C++ 内核、专用原生能力和 C++ Worker 的适用源码按 `GPL-3.0-only` 标记，内核保留适用的 MIT 署名和许可。项目文件使用 `2026 Game Platform contributors` 署名。[LGPL 正文](LICENSE) · [GPLv3 正文](LICENSES/GPL-3.0-only.txt)

Gradle Wrapper 沿用 `Apache-2.0`。Cocos 的 MIT 模板保留原署名，大西瓜的 `Game.cpp` 和 `Game.h` 沿用 Creator 专用条款，原署名记录在 `REUSE.toml`。原始第三方许可和 NOTICE 文本随源码保留。SDK、Web Bundle 和容器按实际包含的组件核对许可、署名和对应源码。[第三方依赖与许可](third_party/README.md) · [Creator 模板条款](LICENSES/LicenseRef-Cocos-Creator-Native-Template.txt) · [署名](NOTICE)

项目方确认从 `release/0.5.0`（`a5d723fc`）引入的球台原图为自研素材。台面球杆和力度条沿用该分支的 Cocos 绘制。桌球空槽位图可通过生成脚本核对。[球台原图](game/assets/resources/table3/table3-art.png) · [空槽位图生成脚本](scripts/assets/draw-billiards-art.py)

桌球音频、五子棋运行图片和音频、大西瓜合成音频、果园及道具图集等已核对各自的生成记录。[桌球音频](assets/audio/manifest.json) · [五子棋素材](games/gomoku/assets/resources/asset-provenance.json) · [大西瓜果园](cocos-watermelon/docs/orchard-art-manifest.json) · [大西瓜音频](cocos-watermelon/docs/audio-assets.md)

## 桌球物理内核

桌球的原生、WebAssembly 和 Worker 使用共享 C++ 内核。项目按 `tailuge/billiards` 的 GPLv3 改编处理 [pose_physics.cpp](core/src/pose_physics.cpp) 中的对应代码。上游固定提交是 `c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2`，署名为 tailuge 和 billiards 贡献者。首个公开提交 `eb33072`（2026-12-04）已包含 TypeScript 到 C++ 的改编、参数和球桌适配，以及 200 Hz 仿真和事件接口。本次许可调整保留该实现。对应来源见下表及 [NOTICE](NOTICE)。[上游许可证](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/LICENSE)

| 本项目位置 | 固定版本上游来源 |
| --- | --- |
| 摩擦与自旋衰减、击球自旋、碰库冲量、旋转坐标系及混合反弹 | [physics.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/physics/physics.ts)、[constants.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/physics/constants.ts) |
| 滑动、滚动与停稳转换，数值截断 | [ball.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/ball.ts)、[utils.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/utils/utils.ts) |
| 球球碰撞响应、直库与袋角反射、入袋初始状态、碰撞调度 | [collision.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/physics/collision.ts)、[cushion.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/physics/cushion.ts)、[knuckle.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/physics/knuckle.ts)、[pocket.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/physics/pocket.ts)、[table.ts](https://github.com/tailuge/billiards/blob/c1b1cf7ddf73c872cb9acf0a8a7af3fa43306cb2/src/model/table.ts) |
| `applyQuat` 的向量四元数旋转实现 | [three.js r158 Vector3.js](https://github.com/mrdoob/three.js/blob/r158/src/math/Vector3.js#L250-L269)，保留 [three.js 作者署名和 MIT 原文](third_party/licenses/three-r158-MIT.txt) |

REUSE 中标记 GPLv3 的桌球自研代码采用 GNU LGPL 2.1 第 3 条允许的转换。与这些代码构成同一受覆盖作品的组合按 GPLv3 分发，独立作品继续适用各自的许可。GPLv3 分发范围按实际构建和链接结果确认，兼容的第三方组件仍须保留各自的署名和许可正文。五子棋与合成大西瓜作为独立游戏代码与资源沿用各自的许可。[LGPL 2.1 第 3 条](LICENSE) · [GPLv3 第 5、6 条](LICENSES/GPL-3.0-only.txt)

### 桌球制品分发

| 制品 | 随制品核对的范围 |
| --- | --- |
| 桌球 Web Bundle、独立大厅镜像 | 包含直接分发或嵌入资源的 `billiards-core.wasm`。独立大厅镜像携带桌球 Web Bundle。 |
| C++ Worker 镜像 | `billiards_worker` 直接编译桌球内核，须提供对应的 Worker、RPC 定义和生成输入、依赖及镜像构建脚本。 |
| Android AAR、iOS XCFramework | `billiards-capability` 和 `HJBilliardsCapability` 编入桌球内核。独立或随 SDK 组合分发时，按实际链接和交付范围附上适用声明及对应源码。 |
| Harmony HAR | `libcocos.so` 同时编入桌球内核和 Creator 专用输入。分发前需确认这些输入的授权与 GPLv3 兼容，或在将它们移出受覆盖组合后重新核对。 |

随上述制品提供可取得的完整对应源码，包含实际使用的改编、配套源代码和控制编译及安装的脚本。发布下载件时，在同一发布位置无额外费用提供对应源码，并用同一候选的源提交与制品 SHA-256 建立对应。随后以精确源提交验证可重建，保留 `licenses/`、构建清单和适用的运行时声明。向下游以其产品或应用的一部分交付时，按 GPLv3 第 6 条同时核对适用的安装信息。现有 SDK 和镜像脚本生成许可材料，用于候选核对；Creator 专用片段及实际制品的分发仍以授权和源码交付核对为准。[SDK 构建](docs/development/sdk-build.md#本地公开候选) · [Web 和镜像构建](demo/standalone/README.md#构建本地镜像归档)

## Cocos 的 MIT 片段

下表的 `MIT` 标识适用于脚本中来自所列上游文件的源码片段，包括查找与替换时保留的原有代码。来源为 Cocos Creator 3.8.8 的固定引擎提交 `411f98df047c25902f93440d4b22925c2fb65461`，署名沿用原文件。[MIT 许可正文](LICENSES/MIT.txt) · [固定版本引擎许可](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/LICENSE.md)

| 项目位置 | MIT 上游文件和原署名 |
| --- | --- |
| 大西瓜 Android 入口 | `AppActivity.java`、`InstantActivity.java`，2015–2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd.。 |
| [音频适配](scripts/cocos_audio_adapter.py)的 `audio_engine` | `AudioEngine.cpp`，2014–2016 Chukong Technologies Inc.、2017–2023 Xiamen Yaji Software Co., Ltd.。[上游源码](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/audio/AudioEngine.cpp) |
| 同一脚本的 `native_player`、`audio_source` | `pal/audio/native/player.ts`，2022–2023 Xiamen Yaji Software Co., Ltd.。`cocos/audio/audio-source.ts`，2017–2023 Xiamen Yaji Software Co., Ltd.。[原生播放器](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/pal/audio/native/player.ts) · [音源组件](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/cocos/audio/audio-source.ts) |
| [iOS 适配](scripts/prepare-ios-dynamic.py)的 `root`，以及 [Harmony 适配](scripts/patch-cocos-harmony-xcomponent.py)中对 `Root.cpp` 和 `RenderWindow.cpp` 的替换 | `Root.cpp`、`RenderWindow.cpp`，2021–2023 Xiamen Yaji Software Co., Ltd.。[Root](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/core/Root.cpp) · [RenderWindow](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/scene/RenderWindow.cpp) |
| Harmony 适配的图形观测、渲染协调、EGL 嵌入、呈现和销毁逻辑中，对所列渲染器文件的替换 | `GLES2GPUContext.cpp`、`GLES3GPUContext.cpp`、`GLES3GPUObjects.h`、`GLES3Buffer.cpp`、`GLES3Texture.cpp`、`GLES3Framebuffer.cpp`、`GLES3Std.h`、`GFXSwapchain.cpp`，2019–2023 Xiamen Yaji Software Co., Ltd.。`DeviceAgent.cpp`，2020–2023 Xiamen Yaji Software Co., Ltd.。`GLES3Swapchain.cpp`，2021–2023 Xiamen Yaji Software Co., Ltd.。[上游渲染器目录](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/renderer) |
| Harmony 适配的 `extra_patch` 中，对 `WebSocket-libwebsockets.cpp` 和 `HttpClient.cpp` 的替换 | `WebSocket-libwebsockets.cpp`，2010–2012 cocos2d-x.org、2013–2016 Chukong Technologies Inc.、2017–2023 Xiamen Yaji Software Co., Ltd.。`HttpClient.cpp`，2012 greathqy、2012 cocos2d-x.org、2013–2016 Chukong Technologies Inc.、2017–2023 Xiamen Yaji Software Co., Ltd.。[WebSocket](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/network/WebSocket-libwebsockets.cpp) · [HTTP](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/network/HttpClient.cpp) |
| [Android 适配](scripts/prepare-embedded-adapter.py)的原生构建输入 | `JniHelper.cpp`，2010–2012 cocos2d-x.org、2013–2016 Chukong Technologies Inc.、2017–2023 Xiamen Yaji Software Co., Ltd.。同一脚本使用的 `Root.cpp`、`GLES3GPUContext.cpp`、`GLES3Swapchain.cpp`、`GFXSwapchain.cpp` 沿用上表原署名。[JNI 实现](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/platform/java/jni/JniHelper.cpp) |
| Harmony 导出的 ArkTS 公共模块 | `CallbacksInvoker.ts`、`EventTarget.ts`，2013–2016 Chukong Technologies Inc.、2017–2023 Xiamen Yaji Software Co., Ltd.。`Eventify.ts`、`Pool.ts`，2020–2023 Xiamen Yaji Software Co., Ltd.。[上游公共模块](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/templates/harmonyos-next/entry/src/main/ets/common) |
| Harmony 原生引擎的窗口管理和 JSVM 辅助实现 | `SystemWindowManager.cpp`、`SystemWindowManager.h`、JSVM 的 `HelperMacros.cpp`，2023 Xiamen Yaji Software Co., Ltd.。[窗口管理实现](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/platform/openharmony/modules/SystemWindowManager.cpp) · [JSVM 辅助实现](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/bindings/jswrapper/jsvm/HelperMacros.cpp) |

Android Core 从 Creator 引擎复制 [上游 Java 源目录](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/platform/android/java/src/com/cocos/lib)。以下文件的上游版本使用 MIT，原署名记录于此。`CocosVideoView.java` 的 Apache-2.0 署名单独记录。[Android 署名](third_party/licenses/android/NOTICE.txt)

| 上游 Java 文件 | 原署名 |
| --- | --- |
| `CanvasRenderingContext2DImpl.java`、`Utils.java` | 2018 Xiamen Yaji Software Co., Ltd. |
| `CocosActivity.java` | 2018–2022 Xiamen Yaji Software Co., Ltd. |
| `CocosEditBoxActivity.java`、`CocosHelper.java` | 2010–2012 cocos2d-x.org、2013–2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd. |
| `CocosHandler.java`、`CocosKeyCodeHandler.java`、`CocosSensorHandler.java`、`CocosTouchHandler.java` | 2010–2013 cocos2d-x.org、2013–2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd. |
| `CocosHttpURLConnection.java` | 2010–2014 cocos2d-x.org、2014–2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd. |
| `CocosJavascriptJavaBridge.java`、`CocosLocalStorage.java` | 2013–2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd. |
| `CocosOrientationHelper.java`、`CocosSurfaceView.java`、`GlobalObject.java` | 2020 Xiamen Yaji Software Co., Ltd. |
| `CocosReflectionHelper.java` | 2016 cocos2d-x.org、2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd. |
| `CocosVideoHelper.java` | 2014–2016 Chukong Technologies Inc.、2017–2020 Xiamen Yaji Software Co., Ltd. |
| `CocosWebViewHelper.java` | 2010–2011 cocos2d-x.org、2013–2016 Chukong Technologies Inc.、2017–2018 Xiamen Yaji Software Co., Ltd. |

`websocket/CocosWebSocket.java`、`CocosDelegatingSSLSocketFactory.java`、`CocosGzipRequestInterceptor.java`、`CocosWebSocketUtils.java` 位于同一上游 `websocket/` 子目录，没有独立许可头，沿用该固定提交的仓库级 MIT 及其署名。[上游 WebSocket 源目录](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/platform/android/java/src/com/cocos/lib/websocket)

### SDK 交付中的 MIT 正文和署名

源码随附 [Cocos 引擎 MIT 原文](third_party/licenses/cocos-engine-MIT.txt)，其中保留上游仓库的版权声明。本页列出对应源文件的原署名。Android、iOS 和 Harmony 的公开交付目录均通过 `licenses/manifest.json` 登记并随附 `licenses/third_party/licenses/cocos-engine-MIT.txt`、`licenses/LICENSE-SCOPE.md` 和 `licenses/REUSE.toml`。单独交付 AAR、XCFramework 或 HAR 时，应同时提供适用的 MIT 正文与原署名。

## Creator 专用片段及其制品范围

Creator 3.8.8 的原生 `Game` 入口和下表所列鸿蒙及 Android 构建源码采用集中声明，原署名记录在下表和 `REUSE.toml`，原条款正文见 `LicenseRef-Cocos-Creator-Native-Template`。混合文件中的 `MIT` 对应上表的上游片段，`LGPL-2.1-only` 对应本项目的自研修改。鸿蒙公开游戏示例保留了同一份上游模板的声明，可参照其署名方式。[Creator 模板条款](LICENSES/LicenseRef-Cocos-Creator-Native-Template.txt) · [固定版本模板](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/templates/common/Classes/Game.cpp) · [鸿蒙游戏示例模板](https://github.com/Explore-In-HMOS/cocos-game/blob/e6243884b626f60fd69ce1b8d2280f6a99251dde/cocos-harmonyosnext-game/native/engine/common/Classes/Game.cpp)

| 项目位置 | 按 Creator 专用条款记录的上游内容 | 鸿蒙 Release HAR |
| --- | --- | --- |
| [Android/iOS Core 入口](android/cocos-core/src/main/cpp/CoreGame.cpp)、[Android 嵌入入口](android/runtime/src/main/cpp/EmbeddedGame.cpp) | `Game.cpp` 模板骨架，2017–2018 Xiamen Yaji Software Co., Ltd. | 无对应输入。 |
| 大西瓜原生入口 | `Game.cpp` 署名为 2017–2018，`Game.h` 署名为 2018，均为 Xiamen Yaji Software Co., Ltd. | 无对应输入。 |
| [Harmony 页面入口](harmony/har/BilliardsCocosView.ets) | 宿主页面、输入框和媒体组件按现有宿主接口和 Worker 协议独立实现，采用 `LGPL-2.1-only`。[旧实现的上游署名和条款](NOTICE) | 页面作为 `src/main/ets/pages/index.ets`。构建移除导出工程中的 Creator 输入框、WebView 和视频组件。 |
| Harmony Creator ArkTS 导出 | `WorkerManager.ets`、`sys-ability-polyfill.ets`、`cocos_worker.ets`、`ui_port.ts`、`Constants.ts`、`WorkerPort.ts` 均署名为 2022–2023 Xiamen Yaji Software Co., Ltd.。 | 各原声明与来源路径列入 HAR 的 `THIRD_PARTY_NOTICES.txt`，其中也登记 `game.ts` 的上游原声明。 |
| Android Core 的 Cocos Java 源集 | `CocosAudioFocusManager.java` 署名为 2018–2022，`CocosDownloader.java`、`CocosWebView.java` 为 2017–2018，`JsbBridge.java`、`JsbBridgeWrapper.java` 为 2018–2021，均为 Xiamen Yaji Software Co., Ltd.。 | 无对应输入。 |
| 三端的 Cocos 原生引擎构建副本 | 构建副本移去 Creator 专用文件头。每段原声明与引擎源码路径一起保存到 `creator-engine/COCOS_SOURCE_NOTICES.txt`。[Android 原生输入的原署名](third_party/licenses/android/NOTICE.txt) | 原声明与来源路径列入 HAR 的 `THIRD_PARTY_NOTICES.txt`。 |
| 三端的 Cocos JS 适配文件 | SDK 打包副本的 `engine-adapter.js` 和 `web-adapter.js` 移去内嵌模块的 Creator 专用文件头。保存完整声明、适配文件路径和原行号。[上游 Native 运行时 JS 源码](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/platforms/native) | 原声明随 HAR 的 `THIRD_PARTY_NOTICES.txt` 保留。 |
| 三端的原生模板头文件 | `templates/common/Classes/Game.h`，2018 Xiamen Yaji Software Co., Ltd.。 | Harmony、Android 和 iOS Core 构建均引用。 |
| iOS Core 的其余平台输入 | Apple 音频 `AudioCache.mm`、`AudioDecoder.mm`、`AudioPlayer.mm`，以及 `View.mm` 和各模块中带原条款的实现。 | 无对应输入。 |
| [Harmony 入口](harmony/har/Game.cpp) | `Game.cpp` 模板骨架，2017–2018 Xiamen Yaji Software Co., Ltd. | `Game.cpp` 的编译对象直接链接到 `libcocos.so`。 |
| [Harmony 适配](scripts/patch-cocos-harmony-xcomponent.py)、[配套补丁](harmony/har/creator-3.8.8-harmony.patch) | `OpenHarmonyPlatform.cpp`、`OpenHarmonyPlatform.h`、`WorkerMessageQueue.cpp`、`WorkerMessageQueue.h`、JSVM `ScriptEngine.cpp` 署名为 2021–2023 Xiamen Yaji Software Co., Ltd.。`NapiHelper.cpp` 同一权利人署名为 2022–2023。 | 对应实现参与引擎编译，由 `libcocos_engine.a` 链接进 `libcocos.so`。原声明随 HAR 保留。 |
| [音频适配](scripts/cocos_audio_adapter.py)的 `apple_audio` | `AudioEngine-inl.mm`，2014–2016 Chukong Technologies Inc.、2017–2022 Xiamen Yaji Software Co., Ltd. | 只启用上表的 MIT 音频适配。 |
| [iOS 适配](scripts/prepare-ios-dynamic.py) | `IOSPlatform.mm`、`SystemWindow.mm`、`Screen.mm`、`System.mm` 署名为 2021–2022 Xiamen Yaji Software Co., Ltd.。`WebSocket-apple.mm` 同一权利人署名为 2017–2022。 | 无对应输入。 |

公开 `android-sdk`、`ios-sdk` 和 `harmony-sdk` 交付目录均随附上游 Creator 条款副本。Android 和 iOS 在配套的 `licenses/third_party/licenses/` 中提供 `COCOS_SOURCE_NOTICES.txt` 和 `COCOS_JS_ADAPTER_NOTICES.txt`。Harmony HAR 的 `THIRD_PARTY_NOTICES.txt` 同时列出原生引擎、JS 适配、ArkTS 与原生模板的原声明。[Harmony 模板](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/templates/harmonyos-next/entry/src/main/ets/pages/index.ets) · [原生模板头文件](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/templates/common/Classes/Game.h)

公开分发范围仍待确认，涵盖这些专用片段的源码以及实际包含它们的 SDK 制品。可按 [OpenHarmony 上游目录](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/platform/openharmony)、[JSVM 引擎](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/bindings/jswrapper/jsvm/ScriptEngine.cpp)、[Apple 音频](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/audio/apple/AudioEngine-inl.mm)、[iOS 平台目录](https://github.com/cocos/cocos-engine/tree/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/platform/ios)和 [iOS WebSocket](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/native/cocos/network/WebSocket-apple.mm)逐项核对原声明。[Creator 使用条款](https://github.com/cocos/cocos-engine/blob/411f98df047c25902f93440d4b22925c2fb65461/licenses/EDITOR_license_and_terms_en.txt#L13-L19)
