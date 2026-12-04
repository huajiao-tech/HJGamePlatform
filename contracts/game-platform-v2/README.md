# V2契约入口

本目录承载当前游戏平台HTTP/WSS与签名契约；接入步骤见[应用后端](../../docs/integration/application-v2.md)和[Native](../../docs/integration/native-v2.md)。V2已实施并在TEST，生产按0.3.0发布安排核对，契约文件不证明某次候选已通过。

公共 `POST /v2/sdk/session/connection` 由原平台 Go 提供，按 `game` 键返回环境显式配置的完整 `wss_endpoint`，可供桌球、大西瓜等游戏的 Bundle 查询。现有桌球请求与响应保持兼容；未配置游戏返回 `unsupported`，发现不承担游戏授权或目标服务健康检测。普通断线重连复用已解析地址。接口定义见 [OpenAPI](openapi.json)，环境映射与路径归属见[V2 自部署配置](../../server/README.md#v2-自部署配置)。

| 文件 | 职责与适用范围 |
| --- | --- |
| [error-catalog.json](error-catalog.json) | 三端 Native 错误生成、查询与校验基准；运行时使用编译代码，操作见[SDK 构建](../../docs/development/sdk-build.md#原生错误目录与制品检查) |
| [openapi.json](openapi.json) | HTTP路径、DTO和错误形状；描述中的历史/未支持能力不作为本期可调用承诺 |
| [websocket.md](websocket.md) | V2通用鉴权、包络与模块路由；各游戏payload另有业务契约 |
| [signing.md](signing.md)、[固定向量](signature-vectors.json) | GP2共享单钥签名原文、nonce与幂等requestId；不复制到多个指南 |
| [android-environments.example.json](android-environments.example.json) | 历史配置型SDK的schema3环境表；0.4.1新ServiceConfig入口不再读取，保留作旧制品核验 |
| [dynamic-environments.example.json](dynamic-environments.example.json) | schema2旧动态模型示例；不能拿来代替当前schema3配置 |
| [Harmony 接入](../../docs/integration/harmony.md) | 宿主集成接口与资源约束 |

0.4.1端上改为宿主传ServiceConfig(baseUrl)，SDK派生同源WSS；SDK init/session省略environment，并读取init响应中的environment。此处描述端上消费已部署协议的要求，本批不修改server/或openapi.json；本分支OpenAPI仍对应原本地服务端基线，不能据此声称本地旧服务已适配新SDK。实际接口联调使用已部署支持该协议的服务；Native领码身份校验保持。共享开发测试向量见[service-config-vectors.json](service-config-vectors.json)，不随SDK作为运行时配置加载。

首次session返回game.resource，续票不重选资源；SDK自报M.F.B，Runtime/资源协议、源码SHA、游戏版本和ZIP摘要分别管理。授权来自gp_application_games，不能照旧document.games或本地样例名单开放游戏。

当前精简实现拒绝非空subscriptions，push_event不支持，不提供report/notify异步投递、全局maintenance、outbox或maintain/resume/replay/skip命令。OpenAPI和签名资料保留部分演进契约时，以此能力范围及当前服务实现核对，不据字段存在推导已实现。Harmony/Web的当前准入兼容另见[平台支持](../../docs/games/README.md)。
