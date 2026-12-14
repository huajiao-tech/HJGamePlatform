<!-- SPDX-FileCopyrightText: 2026 Game Platform contributors -->
<!-- SPDX-License-Identifier: LGPL-2.1-only -->

# HJGamePlatform 鸿蒙 SDK 0.4.3 接口文档

包名 `@hj-live/hjgame-platform`，入口 `Index.ets`，`SDK_VERSION` 为 `'0.4.3'`。OHPM Release HAR 面向 `arm64-v8a`，声明最低 API 14，使用 API 26 构建。ArkTS 方法和回调均在 UI 线程使用。

宿主为 `GPServiceConfig` 提供设备信任的 HTTPS 服务根地址，例如 `https://games.example.com`。服务端登记实际宿主包名、应用与游戏授权，按会话发放配套资源。游戏资源 ZIP 只接受清单 `schemaVersion: 4`。现有 Schema 3 资源需要重新构建，并更新平台的资源登记、大小和 SHA-256。包内 SDK 自身清单的 `schema` 与游戏资源 ZIP 的 `schemaVersion` 分别用于各自的校验。

## 参数与结果

| 类型与签名 | 参数及结果 |
| --- | --- |
| `new GPServiceConfig(baseUrl: string)` | HTTPS 根地址，可带端口和末尾斜线。路径、查询串与片段均不适用。构造后由 `initSDK` 校验地址。 |
| `GPInitParams.forApplication(appId: string, appKey: string, service: GPServiceConfig, showinfo?: boolean): GPInitParams` | 应用登记 ID、客户端应用标识及平台地址。用于应用级目录初始化。默认 `showinfo = false`，设置为 `true` 可显示游戏视图的 SDK 调试状态。 |
| `new GPInitParams(appId: string, appKey: string, userId: string, service: GPServiceConfig, showinfo?: boolean)` | 兼容构造方式。非空 `userId` 用于在本地锁定后续加载的账号，目录请求仍为应用级。 |
| `new GPLoadParams(userId: string, roomId: string, code: string, mgId: string, language?: string)` | 应用内 UID、业务房间 ID、宿主后台为当前用户和目标房间签发的短期 code，以及目录返回的正十进制 int64 字符串 `mgId`。保留字符串精度。语言默认为 `zh-CN`，此版本接受该值。 |
| `GPGameInfo` | 目录项的只读字段为 `mgId: string`、`name: string` 和 `module: string`。SDK 通过 `GPGameInfo(mgId, name, module)` 构造结果。 |
| `GPCompletion` | `(code: number, message: string) => void`。`0` 表示本次调用成功，非零见错误码。 |

## 初始化、目录与会话

| 调用 | 请求、返回与错误 |
| --- | --- |
| `new GamePlatformV2(ability: common.UIAbilityContext)` | 传当前 UIAbility 上下文，返回供宿主持有的 SDK 实例。 |
| `initSDK(params: GPInitParams, completion: GPCompletion): void` | 用户同意后初始化。回调 `(0, '')` 后可读取目录。配置无效返回 `2001`，同实例仍有活动游戏时返回 `2102`，平台或传输失败见错误码。被后续初始化或反初始化取消的旧请求会停止回调。 |
| `getMGList(): GPGameInfo[]` | 返回最近一次成功初始化取得的授权目录副本，无额外请求。初始化前或反初始化后返回空数组。 |
| `loadMG(params: GPLoadParams, listener: GPGameListener): GPGameController` | 发起一次加载并立即返回 controller。每个进程同时只允许一个活动 controller。加载结果通过监听器返回。常见校验错误为 `2001`、`2014`、`2101` 和 `2102`。 |
| `uninitSDK(): void` | 取消初始化、清空目录及配置，并关闭该实例仍持有的游戏。存在 controller 时，宿主以 `onGameDestroyed` 确认实际释放。 |
| `uninitSDKAndWait(): Promise<void>` | 初始化阶段的等待接口。清空 SDK 并等待已发出的初始化请求结束。当前实例仍有 controller 时拒绝，错误码为 `2102`。活动游戏走 `destroyMG` 与 `onGameDestroyed`。 |

## 游戏控制器

