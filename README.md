# HJGamePlatform

HJGamePlatform 是一套面向Android、iOS 和鸿蒙三端应用、可自部署、可通过源码扩展的联机游戏平台。开发者可以构建自己的 Cocos 游戏 Bundle，实现并注册对应的服务端游戏模块，再通过统一的接口接入宿主应用。仓库提供桌球、五子棋和合成大西瓜三款示例游戏。

- [运行鸿蒙原生 Demo](demo/harmony/README.md)
- [接入鸿蒙应用](#接入鸿蒙应用)
- [新增自己的游戏](#新增自己的游戏)
- [自部署平台服务](#自部署流程)

## 主要能力

| 能力 | 说明 |
| --- | --- |
| 扩展游戏 | 使用 `hjgame` 创建游戏工程和构建独立 Bundle，通过服务端模块实现该游戏的规则、状态和结算。 |
| 应用接入 | 应用以自己的登录身份和房间接入，平台按应用、游戏及目标平台管理授权。 |
| 会话与资源 | 平台隔离会话和房间实例，按授权选择配套的游戏资源。 |
| 宿主集成 | 提供鸿蒙 SDK 源码、ArkUI 容器和原生 Demo，另附用于本机试玩的 Web 大厅。 |

## 快速开始

### 新增自己的游戏

按[开发环境](docs/development/environment.md)准备 Cocos Creator、Node.js 和鸿蒙 SDK，在仓库根目录构建用于鸿蒙宿主的 schema 4 独立 Bundle。

```sh
./hjgame init --directory games/my-game/frontend/creator \
  --game-id my-game --min-sdk-version 0.4.1
npm --prefix games/my-game/frontend/creator ci
./hjgame build --config games/my-game/frontend/creator/game.config.json \
  --platform harmony --variant release
```

联机玩法在 Go 服务端实现 [gamecontract.Module](server/internal/gamecontract/module.go)。下面展示新模块的身份和目标平台声明，完整模块还需实现状态查询、动作处理和关房等接口。

```go
var _ gamecontract.Module = (*Module)(nil)

func (*Module) Name() string { return "my-game" }

func (m *Module) Descriptor() gamecontract.Descriptor {
    return gamecontract.Descriptor{
        Name:      m.Name(),
        Version:   "1",
        Platforms: []string{"harmony"},
    }
}
```

将模块工厂加入[统一服务的模块注册表](server/cmd/game-platform-server/modules.go)，重新构建并部署 Go 服务，再登记游戏编号 `mgId`、目标平台资源和应用授权。游戏声明的能力需与目标 SDK 和 Runtime 匹配。完成登记后，在目标宿主验证会话、资源加载、联机对局和结算。[新增游戏完整流程](docs/development/new-game.md) · [游戏和资源登记](docs/delivery/game-platform-database-initialization.md)

### 应用服务端接入

应用后台从自己的登录态获取用户身份，核对目标游戏和房间资格后，向宿主签发短期 `code`。在平台登记四个 HTTPS 回调：`get_sstoken`、`update_sstoken`、`get_user_info` 和 `authorize_room`。

以下是 Go Demo 的 `get_sstoken` 业务分支。统一回调入口先用原始请求体执行 `h.Signer.Verify(r, raw)`，验证签名、时效和 nonce，再进入此分支。应用可将示例的凭证存储接到自己的账号系统。

```go
case "get_sstoken":
    var input struct {
        Code string `json:"code"`
    }
    if err := decode(raw, &input); err != nil {
        return err
    }
    token, err := store.Exchange(input.Code)
    if err != nil {
        return err
    }
    data = map[string]any{
        "ss_token":    token.Value,
        "expire_date": token.Expires, // Unix 毫秒
        "user_info":   userInfo(token.UID),
    }
```

统一入口将结果包装为 `ret_code`、`ret_msg` 和 `data`。鸿蒙宿主从应用后台取得短期 `code`，通信密钥和 `ss_token` 保留在服务端。Demo 使用 `test` 环境，接入时以应用实际登记的环境和密钥验签。[完整回调代码](demo/internal/demo/api.go) · [验签代码](demo/internal/demo/signing.go) · [签名规范](contracts/game-platform-v2/signing.md) · [回调契约](docs/integration/application-v2.md#登录态领-code-与四个同步回调)

### 接入鸿蒙应用

先在自部署服务登记应用的鸿蒙包名、签名回调和游戏资源授权。将本地构建的 `game-platform-v2.har` 放到 DevEco 工程的 `entry/libs/`，在 `oh-package.json5` 声明依赖，并在 `module.json5` 声明 `ohos.permission.INTERNET`。宿主在 UI 线程传入 `UIAbilityContext` 和已受真机信任的 HTTPS 服务地址初始化 SDK。[SDK 源码构建](docs/development/sdk-build.md#本地公开候选) · [Demo 依赖配置](demo/harmony/entry/oh-package.json5)

```ts
import { GamePlatformV2, GPInitParams, GPServiceConfig } from 'game-platform-v2'

const sdk = new GamePlatformV2(abilityContext)
sdk.initSDK(
  GPInitParams.forApplication(appId, appKey, new GPServiceConfig(baseUrl)),
  (code: number, message: string): void => {
    if (code === 0) {
      // 读取 sdk.getMGList()，选定游戏和房间后向应用后台领 code。
    } else {
      // 展示初始化失败信息 message。
    }
  }
)
```

领码成功后，在 ArkUI 组件中执行下方片段。用同一应用、用户、游戏和房间的 code 调用 `loadMG`，并将 controller 返回的 model 挂载到 `GamePlatformView`。组件持有已初始化的 `sdk`、会话信息和实现 `GPGameListener` 的 `listener`。平台游戏编号 `mgId` 使用十进制字符串。

```ts
// 从 game-platform-v2 导入 GamePlatformView、GPGameController、
// GPGameViewModel 和 GPLoadParams，并在 @Component 中添加以下成员。
@State private model: GPGameViewModel = new GPGameViewModel()
private controller?: GPGameController

private loadGame(appCode: string): void {
  const controller = this.sdk.loadMG(
    new GPLoadParams(this.userId, this.roomId, appCode, this.mgId),
    this.listener
  )
  this.controller = controller
  this.model = controller.getGameView()
}

build() {
  Column() {
    GamePlatformView({ model: this.model }).layoutWeight(1).width('100%')
  }.width('100%').height('100%')
}
```

收到 `onGameStarted` 后，宿主可确认场景、连接和首份权威状态已就绪；失败由 `onError` 回调报告。收到 `onExpireCode` 后，为同一用户、游戏和房间重新领码，再调用 `updateCode()`。切换游戏时，先调用 `destroyMG()`，等 `onGameDestroyed` 再加载下一款。[鸿蒙接入](docs/integration/harmony.md) · [鸿蒙宿主示例](demo/harmony/entry/src/main/ets/LobbyHost.ets) · [V2 应用接入](docs/integration/application-v2.md)

## 自部署流程

以下流程使用 Linux、Docker Compose、MySQL 8.0 和 Caddy。[完整单机部署指南](server/deploy/compose/README.md)

1. **准备镜像和域名。** 使用[同一份源码构建平台与 Worker 镜像](server/deploy/compose/README.md#build-images)，导入部署主机，在 `.env` 填写镜像、构建提交和公网域名。通过 Caddy 提供真机信任的 HTTPS/WSS。
2. **准备数据库和 Worker 证书。** 创建 MySQL 库及初始化、运行账号，填写 `private/ops/operator.yaml` 和 `private/platform/platform.yaml`，配置 Go 服务和 Worker 间的 mTLS。新库用下面的命令显式初始化。
3. **登记应用、游戏和资源。** 依次执行 `register-game`、`register`、`put-application-game`。鸿蒙接入在应用登记文件填写 `packages.harmony`，在平台配置填写实际的 `platform.release.combinations.harmony`。授权的 `platform` 与 `resource.platform` 均为 `harmony`。资源登记使用对应鸿蒙 ZIP 的 HTTPS 地址、字节数和 SHA-256。[登记参数与命令](docs/delivery/game-platform-database-initialization.md#登记顺序与授权资源)
4. **启动并验证。** 确认平台就绪后，在鸿蒙宿主用已登记的包名访问部署域名，验证领码、资源加载、WSS 连接和退出。

准备好配置、数据库和证书后，从仓库根目录进入 Compose 目录执行。初始化完成后先按第 3 步登记，再启动服务。

```sh
cd server/deploy/compose
docker compose config --quiet
docker compose run --rm ops -config /ops/operator.yaml -standalone \
  -command init-standalone-schema -actor self-host-admin
```

应用、游戏和资源登记完成后，启动并检查服务。

```sh
docker compose up -d --wait
docker compose exec -T platform wget -q -O /dev/null http://127.0.0.1:8788/v2/readyz
```

## 示例游戏

[桌球](game/README.md)、[五子棋](games/gomoku/README.md)和[合成大西瓜](cocos-watermelon/README.md)展示了平台的游戏接入方式。在 DevEco Studio 中集成本地构建的鸿蒙 SDK 与配套资源，即可按指南运行原生 Demo。也可先在浏览器的 Web 大厅体验选游戏、建房和加入房间。[鸿蒙原生 Demo](demo/harmony/README.md) · [Web 大厅](demo/standalone/README.md)

独立大厅的默认配置和启动校验针对这三款示例。要在该大厅中加载自定义游戏，需同步扩展大厅的游戏配置和代码。[大厅初始化代码](demo/standalone/cmd/compose-demo/bootstrap.go)

## 工程结构

| 路径 | 用途 |
| --- | --- |
| `server/` | Go 平台服务、游戏模块接口和示例模块。 |
| `harmony/` | 鸿蒙 SDK 源码、ArkUI 容器和宿主构建入口。 |
| `hjgame`、`templates/game-v1/` | 游戏工程创建、资源构建工具和模板。 |
| `demo/harmony/`、`demo/standalone/` | 鸿蒙原生 Demo 和独立 Web 大厅。 |
| `contracts/game-platform-v2/`、`docs/` | 接口契约和开发、部署、验证文档。 |

首发范围为源码。[平台规格](SPEC.md) · [文档地图](docs/README.md) · [SDK 构建](docs/development/sdk-build.md) · [资源构建](docs/development/build-and-resources.md) · [版本](VERSION)

## 许可证

[REUSE.toml](REUSE.toml) 标记各文件的许可。桌球 C++ 物理内核及其受覆盖的组合按 GPLv3 分发，其余文件适用各自的标注与声明。Cocos Creator 专用片段的公开再分发授权待确认。[LGPL 正文](LICENSE) · [GPLv3 正文](LICENSES/GPL-3.0-only.txt) · [授权范围](LICENSE-SCOPE.md) · [署名与来源](NOTICE)
