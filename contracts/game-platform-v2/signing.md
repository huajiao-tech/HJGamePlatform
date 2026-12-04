# GP2-HMAC-SHA256-SHARED-V1 冻结签名

应用按环境配置通信密钥，回调和请求按本页规则签名与验签。

请求使用 POST、HTTPS、UTF-8 JSON；验签直接使用原始 body 字节。路径不包含 query、fragment、编码别名、点段或重复斜线。请求头各只能出现一次：

```text
Authorization: Game-Auth app_id="app_fixture",timestamp="1792051200123",nonce="AAECAwQFBgcICQoLDA0ODw",signature="Base64 HMAC"
X-Game-Request-Id: logical-request-id
```

timestamp 为规范十进制 Unix 毫秒，窗口为 ±300000 毫秒（含边界）。nonce 至少 128 位随机数，使用无填充 Base64URL；验证签名成功后才原子占用 nonce，保存十分钟。重试保持 requestId 和原始 body，重新生成 nonce、timestamp 和签名。requestId 限 1–128 个 `[A-Za-z0-9_.-]` 字符。

应用关房使用 `POST /v2/server/room_close`。作用域由验签应用、服务环境及正文mg_id/room_id共同决定。关闭与requestId/原始正文摘要及结果在同一数据库事务提交；同ID异文返回409/2007，同ID同文回放原操作。不同ID重复关同一已关闭生命周期返回同一关闭事实。原requestId在新生命周期建立后仍回放旧操作，不再次关闭新生命周期。收据与nonce分开保存，不能用nonce TTL清理业务收据。

`POST /v2/server/room_info` 使用同样签名，查询当前状态而不缓存旧查询结果；requestId用于签名和请求追踪，不替代查询时的数据库事实。应用停用、游戏从新开目录移除、维护状态不阻止有效登记密钥的关闭/查询；未知应用、失效密钥、过期签名和nonce重放仍拒绝。签名校验不依赖SDK公开appKey。

待签名内容按如下顺序用一个 LF 连接，没有末尾 LF：

```text
GP2-HMAC-SHA256-SHARED-V1
appId
environment
timestamp
nonce
POST
path
requestId
lowercase_hex_sha256(raw_body)
```

`environment` 为 test/prod。每个应用/环境的两个通信端共用一把恰好 32 字节的 HMAC 密钥。应用配置严格使用 `"communication_key":{"secret_base64":"..."}`，只允许 secret_base64；拒绝旧 keys 数组及 key_id、direction、secret_ref、not_before/not_after 和其他未知字段，不提供旧格式回退。密钥值为严格标准带填充 Base64，不接受空白、缺填充、URL-safe 或非规范编码，先解码再 HMAC，不能把 Base64 文本当原值。Go 从 gp_applications.document 读取；应用后台从自己的私密配置读取相同原值。appId 限 1–128 个 `[A-Za-z0-9_-]`；公开 appKey 不能代替签名密钥。

签名算法和 profile 是协议常量，不从应用配置或 HTTP 头协商。Authorization 严格只接受上述四个字段，旧 key_id 头或旧 11 行签名均拒绝。方法、实际路径、环境、应用、requestId 和原始正文继续绑定；Go 只在已挂载的 `/v2/server/*` 业务路由验签，应用后台只在已登记的回调路由接收。

通信密钥没有生效/失效时间或版本选择，人工换钥须协调全部服务副本并安排维护窗口；请求时间窗和 nonce 防重放仍生效。Go 沿用 gp_nonces 的 direction 列和唯一索引，内部统一存 server_auth，既不进入配置也不进入签名文本。独立的 token_encryption_key_id/base64 用于 Go 会话 AES-GCM，原始字节必须与通信密钥不同；应用 JWT 的 kid、密钥及 iat/exp 语义独立，Go 将 code/SS token 作为不透明凭证。JWT iat/exp 为秒，业务 expire_date 为毫秒。依赖不可用为2016，房间拒绝为2011；HMAC-SHA256 输出为标准带填充 Base64。

当前精简实现只支持同步身份/资格回调、subscriptions=[]。以下异步字段保留为历史合同，尚不支持投递：异步回调还要求 `X-Game-Event-Id = X-Game-Request-Id`。report 的自有 `event_id` 或 notify 的 `notify_id` 必须与这两个头一致；接收方持久化事件 ID、原始 body 摘要和业务效果，重复原文返回原结果，不同原文返回冲突。

[固定向量](signature-vectors.json)使用公开测试密钥，包含 Unicode、空白、空字节正文和最大 int64 游戏 ID。空正文向量仅验证签名算法，并不表示任何业务接口接受空正文。Go、独立 Mock 和 `python3 scripts/verify-platform-signatures.py` 分别验证，测试不导入同一份生产签名实现。