| 调用 | 请求、返回与错误 |
| --- | --- |
| `getGameView(): GPGameViewModel` | 返回 SDK 的视图模型。将其传入 `GamePlatformView({ model })`。宿主通过 controller 和组件驱动视图，模型字段由 SDK 管理。 |
| `updateCode(code: string): void` | 收到 `onExpireCode` 后，使用同一应用、用户、游戏与房间取得新短期 code。SDK 在当前 controller 上重试首次加载或重新认证已有会话。格式无效通过 `onError(2001, ...)` 回报。 |
| `notifyStateChange(state: string, json: string, completion?: GPCompletion): Promise<void>` | `state` 是玩法或宿主命令名，`json` 是对象形式的 JSON 字符串，最多 16384 字符。需要已开始且联机有效的会话。Promise 返回 `void`，派发结果由 completion 回报，常见错误 `2001`、`2102`、`2104`。玩法是否成功以权威状态回调为准。 |
| `getGameState(state: string): string` | 返回指定状态名的最近一条 JSON 字符串，尚无该状态时为 `'{}'`。 |
| `getPlayerState(uid: string, state: string): string` | 按应用内 UID 与状态名读取最近一条玩家状态 JSON，尚无记录时为 `'{}'`。 |
| `playMG(): void` / `pauseMG(): void` | 恢复或暂挂现有游戏呈现。会话销毁和共享房间关闭分别由其对应接口完成。 |
| `destroyMG(): void` | 可重复调用。取消本地操作并释放当前会话；持有票据时尝试通知服务端撤销。等待 `onGameDestroyed` 后再创建下一局。若收到 `2104 / destroy_not_confirmed`，继续以真实释放回执判断，不能将超时当作释放成功。 |
| `detachPresentation(): Promise<void>` | 宿主在同一会话迁移视图时用于等待旧呈现解绑。常规退出使用 `destroyMG`。 |

`GPGameController` 由 `loadMG` 创建。源码中的构造方法及 `belongsTo`、`reject`、`load` 由 SDK 驱动。

### 视图布局

| 调用或类型 | 行为 |
| --- | --- |
| `GamePlatformView({ model, playableRegion?, compactHostPresentation? })` | ArkUI 组件。必填 `model: GPGameViewModel`。旧式 `playableRegion` 接收 `x/y/width/height` 的数值矩形，`compactHostPresentation` 默认 `false`。同一 controller 只挂载一个视图。旧式区域与通用布局配置互斥。 |
| `updateGameViewLayout(options: GPLayoutOptions, completion?: GPLayoutCompletion): void` | 全量更新布局。可选字段为 `safeInsets: GPLayoutInsets`、`autoScale: number` 与 `inputEnabled: boolean`。默认零边距、`0` 和 `true`。边距 `left/top/right/bottom` 为非负 vp 数值，`autoScale` 只接受 `0` 或 `1`。 |
| `getGameViewLayout(): string` | 返回最新布局 JSON。包含 `status`、`reason`，正常结果还带布局协议版本、修订号和 surface 序号，可按状态附带尺寸、矩形、比例或输入区域。 |
| `GPLayoutCompletion` | `(resultJson: string) => void`。参数无效、旧式区域冲突或布局回执无效时返回 `rejected`。有效申请可能因后续配置被 `superseded`，或在能力不可用时返回 `unsupported`。通过 `onGameViewLayoutChanged` 获取包含 `pending` 在内的状态。 |

### 监听器

实现 `GPGameListener`，或继承 `GPGameListenerAdapter` 并覆盖需要的空实现。

| 回调 | 参数与时机 |
| --- | --- |
| `onGameStarted(): void` | 场景就绪、认证联机、收到首份权威状态且窗口已呈现时触发。 |
| `onExpireCode(): void` | 需要宿主为当前会话补发短期 code。SDK 的等待窗口为 30 秒，到期可报 `2018 / authentication_deadline`。 |
| `onGameDestroyed(): void` | 确认此次 controller 释放完成。宿主据此清理引用并允许下一次加载。 |
| `onGameStateChange(state: string, dataJson: string): void` | SDK 或玩法状态更新。通用状态包括 `gp_loading`（进度和可重试标记）、`gp_session`（认证、连接及终态）和 `gp_presentation`（呈现状态）。 |
| `onPlayerStateChange(userId: string, state: string, dataJson: string): void` | 指定应用内用户的玩法状态更新。 |
| `onError(code: number, message: string): void` | 一次操作失败或会话失败。结合 `gp_session` 的 `state`、`error_code`、`reason`、`retryable` 和可选 `error_report` 区分终态。 |
| `onGameViewLayoutChanged?(resultJson: string): void` | 可选。监听布局结果和后续变化，回调参数为布局 JSON。 |

### 本地开发

