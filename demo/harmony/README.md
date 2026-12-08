# 鸿蒙原生 Demo

用 DevEco Studio 将候选 Harmony HAR 集成到独立宿主，体验桌球、五子棋和合成大西瓜。鸿蒙原生宿主与 Android WebView Demo 可以访问同一个大厅。大厅管理访客、房间和关房，原生 SDK 通过 V2 校验宿主、建立会话并下载会话授权的游戏资源。

## 准备同一候选的文件

- 一份 Harmony Release HAR 和它的制品清单。当前构建工具使用 DevEco SDK 26 和 `arm64-v8a`。
- 三款与该 HAR 的 Runtime 匹配的 Harmony ZIP，分别命名为 `billiards.zip`、`gomoku.zip`、`watermelon.zip`。在同一目录将候选 HAR 的外部制品清单另存为 `sdk-manifest.json`。启动时校验 Runtime 身份、资源库存与摘要，再登记每个资源包的大小和 SHA-256。
- 一份和公开源码配套的 Linux 试玩镜像归档。按镜像构建说明执行时，把 `DEMO_PUBLIC_ORIGIN` 设置为本次手机使用的 HTTPS 地址，再构建 Web Bundle 和镜像。 [镜像构建说明](../standalone/README.md#构建本地镜像归档)
- 一台支持 USB 调试的鸿蒙手机和另一台测试手机。第二台可以使用鸿蒙原生宿主或 Android 上能访问该地址的大厅。两台手机都需要能解析并访问测试域名。HTTPS 证书链须受手机系统信任，证书名称须与域名相符。

使用配套资源 ZIP 可直接进入下一步。从源码复建资源时，提供 HEAD 与 Harmony Release 制品清单 `sourceCommit` 一致的干净公开源码 Git 目录及可用的 Creator。脚本构建独立 Bundle，校验游戏和构建工具的源码提交、资源最低 SDK 版本和库存摘要。 [公开 SDK 构建](../../docs/development/sdk-build.md#本地公开候选)

```bash
export HJGAME_NODE=/absolute/path/to/node20
export HJGAME_CREATOR=/absolute/path/to/CocosCreator.app/Contents/MacOS/CocosCreator
export OHOS_SDK_ROOT=/absolute/path/to/openharmony/sdk

mkdir -p work/harmony-review
./demo/harmony/build-resources.sh \
  /absolute/path/to/clean-public-source-git \
  /absolute/path/to/harmony-release-artifacts \
  "$PWD/work/harmony-review/resources"
```

输出包含三份 ZIP、`sdk-manifest.json`、来源记录和 `SHA256SUMS`。将输出目录用作下文的 `DEMO_HARMONY_RESOURCES`。

## 启动独立服务

以下命令从公开源码根目录执行。用新的 Compose 项目名获得独立的 MySQL 数据卷和大厅状态。

```bash
export COMPOSE_PROJECT_NAME=game-platform-harmony-review
export DEMO_PUBLIC_ORIGIN=https://game-demo.example.com
export DEMO_HARMONY_RESOURCES=/absolute/path/to/harmony-game-zips

docker image load -i /absolute/path/to/demo-images-linux-amd64.tar
docker compose -f demo/standalone/compose/compose.yaml \
  -f demo/standalone/compose/compose.harmony.yaml up -d --wait

mkdir -p work/harmony-review
docker compose -f demo/standalone/compose/compose.yaml \
  -f demo/standalone/compose/compose.harmony.yaml \
  cp lobby:/state/tls/ca.crt work/harmony-review/upstream-ca.crt
```

Compose 在一套 MySQL 中初始化平台和大厅，并登记 Web 及 Harmony 游戏资源。桌球 Worker 通过容器网络发现并使用 mTLS。Compose 的 HTTPS 上游绑定在本机 `127.0.0.1:8443`。

在同一台 Linux 主机启动 HTTPS 入口，将手机可达的域名转发到 Compose。以下示例使用宿主机的 Caddy。使用自己的域名和证书，示例中的路径均为私有本地路径。

```bash
export DEMO_HARMONY_HOST=game-demo.example.com
export DEMO_HARMONY_TLS_CERT=/absolute/path/to/https/fullchain.pem
export DEMO_HARMONY_TLS_KEY=/absolute/path/to/https/privkey.pem
export DEMO_HARMONY_UPSTREAM_CA="$PWD/work/harmony-review/upstream-ca.crt"

caddy validate --config demo/harmony/Caddyfile.example --adapter caddyfile
caddy run --config demo/harmony/Caddyfile.example --adapter caddyfile
```

入口转发大厅、资源下载、V2 SDK 和 WebSocket 请求。平台到大厅的签名回调走本机连接。Caddy 使用导出的本地 CA 验证 Compose 上游。两台手机信任公开入口的证书链。

用下面的命令检查三款游戏是否列在 Harmony 授权目录。首次启动异常时检查 Compose 的 `prepare`、`init`、`platform` 和 `lobby` 日志。

```bash
curl --fail --silent --show-error \
  "$DEMO_PUBLIC_ORIGIN/demo/api/games?platform=harmony"
```

## 构建并安装原生宿主

在安装了对应 API 26 工具链的开发机运行。脚本将输入 HAR 导入新的 DevEco 项目并构建 HAP。

```bash
export DEMO_PUBLIC_ORIGIN=https://game-demo.example.com
./demo/harmony/build.sh \
  --har /absolute/path/to/game-platform-v2.har \
  --origin "$DEMO_PUBLIC_ORIGIN" \
  --out "$PWD/work/harmony-review/host"
```

在 DevEco Studio 打开输出工程。用你自己的调试签名配置给宿主 `dev.gameplatform.demo.harmony` 签名，将要安装 HAP 的鸿蒙设备纳入调试签名，再通过 USB 安装。保存实际安装的 HAP 摘要、对应 HAR 摘要和设备系统版本。应用启动后先展示隐私说明，点「同意并继续」后连接构建时配置的 HTTPS 大厅。可在大厅或对局页点「撤回同意」关闭当前联机；再次同意后才会重新连接。连接失败时，可在大厅内检查地址并重试。 [SDK 隐私说明](../../docs/integration/harmony-sdk-privacy.md)

三游戏验收使用前述受设备系统信任的 HTTPS 入口。`--demo-ca` 只给生成的 ArkUI 宿主配置指定主机的额外 CA。Harmony SDK 的 Remote Communication Kit 和游戏内 Cocos HTTPS 地址发现也需要认可证书链，直接将 Compose 的回环端口通过 USB 转发不足以完成三游戏验收。

## 双机验收

1. 两台手机都进入大厅。A 选择桌球并创建房间，B 从自动刷新的房间列表加入，也可点「刷新列表」或粘贴房号、邀请链接。在两端完成入座、准备和开局。实际出杆并结算后，B 退出房间，A 在对局页关房并确认。
2. 用同样方式分别跑完五子棋和合成大西瓜。两端都看到服务端结算，关房后房间从两端列表消失。
3. 在同一进程连续打开不同游戏，核对上一局退出后，画面、输入和音频随新游戏正常工作。关闭一个已结算房间时确认服务端回执。

复测时保留同一组镜像、HAR、资源 ZIP 与 HAP 的摘要。更换 HAR 后重建配套资源和宿主。仅有 HAP 编译结果时，实际设备、联机和支持范围待验收。
