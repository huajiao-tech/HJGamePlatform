# 构建与资源交付

从 [独立大厅](../../demo/standalone/README.md) 开始，可用同一个 Web 宿主运行桌球、五子棋和合成大西瓜。原生 SDK 的编译、目标平台与工具版本见 [SDK 构建](sdk-build.md)和[开发环境](environment.md)。

## 新旧配置与导出链路

公开源码包中的桌球和五子棋均使用四字段 `game.config.json` 构建独立 Bundle，生成 schema 4 资源。配置包含 `gameId`、`version`、`entryScene` 和 `minSdkVersion`。两款游戏当前声明的最低 SDK 版本均为 `0.4.1`，接入时需用实际消费资源的 SDK 制品验证。

```sh
./hjgame init --directory games/example-game/frontend/creator --game-id example-game --min-sdk-version 0.4.1
./hjgame doctor --config games/example-game/frontend/creator/game.config.json --platform all-native --variant release
./hjgame build --config games/example-game/frontend/creator/game.config.json --platform all-native --variant release
```

资源 ZIP 和构建记录写入各游戏工程下的 `dist/hjgame/independent/<variant>/<资源版本>/`。维护者可用 `./hjgame kit --output <工具包.tar.gz>` 从干净提交生成工具包，游戏工程通过 `./hjgame setup --kit <工具包.tar.gz> --sha256 <实际摘要>` 安装。Android 导出需要本机 SDK/NDK，Harmony 导出可通过 `OHOS_SDK_ROOT` 指定工具链。

固定 Runtime 的工程可用 `hjgame init` 的 `--runtime` 选项初始化，工具包通过 `kit --profile legacy --runtime <Runtime SHA> --output <工具包.tar.gz>` 生成。目标 SDK 须声明支持 schema 4 并达到资源的最低 SDK 版本。已有旧资源需用 schema 4 重新构建并登记，再升级消费它们的宿主。

## 构建资源

桌球使用 [game/game.config.json](../../game/game.config.json)，五子棋使用 [games/gomoku/game.config.json](../../games/gomoku/game.config.json)。`hjgame doctor` 检查目标平台的工具链，`hjgame build` 构建独立 Bundle。合成大西瓜的开发入口见[工程说明](../../cocos-watermelon/README.md)。

从源码根目录运行。以下命令以桌球为例，构建五子棋时将 `GAME_CONFIG` 改为 `games/gomoku/game.config.json`。

```sh
GAME_CONFIG=game/game.config.json
./hjgame doctor --config "$GAME_CONFIG" --platform all --variant release
./hjgame build --config "$GAME_CONFIG" --platform all --variant release
```

`all` 选择 Android 和 iOS，`all-native` 也选择 Harmony。按目标平台核对 SDK、Runtime、Creator 版本、入口场景和资源清单。Web 大厅的三款游戏按[独立构建步骤](../../demo/standalone/README.md#初始化并启动)生成。

### 源码归档

公开源码归档绑定生成该归档的源提交。

从 ZIP 解包后，SDK 或资源构建需要本地 Git 来源记录。进入解包后的根目录，用自己的 Git 用户信息提交这份源码：

```sh
git init
git add .
git commit -m "Import game platform source archive"
```

保留原 ZIP、ZIP 的 SHA-256 和归档中记录的源提交。构建工具记录本地源码提交。游戏配置通过 minSdkVersion 声明资源所需的最低 SDK 版本。按实际交付的目标平台和 SDK 验证资源。

## 一份游戏配置与三端构建

原生资源 ZIP 包含 manifest.json 与 bundle/。公开游戏配置使用独立 Bundle，输出记录源提交、资源版本和 SHA-256。参见[新增游戏](new-game.md)。

自部署后，应用通过首次 V2 会话取得已授权资源。按 [V2 应用接入](../integration/application-v2.md)登记游戏与平台，资源 URL、大小和 SHA-256 来自实际构建输出。设备上的本地资源和切换验证见 [USB 调试](local-debug.md)。

## CI 验证与大西瓜资源

大西瓜的独立构建和核心测试见[工程说明](../../cocos-watermelon/README.md)。三款 Web 资源从[独立大厅的构建步骤](../../demo/standalone/README.md#构建并初始化)生成，联机开局、结算和关房按[验证三款游戏](../../demo/standalone/README.md#验证三款游戏)核对。
