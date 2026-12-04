# GamePlatform V2 服务诊断事件

HTTP V2 使用已有 diaglog 输出 `platform_stage`。每次调用生成仅用于日志的 requestId，不加入公开请求或响应；阶段完成/进入与最终 HTTP 结果携带 appId、mgId、platform、sdkVersion、gameRoomId 和安全用户标识。最终 durationMs 为整次 HTTP 调用耗时，阶段 ok 的 durationMs 为该阶段耗时。

当前边界覆盖请求校验、应用/环境、精确 SDK 策略、应用包授权、目录、资源策略、房间生命周期、凭证交换、房间授权、模块 Ensure 和 session 持久化。错误仅记录固定 Fault 的码；任意底层错误统一为 upstream_unavailable，不输出其文本。

`platform_callback` 记录回调种类、单独 requestId、父调用的 stepId、attempt、HTTP/retCode 与安全错误分类。`platform_websocket` 记录 upgrade、认证、首次权威 state 的发送结果、认证超时和关闭；不记录 WS 帧或 ticket。WS 保持原始 ResponseWriter，不经过 HTTP 结果包装。

内容服务记录 `game_platform_content` 的 channel、revision、HTTP 状态、字节数与耗时，不记录 URL 查询或目录正文。Worker 已有发现/RPC/计算日志继续使用；桌球空房 Ensure 不要求执行物理计算，不能以缺少 Worker Execute 记录判断加载失败。

本补充只改服务诊断，不改 Native SDK、游戏资源、计算身份或公开协议。`go test -p 1 ./internal/platform ./internal/diaglog ./cmd/game-platform-server` 与内容服务 `go test ./internal/httpapi` 验证服务边界；诊断专项另覆盖原始凭证排除、错误投影和 WS/HTTP 结果保持。
