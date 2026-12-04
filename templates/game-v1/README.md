# HJGame v1 内容工程模板

本目录由 SDK 的 `hjgame init` 生成，提供基于现有 Core 的中性内容样例。开发者维护 `game.config.json`、玩法和测试；不要复制 Launcher、修改引擎标识或引入任意 Native 反射。模板版本 `v1` 与宿主接入的 V2 是不同版本轴。

首次取得可校验工具分发包后，运行 `./hjgame setup --kit 分发包.tar.gz --sha256 已公布哈希`，提交生成的 `hjgame.tools.json`。以后在本工程执行 `./hjgame doctor/dev/build`，不依赖 SDK 开发者电脑路径。先使用 Node 20 执行 `npm ci --ignore-scripts` 和 `npm test`；Creator 为 3.8.8，TypeScript 为 5.9.3。工具不会安装或升级系统工具。

`Game` 负责生命周期，`Example` 是可见、可点击计数的样例，不依赖新增 Native 能力。正式玩法替换示例，保留生命周期适配与测试。组件监听 `sdk-pause/resume/setAudio`；销毁时通过 `sdk-cleanup` 释放自有资源和异步任务。只有真实 ready 后 SDK 才关闭加载 UI，不能提前伪造 ready。

示例的 Graphics 背景与 Label 文字位于不同节点，避免多个 UI 渲染组件争用 Native RenderEntity。点击卡片改变计数及颜色，作为可见交互反馈；暂停或销毁后不再计数。单测检查节点约束，双端真机渲染和释放仍须分别验证。

`Game` 在 `NODE_DESTROYED` 阶段、子节点和事件处理器销毁前发出 `sdk-cleanup`；`onDestroy` 完成解绑并确认 released。清理须幂等，不对已销毁节点调用 `off/emit`，不重复销毁正由父节点回收的子节点；只删除组件并保留节点时也清理自有 UI。

本模板不包含服务端游戏模块、联机协议、桌球 Worker/物理预测或五子棋网络能力。平台新增联机游戏需要按实际规则实现模块、会话接线、应用授权和资源登记；当前通用 Runtime 扩展目标尚未完成，不能承诺任意新游戏只更新 Bundle 即可上线。已有桌球与五子棋适配器仅开放各自已审场景和能力，不能套用为新游戏权限。

`.hjgame/` 是私有开发状态，不交付、不入库、不上传。完整说明见 SDK 仓库的 `docs/development/README.md`、`docs/development/new-game.md`、`docs/development/local-debug.md` 和 `docs/development/build-and-resources.md`；宿主会话见 `docs/integration/native-v2.md`。游戏专属规则与接入差异应随工程维护，平台公共流程由上述指南统一维护。
