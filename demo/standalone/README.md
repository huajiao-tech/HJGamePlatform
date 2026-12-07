# 三款游戏的独立大厅

在一台机器启动桌球、五子棋和合成大西瓜。大厅负责访客身份、成员和关房请求，V2 平台提供游戏会话和对局结果。浏览器访问 `https://127.0.0.1:8443/demo/`。已有对应版本的镜像归档时使用 Compose，开发或修改游戏时可按后文从源码启动。

<a id="compose"></a>

## Docker Compose 启动

安装 Docker Engine 或 Docker Desktop，并启用 Compose。准备架构匹配的镜像归档和本目录的 [Compose 文件](compose/compose.yaml)。默认归档为 Linux amd64，使用其他架构的归档时，将 `DEMO_IMAGE_PLATFORM` 设置为归档的目标架构。

从源码根目录执行。首次从与源码版本配套的归档导入镜像，后续启动只执行第二条命令。

```bash
docker image load -i dist/demo-images-linux-amd64.tar
docker compose -f demo/standalone/compose/compose.yaml up -d --wait
```

Compose 会自动生成本机凭据和证书，在一个 MySQL 8.0 库内初始化平台和大厅，然后登记三款游戏。桌球 Worker 通过容器内 DNS 发现并使用 mTLS，MySQL 和 Worker 仅在容器网络内可达。浏览器只使用主机上的 `127.0.0.1:8443`。

首次启动后导出本地 CA，将它导入用于试玩的浏览器信任库，再打开大厅。请只向浏览器导入这个 CA 证书。

```bash
docker compose -f demo/standalone/compose/compose.yaml cp lobby:/state/tls/ca.crt ./game-platform-demo-ca.crt
```

用下列命令查看服务和初始化结果，或停止体验环境。正常停止后会保留 MySQL 数据卷和凭据，再次启动可复用原有房间数据。

```bash
docker compose -f demo/standalone/compose/compose.yaml ps --all
docker compose -f demo/standalone/compose/compose.yaml logs prepare db init billiards-worker platform lobby
docker compose -f demo/standalone/compose/compose.yaml down
```

