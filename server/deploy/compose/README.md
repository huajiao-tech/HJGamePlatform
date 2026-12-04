# V2 单机生产部署

这套配置在一台 Linux 主机运行 V2 Go 统一服务、桌球 C++ Worker 和 Caddy。三款游戏共用一个 MySQL 8.0 数据库。宿主应用负责用户登录、发放游戏 code、业务房间和签名回调。应用可继续使用自己的数据库，平台库只保存平台及游戏数据。[V2 应用接入](../../../docs/integration/application-v2.md)

公网只进入 Caddy 的 80 和 443。网关提供 HTTPS/WSS，并将 `/watermelon/v2/ws` 转到统一服务的 `/v2/ws`。平台通过内网 DNS 和 mTLS 连接 Worker。MySQL、Worker 和平台就绪接口由容器网络访问。默认部署一个桌球 Worker，五子棋和大西瓜由 Go 统一服务运行。

## 1. 准备镜像和域名

安装 Docker Engine 和 Compose，从本目录操作。导入与目标 Linux 架构匹配的一对平台和 Worker 镜像。由源码构建时见[镜像构建](#build-images)。

```sh
docker image load -i /path/to/game-platform-production-linux-amd64.tar
umask 077
mkdir -p private/platform/tls private/worker private/ops/tls
cp .env.example .env
install -m 600 platform.example.yaml private/platform/platform.yaml
install -m 600 platform.example.yaml private/ops/operator.yaml
```

填写 [`.env`](.env.example) 的 `GAME_DOMAIN`、`BILLIARDS_BUILD_SHA` 和 `CADDY_IMAGE`。将域名解析到主机并允许入站 TCP 80 和 443，使 Caddy 取得并续期公信证书。平台从同一个域名生成 WSS 地址，按 `GAME_ORIGINS` 校验请求来源。浏览器宿主可通过自己的网关使用同源 HTTP API，跨域 HTTP 接入需由网关处理 CORS。镜像标签和架构需与归档匹配。 [Caddy 自动 HTTPS 条件](https://caddyserver.com/docs/automatic-https)

```sh
docker compose config --quiet
docker compose pull gateway
```

## 2. 准备数据库和 Worker mTLS

生产部署使用专用 `game_platform` 库，默认字符集为 `utf8mb4`、排序规则为 `utf8mb4_general_ci`。使用自己的 MySQL 时，将两份配置的 DSN 指向平台和运维容器可访问的地址。

使用随 Compose 管理的 MySQL 时，在 `.env` 填写 `MYSQL_IMAGE` 并设置 `COMPOSE_PROFILES=local-mysql`。提前拉取与 `IMAGE_PLATFORM` 一致的 MySQL 8.0 镜像。下面使用默认的 Linux amd64。在全新安装中生成根账号密码文件，然后只启动数据库。已有实例继续使用原来的密码文件和数据卷。

```sh
docker pull --platform linux/amd64 'REPLACE_WITH_MYSQL_IMAGE_FROM_ENV'
(umask 077; set -C; openssl rand -hex 24 > private/mysql-root-password)
docker compose up -d --wait mysql
docker compose exec -e MYSQL_HISTFILE=/dev/null mysql mysql --protocol=socket -uroot -p
```

在 MySQL 管理连接中执行以下 SQL，使用各自的真实密码。用户主机部分按实际来源网段配置。Compose 自带数据库只在其容器网络提供服务。

```sql
CREATE DATABASE game_platform CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER 'game_init'@'%' IDENTIFIED BY 'REPLACE_INIT_PASSWORD';
CREATE USER 'game_run'@'%' IDENTIFIED BY 'REPLACE_RUNTIME_PASSWORD';
GRANT ALL PRIVILEGES ON game_platform.* TO 'game_init'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON game_platform.* TO 'game_run'@'%';
```

在 `private/ops/operator.yaml` 填入初始化账号 DSN，在 `private/platform/platform.yaml` 填入运行账号 DSN。填写实际使用端的 SDK、Runtime 和资源版本。若宿主回调使用受控私有 CA，将该 CA 放入配置目录的 `tls/` 并填写 `platform.callback_ca_file`。

使用自管 CA 签发两张叶证书。

| 用途 | 证书及密钥位置 | 证书用途 |
| --- | --- | --- |
| 桌球 Worker | `private/worker/{ca.crt,server.crt,server.key}` | 服务端证书，DNS SAN 为 `billiards-worker` |
| Go 平台 | `private/platform/tls/{ca.crt,client.crt,client.key}` | 客户端证书，信任同一个 CA |

将叶证书私钥设为 `0600`。CA 签发私钥由部署者独立保管。运维容器以只读方式复用平台 TLS 目录。

## 3. 初始化空库并登记宿主

首次安装时显式运行全量空库初始化。已有兼容的表结构可重复校验，部分初始化或结构不兼容的库需要按实际差异迁移。

```sh
docker compose run --rm ops -config /ops/operator.yaml -standalone \
  -command init-standalone-schema -actor self-host-admin

docker compose run --rm --no-deps platform -config /config/platform.yaml \
  -command verify-runtime-schema
```

仓库提供 [三款游戏登记文件](games/)、[应用登记样例](application.example.json)和[资源授权样例](grant.example.json)。下面以 Android 宿主为例。将 JSON 复制到私有目录，填入真实包名、HTTPS 回调和两份独立的 32 字节 Base64 密钥，可分别用 `openssl rand -base64 32` 生成。每个游戏的资源授权包含对应 ZIP 的 HTTPS 地址、实际字节数和 SHA-256。同一业务玩法中的玩家使用宿主分配的同一个房间 ID。大西瓜的授权回调需返回宿主确认的初始房主。 [登录、回调与房间上下文](../../../docs/integration/application-v2.md#登录态领-code-与四个同步回调)

```sh
for game in billiards gomoku watermelon; do
  install -m 600 "games/$game.json" "private/ops/game-$game.json"
done
install -m 600 application.example.json private/ops/application.json
for game in billiards gomoku watermelon; do
  install -m 600 grant.example.json "private/ops/grant-$game.json"
done
```

填好应用和三个授权文件后运行以下命令。首次授权使用 `revision: 0`，后续更新按实库的当前 revision 提交。

```sh
for game in billiards gomoku watermelon; do
  docker compose run --rm ops -config /ops/operator.yaml -command register-game \
    -input "/ops/game-$game.json" -actor self-host-admin
done
docker compose run --rm ops -config /ops/operator.yaml -command register \
  -input /ops/application.json -actor self-host-admin
for game in billiards gomoku watermelon; do
  docker compose run --rm ops -config /ops/operator.yaml -command put-application-game \
    -input "/ops/grant-$game.json" -actor self-host-admin
done
```

## 4. 启动和检查

```sh
docker compose up -d --wait
docker compose exec -T platform wget -q -O /dev/null http://127.0.0.1:8788/v2/readyz
docker compose ps
```

部署端核对域名证书和 HTTPS 响应。通过真实宿主确认三款游戏均能领码、获取游戏资源、建立 WSS 会话并完成一局和关房。一般排查可用 `docker compose logs gateway platform billiards-worker`。公网入口有意隐藏就绪路径。

## 更新与恢复

升级前停止接受新对局并完成活动房间，备份数据库和配套私有配置。按版本说明执行适用的迁移并校验结构。将 `.env` 更新到同一源码版本的平台和 Worker 镜像及 `BILLIARDS_BUILD_SHA`，停掉旧的网关、平台和 Worker，再运行 `docker compose up -d --wait`。同一 Compose 项目名会复用数据卷。升级验收检查既有授权、房间结果、Worker 健康和真实客户端会话。回退时使用与旧版本兼容的结构，必要时从配套备份恢复。

<a id="build-images"></a>

## 从公开源码构建镜像

在装有 Docker Buildx 的机器上，从公开源码树运行 [构建脚本](build-images.sh)。解压源码 ZIP 后先建立[本地 Git 来源记录](../../../docs/development/build-and-resources.md#源码归档)。脚本读取 `GO_BUILD_IMAGE`（Go 1.26.2 Alpine）、`GO_RUNTIME_IMAGE`（可安装 CA 证书的 Alpine）和 `WORKER_BASE_IMAGE`（Alpine 3.21，完整镜像地址及 `sha256` 摘要）。Worker 与[独立 Demo](../../../demo/standalone/README.md)共用包内 Dockerfile，从锁定的上游源码构建依赖。已有符合锁文件的 Worker 工具链时，可同时设置 `WORKER_BUILD_IMAGE` 和 `WORKER_RUNTIME_IMAGE`。

```sh
bash server/deploy/compose/build-images.sh
```

默认生成 `dist/game-platform-production-linux-amd64.tar`，并打印需要填入部署配置的 `BILLIARDS_BUILD_SHA`。可用 `IMAGE_PLATFORM` 指定其他受支持的 Linux 架构。镜像归档包含平台和 Worker。部署主机另按 `.env` 获取网关和可选数据库镜像。宿主使用的游戏资源在应用授权中登记。
