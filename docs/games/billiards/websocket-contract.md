# 桌球业务WebSocket契约

平台鉴权、票据、消息格式和连接限制见 [V2 WebSocket](../../../contracts/game-platform-v2/websocket.md)。本页定义桌球的动作和状态。

## 模块入口与身份

控制层授权后调用模块建立或复用房间；加载不入座。模块将内部房间和参与者映射为外部 `roomId` 和应用 UID。 `Hint` 提供 `matchId/revision/mode`，桌球 mode 为计算 `protocol=2/physics=5/rules=1/table=4` 及对应的 `simulationId`。

`command`中的业务对象包含 `roomId/matchId/operationId/expectedRevision/turnId/kind` 及动作专属参数。模块严格解码，外部roomId须匹配授权scope，再由模块替换内部房间和席位会话，玩家不能自行指定actor或赢家。

- `join/ready/start/shot/place/resign/leave/rematch/end_match`由room业务处理；join需要额外资格和当前revision。ready带布尔值，shot带方向/力度/杆法，place带合法坐标。
- `place` 校验坐标、当前局、回合及 revision。开球前白球中心须满足 `y ≤ -0.5509 m`；`placement` 允许按当前几何在全台摆自由球。确认后保留回合和原期限。
- `operationId` 绑定操作前局，格式为 `matchId.UUID`。重试保留同一 ID 和参数，`expectedRevision` 使用已观察到的版本。
- 加载取得state后，入座、准备、开局都是独立动作；离座与session销毁分开。比赛局、玩法实例和SDK会话不得混用。

## ACK、状态与重试

成功 command 返回小收据 `ack:{operationId,acceptedRevision}`；只有跨局动作可能另带 `previousMatchId` 或 `nextMatchId`。ACK **不带 state**，仅结束对应 pending。服务端独立发送当前 `state`，Cocos 即时接收与校验它，普通未来阶段延后到当前动画结束再展示。同杆权威轨迹立即用于切换，明确拒绝及关闭/退出立即处理。迟到的旧 ACK 不会回退画面；客户端按最大 revision 归并 state，相同 revision 不重复播放。

命中同 ID、同用户和同参数的记录时返回已提交的收据，并提供当前状态。异参或异用户返回 `conflict`。无法从热表恢复的旧局操作返回 `operation_expired`，当前局版本不匹配返回 `stale_state`。两个错误都应先取得最新状态，再决定是否发送新动作。

连接中断后保留原命令和 ID，恢复 V2 会话、认证并同步，再重试同一命令。`compute_busy` 可以使用原 ID 退避重试，`temporarily_unavailable` 或 `sync_unavailable` 应先重新同步。`needs_auth` 通过 SDK 会话恢复。普通断线期间服务端租约继续计时。

Android/iOS 击球请求成功交给本地Socket后即启动隔离预测，不等待ACK；权威到达按相同本地展示秒数接管。观众取得新杆轨迹后从0秒播放，即使它随已经进入aim/finished的state到达。小幅展示延迟可消耗一部分30秒瞄准时间，服务端期限保持。普通重连保留尚在展示的杆与原operationId；后台恢复/队列异常才走显式恢复，不补历史音效。最新state与权限即时维护，迟到ACK和重复state均不启动第二次预测。

## 球杆姿态与展示

在原有已入房连接上发送 `cue_pose {requestId,roomId,cue}`，外层仍为 protocol=2，不增加能力协商或独立订阅。`cue` 必须包含 `matchId/revision/turnId/seq/dx/dy/pullback/visible`；方向为单位向量，pullback 是台面宽度的比例（0～2），序号为正安全整数。出杆者拖动时最多 15Hz，静止约 2Hz，隐藏及时发送。此消息无 ACK，不进入 command 的 pending、operationId、重试或数据库账本，不推进房间版本或席位租约。

Go 依据已提交状态维护小型内存校验信息，包含实例、局、回合、阶段、席位会话、租约及期限。只有已认证且拥有当前瞄准回合的有效席位连接可以发布；新连接通过既有入房/同步认领席位后撤销旧连接的发布权，旧连接后续同步不得夺回。席位续期更新校验信息，球杆消息不读取大快照、不调用 Worker。

服务端向同房间已订阅的对手及观众发送 `cue_pose {roomId,cue,protocol,serverTimeMs}`，补充可信 `userId/clientId/streamId` 并将 seq 改为房间内递增的转发序号。出杆连接不接收自己的消息。每个接收连接只有一个可替换姿态槽，可靠 ACK/state 优先；积压姿态可丢弃，绝不堵塞或挤占可靠消息队列。发送前再次检查局、版本、回合及 1.5s 有效期。新观众取得相应 state 后可收到未过期的最新姿态。实例、局、回合或版本改变清空缓存；最后一个房间连接离开后释放缓存；进程重启不恢复姿态。

SDK 根据权威母球坐标显示球杆，约 100ms 插值方向和后拉距离，角度走最短方向，不替换自己的瞄准输入。球杆包不作为主机业务回调。过期、断线、隐藏、摆球、进入 playing、离座或关闭玩法时清除球杆；收到后续同回合姿态才恢复。观众/对手不显示本地瞄准辅助线。真正击球仍按原 shot→ACK→state/trajectory 处理，母球和目标球运动以服务端轨迹为准。

会话、资源和服务端须使用匹配的桌球计算身份。

当前V2将姿态转发交给桌球Realtime扩展，控制层只校验访问与包络。权威快照、轨迹、去重与持久化见[房间契约](room-contract.md)，预测切换见[架构](architecture.md#客户端预测与物理同步约束)。容量和服务端限制以实际V2配置及候选压测为准，旧桌球网关结果不能直接外推。
