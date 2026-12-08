# 游戏 View 布局

V2 controller 的 `updateGameViewLayout` 原子替换布局配置，`getGameViewLayout` 读取当前结果，`onGameViewLayoutChanged` 观察请求、测量及帧应用变化。布局协议 1 需要配套 SDK 与游戏 Bundle；各平台设备验收及发布状态分别核对，构建成功不表示已发布或真机可操作性通过。

本批 0.4.1 的源码候选尚未冻结、发布或完成旧／新 ZIP 真机验收。SDK 默认值与宿主默认值分开：**SDK 为零业务边距、autoScale=0、inputEnabled=true；宿主可显式传零业务边距、autoScale=1、inputEnabled=true。** 非零业务边距只由 Native 测试入口提交，本批不自动测量麦位或聊天覆盖层。

当前SDK保留三端可选布局API和协商；当前分支的桌球、五子棋与init模板运行代码已收敛回分叉基线，不在SDK分支实现游戏侧协议接入。未声明协议1的包保持原呈现和输入，结果为unsupported；既有冻结ZIP是否支持仍按实际事件协商，不能由当前源码目录推断。下文绘制与输入规则是游戏主线接入协议时的契约。

## 配置与坐标

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| safeInsets | 四边 0 | 宿主业务覆盖层需要避让的距离；每项必须有限且非负 |
| autoScale | 0 | 0 保留完整 View 的基础等比缩放；1 将完整操作内容等比适配安全区 |
| inputEnabled | true | 是否允许游戏新手势 |

Android 使用 dp，iOS 使用 pt，Harmony 使用 vp。坐标原点均为游戏 View 左上角。系统安全区换算到同一 View 后，与业务边距逐边取最大值；宿主已在系统安全区内布置 View 时，不应再次传入系统边距。SDK 不改变宿主窗口或父容器布局。

完整 View 始终承载背景和引擎 Surface。`safeRect` 是允许放置内容的区域，`contentRect` 是实际等比布局后的内容矩形，`inputRegions` 是允许开始游戏手势的区域。预留顶部、底部不会缩小背景。背景使用 cover，可能裁掉图片边缘；不保证图片所有像素同时可见。

游戏主线完成协议1接入并启用配置后，桌球应使用紧凑宿主布局 `compactHostLayout` 的 390×844 设计基准，保留球桌、头像、球组及操作控件的视觉比例；准备、对局和结算共用同一内容区和一次等比适配，开局或权威球桌刷新不另选缩放基准。旧显式 playable region 的短容器布局保持独立；物理球桌尺寸和规则不变。五子棋使用 720×850 内容，包括棋盘、操作、成长入口和弹窗正文及按钮。每次从基线重新计算，不累积缩放。未调用布局 API 时沿用原有呈现。

弹窗背景遮罩、开场动画背景、结算遮罩及装饰动画使用完整 View 的尺寸和中心，铺满宿主容器，不受内容区裁剪；动画背景保持比例并以 cover 覆盖。弹窗面板、正文、滚动区与操作按钮继续按 `contentRect` 等比缩放和居中。非对称边距只移动交互内容，不偏移整屏遮罩。遮罩扩展不扩大 `inputRegions`，宿主覆盖控件仍按宿主的视图层级和命中规则处理。

`autoScale=0` 的基础比例为 `min(viewWidth/baseWidth, viewHeight/baseHeight)`。安全区不足以放下基础内容时返回 `insufficient_space`，关闭游戏输入并保留会话。`autoScale=1` 在安全区宽高均为正时使用 `min(safeWidth/baseWidth,safeHeight/baseHeight)`，内容居中，允许留边。安全区宽高为零时保留正的基础比例和诊断几何，返回 `insufficient_space`、空输入区域，不用 scale=0 隐藏场景。小到无法实际操作的区域仍需宿主按设备验收约束提供合理尺寸。

## 请求与结果

公开调用及回调均在宿主 UI 线程。结果为 JSON，包含 `revision`、`surface`、`status`、`reason`；成功绘制结果还包含 `viewSize`、`safeRect`、`contentRect`、`inputRegions`、`scale`、`autoScale` 和最终 `inputEnabled`。首次配置前读取为 `pending/not_configured`，不将旧呈现推定为新协议已应用。

| status | 含义 |
| --- | --- |
| pending | 等待加载、可见 Surface 或布局绘制 |
| applied | 内容布局与输入映射已更新，并完成对应游戏绘制帧 |
| insufficient_space | 内容无法放入安全区，游戏输入关闭 |
| rejected | 非法配置、控制器已销毁或布局控制冲突；非法配置不替换旧配置 |
| unsupported | 当前游戏资源不声明布局协议 1 |
| superseded | 未完成请求被后续请求替代 |

请求完成回调只在终态触发；变化回调可观察 pending。背景/加载期间保留最新配置；尺寸、挂载或系统安全区变化重新计算。旧请求或旧 Surface 的回执不能覆盖新结果。销毁后不投递旧布局回调。`applied` 不代表联网、资源版本发布验收或 `onGameStarted`。

iOS 的 Native 加载层在游戏 ready 和布局能力协商之前就使用最新安全边距（pt，业务与系统逐边取最大值）；先配置、后创建 Session 时，在首次 load 前补应用。窗口、尺寸及系统安全区变化也会更新加载边距，游戏未 ready、暂停或最终 unsupported 均不阻断此更新。加载失败且加载层仍保留时继续使用已有边距，不延长会话生命周期。单独同步加载边距不发送游戏布局事件或完成布局回调，不改变旧包呈现与输入。默认加载页通过 `layoutMarginsGuide` 避让；使用 `loadingViewFactory` 的自定义加载页需自行消费其根 View 的 `layoutMargins`，SDK 不自动调整内部控件。

