# 合成大西瓜开发服务

Go 服务管理房间、动作收据、已接受快照和结算，使用 MySQL 持久化。物理在 Cocos 客户端执行。正式接入使用[统一平台模块](../docs/games/watermelon/platform-adapter.md)；以下入口提供仅回环可用的本地开发身份。

## 启动本地服务

需要 Go 1.26.2 和 MySQL 8.0。在仓库根目录执行：

```sh
python3 watermelon-server/scripts/local-mysql-test.py --mysql-bin /path/to/mysql/bin --serve
```

该命令启动独占的临时 MySQL 和 `127.0.0.1:8130` 的开发服务，结束后清理该次数据。它也可用于[游戏 Web 客户端](../cocos-watermelon/README.md)和 Android USB 本地联调。

如需保留本地测试数据，创建独占数据库，将 DSN 保存到权限为 0600 的本地文件，再生成私有配置：

```sh
python3 watermelon-server/scripts/dev-config.py --dsn-file /private/path/dsn --output watermelon-server/config.local.json
go -C server run ./cmd/watermelon-dev-server -config ../watermelon-server/config.local.json -bootstrap
```

`-bootstrap` 用于首次建库，只接受回环 MySQL 及 `watermelon_local` 或 `watermelon_test` 系列空库。后续启动去掉该参数，服务只校验现有结构。Android 本地设备通过 `adb -s SERIAL reverse tcp:8130 tcp:8130` 转发到开发服务；Origin 使用配置中的精确白名单。

## 验证和接口

```sh
go -C server test ./internal/watermelon/... ./cmd/watermelon-dev-server
npm --prefix cocos-watermelon ci
npm --prefix cocos-watermelon test
```

客户端测试所需的 Node 和 TypeScript 版本见[游戏工程](../cocos-watermelon/README.md)及其锁文件。带外部依赖的测试以实际执行结果为准。开发身份、连接及快照消息见[本地协议](PROTOCOL.md)。
