# V2 本地接入示例

按 [独立大厅 Quickstart](../../demo/standalone/README.md) 初始化本机 MySQL、启动平台和 Worker，并为测试应用登记三款游戏和 Web 资源。大厅提供访客身份、邀请链接、游戏 code 和房间关闭入口。用两个浏览器上下文进入同一房间，可验证应用、会话和游戏的完整链路。

将大厅替换为自己的应用时，按 [V2 应用接入](../../docs/integration/application-v2.md)实现业务登录和回调。宿主加载授权游戏，后台按 [签名规范](../../contracts/game-platform-v2/signing.md)签发平台请求。接口字段与固定样例见 [V2 契约](../../contracts/game-platform-v2/README.md)和[签名向量](../../contracts/game-platform-v2/signature-vectors.json)。

从源码根目录执行固定签名向量测试：

```sh
go -C server test ./internal/platform -run '^TestFixedSignatureVectors$' -count=1
```

服务端配置与就绪路径见 [V2 自部署](../../server/README.md#v2-自部署配置)。其余验证入口见 [V2 外部接口验证](../../docs/verification/game-platform-v2-external-tests.md)。
