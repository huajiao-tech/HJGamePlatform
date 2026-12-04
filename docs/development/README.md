# 游戏开发

游戏工程负责玩法和独立 Cocos Bundle，平台负责应用认证、实例作用域、会话与资源选择；Native SDK/Core/Launcher 提供已编译的运行能力。开发新游戏时，要分别交付游戏内容、服务端模块、应用授权和需要的 Native 能力，不能把“模板能出包”当成平台已经支持这款游戏。

| 任务 | 入口 |
| --- | --- |
| 准备 Creator、Node、Android/iOS/Harmony 工具 | [开发环境](environment.md) |
| 新游戏接入统一服务、Cocos能力与动态下发 | [新增游戏](new-game.md) |
| 大西瓜平台适配与验收 | [大西瓜适配设计](../games/watermelon/platform-adapter.md) |
| 读取 SDK 版本、识别平台和启动参数 | [游戏运行信息](game-runtime-context.md) |
| 选设备、USB 同步、退出释放后再次进入 | [本地调试](local-debug.md) |
| 构建与交付资源 | [构建与资源交付](build-and-resources.md) |
| 修改 Core/Launcher/能力模块，产出 SDK | [SDK 构建](sdk-build.md) |
| PNG 图片量化、无损优化及质量回读 | [PNG 资源压缩](png-assets.md) |
| 接入真实应用、领码与平台会话 | [应用 V2](../integration/application-v2.md)、[Native V2](../integration/native-v2.md) |
| SDK 独立资源工具与模式选择 | [独立 Host](../integration/demo-host.md) |
| 服务配置、数据库及启动 | [V2 自部署](../../server/README.md#v2-自部署配置)、[数据库初始化](../delivery/game-platform-database-initialization.md) |

仓库提供桌球、五子棋和合成大西瓜。各工程及 Runtime 能力见[游戏目录](../games/README.md)。桌球和五子棋分别使用 `billiards-wasm-v1` 和 `gomoku-v1`，逐端构建及资源授权按实际宿主和 SDK 配套。

Core 模板和游戏适配器使用各自声明的 Runtime 能力。构建资源前核对实际目标 SDK 及其能力清单。

同一进程只允许一个活动平台控制器和 Core Runtime。游戏切换顺序为退出当前会话、等待真实释放完成、再创建下一会话；隐藏 View 或收到退出请求不代表释放完成。当前资源固定到本次会话，更新后需退出再进入；票据续期不会热换包。

平台产品边界见[根规格](../../SPEC.md)，玩法规则分别由[游戏文档](../games/README.md)维护。构建只证明已生成并核验指定制品；共享服务、真实账号、网络、设备及完整游戏旅程仍需分别留下证据。