Android／iOS Core 保留当前的公开顺序：ready → 缓存启动事件。V2 在 load 前注册 SDK 内部 `startupEventsDrained` 观察口；当前 Runtime 的启动事件全部投递后才结束能力协商，不改已有 SessionListener，也不新增计时器。销毁后不触发旧观察口。游戏在 ready 前声明 `game-view-layout-capabilities`、`version=1`；未声明、未知版本及无效声明均为 unsupported，协商完成后的迟到声明不切换路径。

未配置布局、能力尚未确认或 unsupported 时，保持旧包原呈现与输入，不因宿主默认调用或 inputEnabled=false 提前过滤触摸。支持协议 1 且已配置才接管新手势；布局 pending 时关闭该布局输入。是否采用布局由事件协商决定，不从 sdkVersion、包年代或游戏名称推断。

回执仅处理当前会话／Runtime、revision、surface 与未完成请求。检查版本、字段类型、有限数值、正比例、非负矩形尺寸、实际下发 View 尺寸及输入区域边界；禁止关闭输入或 insufficient_space 时返回可操作区域。空间不足的 contentRect 允许超出安全区。当前非法回执只产生 rejected/invalid_layout_result、关闭布局输入并保留会话；旧回执、已完成请求的重复回执忽略，后续合法配置可重新布局。

Android／iOS 的完成依据是匹配请求的 Cocos EVENT_AFTER_DRAW；这不证明合成器实际已显示。Harmony 还要等待匹配 Window 的成功 present。布局完成、联网和 onGameStarted 相互独立。

布局变化、隐藏、禁用输入时取消旧手势，迟到的抬手不会发起击球或落子。已捕获手势按各游戏原规则结束；只有新手势开始需要位于有效区域。宿主自己的覆盖层仍须正确配置命中规则；透明视图不自动穿透。

Harmony 保持完整 XComponent，业务边距更新不重建 controller。显式 `playableRegion` 与新 API 仍互斥，冲突返回 `invalid_state`，不替换原有效配置。协议 1 确认且配置有效后由宿主发送通用布局。Harmony 在游戏绘制后另等待匹配当前 Window target 的成功 present，旧 mount、epoch 或 target 不能确认新布局。

## 三端调用示例

Android（数值为 dp，新增回调类型为 Kotlin `GameViewLayoutCompletion`，可从 Java 使用 SAM）：

```java
controller.updateGameViewLayout(
    "{\"safeInsets\":{\"left\":18,\"top\":110,\"right\":18,\"bottom\":260},\"autoScale\":1,\"inputEnabled\":true}",
    resultJson -> android.util.Log.d("GameLayout", resultJson));
String current = controller.getGameViewLayout();
// GameListener 中 override onGameViewLayoutChanged(String resultJson)
```

iOS（数值为 pt）：

```objc
[controller updateGameViewLayout:@"{\"safeInsets\":{\"top\":110,\"bottom\":260},\"autoScale\":1,\"inputEnabled\":true}"
                     completion:^(NSString *resultJson) { NSLog(@"%@", resultJson); }];
NSString *current = [controller getGameViewLayout];
// GPGameListener 的可选方法 onGameViewLayoutChanged:
```

Harmony（数值为 vp）：

```ts
controller.updateGameViewLayout({
  safeInsets: { left: 18, top: 110, right: 18, bottom: 260 },
  autoScale: 1, inputEnabled: true
}, (resultJson: string): void => { console.info(resultJson); });
const current = controller.getGameViewLayout();
// GPGameListener.onGameViewLayoutChanged(resultJson)
```

每次更新是完整替换，省略字段恢复默认值；只想切换输入时也应重传当前边距和 autoScale。宿主切换按钮可依次发送 autoScale 0/1、inputEnabled true/false，并显示 `getGameViewLayout` 与变化回调，观察相同边距下的行为。

## 验证

SDK协商、回执及输入状态回归由Android的GameViewLayoutTest、iOS的PlatformUnitTests.mm和Harmony的platform-v2.test.cjs覆盖。游戏布局实现及其测试由游戏主线维护；SDK分支不再提供跨游戏源码同步脚本。模型测试不证明设备可操作性。

每个平台、每款游戏分别验收：完整 View 背景、四边避让、autoScale 两种模式、输入关闭/恢复、棋盘/球桌触摸准确性、菜单/结果/成长弹窗、宿主覆盖层命中、旋转与尺寸变化、加载失败/重试、后台恢复、跨游戏释放与切换。Harmony 另验证 vp/px、Surface 重建、API14 和目标设备上的真实释放。未取得精确源码、SDK/HAR、资源摘要及设备证据的组合保持未验收。

## 资源与交付边界

通用布局协议沿用各 SDK 对资源清单、平台、大小、摘要和最低版本的规则。Harmony 0.4.2 仅接受 Schema 4 游戏资源 ZIP，旧资源须按该版本的要求重建并更新平台登记。历史 SDK 的兼容性以冻结清单中的实际制品验证为准。

布局更新不领码、不清缓存、不下载、不创建 Runtime；音频、WebSocket、计算、资源失败阻断及原会话生命周期不因布局改变。新增资源重试继续暂缓。

本批已完成的源码与独立检查不替代最终同批 AAR／Framework／HAR、主 App、旧／新 ZIP 和三端实际对局验收。正式 SDK 构建沿用干净提交要求；未提交候选不作为可发布制品。