| 调用 | 请求与返回 |
| --- | --- |
| `GamePlatformV2.enableLocalDevelopment(ability: common.UIAbilityContext): Promise<void>` | 供调试宿主在进程启动时启用本地资源路径。存在活动游戏时拒绝并返回 `2102 / local_restart_required`。 |
| `GamePlatformV2.clearLocalDevelopmentCache(ability: common.UIAbilityContext): Promise<GPLocalDevelopmentCleanupResult>` | 清理本地开发资源。结果含 `status: string` 和可选 `reason: string`。状态为 `cleared`、`busy` 或 `failed`。活动会话结束后可重试 `busy`。 |

## 调用示例

宿主先保存用户选择，再加载已获授权的游戏。调用时传真实登记信息和宿主后台签发的短期 code。

```ts
import { common } from '@kit.AbilityKit';
import {
  GamePlatformV2, GPGameController, GPGameInfo, GPGameListenerAdapter,
  GPInitParams, GPLoadParams, GPServiceConfig
} from '@hj-live/hjgame-platform';

function initialize(
  ability: common.UIAbilityContext, baseUrl: string, appId: string, appKey: string,
  isAllowed: () => boolean, showGames: (games: GPGameInfo[]) => void,
  showError: (code: number, message: string) => void
): GamePlatformV2 {
  const sdk = new GamePlatformV2(ability);
  if (isAllowed()) {
    sdk.initSDK(GPInitParams.forApplication(appId, appKey, new GPServiceConfig(baseUrl)),
      (code: number, message: string): void => {
        if (!isAllowed()) return;
        if (code === 0) showGames(sdk.getMGList());
        else showError(code, message);
      });
  }
  return sdk;
}

function enterRoom(
  sdk: GamePlatformV2, game: GPGameInfo, uid: string, roomId: string, code: string,
  listener: GPGameListenerAdapter
): GPGameController {
  return sdk.loadMG(new GPLoadParams(uid, roomId, code, game.mgId), listener);
}

function mute(controller: GPGameController): Promise<void> {
  return controller.notifyStateChange('app_common_open_sound', '{"isOpen":false}');
}
```

宿主持有 SDK、controller 和 controller 返回的模型，在 ArkUI 页面状态中用 `GamePlatformView({ model: this.model })` 挂载非空模型。收到 `onGameStarted` 后可调用 `mute` 或发送音量命令 `app_common_game_sound_volume`，其参数为 `{"volume":50}`，取值为 0–100 的整数。

收到 `onExpireCode` 后向宿主后台领新 code，回到 UI 线程确认授权和 controller 仍有效，再调用 `controller.updateCode(newCode)`。退出时移除视图并调用 `controller.destroyMG()`。收到 `onGameDestroyed` 后，结束整个 SDK 使用时调用 `sdk.uninitSDK()`。宿主撤回授权时同时停止发起目录查询、领码和自动重连。

## 错误码

平台业务响应保留 2001–2019 的数字码。SDK 的本地校验可使用相同数字码并提供更具体的原因。对资源、连接或运行时失败，同时查看 `gp_session.error_report`（如有）。

| 码 | 含义或处理 |
| --- | --- |
| 0 | 调用成功。命令成功代表 Runtime 接受派发。 |
| 2001 | 参数、服务地址、code 格式或命令载荷无效。 |
| 2002、2003 | 应用停用、应用未获该游戏授权。核对平台应用与游戏登记。 |
| 2004、2005、2006、2007 | 签名无效、请求过期、重放、幂等冲突。由接入后台核对签名、时钟或请求标识。 |
| 2008、2009、2010 | code 无效、code 过期、身份不匹配。收到 `onExpireCode` 后按当前会话补码；身份不匹配时核对账号与房间。 |
| 2011、2012 | 房间拒绝、平台不受支持。核对准入或平台资源配置。 |
| 2013、2014 | SDK 或资源不兼容、资源校验失败，或功能及语言不支持。核对配套 SDK、Schema、最低版本及资源摘要。 |
| 2015、2016、2017 | 限流、上游不可用、维护中。结合状态中的重试信息处理。 |
| 2018、2019 | 需要认证或等待补码超时、来源不允许。根据回调和终态补码或核对来源配置。 |
| 2101、2102 | 已有活动控制器或维护操作，或当前状态不允许调用。 |
| 2103 | 网络、响应、下载或本地资源读写失败。结合具体原因判断。 |
| 2104 | Runtime、命令派发或释放确认失败。结合状态回调和具体原因处理。 |
