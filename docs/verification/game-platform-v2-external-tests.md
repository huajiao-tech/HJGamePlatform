# V2 外部接口验证

## 当前覆盖与契约

[V2 契约](../../contracts/game-platform-v2/README.md)定义 HTTP、WSS 和签名。由 [固定签名向量](../../contracts/game-platform-v2/signature-vectors.json)核对签名格式，从源码根目录执行：

```sh
go -C server test ./internal/platform -run '^TestFixedSignatureVectors$' -count=1
```

控制层和游戏模块的集成用例由源码目录里的 Go 测试维护。`TestControlSQL*` 需要隔离 MySQL、匹配的 Worker 和私有测试配置。实际测试输入和运行方法见[服务端说明](../../server/README.md)。

## 独立宿主和真实应用

[独立大厅](../../demo/standalone/README.md)从空库初始化当前模型，演示应用登记、资源授权、两个访客加入一局及房间关闭。平台 API 与应用后台的职责见 [V2 接入](../integration/application-v2.md)。设备验证单独覆盖原生构建与实物。各端支持与制品身份见[游戏目录](../games/README.md)。
