# 合成大西瓜本地接口

本接口由 `watermelon-dev-server` 提供，仅监听回环地址。正式平台应用使用[应用 V2 契约](../contracts/game-platform-v2/README.md)与[大西瓜接入](../docs/games/watermelon/platform-adapter.md)。

- `GET /healthz` 返回服务与核心身份，`GET /readyz` 检查依赖。
- `POST /watermelon/v1/dev/token` 接收 `{userId,nickname}` 并返回短期开发凭证。
- `GET /watermelon/v1/ws` 建立开发 WebSocket。响应包络使用 `protocol=1`；认证要求匹配的 `coreId` 和整数 `presentationVersion=4`。Origin 白名单、凭证与连接限制由服务配置和认证检查处理。

连接由 `auth` 认证，客户端使用 `command` 提交玩法动作。操作需关联当前房间和比赛；结果不明时保留原操作 ID 及内容。服务端发送 `room_state` 和仅本人的 `self_board`。

客户端以 `game_message` 提交本人快照，`payload` 结构为：

```text
{ kind: "checkpoint", matchId, checkpoint: { stateSeq, includedActionSeq, tick, state } }
```

服务端返回 `checkpoint_ack`，携带 `matchId` 和已确认的 `stateSeq`。允许的字段和拒绝条件见 [Go 开发接口](../server/internal/watermelon/httpapi/server.go)及[客户端网络层](../cocos-watermelon/assets/scripts/network/NetworkSession.ts)。授权观战由正式平台 V2 游戏流提供。