本配置使用独立大厅的 `test` 模式和本机 HTTPS。开局、结算和关房的操作见[验证三款游戏](#验证三款游戏)。

在鸿蒙真机验收时，按[鸿蒙原生 Demo](../harmony/README.md)叠加 Harmony 资源、宿主授权和设备可访问的 HTTPS 入口。

### 构建本地镜像归档

需要打包时，从同一份公开源码构建三个 Web Bundle 和两张应用镜像。公开源码 ZIP 本身只包含源码。按[工具链准备](#准备环境)建立 Git 来源记录并配置 Creator、Node 和 Go 的路径。使用干净的 `dist/demo-web/` 输出目录，再运行：

```bash
export DEMO_PUBLIC_ORIGIN=https://127.0.0.1:8443
export WASI_SDK_PATH=/absolute/path/to/wasi-sdk-27.0
export GAME_PLATFORM_PUBLIC_DISTRIBUTION=1
export GAME_PLATFORM_PUBLIC_SOURCE_COMMIT="$(unzip -z /absolute/path/to/public-source.zip | tail -n 1)"
npm --prefix cocos-watermelon ci
bash demo/scripts/build-web.sh --standalone
bash demo/standalone/compose/build-images.sh
```

[构建脚本](compose/build-images.sh)读取 `GO_BUILD_IMAGE`（Go 1.26.2）、`WORKER_BASE_IMAGE`（Alpine 3.21）和 `MYSQL_SOURCE_IMAGE`（支持 `docker-entrypoint-initdb.d` 和 `MYSQL_ROOT_PASSWORD_FILE` 的 MySQL 8.0）。镜像使用完整的 `registry/name@sha256:…` 引用，并支持 `DEMO_IMAGE_PLATFORM` 指定的架构。Worker 从[锁文件](../../toolchain.lock.json)和[包内构建脚本](../../scripts/build-worker-dependencies.sh)编译 Abseil、Protobuf 及 gRPC，首次构建需访问 Alpine 软件仓库和 GitHub。可用 `WORKER_BUILD_JOBS` 调整依赖编译并行数，默认 2。已有同架构、同锁版本的 Worker 构建镜像（含依赖源码和 NOTICE）与运行镜像时，也可同时指定 `WORKER_BUILD_IMAGE` 和 `WORKER_RUNTIME_IMAGE`。

在仓库根目录设置上述镜像变量后，执行 `bash demo/standalone/compose/build-images.sh`。输出为 `dist/demo-images-linux-amd64.tar` 或按目标架构命名的归档。Web Bundle 必须含同一次构建的三个 ZIP、清单及展开文件。

保留每个 Web ZIP 内的 `licenses/` 以及归档镜像中 `/usr/share/licenses/game-platform/` 的项目声明。桌球 Web ZIP、携带该 ZIP 的大厅镜像和桌球 Worker 镜像均附 GPLv3 声明。随这些制品提供同一候选的完整对应源码和构建脚本。随镜像归档交付时，同时核对 MySQL 和基础镜像自身的许可及对应源码。[桌球制品分发范围](../../LICENSE-SCOPE.md#桌球制品分发)

<a id="准备环境"></a>

## 从源码启动

以下命令在同一台机器的 Bash 中从源码根目录执行。

### 准备工具

需要 MySQL 8.0、Go 1.26.2、WASI SDK 27.0、Node 20 及 npm、Cocos Creator 3.8.8、Python 3.9 或更新版本、Git、OpenSSL 3、curl 和 ripgrep。桌球 Worker 需要 C++17 编译器、CMake 3.22 或更新版本、Ninja、gRPC C++ 1.83.1 与 Protobuf 36.1.0。将 CMake 和 Ninja 加入 `PATH`，并准备可供 CMake 查找的 gRPC、Protobuf 及其依赖。工具链版本见[锁定清单](../../toolchain.lock.json)。

解压源码 ZIP 后创建[本地 Git 来源记录](../../docs/development/build-and-resources.md#源码归档)。已从 Git 检出的源码可直接从下一步开始。

```bash
git init
git add --all
git -c user.name='Local developer' -c user.email='local@example.test' commit -m 'Import public source'
```

将 Creator 路径和 C++ 依赖安装前缀换成自己的路径。多个依赖前缀用分号分隔。

```bash
export HJGAME_CREATOR=/Applications/CocosCreator.app/Contents/MacOS/CocosCreator
export WASI_SDK_PATH=/absolute/path/to/wasi-sdk-27.0
export WORKER_DEPENDENCY_PREFIX=/absolute/path/to/worker-dependencies
export HJGAME_NODE="$(command -v node)" HJGAME_GO="$(command -v go)" GOTOOLCHAIN=local
export PRIVATE_DIR="$PWD/work/local-demo"
export DEMO_PUBLIC_ORIGIN=https://127.0.0.1:8443
umask 077
mkdir -p "$PRIVATE_DIR/tls"
```

## 准备空库和配置

用 MySQL 管理账号执行以下 SQL。先把两个密码占位符分别替换为自己的密码。下面两个账号用于本机 TCP 连接，DSN 应包含 `charset=utf8mb4&parseTime=true`。

```sql
CREATE DATABASE game_platform_demo CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER 'demo_init'@'127.0.0.1' IDENTIFIED BY 'REPLACE_INIT_PASSWORD';
CREATE USER 'demo_run'@'127.0.0.1' IDENTIFIED BY 'REPLACE_RUNTIME_PASSWORD';
GRANT ALL PRIVILEGES ON game_platform_demo.* TO 'demo_init'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE ON game_platform_demo.* TO 'demo_run'@'127.0.0.1';
```

从 [Web 配置示例](platform.example.yaml)生成私有副本。下列命令会提示输入两个 DSN，形如 `demo_init:密码@tcp(127.0.0.1:3306)/game_platform_demo?charset=utf8mb4&parseTime=true`。自动化也可从自己的私有环境提供 `INIT_DSN` 和 `RUNTIME_DSN`。

```bash
python3 - <<'PY'
from getpass import getpass
import json
import os
from pathlib import Path

directory = Path(os.environ["PRIVATE_DIR"])
template = Path("demo/standalone/platform.example.yaml").read_text()
for purpose, config, dsn_file in (
    ("INIT", "platform-init.yaml", "lobby-init.dsn"),
    ("RUNTIME", "platform.yaml", "lobby.dsn"),
):
    dsn = os.environ.get(purpose + "_DSN") or getpass(f"{purpose} MySQL DSN: ")
    if not dsn.strip() or "\n" in dsn or "\r" in dsn:
        raise SystemExit("Each MySQL DSN must occupy exactly one line")
    for filename, content in (
        (config, template.replace('"REPLACE_DB_DSN"', json.dumps(dsn, ensure_ascii=False))),
        (dsn_file, dsn + "\n"),
    ):
        path = directory / filename
        path.write_text(content)
        path.chmod(0o600)
PY
```

配置已给出两个 WSS 地址和 Web 版本组合。初始化和登记使用 `platform-init.yaml`，服务日常运行使用 `platform.yaml`。两份 YAML 和大厅 DSN 均放在 `work/local-demo/`。

## 签发本机证书

用本地 CA 分别签发大厅 HTTPS、Worker 服务端和 Go 客户端证书。大厅证书的 IP SAN 与浏览器地址一致，Worker 服务端证书的 DNS SAN 与 YAML 中的 `worker_tls.server_name` 一致。

```bash
(
  umask 077
  cd "$PRIVATE_DIR/tls"
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 7 \
    -subj '/CN=Local Demo CA' -addext 'basicConstraints=critical,CA:TRUE' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout ca.key -out ca.crt

  sign_leaf() {
    local name="$1" common_name="$2" usage="$3" san="${4:-}"
    {
      printf 'basicConstraints=critical,CA:FALSE\nextendedKeyUsage=%s\n' "$usage"
      if [ -n "$san" ]; then printf 'subjectAltName=%s\n' "$san"; fi
    } > "$name.ext"
    openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$common_name" \
      -keyout "$name.key" -out "$name.csr"
    openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
      -sha256 -days 7 -extfile "$name.ext" -out "$name.crt"
  }

  sign_leaf lobby 127.0.0.1 serverAuth IP:127.0.0.1
  sign_leaf worker billiards-worker serverAuth DNS:billiards-worker
  sign_leaf client standalone-platform clientAuth
)
```

将 `work/local-demo/tls/ca.crt` 导入测试浏览器的信任库。平台回调和大厅通过各自配置读取同一份 CA。留在私有目录中的 `ca.key` 只用于签发证书。

<a id="初始化并启动"></a>

## 构建并初始化

```bash
bash scripts/build-worker.sh
go -C server build -o "$PWD/work/game-platform-server" ./cmd/game-platform-server
go -C demo/standalone build -o "$PWD/work/standalone-lobby" .
work/game-platform-server -standalone -config "$PRIVATE_DIR/platform-init.yaml" \
  -command init-standalone-schema -actor local-admin
work/game-platform-server -standalone -config "$PRIVATE_DIR/platform.yaml" \
  -command verify-runtime-schema

npm --prefix cocos-watermelon ci
bash demo/scripts/build-web.sh --standalone
```

`init-standalone-schema` 负责初始化空库。完整的既有结构只做校验，已有表但结构不完整或不兼容时命令停止。正常服务启动只校验结构。Web 构建把三款游戏的 ZIP 和授权映射写入 `dist/demo-web/`，其中桌球包含 Bundle 自带的 C++ WebAssembly 核心。独立大厅的大西瓜使用 Web Bundle 和统一 Go 服务。

## 登记三款游戏和应用

下面的命令从应用示例生成两份独立的 32 字节密钥，并按实际构建的三个资源 ZIP 生成应用授权。私有输入和登记输出保存到 `work/local-demo/`。

```bash
python3 - <<'PY'
import base64
import json
import os
from pathlib import Path
import secrets

directory = Path(os.environ["PRIVATE_DIR"])
app = json.loads(Path("demo/standalone/application.example.json").read_text())
app["communication_key"]["secret_base64"] = base64.b64encode(secrets.token_bytes(32)).decode()
app["token_encryption_key_base64"] = base64.b64encode(secrets.token_bytes(32)).decode()

def write(name, value):
    path = directory / name
    path.write_text(json.dumps(value, ensure_ascii=False) + "\n")
    path.chmod(0o600)

write("application.json", app)
releases = json.loads(Path("dist/demo-web/web-releases.json").read_text())
resources = {release.get("mg_id", "20000001"): release["resource"] for release in releases}
games = {
    "20000001": ("billiards", "桌球", ["game.billiards.core"]),
    "20000002": ("gomoku", "五子棋", []),
    "20000003": ("watermelon", "合成大西瓜", ["game_stream"]),
}
if len(releases) != 3 or resources.keys() != games.keys():
    raise SystemExit("Expected one Web release for each game; build into a clean dist/demo-web")
for game_id, (module, name, capabilities) in games.items():
    write(f"game-{game_id}.json", dict(mg_id=game_id, name=name, game_key=module,
        module=module, content_game_id=module, platforms=["web"], capabilities=capabilities, enabled=True))
    write(f"grant-{game_id}.json", dict(app_id=app["app_id"], mg_id=game_id, platform="web",
        enabled=True, min_sdk_version="0.1.0", revision=0, resource=resources[game_id]))
PY

for game_id in 20000001 20000002 20000003; do
  work/game-platform-server -standalone -config "$PRIVATE_DIR/platform-init.yaml" \
    -command register-game -input "$PRIVATE_DIR/game-$game_id.json" -actor local-admin
done
work/game-platform-server -standalone -config "$PRIVATE_DIR/platform-init.yaml" \
  -command register -input "$PRIVATE_DIR/application.json" -actor local-admin > "$PRIVATE_DIR/registration.json"
for game_id in 20000001 20000002 20000003; do
  work/game-platform-server -standalone -config "$PRIVATE_DIR/platform-init.yaml" \
    -command put-application-game -input "$PRIVATE_DIR/grant-$game_id.json" -actor local-admin
done
```

## 启动 Worker、平台和大厅

在三个终端分别执行，每个终端从源码根目录开始。

终端一启动桌球 Worker。三个 TLS 环境变量分别指向私有 CA、Worker 服务端证书和对应私钥。

```bash
PRIVATE_DIR="$PWD/work/local-demo"
BILLIARDS_WORKER_TLS_CA="$PRIVATE_DIR/tls/ca.crt" \
BILLIARDS_WORKER_TLS_CERT="$PRIVATE_DIR/tls/worker.crt" \
BILLIARDS_WORKER_TLS_KEY="$PRIVATE_DIR/tls/worker.key" \
build/worker/billiards_worker 127.0.0.1:50051
```

终端二启动统一 V2 平台。Worker 正常启动后，`/v2/readyz` 返回 HTTP 200。

```bash
PRIVATE_DIR="$PWD/work/local-demo"
work/game-platform-server -standalone -config "$PRIVATE_DIR/platform.yaml" \
  -listen 127.0.0.1:8788 -origins https://127.0.0.1:8443 -worker-pool-size 1
```

终端三初始化大厅表，再用日常运行账号启动大厅。

```bash
export PRIVATE_DIR="$PWD/work/local-demo"
export DEMO_ENV=test DEMO_LISTEN=127.0.0.1:8443
export DEMO_PUBLIC_ORIGIN=https://127.0.0.1:8443 DEMO_PLATFORM_ORIGIN=https://127.0.0.1:8443
export DEMO_WEB_ROOT="$PWD/dist/demo-web" DEMO_BUILD_SHA="$(git rev-parse HEAD)"
export DEMO_APP_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["app_id"])' "$PRIVATE_DIR/application.json")"
export DEMO_APP_KEY="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["app_key"])' "$PRIVATE_DIR/registration.json")"
export DEMO_COMMUNICATION_KEY_BASE64="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["communication_key"]["secret_base64"])' "$PRIVATE_DIR/application.json")"
work/standalone-lobby -dsn-file "$PRIVATE_DIR/lobby-init.dsn" -init-lobby
work/standalone-lobby -dsn-file "$PRIVATE_DIR/lobby.dsn" -platform-upstream http://127.0.0.1:8788 \
  -tls-cert "$PRIVATE_DIR/tls/lobby.crt" -tls-key "$PRIVATE_DIR/tls/lobby.key" \
  -ca-file "$PRIVATE_DIR/tls/ca.crt"
```

从另一个终端检查服务：

```bash
curl --fail http://127.0.0.1:8788/v2/readyz
curl --fail --cacert work/local-demo/tls/ca.crt https://127.0.0.1:8443/demo/readyz
```

## 验证三款游戏

打开 `https://127.0.0.1:8443/demo/`。第一位访客选游戏并开房，第二位访客在独立浏览器配置或无痕窗口中打开房主复制的邀请链接。检查双方能入座和准备，由房主开局。大西瓜先将房间切换为多人。

- 桌球完成一杆后，用认输验证双方结算。
- 五子棋交替落子，直到任一方连成五子并结算。
- 大西瓜双方各自放果，等两位玩家都结束后核对共同排名。

每局结算后由房主关闭整间房。两边返回大厅，房间从列表移除。个人离开只撤销该成员的加入资格。完成后在三个终端分别按 Ctrl-C 停止进程。

大厅在 MySQL 中保存房间、成员和原始关房请求。重启时会恢复待确认的关房；已经发出的请求最多等待 12 秒释放重试占用。访客凭据保存在同源 HTTPS Cookie 中，有效期为两小时。

应用登记使用浏览器包标识 `dev.gameplatform.demo.web`。如果在既有独立库中登记过旧标识，可用 `update-app` 按对应应用的当前 revision 更新。大西瓜初始房主来自大厅持久化的建房人，由授权回调传给平台。
