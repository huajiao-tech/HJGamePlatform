# 合成大西瓜 Cocos 工程

[HJGamePlatform](../README.md) 内置的竖屏落果游戏。将水果投进箱内，相同水果碰撞后合成更大的水果并得分。支持单人挑战和多人同房比拼。

[从大厅试玩](../demo/standalone/README.md#准备环境) · [玩法规则](docs/gameplay-rules.md) · [服务端模块](../server/internal/games/watermelon/)

使用 Cocos Creator 3.8.8。入口场景为 `assets/scenes/main.scene`，设计尺寸为 720×1280。客户端 Bundle 计算物理，Go 管理房间、提交确认和结算。开发连接使用回环服务；[平台 V2 接入](../docs/games/watermelon/platform-adapter.md)使用 SDK 会话和应用授权。

## Web 开发

先启动[本地开发服务](../watermelon-server/README.md)，再从本目录使用锁定的 Node.js 工具链执行：

```sh
npm ci
npm test
npm run build:web
npm run typecheck
python3 -m http.server 8767 --bind 127.0.0.1 --directory build/web
```

访问 `http://127.0.0.1:8767`。客户端默认连接 `127.0.0.1:8130`，第二位玩家可用另一个浏览器配置。首次类型检查前由 Creator 导入或构建生成类型配置。Web 构建会检查入口、实际资源和核心身份。

## Android 和平台资源

`npm run build:android` 构建独立调试应用；配置及版本见本工程的[工具链锁](toolchain.lock.json)。通过 USB 连接本地服务时，启用 `adb -s SERIAL reverse tcp:8130 tcp:8130`。远程服务使用 HTTPS。

通过平台加载时，用实际匹配的 SDK Runtime 和 [资源构建入口](../docs/development/build-and-resources.md)导出对应平台 ZIP。应用的授权资源以实际包的 URL、大小、SHA-256 和 Runtime 身份登记。

## 源码与契约

- `assets/scripts/core/` 提供固定步长物理及棋盘状态。
- `assets/scripts/network/` 处理连接、操作确认、本人棋盘恢复和授权观战。
- `assets/scripts/game/` 实现场景、输入、道具、音效和界面。
- [玩法](docs/gameplay-rules.md)、[固定外观](SKINNING.md)、[音频来源](docs/audio-assets.md)和[本地协议](../watermelon-server/PROTOCOL.md)分别定义各自的边界。
