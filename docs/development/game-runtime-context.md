# 游戏读取 SDK 版本、识别平台与启动参数

本文供桌球、五子棋及后续游戏开发者使用，说明游戏脚本从当前 Native SDK 读取哪些信息、怎样识别 Android/iOS/鸿蒙，以及旧 SDK 缺少信息时怎样处理。平台判断采用项目使用的 **Cocos Creator 3.8.8 标准 API**，无需 SDK 再注入平台名称。本文只说明已有接口，不新增游戏包字段。

## 1. 先分清三类信息

| 你想知道什么 | 读取位置 | 由谁提供 |
| --- | --- | --- |
| 当前实际运行的 SDK 版本 | `globalThis.cocosGameRuntime?.context().sdkVersion` | 本项目 Native SDK；可选字段，不是 Cocos 标准 API |
| 当前加载的游戏资源版本 | `globalThis.cocosGameRuntime?.context().version` | SDK 从已校验的游戏资源清单读取 |
| 当前操作系统及运行平台 | `sys.os`、`sys.platform`、`sys.isNative` | Cocos 标准 API，通过 `import { sys } from 'cc'` 使用 |

这里的“向 ZIP 传参”，实际是 Native 在启动时把上下文交给 ZIP 中的游戏脚本，**不会修改 ZIP 文件**。SDK 的固定 Launcher 先安装 `cocosGameRuntime`，再加载 Bundle 和入口场景。应在游戏场景初始化时读取，避免在 Launcher 尚未就绪时提前缓存空结果。

`context.platform` 是网络、音频等启动配置对象，**不是** `'android'`、`'ios'` 或 `'harmony'`；它与 Cocos 的 `sys.platform` 是两个不同概念。

## 2. 怎样识别 Android、iOS 和鸿蒙

### 系统与运行环境的区别

| 属性 | 含义 | 使用场景 |
| --- | --- | --- |
| `sys.os` | 操作系统类型，类型为 `sys.OS` | 判断系统差异；不是 Android API level、iOS 系统版本或 SDK 版本 |
| `sys.platform` | 当前运行平台，类型为 `sys.Platform` | 区分原生目标和浏览器等运行环境 |
| `sys.isNative` | 是否运行在 Cocos 原生环境 | 调用 Native 能力前先排除浏览器等环境 |

本项目涉及的值如下。开发时比较枚举常量；字符串列仅用于核对日志，注意大小写。

| 原生目标 | `sys.os` 枚举 | `sys.os` 字符串 | `sys.platform` 枚举 | `sys.platform` 字符串 |
| --- | --- | --- | --- | --- |
| Android | `sys.OS.ANDROID` | `'Android'` | `sys.Platform.ANDROID` | `'ANDROID'` |
| iOS | `sys.OS.IOS` | `'iOS'` | `sys.Platform.IOS` | `'IOS'` |
| OpenHarmony | `sys.OS.OPENHARMONY` | `'OpenHarmony'` | `sys.Platform.OPENHARMONY` | `'OPENHARMONY'` |
| OHOS | `sys.OS.OHOS` | `'OHOS'` | `sys.Platform.OHOS` | `'OHOS'` |

Cocos 定义了两种鸿蒙原生目标。本项目当前鸿蒙构建走 OpenHarmony 路径，按源码对应 `OpenHarmony / OPENHARMONY`；这不是本次真机采集结果。如果业务只需要归类为“鸿蒙”，可以同时识别两种枚举。不要靠手机品牌、UA 或字符串包含关系判断运行目标。

### 可以直接使用的判断

```ts
import { sys } from 'cc';

const isAndroid =
    sys.isNative && sys.platform === sys.Platform.ANDROID;

const isIOS =
    sys.isNative && sys.platform === sys.Platform.IOS;

const isHarmony =
    sys.isNative &&
    (sys.platform === sys.Platform.OPENHARMONY ||
     sys.platform === sys.Platform.OHOS);
```

