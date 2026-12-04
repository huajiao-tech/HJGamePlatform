# 权威联网服务与计算 Worker

多应用、多游戏 V2 服务入口为 `cmd/game-platform-server`。接入应用、配置服务和部署 Worker 分别见[应用接入](../docs/integration/application-v2.md)、[V2 自部署配置](#v2-自部署配置)与[当前系统设计](../docs/architecture/system-design.md)。桌球实时消息以[WebSocket 协议](../docs/games/billiards/websocket-contract.md)为准。

当前已实现 C++17 gRPC Worker 和 Go 1.26 调用边界，复用 Android/H5 的共享物理和八球裁判。
Worker 从可信停稳快照计算一杆，返回碰撞事件帧、完整球位轨迹、新快照和规则结果。
还支持自由球放置、服务器超时和认输。它不接受客户端网络连接，也不负责用户认证或持久化。

[游戏目录](../docs/games/README.md)列出各模块的职责。桌球使用 C++ Worker，五子棋由 Go 处理规则，合成大西瓜由 Cocos 客户端计算棋盘并把状态提交给 Go。

## 服务端诊断日志

Go 与 C++ Worker 向容器 stdout 输出一行一个 JSON 事件，字段以 `schema=1`、UTC `ts`、`service`、`event` 为共同前缀。Go 通过 `BILLIARDS_BUILD_SHA` 或 Go 构建信息标识版本；Worker 使用 `BILLIARDS_BUILD_SHA`。两者从 `HOSTNAME` 获取 Pod 名称，若部署环境提供 `POD_UID` 则记录 Pod UID。`BILLIARDS_APP_ENV` 标识 test/prod；两组件由镜像烘定此环境变量，禁止 Helm 或部署命令覆盖。日志不包含令牌、密钥、SQL、轨迹或房间完整快照。

成功操作的详细链路按相同 `operationId` 确定性抽样：Go 的 `command_received` → `worker_rpc_result` → `operation_committed` → `command_result` → `ack_write_result` 与 Worker 的 `execute_result` 使用相同的 FNV-1a 判定。默认 test/本地记录 100%，prod 记录 1%；Go 和 Worker 可以用相同的 `BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT`（1–100）覆盖，实际比例见各自的 `service_start`/`worker_start.successSamplePercent`。未抽中的成功操作不会有完整日志链路，应以数据库操作账本查询；失败、拒绝、超时、写出失败及状态发布失败的结论全量记录，但早于失败发生的成功阶段可能已被抽样过滤。成功状态发布按房间 ID 与 revision 独立抽样。`operation_committed` 只在数据库 COMMIT 确认后产生；提交不确定时查 `operation_result` 的 `unknown` 或 `committed_recovered`。`ack_write_result=written` 表示服务端 WebSocket writer 完成写入，不保证客户端收到；队列失败、断连丢弃和写失败有各自结果。系统定时推进用 `stepId` 关联，不借用玩家命令的 `operationId`。

每个 Go Pod 每约 2 秒采样一次状态；WS/Worker 健康与队列状态变化时输出 `service_status`，正常的短时 Worker 繁忙或 RPC 完成不单独触发。Worker 排队、不健康、隔离或持续繁忙至少 2 秒时仍按采样频率输出；其他稳定状态约每 30 秒输出一次。日志包含真实已升级 WS 数、Worker 池健康/繁忙/隔离/排队状态、忙碌时长，以及自上次输出后完成的 RPC 数和最慢 10 次 `executeTop10RpcMs`；`windowMs` 为这段实际输出间隔，未输出的采样窗口不会丢失完成调用统计。空窗口输出空数组；`workerMode=local` 表示未启用 Kubernetes Worker 池。Go 的 `rpcMs` 是 gRPC 往返耗时；Worker 的 `computeMs` 是服务端执行耗时。排障时先按 Pod/版本确认日志，再按房间和操作 ID 串联，结合 `/poolz`、Pod 重启原因检查缺失的 Worker 崩溃日志。SIGKILL、OOMKilled 等情形不保证 Worker 能留下应用层事件。

V2 WS 的各游戏命令同样记录 `command_received`、`command_result`、`ack_write_result`，以 `operationId`、`requestId`、`connectionId`、应用和玩家关联。`command_received.gateWaitMs` 是从 socket 读到消息至完成鉴权、进入命令分派的等待；`command_result.durationMs` 是业务调用耗时；`ack_write_result.durationMs` 是 ACK 的 WebSocket 编码与写入调用耗时，`written` 仅证明该调用返回成功。`platform_websocket/closed` 保留读写失败和关闭原因，不把所有退出记为成功。上述事件不记录命令正文、票据或棋盘内容。

## macOS 开发运行

依赖版本见根目录 toolchain.lock.json：Linux Worker 镜像使用 CMake 3.31.1，本机 Cocos/Android 工具链使用 CMake 3.22.1；C++17、Go 1.26.2、
gRPC C++ 1.83.1、Protobuf 36.1.0；本机依赖前缀 /opt/homebrew。
不需要 Xcode，不能借本步骤触发 iOS 构建。

在仓库根目录执行：

```bash
scripts/build-worker.sh
build/worker/billiards_worker 127.0.0.1:50051
```

单 Worker 串行计算，并发请求立即返回 RESOURCE_EXHAUSTED。传端口 0 可由系统分配空闲端口，
启动输出会报告实际地址。默认无 TLS，仅用于私有开发连接；Go Client.New 要求显式传入 transport credentials。
启动平台服务及配置 Worker mTLS 见[V2 自部署配置](#v2-自部署配置)。

## 验证

```bash
scripts/test-worker.sh
scripts/test-worker.sh --sanitizers
```

每次启动独立 C++ 子进程并由 Go 经真实 gRPC 调用，使用系统分配端口，测试后关闭。
覆盖完整 19 杆八球回放、96 个不同版本/杆法样本、纯计算重复请求、身份回显/版本/非法参数、取消与 deadline、并发隔离、损坏轨迹拒绝。
Go 使用 race detector，C++ sanitizer 模式覆盖 Worker、生成代码和共享核心；Homebrew 第三方动态库未插桩。
Protobuf 36 在 ASan 下会改变内部 ClassData 布局，构建显式设置其 ABI opt-out 宏以匹配未插桩运行库；
没有关闭项目代码的 ASan/UBSan。不能用这些测试宣称第三方库全部无内存问题。

直接 `go test ./...` 未设置 BILLIARDS_WORKER_BINARY 时会明确跳过真实 Worker 集成测试；不能作为联调通过证据。
本机测试提供 Worker RPC、计算及 ABI 验证。Linux 构建、实际部署和客户端联调需要单独验收。

### 在独立 MySQL 上验证平台迁移

在本机启动专用 MySQL 8.0，为测试准备一个 `game_control_test_*` 初始数据库。账号需要在该库及测试创建的同前缀临时库执行 DDL、读写、管理过程和触发器。使用权限为 `0600` 的文件保存 DSN，连接地址必须是 `127.0.0.1`。从仓库根目录运行：

```sh
GAME_CONTROL_TEST_DSN_FILE=/absolute/path/to/test-dsn go -C server test ./internal/platform -count=1 -v \
  -run 'TestControlSQL(MigrationPreservesExistingGameAndExtensionObjects|RejectsOldTargetSchemaBeforeWrites)$'
```

测试创建临时库，验证从已审查的旧控制层结构迁移到当前结构时保留现有游戏数据、扩展表、存储过程和触发器。测试退出时删除临时库。没有配置专用 MySQL 时，这组用例会明确跳过。

扩展到整组平台集成测试时，先用锁定的 Node 20.20.2 在 `cocos-watermelon` 和 `watermelon-server` 运行 `npm ci`，再运行 `npm --prefix watermelon-server run build`。用 `cocos-watermelon/node_modules/.bin/tsc -p cocos-watermelon/tsconfig.platform-client.json --outDir "$PWD/work/test-watermelon-client"` 生成测试客户端，并将绝对输出路径设置为 `WATERMELON_TEST_CLIENT`。大西瓜容量子用例使用锁定的 WebSocket 测试传输。执行 `npm --prefix scripts/load/watermelon-client ci`，将该目录生成的 `node_modules` 复制到 `$WATERMELON_TEST_CLIENT/node_modules`。通过 `BILLIARDS_PLATFORM_BINARY` 和 `BILLIARDS_WORKER_BINARY` 分别提供当前源码构建的平台服务及 C++ Worker。

运行五子棋集成测试时，`GOMOKU_TEST_CONFIG` 指向包含 `database_dsn` 的本机 JSON 配置，DSN 连接 `gomoku_dev_*`。另建同名加 `_schema` 后缀的空库，使用 `utf8mb4_general_ci`，供建表、升级和回滚用例验证。

## 协议生成

生成的 RPC 源码固定在 server/gen，来源为 server/proto/worker.proto。修改协议后执行：

```bash
GOBIN="$PWD/work/tools/bin" go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.10
GOBIN="$PWD/work/tools/bin" go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.5.1
scripts/generate-worker-proto.sh
```

需要固定版本 protoc 和 grpc_cpp_plugin；不要混用新版生成器和旧运行库。
Go/C++ 契约见 docs/architecture/interface-contracts.md。响应通过 Go 校验后仍需房间服务先事务提交，再广播；
Worker 纯函数重试不等于已完成操作幂等和恢复。

## 持久化房间与定时推进

`internal/room` 现已实现 Go 房间领域服务：入座/准备/开始、轮次校验、击球/自由球、
认输/退出、服务端播放时间、超时、持久化操作小收据和唯一结果。`Service.Run` 从数据库
恢复到期房间并推进，提交后调用更新回调；没有客户端“播放完成”接口。

WebSocket 网关将已验签的 userId 传入领域服务，客户端不能在 command 中提交身份。
H5、Android/iOS SDK 源码均已接入。当前宿主包版本对齐与同版本跨端验收仍待完成。

房间集成测试使用独立的本机数据库、测试配置及 C++ Worker。测试从 `BILLIARDS_TEST_CONFIG_FILE` 和 `BILLIARDS_WORKER_BINARY` 读取这些输入，每个测试自行启动回环地址上的 Worker。测试配置和私钥保存在私有目录。

MySQL 连接池保持最大 8 个连接、空闲上限 8 个、连接最长 3 分钟；空闲上限与活动额度一致，避免调度和命令并发波峰后反复关连、重新认证和 prepare。没有提高数据库最大连接预算。大西瓜的三类固定读语句按 SQLStore/连接生命周期复用，写入事务与锁顺序保持原路径。

`room.Open` 仅建立连接；`room.Migrate` 是显式初始化步骤。测试会在专用测试库中创建表和临时
CHECK约束进行真实事务故障注入，因此严禁把 BILLIARDS_TEST_CONFIG_FILE 指向共享应用数据库。
`room.Migrate` 只初始化空库或校验最终结构，旧结构与部分建表一律失败，不执行 ALTER。共享 test/prod 都只做只读结构检查。


## V2 自部署配置

[Docker Compose 单机生产部署](deploy/compose/README.md) 提供公网 HTTPS/WSS 网关、V2 统一服务、桌球 Worker、可选的 MySQL 8.0，以及空库初始化、宿主登记、升级和恢复步骤。

[独立大厅 Compose](../demo/standalone/README.md#compose) 把一个 MySQL 8.0 实例、桌球 Worker、V2 统一服务和大厅部署在同一台机器。已有镜像归档时，启动会自动初始化空库并登记三个 Web Bundle。[源码 Quickstart](../demo/standalone/README.md#准备环境)提供逐步初始化和 [Web 配置示例](../demo/standalone/platform.example.yaml)。

[统一服务配置示例](config/config.example.yaml)用于 `cmd/game-platform-server` 的 `unified` 角色。把 YAML 复制到自己的私有目录，设置副本权限为 `0600`。替换 DSN、示例域名与每端版本，按实际交付的 SDK、Runtime 和资源填写版本元组。只登记使用的端和精确匹配的资源。应用回调地址、包名、通信密钥、会话加密密钥和逐端资源授权由应用登记维护。结构准备与登记见[数据库初始化](../docs/delivery/game-platform-database-initialization.md)和[应用接入](../docs/integration/application-v2.md)。

Worker DNS 解析到 Go 服务可达的地址。常规部署使用非回环地址，独立大厅通过 `-standalone` 支持本机 `localhost:50051`。使用自建 CA 签发 Worker 服务端证书和 Go 客户端证书，服务端证书的 DNS SAN 为 `billiards-worker`。Go 端引用相对于 YAML 的 CA、客户端证书和客户端私钥路径，客户端私钥为 `0600`。Worker 进程通过 `BILLIARDS_WORKER_TLS_CA`、`BILLIARDS_WORKER_TLS_CERT`、`BILLIARDS_WORKER_TLS_KEY` 读取自己的 CA、服务端证书和私钥。应用回调默认验证系统 CA，使用私有 CA 时配置 `platform.callback_ca_file`。

由网关提供客户端可访问的 HTTPS/WSS，并将 `/v2/*` 代理到 Go。采用示例配置时，将大西瓜公开地址 `/watermelon/v2/ws` 重写到统一进程的 `/v2/ws`，保留 WebSocket Upgrade。按网关外侧的实际地址填写 `platform.wss_endpoints`，用 `-origins` 传入浏览器和客户端使用的精确 HTTPS Origin。

在完成实际数据库初始化并启动匹配的 Worker 后，用同一份配置检查结构、启动服务并确认就绪。环境变量与 YAML 中的 `environment` 须一致，下面使用公开源码和一个 Worker 的测试环境示例。

```sh
mkdir -p work
go -C server build -o ../work/game-platform-server ./cmd/game-platform-server
export BILLIARDS_CONFIG_ENV=test BILLIARDS_APP_ENV=test
work/game-platform-server -config "$V2_CONFIG" -role unified -command verify-runtime-schema
work/game-platform-server -config "$V2_CONFIG" -role unified -listen 127.0.0.1:8788 \
  -origins "$V2_PUBLIC_ORIGIN" -worker-pool-size 1
# 另一个终端
curl --fail http://127.0.0.1:8788/v2/readyz
```

`V2_CONFIG` 指向私有配置副本，`V2_PUBLIC_ORIGIN` 为网关外侧的实际 HTTPS Origin。就绪检查覆盖数据库和 Worker 健康；首进游戏仍需登记应用及游戏授权，并验证会话、资源下载和 WSS。

## DNS 发现与首次切换

自部署使用默认的统一角色 `unified`。在 `game-platform-server -config` 读取的 YAML 中，`worker_discovery.dns_name` 填写桌球 Worker 池的 DNS 名称，支持单标签名称和完整域名。`BILLIARDS_WORKER_POOL_DNS` 可覆盖该名称。独立桌球角色 `billiards` 复用这份 YAML，须设置与 YAML 默认池不同的 `BILLIARDS_WORKER_POOL_DNS`，使两个角色使用各自的池。TEST 本地开发显式开启 `development.local_worker` 时，使用 loopback IP。

常规池使用 gRPC 端口 `50051`、5 秒查询间隔和 2 秒查询超时。`worker_tls.server_name` 是 Worker 证书身份 `billiards-worker`，CA、客户端证书和客户端私钥路径相对于 YAML。应用通过系统解析器查询 DNS，单标签名称可使用解析器的 search 配置。缓存会延迟实际地址变化。地址规范化和去重后最多保留 50 个，各地址用 `IP:port` 标识计算槽并维护独立 mTLS 长连接。日志使用 `workerEndpoint`，`/poolz` 使用 `endpoint_id`。Go 自身记录真实 `podUid`。

新地址 Initialize/版本校验成功后才可借。健康空闲槽每 5 秒验证，异常槽每秒重探测；探测与业务共用 busy 互斥，业务成功更新 verification。DNS 错误/空结果保留最近有效地址，实际 RPC 故障仍隔离；未发现或全部失效时不允许开局。有效新快照移除的忙槽退出派发并排空，释放即关闭，最长 3 秒强制关闭；同地址排空完成前不建第二个连接。不增加击球写入自动重试。

运行在 Kubernetes 时，可通过 Headless Service 提供 Worker 地址。统一服务重启会中断 WebSocket，客户端按当前会话契约重连同步。

`/v2/healthz` 报告期望和实际健康地址数、待验证与排空数及 DNS 最近成功年龄。部署时以该环境实际配置的 Worker 数量检查就绪，并验证反向代理、会话发现、资源下载和游戏收发链路。

## 客户端预测与计算身份

当前SDK协议强制 `simulationId`。共享物理、参数、碰撞或规则修改必须同步Android/iOS二进制与Cocos资源，运行 `python3 scripts/generate-simulation-id.py` 后成套构建，不能仅更新Worker。构建/CI检查生成身份漂移，Worker Initialize/快照与Go握手检查实际身份；旧SDK和未知历史身份不放行、不补齐，不重算已存轨迹与结果。

Worker 计算整杆，Go 在事务提交后发送 ACK。客户端按展示时间衔接预测与权威轨迹，服务端按自己的期限推进。详见[桌球架构](../docs/games/billiards/architecture.md#客户端预测与物理同步约束)。

## 桌球独立部署

默认统一角色负责会话及 `POST /v2/sdk/session/connection`，独立桌球角色处理 `/billiards/v2/ws`。使用独立角色时，为它配置单独的 Worker 池。在统一服务进程的 `GAME_PLATFORM_WSS_ENDPOINTS` 中配置桌球对应的客户端可达 WSS 地址，网关将该路径代理到独立服务。

切换前排空旧连接，避免新旧服务同时推进同一房间；重连后按当前连接重新登记房间。在仍有运行依赖时保留原 Worker 池。SDK、资源、计算身份和服务版本按同一候选验收。