这是 Cocos 标准用法。只有判断操作系统时可以使用 `sys.os === sys.OS.ANDROID`；要选择 Native 桥则还要检查运行环境。Android/iOS 手机浏览器中，`sys.os` 仍可能分别为 `'Android'`、`'iOS'`，但 `sys.platform` 为 `sys.Platform.MOBILE_BROWSER`、`sys.isNative` 为 `false`，不能据此调用 Android/iOS Native 方法。浏览器调试也不能被默认归入 Android。

原生 Android 运行目标即使运行在某品牌手机上，也仍按 Android 目标处理；这里识别的是实际 Cocos 运行环境，不是设备营销名称。标准 API 能识别平台，不代表该平台已具备某项游戏 Native 能力。

参考 Cocos 3.8.8 官方 [sys 实现](https://github.com/cocos/cocos-engine/blob/v3.8.8/cocos/core/platform/sys.ts)、[OS 枚举](https://github.com/cocos/cocos-engine/blob/v3.8.8/pal/system-info/enum-type/operating-system.ts)和 [Platform 枚举](https://github.com/cocos/cocos-engine/blob/v3.8.8/pal/system-info/enum-type/platform.ts)。本文仅列本项目三端及浏览器调试需要的值；其他平台不表示本 SDK 已接入或支持。

## 3. 怎样读取 SDK 版本并兼容旧端

### 几种版本不能混用

| 信息 | 来源和意义 | 不应用来替代什么 |
| --- | --- | --- |
| `context.sdkVersion` | 实际 Native SDK 的公开 M.F.B，例如 `0.4.1`；由根 `VERSION` 在构建时派生 | 不是 App 版本、Android SDK level、Cocos 版本或游戏资源版本 |
| `context.version` | 当前游戏 ZIP 内的资源版本 | 不用于推断 Native SDK 能力 |
| 包内 `minSdkVersion` | 游戏要求的最低 SDK，SDK 在执行游戏脚本前比较 | 不等于当前实际 SDK 版本；不保证作为启动上下文字段提供 |
| `schemaVersion` | 资源清单结构版本 | 不等于 SDK 能力版本，也不等于 Launcher 协议版本 |
| iOS Pod 分发版本 | 独立分发身份，例如 `0.4.1-1` | 不传入 `context.sdkVersion`，游戏不比较候选号 |

Android 从 `BuildConfig.SDK_VERSION` 取值，iOS 从 `EmbeddedSDKBuildInfo.sdkVersion` 取值，鸿蒙从打包生成的 `SDKBuildInfo.SDK_VERSION` 取值；三个构建出口都读根 `VERSION`。不要从鸿蒙未构建模板里的占位常量推断已安装 HAR 版本，也不要让宿主或游戏手填该值。具体构建身份见 [SDK 构建](sdk-build.md)和[版本约定](../delivery/versioning.md)。

### 完整 TypeScript 示例

以下示例可放入现有游戏的 `assets/scripts/RuntimeInfo.ts`。`RuntimeApi` 使用游戏现有的 `../launcher/LauncherProtocol` 类型路径；桌球和五子棋的 Host 已采用这个导入方式，`hjgame` 按目标 Runtime 生成游戏侧声明。不要手改导出缓存中的声明，或把 SDK 固定 Launcher 复制进游戏 Bundle。

```ts
import { sys } from 'cc';
import type { RuntimeApi } from '../launcher/LauncherProtocol';

type GameGlobals = typeof globalThis & {
    cocosGameRuntime?: RuntimeApi;
};
type NativePlatform = 'android' | 'ios' | 'harmony' | 'other';
type SdkVersionParts = readonly [number, number, number];

// 本项目公开 SDK 版本：三段整数，每段 0–999，不接受前导零或候选后缀。
export function parseSdkVersion(value: unknown): SdkVersionParts | undefined {
    if (typeof value !== 'string' ||
        !/^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$/.test(value)) {
        return undefined;
    }
    const parts = value.split('.').map(Number);
    return [parts[0], parts[1], parts[2]];
}

// 这是游戏侧辅助判断，不是 SDK 的包准入接口。
// 缺少/非法实际版本或非法最低版本时，不认定满足要求。
export function sdkAtLeast(actual: unknown, minimum: unknown): boolean {
    const a = parseSdkVersion(actual);
    const b = parseSdkVersion(minimum);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
}

export function readNativePlatform(): NativePlatform {
    if (!sys.isNative) return 'other';
    switch (sys.platform) {
        case sys.Platform.ANDROID: return 'android';
        case sys.Platform.IOS: return 'ios';
        case sys.Platform.OPENHARMONY:
        case sys.Platform.OHOS: return 'harmony';
        default: return 'other';
    }
}

export function readGameRuntimeInfo() {
    const api = (globalThis as GameGlobals).cocosGameRuntime;
    const context = api?.context();
    const rawVersion = context?.sdkVersion;
    return {
        runtimeAvailable: api !== undefined,
        sdkVersion: parseSdkVersion(rawVersion) ? rawVersion : undefined,
        resourceVersion: context?.version,
        nativePlatform: readNativePlatform(),
        os: sys.os,
        cocosPlatform: sys.platform,
        isNative: sys.isNative,
    };
}

export function logGameRuntimeInfo(): void {
    // 只输出这组诊断信息；不要输出整个 context 或 platform.network。
    console.info('[HJGame] runtime', readGameRuntimeInfo());
}
```

在游戏场景组件的 `onLoad`/`start` 中调用 `readGameRuntimeInfo()` 或 `logGameRuntimeInfo()`。示例的 `nativePlatform` 是游戏本地归类结果，不是 SDK 新传入的字段。

| 情况 | 示例结果 | 游戏应怎样处理 |
| --- | --- | --- |
| Runtime 不存在 | `runtimeAvailable=false`；SDK/资源版本缺失 | 可能是浏览器或其他调试入口，不调用 SDK 专有方法；平台仍可独立读取 |
| Runtime 存在，但无 `sdkVersion` | `runtimeAvailable=true`；`sdkVersion=undefined` | 按“未提供版本信息的旧端”处理，不能倒推出具体旧版本 |
| 有合法 `sdkVersion` | 返回实际版本，例如 `0.4.1` | 按明确的能力契约决定是否需要版本比较 |
| 版本值为空、类型错误或格式非法 | `sdkVersion=undefined`；`sdkAtLeast` 返回 `false` | 不伪造 `0.0.0`，不猜测版本，不开放依赖未知新能力的路径 |

`sdkAtLeast('0.4.10', '0.4.2')` 为 `true`，不能用字符串比较得到相反结果。该比较不按严格 SemVer 主版本规则推断兼容；只用于本项目已约定的公开版本。旧候选的 hash/候选后缀不能按此规则改写或截断成新版本。

版本只能帮助选择已有、已验证的兼容策略，不是“有这个版本就一定有这个模块”的通用证明。当前SDK分支保留游戏原有音频后端，不通过sdkVersion或Native音频状态接口迁移游戏实现；是否接入新能力由游戏主线维护并验证。版本未知时，不默认支持新能力，也不表示必须拒绝所有旧端。

读取实际版本与 SDK 读取 ZIP 内 `minSdkVersion` 是两个方向。游戏侧缺少 `sdkVersion` 不会改变 SDK 的包准入；包内字段缺失、非法和最低版本不足的处理，继续按 [Native V2](../integration/native-v2.md#游戏资源清单与-sdk-版本)规则执行。

## 4. SDK 启动时实际交给游戏的参数

### Launcher 启动上下文：`api.context()`

下表是当前源码的启动上下文。除可选 SDK 版本及明确的单端字段外，共同必需字段由 Launcher 校验。上下文是启动时的只读快照，不能由游戏修改；新的票据、音频、窗口和业务变化通过后续事件传入。

| 字段 | 类型/存在条件 | 来源 | 用途及边界 |
| --- | --- | --- | --- |
| `protocolVersion` | `1`；共同必需 | SDK | Launcher 协议，不是资源 schema 或业务协议 |
| `gameId` | `string`；共同必需 | 本次请求及校验后的资源身份 | 例如 `billiards`/`gomoku`，不是数字 `mgId` |
| `launchId` | `string`；共同必需 | SDK/Core 启动请求 | 本次启动标识；鸿蒙当前使用 `harmony-<generation>`，游戏不依赖该字符串格式 |
| `sessionId` | `string`；共同必需 | 当前 Core/Runtime 会话 | 用于运行时回调隔离，不一定等于服务端网络 sessionId |
| `seq` | 正安全整数；共同必需 | Core/Runtime 代次 | 当前启动代次，不当作网络 generation、窗口标识或 VM epoch |
| `bundleRoot` | 绝对路径 `string`；共同必需 | SDK 私有资源准备结果 | 交给 Launcher 加载；游戏不拼接各端私有目录，也不记录该路径 |
| `bundleName` | `string`；共同必需 | 已验证 ZIP 清单 | Cocos Bundle 名称，由 Launcher 校验 |
| `entryScene` | `string`；共同必需 | 已验证 ZIP 清单 | 场景入口，不由游戏另选第二套新旧包入口 |
| `version` | 非空 `string`；共同必需 | 已验证 ZIP 清单 | 当前游戏资源版本，不推断 SDK 版本 |
| `sdkVersion` | `string`；旧 SDK 可缺失 | 实际 SDK 构建的根 `VERSION` | 当前三端已注入；游戏读取仍须允许缺失 |
| `platform` | 对象；共同必需 | SDK/Core 平台配置 | 当前 V2 含 `network`；不是平台名称 |
| `displayDensity` | `number`；当前鸿蒙额外提供 | `Number(vp2px(1))` | 鸿蒙显示密度；不是三端公共必需字段，当前共用 `LaunchContext` 类型未声明，跨端代码不得直接依赖 |

当前 Android/iOS 的顶层 `sessionId` 由 Core 独立创建，网络 `sessionId` 来自服务端；鸿蒙当前两处使用相同的 scope sessionId。游戏不能依赖两者始终相等。`seq` 与网络 `generation` 也分别属于各自作用域。

### 当前 V2 的网络配置：`context.platform.network`

Android、iOS、鸿蒙当前 V2 均提供下列网络配置。独立 Core/旧接入不保证有 `network`，游戏不能把这组字段当作所有加载方式的共同必需字段。

| 字段 | 类型 | 来源与含义 |
| --- | --- | --- |
| `hostContract` | `number`，当前为 `2` | Native 与游戏的业务契约版本 |
| `environment` | `string`，当前为 `test`/`prod` | 平台 init 响应中的部署环境；Native 业务环境仍由宿主持有，不从 Debug/Release 或 ZIP 名猜测 |
| `appId` | `string` | 当前接入应用身份 |
| `mgId` | 十进制 `string` | 本次授权游戏的业务 ID，不转换成可能丢失精度的 JS number |
| `module` | `string` | 授权返回的业务模块，例如 `billiards`/`gomoku` |
| `endpoint` | `string` | 从宿主 ServiceConfig 基址派生的同源 WSS 地址，路径为 `/v2/ws`；游戏不固化测试/正式地址 |
| `roomId` | `string` | 本次游戏房间身份 |
| `sessionId` | `string` | 服务端分配的网络会话身份，不用 Core sessionId 替代 |
| `token` | `string` | 本次短期 ticket；会续期，不能输出日志或持久化作为配置 |
| `expectedUserId` | `string` | 本次登录用户；首份认证结果须与其一致 |
| `clientId` | `string` | SDK 客户端身份，用于网络会话关联 |
| `generation` | 正安全整数 `number` | 平台业务代次，用于隔离旧身份的事件和命令 |

**启动快照中的 ticket 可能在资源下载期间续期。当前 V2 游戏应等待现有 PlatformBridge 的 `load` 消息，用它携带的当前网络配置启动连接，不从 `api.context().platform.network` 再建一条连接。** 后续收到 `ticket` 消息时沿现有 Session 更新认证，不反复读取冻结的启动快照，也不自行重新领码。

### 可选音频配置与历史形状

| 配置 | 类型/含义 | 实际边界 |
| --- | --- | --- |
| `platform.soundEnabled` | 可选 `boolean`；启动声音开关 | 当前 Launcher 对缺失值按开启处理；正常 V2 入口不保证显式提供 |
| `platform.volume` | 可选有限 `number`；启动音量 0–1 | Launcher 对有限数值钳制到 0–1，缺失按 1；不等于宿主 UI 的 0–100 |
| 历史平铺网络字段 | 旧路径可能直接在 `platform` 下提供 `endpoint`、`roomId`、`token`，以及该旧路径自己的 `instanceId`/`entry` 等 | 只供已有旧适配使用，不能把这些字段补为当前 V2 公共必需字段 |

当前 V2 三端创建的启动配置均为 `{ network: ... }`，音量/开关的后续变化通过 `set-audio` 传入；鸿蒙额外发送 `setAudio` 开关命令。现有桌球/五子棋 Host 和 PlatformBridge 已处理对应分流，新游戏应参照这些入口，避免再增加一套网络或音频桥。

## 5. 后续 Native 消息与 Runtime API

### 生命周期和业务消息分开处理

游戏通过既有 Host 封装接收 `RuntimeApi.attach(handler)` 的事件。Launcher 层的 `type='platform'` 事件还带有 `event` 和 `payload`；**业务消息中的 `context` 与 `api.context()` 不是同一个对象/协议**。

| Launcher 事件 | 参数 | 游戏处理 |
| --- | --- | --- |
| `pause` / `resume` | 运行时身份及事件类型 | 暂停/恢复现有游戏展示和音频策略，不当作离座或重新进入 |
| `setAudio` | `enabled: boolean` | 应用开关；不要假定有顶层 `volume` |
| `platform`，`event='set-audio'` | `payload.enabled?`、`payload.volume?`，音量 0–1 | 沿已有音频适配更新，缺哪个字段就不修改哪项；不接管宿主音频路由 |
| `viewport` | 正数 `width`、`height`；鸿蒙旧路径还可带展示区域信息 | 按现有窗口/布局适配处理，不把三端尺寸单位或物理分辨率假定相同 |
| `destroy` | 运行时身份及事件类型 | 清理 Session/socket/监听和游戏资源，按现有 Host 路径确认释放 |
| `platform`，`event='platform'` | `payload` 为下表的业务消息 | 交给游戏现有 `PlatformBridge.dispatch`，不要绕过其身份检查 |

业务消息外形为 `schema=2`、`type`、`context`、`payload`。其中业务 `context` 固定包含 `generation/environment/appId/mgId/roomId/userId/sessionId`：`generation` 为正安全整数，其余六个字段均为字符串；`userId` 对应网络配置中的 `expectedUserId`，`sessionId` 对应服务端网络 sessionId。它不包含 Launcher 的 `sdkVersion`、`bundleRoot` 等字段，现有游戏桥对字段数量也有校验，不能往这里自行加启动参数。

| 业务 `type` | `payload` | 用途 |
| --- | --- | --- |
| `load` | 上节列出的完整当前网络配置 | 场景 ready 后启动业务网络；不等于 Launcher 加载 Bundle 的 `load` |
| `ticket` | `token: string`、`expire_date: number`（毫秒时间戳） | 更新本会话认证，不能串入其他账号/房间 |
| `command` | 当前 Native 使用 `name: string`、`payload: object` | 游戏声音以外的现有业务操作；允许的命令由具体游戏定义 |
| `sync` / `destroy` | 对应桥接受空对象 | 已有业务桥支持同步/销毁；是否发送由各端现有流程决定，不承诺每端每次都发 |

### Runtime API 的职责

| 方法 | 作用及调用边界 |
| --- | --- |
| `context()` | 返回本轮启动只读上下文，不返回不断变化的最新票据 |
| `attach(handler)` | 订阅 Native 事件，返回取消订阅函数；取消监听本身不等于 Runtime 已释放 |
| `ready()` | 游戏通过现有入口确认场景初始化完成；不单独代表联网和首份权威状态已完成，也不单独等于宿主 `onGameStarted` |
| `released()` | 游戏实际清理完成后确认释放；不能为加速切换提前调用 |
| `event(payload)` | 向 Native 汇报现有游戏事件，遵守各游戏协议及当前身份 |
| `error(message)` | 按已有入口汇报启动/运行错误；不要把普通可选版本信息缺失升级为游戏启动失败 |

现有游戏应复用 Host 的绑定和清理实现，不额外再注册一套 `ready/released` 调用。真实释放及宿主回调边界见 [Native V2](../integration/native-v2.md#单活动-runtime-与真实释放)。

## 6. 兼容与排查

| 组合或现象 | 应怎样理解/排查 |
| --- | --- |
| 旧 ZIP + 当前 SDK | 本文只补充使用说明，没有增加参数或改变运行逻辑；不要求旧 ZIP 重打，不改 ZIP 字节、摘要、缓存或资源 schema。是否整体兼容仍以该 SDK/ZIP/宿主的实测为准 |
| 新游戏 + 没有 `sdkVersion` 的旧 SDK | 按未知旧端处理，保留已验证的旧能力路径；不能仅因版本信息缺失直接放行游戏所需的新能力 |
| SDK 版本读不到 | 先在场景初始化时确认 Runtime 是否存在，再区分“Runtime 缺失”和“仅版本字段缺失”；不从资源版本/分支名猜测 SDK |
| 代码里有 `0.4.1`，手机仍是旧值或缺字段 | 核对 App 实际装载的 AAR/Framework/HAR、对应 SDK 清单与摘要；源码分支和 Pod 依赖声明不能代替二进制身份 |
| 平台判断不符合预期 | 同时记录 `sys.os`、`sys.platform`、`sys.isNative`，核对实际构建目标；不要把手机浏览器当作 Android/iOS Native |
| 已续票但再次读取 `context()` 仍是初始值 | 启动上下文是只读快照；检查现有 `load/ticket` 业务事件的处理，不重复建 socket 或重新下载 |
| 想让同一份游戏兼容测试/正式 | 使用 SDK 下发的当前网络配置，不把环境/API 地址固化进资源；同一平台同一 ZIP 可在不同授权环境使用，不表示跨平台 ZIP 字节相同 |

诊断只使用示例中的 SDK 版本、资源版本、运行平台和 Runtime 是否可用等信息，不输出完整上下文、票据、资源 URL 或私有路径。本文和示例的静态检查不代替三端实际制品、旧/新包、声音、网络及前后台真机验收。

### 参数事实的源码入口

| 内容 | 当前实现 |
| --- | --- |
| 共用类型、上下文校验/冻结和事件 | [LauncherProtocol](../../game/assets/launcher/LauncherProtocol.ts)、[Launcher](../../game/assets/launcher/Launcher.ts) |
| 游戏导出时生成的类型 | [hjgame runtime](../../scripts/hjgame/runtime.py)，`game_protocol_types` / `prepare` |
| Android 注入 SDK 版本及启动字段 | [GameSessionImpl](../../android/cocos-core/src/main/kotlin/dev/gameplatform/sdk/internal/GameSessionImpl.kt)，`launch`；[公开版本](../../android/cocos-core/build.gradle.kts) |
| iOS 注入 SDK 版本及启动字段 | [HJGameSession](../../ios/sdk/Core/Sources/HJGameCore/HJGameSession.swift)，`launch`；[版本生成](../../scripts/generate-ios-sdk-build-info.py) |
| 鸿蒙注入 SDK 版本及启动字段 | [BilliardsSession](../../harmony/har/BilliardsSession.ets)，`loadContent`；[HAR 准备](../../scripts/prepare-harmony-har.py) |
| 三端当前 V2 网络参数和续票/业务消息 | [Android GamePlatformV2](../../android/platform-client/src/main/java/dev/billiards/sdk/GamePlatformV2.java)、[iOS GamePlatformV2](../../ios/sdk/Platform/GamePlatformV2.mm)、[鸿蒙 GamePlatformV2](../../harmony/har/GamePlatformV2.ets) |
| 现有游戏的入口、旧能力适配及业务桥 | [桌球 Host](../../game/assets/scripts/DynamicGameHost.ts)、[桌球 PlatformBridge](../../game/assets/scripts/PlatformBridge.ts)、[五子棋 Host](../../games/gomoku/assets/scripts/Host.ts)、[五子棋 PlatformBridge](../../games/gomoku/assets/scripts/PlatformBridge.ts) |

本页是游戏侧 SDK 版本、平台识别与启动参数的统一说明；构建、包准入和宿主生命周期分别沿用上方链接的现有文档。
