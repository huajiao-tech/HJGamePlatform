import type { Checkpoint, ClientAction, ClientBoardUpdate } from "./ClientBoard";
import { platformRequest, platformScope, verifyPlatformIdentity, publicRoom, WatchBoard } from "./PlatformWire";
import { getFrameProfile } from "../diagnostics/FrameProfile";
import { CORE_ID } from "./CoreIdentity";
import { ClientConfig, discoverWatermelonConnection, jsonRequest, serverOrigin } from "./ClientConfig";
import { SimulationState } from "../core/WatermelonSimulation";
import { PresentationFrame } from "./Presentation";
export const PRESENTATION_VERSION = 4;
export interface Entry {
  id: string;
  name: string;
  avatarUrl?: string;
  score: number;
  status: string;
  ready: boolean;
  rank: number;
  reason?: string;
  left: boolean;
}
export interface RoomState {
  id: string;
  code: string;
  mode: string;
  matchId: string;
  revision: number;
  phase: string;
  host: string;
  players: Entry[];
}
export interface FruitState {
  id: number;
  level: number;
  x: number;
  y: number;
  angle: number;
}
export interface SelfState {
  matchId: string;
  revision: number;
  status: string;
  reason: string;
  ticks: number;
  stateAgeMs: number;
  score: number;
  currentLevel: number;
  nextLevel: number;
  canDrop: boolean;
  shakeRemaining: number;
  removeRemaining: number;
  shakeUntilTick: number;
  shakeProtected: SimulationState["shakeProtected"];
  pendingRemoval: SimulationState["pendingRemoval"];
  endReason: SimulationState["endReason"];
  comboCount: number;
  lastMergeTick: number;
  fruits: FruitState[];
  events: any[];
  eventRevision: number;
  checkpoint: SimulationState;
  frameSequence: number;
  frames: PresentationFrame[];
  presentationReset: boolean;
  lastDropOperationId: string;
  lastDropTick: number;
}
export interface Command {
  kind: string;
  operationId: string;
  roomId?: string;
  matchId?: string;
  mode?: string;
  code?: string;
  ready?: boolean;
  x?: number;
  fruitId?: number;
  actionSeq?: number;
  tick?: number;
}
interface Storage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}
interface RequestScope {
  roomId: string;
  matchId: string;
}
export type SyncReason = "initial" | "reconnect" | "ticket_renewal" | "foreground" | "host_request" |
  "player_replay_gap" | "watch_replay_gap" | "checkpoint_rejected" | "command_rejected" | "leave" | "user_retry";
export interface SyncDiagnostic {
  event: "sync_request" | "sync_confirmed" | "renewal_retained";
  reason: SyncReason;
  generation: number;
  syncOrdinal: number;
}

export class NetworkSession {
  room: RoomState | null = null;
  self: SelfState | null = null;
  clientSelf: ClientBoardUpdate | null = null;
  watch: { clientBoard?: ClientBoardUpdate; targetUserId: string; subscriptionId: string; board: WatchBoard | null; aimX: number } | null = null;
  private aimScope = "";
  private lastAimX = NaN;
  private lastAimAt = -Infinity;
  onPublicEvent = (_event: Record<string, unknown>) => {};
  ready = false;
  status = "连接中";
  error = "";
  onChange = () => {};
  onDropSubmitted = (_command: Command) => {};
  onDropResolved = (_command: Command, _outcome: "accepted" | "rejected", _code?: string, _acceptedRevision?: number) => {};
  prepareAction = (_kind: string, _args: Partial<Command>): Pick<ClientAction, "actionSeq" | "tick"> | null => null;
  onActionSubmitted = (_command: Command): void => {};
  onCheckpointAck = (_stateSeq: number): void => {};
  onCheckpointRejected = (_code: string): void => {};
  onSyncDiagnostic?: (diagnostic: SyncDiagnostic) => void;
  private lastCheckpointRequest?: string;
  private submittedAction = "";
  private storageFailed = false;
  private socket: WebSocket | null = null;
  private discoveredEndpoint?: string;
  private discovery?: ReturnType<typeof discoverWatermelonConnection>;
  private disposed = false;
  private generation = 0;
  private synced = false;
  private pending: Command | null = null;
  private freshDropOperation = "";
  private presentedDropOperation = "";
  private ackRevision = 0;
  private departing = false;
  private departure?: Promise<'left' | 'already_out'>;
  private departureWaiters = new Set<() => void>();
  private syncSequence = 0;
  private syncCount = 0;
  private syncReason: SyncReason = "initial";
  private departureAck?: { operationId: string; revision: number };
  private eventRevision = 0;
  private eventMatch = "";
  private retryAt = 0;
  private reconnectAt = 0;
  private lastSend = 0;
  private lastHeartbeat = 0;
  private authenticatedAt = 0;
  private authRequestId = "";
  private syncRequestId = "";
  private refreshing = false;
  private timer: ReturnType<typeof setInterval>;
  private origin: string;
  private roomID = "";
  private key: string;
  private membershipLostAt = "";
  private requests = new Map<string, RequestScope>();
  private restoreWatch: { targetUserId: string; matchId: string } | null = null;
  private renewingWatch = false;
  private ownBoardSelectedAt = "";
  constructor(
    readonly config: ClientConfig,
    private storage: Storage,
  ) {
    this.origin = serverOrigin(config);
    this.key = config.platform ? `watermelon.platform.${JSON.stringify([config.platform.environment, config.platform.appId, config.platform.mgId, config.platform.roomId, config.userId])}` : `watermelon.network.${config.userId}`;
    if (config.platform) this.roomID = config.platform.roomId;
    try {
      const saved = JSON.parse(storage.getItem(this.key) || "null");
      if (saved) {
        if (!config.platform) this.roomID = saved.roomID || "";
        this.pending = saved.pending || null;
      }
    } catch {
      this.storageFailed = true;
      this.error = "本机存储不可用，无法安全恢复未知操作";
    }
    this.timer = setInterval(() => this.tick(), 250);
    void this.connect();
  }
  get selfStatus(): string | undefined { return this.clientSelf?.board.status ?? this.self?.status; }
  reportCheckpoint(matchId: string, checkpoint: Checkpoint): boolean {
    return !this.busy && this.room?.matchId === matchId &&
      this.send("game_message", { payload: { kind: "checkpoint", matchId, checkpoint } });
  }
  get connectionGeneration(): number { return this.generation; }
  get retainingWatch(): boolean { return this.renewingWatch && !!this.watch; }
  get syncOrdinal(): number { return this.syncCount; }
  get busy(): boolean {
    return !!this.pending || !this.ready;
  }
  get pendingClientAction(): Command | undefined {
    return this.pending?.actionSeq === undefined ? undefined : this.pending;
  }
  get pendingDrop(): Command | null {
    return this.pending?.kind === "drop" ? this.pending : null;
  }
  /** Passive diagnostics only; never changes the command's receipt/state fences. */
  get pendingDropStage(): string {
    if (!this.pending) return this.ready ? "none" : "connection";
    if (this.pending.kind !== "drop") return "other_command";
    if (!this.ackRevision) return "receipt";
    if (!this.self || this.self.matchId !== this.pending.matchId || this.self.revision < this.ackRevision) return "private_state";
    return "public_state";
  }
  get membershipLost(): boolean {
    if (!this.room) return false;
    const me = this.room.players?.find((p) => p.id === this.config.userId);
    return !me || me.left || this.membershipLostAt === this.roomScope();
  }
  get canNextRound(): boolean {
    return !!this.room && this.room.phase === "finished" &&
      !this.membershipLost && this.room.host === this.config.userId;
  }
  get canLeaveLocally(): boolean {
    return !!this.room && (this.membershipLost ||
      (this.room.phase === "finished" && !this.room.host));
  }
  private roomScope(): string {
    return this.room ? `${this.room.id}:${this.room.matchId}` : "";
  }
  private terminateStream(message: string): void {
    const socket = this.socket;
    this.socket = null;
    ++this.generation;
    this.clearDiscovery();
    this.ready = false;
    this.synced = false;
    this.disposed = true;
    for (const check of Array.from(this.departureWaiters ?? [])) check();
    this.watch = null;
    this.restoreWatch = null;
    this.authRequestId = "";
    this.syncRequestId = "";
    this.requests?.clear();
    this.status = this.error = message;
    // Keep the durable pending command for a matching client/server restart.
    try { socket?.close(); } catch { /* The stream is already fenced. */ }
  }
  private save() {
    const profile = getFrameProfile(), started = profile?.now();
    try {
      this.storage.setItem(
        this.key,
        JSON.stringify({ roomID: this.roomID, pending: this.pending }),
      );
      return true;
    } catch {
      this.storageFailed = true;
      this.ready = false;
      this.error = "本机存储不可用，已禁止新投放";
      this.onChange();
      return false;
    } finally { if (profile) profile.record("persist", started!); }
  }
  private send(type: string, data: Record<string, unknown> = {}): boolean {
    if (this.socket?.readyState === WebSocket.OPEN) {
      const requestId = (data.command as Command | undefined)?.operationId || this.id();
      if (type === "auth") { this.authRequestId = requestId; this.syncRequestId = ""; }
      else if (type === "sync") this.syncRequestId = requestId;
      if (type === "game_message" && (data.payload as { kind?: string })?.kind === "checkpoint")
        this.lastCheckpointRequest = requestId;
      if (type !== "command") {
        // Keep enough request context to reject a late heartbeat/auth error
        // after this connection has already entered a different match.
        this.requests ||= new Map();
        this.requests.set(requestId, { roomId: this.room?.id || this.roomID, matchId: this.room?.matchId || "" });
        if (this.requests.size > 32) this.requests.delete(this.requests.keys().next().value!);
      }
      const profile = getFrameProfile(), started = profile?.now();
      try {
        this.socket.send(JSON.stringify(this.config.platform ? platformRequest(this.config.platform, type, requestId, data) : { type, requestId, ...data }));
        return true;
      } catch {
        // A native socket can fail between OPEN and send. Preserve the durable
        // operation and resolve it using the same ID after the next sync.
        const socket = this.socket;
        this.socket = null;
        ++this.generation;
        this.ready = false;
        this.synced = false;
        this.authRequestId = "";
        this.syncRequestId = "";
        this.requests.clear();
        this.reconnectAt = Date.now() + 1500;
        this.status = "连接中断，禁止投放";
        this.resetWatchForAuthentication();
        try { socket.close(); } catch { /* Already disconnected. */ }
        this.onChange();
      } finally { if (profile) profile.record("send", started!); }
    }
    return false;
  }
  private id() {
    return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  private async token() {
    if (this.config.platform) return this.config.platform.token;
    if (this.config.token) return this.config.token;
    if (!this.origin.startsWith("http:"))
      throw Error("远程开发服务需要显式提供短期测试凭证");
    const data = await jsonRequest(this.origin + "/watermelon/v1/dev/token", {
      userId: this.config.userId,
      nickname: this.config.nickname,
    });
    return data.token as string;
  }
  private clearDiscovery() {
    this.discovery?.cancel();
    this.discovery = undefined;
    this.discoveredEndpoint = undefined;
  }
  private async connect() {
    const generation = ++this.generation;
    this.syncCount = 0;
    this.reconnectAt = Infinity;
    this.ready = false;
    this.synced = false;
    this.refreshing = false;
    this.authRequestId = "";
    this.syncRequestId = "";
    // Anything retained across a connection boundary is now an unknown
    // operation; its idempotent retry must not create a new visual prediction.
    this.freshDropOperation = "";
    this.requests?.clear();
    this.status = "连接中";
    this.resetWatchForAuthentication();
    this.notifyPublic("connection", { state: "connecting" });
    this.onChange();
    try {
      let endpoint = this.config.platform?.endpoint;
      if (endpoint?.startsWith("wss:") && this.config.platform?.wss_endpoint) {
        endpoint = this.config.platform.wss_endpoint;
      } else if (endpoint?.startsWith("wss:")) {
        if (!this.discoveredEndpoint) {
          this.discovery?.cancel();
          const discovery = discoverWatermelonConnection(endpoint);
          this.discovery = discovery;
          try {
            const discovered = await discovery.promise;
            if (this.disposed || generation !== this.generation) return;
            this.discoveredEndpoint = discovered;
          } finally {
            if (this.discovery === discovery) this.discovery = undefined;
          }
        }
        endpoint = this.discoveredEndpoint;
      }
      const token = await this.token();
      if (this.disposed || generation !== this.generation) return;
      const socket = new WebSocket(endpoint || this.origin.replace(/^http/, "ws") + "/watermelon/v1/ws");
      this.socket = socket;
      socket.onopen = () => {
        if (generation === this.generation)
          this.send("auth", { token, coreId: CORE_ID, presentationVersion: PRESENTATION_VERSION, roomId: this.roomID });
      };
      socket.onmessage = (e) => {
        if (generation !== this.generation) return;
        try {
          const profile = getFrameProfile(), started = profile?.now();
          let message: any;
          try { message = JSON.parse(e.data); }
          finally { if (profile) profile.record("protocol", started!); }
          this.receive(message);
        } catch {
          this.error = "服务端消息无效";
          if (this.config.platform) { this.terminateStream("平台协议或游戏规则不匹配，请重新进入"); this.notifyPublic("error", { code: "upgrade_required" }); }
          else socket.close();
        }
      };
      socket.onerror = () => {
        if (generation !== this.generation) return;
        this.status = "连接中断，等待恢复";
        this.onChange();
      };
      socket.onclose = () => {
        if (generation !== this.generation) return;
        this.ready = false;
        this.synced = false;
        this.socket = null;
        this.status = "连接中断，禁止投放";
        this.notifyPublic("connection", { state: "reconnecting" });
        this.resetWatchForAuthentication();
        this.reconnectAt = Date.now() + 1500;
        this.onChange();
      };
    } catch (e) {
      if (generation !== this.generation) return;
      this.status = e instanceof Error ? e.message : "连接失败";
      this.reconnectAt = Date.now() + 3000;
      this.onChange();
    }
  }
  private receive(message: any) {
    try {
    if (!this.config.platform) { this.receiveLegacy(message); return; }
    const v = this.config.platform;
    verifyPlatformIdentity(message, v);
    const legacy = (type: string, data: any, requestId = message.requestId) => this.receiveLegacy({ protocol: 1, type, data, requestId });
    switch (message.type) {
      case "authenticated":
        if (!this.authRequestId || message.requestId !== this.authRequestId) break;
        legacy("authenticated", { presentationVersion: PRESENTATION_VERSION, streamRetained: message.streamRetained, matchId: message.matchId });
        this.notifyPublic("connection", { state: "connected" });
        break;
      case "state": {
        if (message.state?.userId !== v.expectedUserId || message.state?.room?.id !== v.roomId) throw Error("平台状态身份不匹配");
        legacy("room_state", message.state.room);
        if (message.requestId && message.requestId === this.syncRequestId) legacy("synced", {});
        // receiveLegacy rejects older revisions. Publish only the accepted room,
        // including for public SDK state caches, never the discarded wire value.
        if (this.room) this.notifyPublic("state", { room: publicRoom(this.room) });
        break;
      }
      case "ack": legacy("ack", message.ack); break;
      case "game_event": {
        const p = message.payload;
        if (!p || p.matchId !== this.room?.matchId) break;
        if (p.kind === "self_board" && this.ready) legacy("self_board", p);
        else if (p.kind === "checkpoint_ack") legacy("checkpoint_ack", p); else if (this.watch && p.subscriptionId === this.watch.subscriptionId && p.targetUserId === this.watch.targetUserId) {
          if (p.kind === "watch_closed") this.watch = null;
          else if (p.kind === "watch_board") {
            this.watch.clientBoard = p;
            if (typeof p.aimX === "number" && Number.isFinite(p.aimX)) this.watch.aimX = p.aimX;
          }
          this.onChange();
        }
        break;
      }
      case "error":
        if (["needs_auth", "unauthenticated", "ticket_expired", "credential_expired"].indexOf(message.code) !== -1) {
          this.ready = false; this.notifyPublic("credential-required", {});
        } else if (["game_closed", "room_denied", "session_replaced"].indexOf(message.code) !== -1) {
          this.terminateStream("本场玩法已结束或会话已失效");
          this.notifyPublic("error", { code: message.code });
        } else legacy("error", { code: message.code });
        break;
    }
    } finally { for (const check of Array.from(this.departureWaiters ?? [])) check(); }
  }
  private notifyPublic(type: string, fields: Record<string, unknown>): void {
    if (this.config.platform) this.onPublicEvent({ schema: 2, ...platformScope(this.config.platform), type, ...fields });
  }
  updateTicket(token: string): void {
    if (!this.config.platform || typeof token !== "string" || !token || token.length > 8192 || this.disposed) return;
    this.config.platform.token = token;
    this.renewingWatch = this.socket?.readyState === WebSocket.OPEN && !!this.watch?.clientBoard && !this.syncRequestId;
    if (!this.renewingWatch) this.resetWatchForAuthentication();
    this.ready = false; this.synced = false; this.syncRequestId = "";
    if (this.socket?.readyState === WebSocket.OPEN) this.send("auth");
    else this.reconnectAt = 0;
    this.onChange();
  }
  private resetWatchForAuthentication(): void {
    this.renewingWatch = false;
    if (this.watch && this.room) this.restoreWatch = { targetUserId: this.watch.targetUserId, matchId: this.room.matchId };
    this.watch = null;
  }
  watchPlayer(targetUserId: string): boolean {
    if (!this.config.platform || !this.ready || !this.room ||
      ["playing", "finished"].indexOf(this.room.phase) === -1 ||
      !this.room.players.some(p => p.id === targetUserId && (p.status === "playing" || p.status === "finished")) ||
      this.room.players.some(p => p.id === this.config.userId && p.status === "playing" && !p.left)) return false;
    if (targetUserId === this.config.userId) {
      const previous = this.watch;
      this.ownBoardSelectedAt = this.roomScope();
      this.watch = null; this.restoreWatch = null;
      if (previous) this.send("game_message", { payload: { kind: "unwatch_player", matchId: this.room.matchId, subscriptionId: previous.subscriptionId } });
      this.onChange();
      return true;
    }
    this.ownBoardSelectedAt = "";
    const subscriptionId = this.id();
    this.watch = { targetUserId, subscriptionId, board: null, aimX: 292 };
    const sent = this.send("game_message", { payload: { kind: "watch_player", matchId: this.room.matchId, targetUserId, subscriptionId } });
    this.onChange();
    return sent;
  }
  private ensureDefaultWatch(): void {
    if (!this.config.platform || !this.ready || this.disposed || !this.room || this.watch ||
      this.ownBoardSelectedAt === this.roomScope() || ["playing", "finished"].indexOf(this.room.phase) === -1 ||
      this.room.players.some(p => p.id === this.config.userId && !p.left)) return;
    // Public players retain game seat order, independent of score/rank. Never
    // replace a chosen target just because another player takes the lead.
    const target = this.room.players.find(p => p.status === "playing" || p.status === "finished");
    if (target && target.id !== this.config.userId) this.watchPlayer(target.id);
  }
  /** Latest-only visual hint. No persistence, operation receipt or physics input. */
  sendAim(x: number, now = Date.now()): boolean {
    if (!this.config.platform || !this.ready || this.watch || !Number.isFinite(x) || !Number.isFinite(now) ||
      x < 0 || x > 584 || this.room?.phase !== "playing" || this.membershipLost || this.selfStatus !== "playing" ||
      this.room.players.find(player => player.id === this.config.userId)?.status !== "playing") return false;
    const scope = this.roomScope() + "/" + this.generation;
    if (scope === this.aimScope && (x === this.lastAimX || now - this.lastAimAt < 100)) return false;
    if (!this.send("game_message", { payload: { kind: "aim", matchId: this.room.matchId, x } })) return false;
    this.aimScope = scope; this.lastAimX = x; this.lastAimAt = now; return true;
  }
  private receiveLegacy(message: any) {
    const profile = getFrameProfile(), profileStarted = profile?.now();
    try {
    if (this.disposed) return;
    if (message.protocol !== 1) throw Error("protocol");
    if (message.type !== "error" && message.requestId) this.requests?.delete(message.requestId);
    const d = message.data;
    switch (message.type) {
      case "authenticated":
        if (!this.authRequestId || message.requestId !== this.authRequestId) break;
        if (d?.presentationVersion !== PRESENTATION_VERSION) {
          this.terminateStream("画面协议版本不匹配，请更新客户端与服务端");
          break;
        }
        this.authRequestId = "";
        this.authenticatedAt = Date.now();
        if (this.retainingWatch && d.streamRetained === true && d.matchId === this.room?.matchId) {
          this.renewingWatch = false;
          this.synced = true;
          this.ready = !this.storageFailed;
          this.status = this.storageFailed ? "本机存储不可用" : "已联网";
          this.emitSyncDiagnostic("renewal_retained", "ticket_renewal");
        } else {
          if (this.renewingWatch) this.resetWatchForAuthentication();
          this.sync(this.syncCount ? "ticket_renewal" : this.generation > 1 ? "reconnect" : "initial");
        }
        break;
      case "synced":
        if (!this.syncRequestId || message.requestId !== this.syncRequestId || this.authRequestId) break;
        this.syncRequestId = "";
        this.synced = true; this.syncSequence++;
        this.ready = !this.storageFailed;
        this.status = this.storageFailed ? "本机存储不可用" : "已联网";
        this.emitSyncDiagnostic("sync_confirmed", this.syncReason);
        this.eventRevision = this.self?.eventRevision || 0;
        this.eventMatch = this.self?.matchId || "";
        this.retryAt = 0;
        if (this.config.platform && this.restoreWatch) {
          const previous = this.restoreWatch;
          this.restoreWatch = null;
          if (previous.matchId === this.room?.matchId) this.watchPlayer(previous.targetUserId);
        }
        this.ensureDefaultWatch();
        break;
      case "room_state":
      case "result":
        if (
          this.room &&
          d.id === this.room.id &&
          d.revision < this.room.revision
        )
          break;
        if (this.room?.matchId !== d.matchId) {
          this.self = null;
          this.clientSelf = null;
          this.watch = null;
          this.restoreWatch = null;
          this.eventRevision = 0;
          this.eventMatch = d.matchId;
        }
        if (!this.room || this.room.id !== d.id || this.room.matchId !== d.matchId)
          this.membershipLostAt = "";
        this.room = d;
        if (this.roomID !== d.id) {
          this.roomID = d.id;
          this.save();
        }
        this.finishPending();
        this.ensureDefaultWatch();
        break;
      case "room_closed":
        this.watch = null;
        this.room = null;
        this.self = null;
        this.roomID = "";
        // A room notification cannot resolve an unrelated unknown operation.
        // Its original ID must still be queried/replayed until receipt/rejection.
        this.error = this.pending ? "原房间已关闭，正在确认原操作" : "原房间已进入下一局，请重新加入";
        this.save();
        break;
      case "self_board":
        if (d?.matchId === this.room?.matchId) {
          this.clientSelf = d;
          this.finishPending();
        }
        break;
      case "checkpoint_ack":
        if (d?.matchId === this.room?.matchId && Number.isSafeInteger(d.stateSeq)) {
          this.lastCheckpointRequest = undefined;
          this.onCheckpointAck(d.stateSeq);
        }
        break;
      case "self_state":
        if (d === null && this.room?.phase === "waiting") {
          // Waiting rooms have no board yet. Keep receipt-based completion:
          // an empty private state must not confirm an unknown operation.
          this.self = null;
          this.finishPending();
          break;
        }
        if (!d || typeof d !== "object") {
          this.terminateStream("画面状态龄期无效，请更新客户端与服务端");
          break;
        }
        if (
          d.matchId !== this.room?.matchId ||
          d.revision < (this.self?.revision || 0)
        )
          break;
        if (!Number.isSafeInteger(d.stateAgeMs) || d.stateAgeMs < 0) {
          this.terminateStream("画面状态龄期无效，请更新客户端与服务端");
          break;
        }
        this.self = d;
        // Committed events are consumed by BoardView's presentation cursor.
        // Receiving an authoritative state must never play future animations.
        this.finishPending();
        break;
      case "ack":
        if (this.pending && this.pending.operationId === d.operationId) {
          // next_round is submitted against the previous match but its committed
          // receipt identifies the new match, even before room_state arrives.
          if (this.pending.roomId && (d.roomId !== this.pending.roomId ||
            (this.pending.kind !== "next_round" && d.matchId !== this.pending.matchId))) break;
          if (!Number.isSafeInteger(d.acceptedRevision) || d.acceptedRevision <= 0) {
            this.terminateStream("服务端操作收据版本无效，请更新客户端与服务端");
            break;
          }
          if (this.pending.actionSeq !== undefined && d.actionSeq !== this.pending.actionSeq) {
            this.terminateStream("服务端动作收据序号无效，请重新进入");
            break;
          }
          this.error = "";
          if (this.pending.kind === "leave" && this.departing)
            this.departureAck = { operationId: this.pending.operationId, revision: d.acceptedRevision };
          this.ackRevision = d.acceptedRevision;
          this.finishPending();
        }
        break;
      case "error": {
        if (this.lastCheckpointRequest && message.requestId === this.lastCheckpointRequest) {
          this.lastCheckpointRequest = undefined;
          this.onCheckpointRejected(d.code);
        }
        const pending = this.pending?.operationId === message.requestId ? this.pending : null;
        const scope = this.requests?.get(message.requestId);
        this.requests?.delete(message.requestId);
        const currentScope = scope && scope.roomId === (this.room?.id || this.roomID) &&
          scope.matchId === (this.room?.matchId || "");
        const currentCommand = pending && (!pending.roomId || !this.room ||
          (pending.roomId === this.room.id && pending.matchId === this.room.matchId));
        const connectionError = !message.requestId && ["session_replaced", "credential_expired"].indexOf(d.code) !== -1;
        if (!pending && !currentScope && !connectionError) break;
        if (pending && !currentCommand) {
          // An authoritative rejection resolves only that original command,
          // never the membership or pending command of a newer match.
          if (["temporarily_unavailable", "worker_busy", "worker_unavailable", "recovering",
            "session_replaced", "authentication_or_core_mismatch", "unauthorized", "credential_expired"].indexOf(d.code) === -1) {
            this.pending = null;
            this.ackRevision = 0;
            this.save();
            if (pending.kind === "drop") this.onDropResolved?.(pending, "rejected", d.code);
          }
          break;
        }
        // A last in-flight drop/tool can arrive after the authoritative finish.
        // Resolve its receipt and sync below without carrying a rule prompt
        // into the result or preparation screen.
        this.error = d.code === "invalid_drop" ? "" :
          (
            {
              not_ready: "请等待全员准备",
              player_count: "多人需要 2～8 位玩家",
              room_full: "房间已满",
              room_not_joinable: "房间已开始或不能加入",
              not_found: "未找到房间",
              drop_cooldown: "水果投放冷却中",
              shaking: "果箱摇动中，请稍候",
              removing: "锤子正在落下，请稍候",
              empty_board: "果箱里还没有水果",
              shake_exhausted: "本局摇箱次数已用完",
              remove_exhausted: "本局消除次数已用完",
              fruit_not_found: "这个水果已合并或消失，请重新选择",
              action_rejected: "当前不能使用道具，请同步后重试",
              stale_match: "本场已结束，请同步下一局",
              temporarily_unavailable: "服务暂不可用，正在确认原操作",
              recovering: "对局正在恢复，请稍候",
              not_host_or_phase: "请等待房主操作",
              not_member: "本场成员身份已失效，请返回大厅",
            } as Record<string, string>
          )[d.code] || d.code;
        if (d.code === "not_member" && this.room && (currentScope ||
          (pending?.roomId === this.room.id && pending.matchId === this.room.matchId)))
          this.membershipLostAt = this.roomScope();
        if (
          [
            "session_replaced",
            "authentication_or_core_mismatch",
            "unauthorized",
          ].indexOf(d.code) !== -1
        ) {
          this.ready = false;
          this.disposed = true;
    for (const check of Array.from(this.departureWaiters ?? [])) check();
          this.socket?.close();
          this.status = "连接身份或版本失效，请重新进入";
        } else if (pending &&
          [
            "temporarily_unavailable",
            "worker_busy",
            "worker_unavailable",
            "recovering",
          ].indexOf(d.code) !== -1
        ) {
          this.retryAt = Date.now() + 1500;
          this.lastSend = 0;
        } else if (d.code === "credential_expired") {
          this.socket?.close();
        } else if (pending) {
          this.pending = null;
          this.ackRevision = 0;
          this.save();
          if (pending.kind === "drop") this.onDropResolved?.(pending, "rejected", d.code);
          if (pending.actionSeq === undefined) this.sendSync("command_rejected");
          else this.sync("command_rejected");
        }
        break;
      }
    }
    this.onChange();
    } finally { if (profile) profile.record("receive", profileStarted!); }
  }
  private finishPending() {
    if (!this.pending || !this.ackRevision) return;
    const oldMatch = this.pending.roomId && this.room &&
      (this.pending.roomId !== this.room.id || this.pending.matchId !== this.room.matchId);
    // The matched receipt plus this player's committed state already prove a
    // gameplay action. A delayed public scoreboard must not keep input busy.
    // Join, ready, start and next-round commands still need public state.
    const gameplayConfirmed = ["drop", "shake", "remove_fruit"].indexOf(this.pending.kind) !== -1 &&
      !!this.room && this.room.id === this.pending.roomId && this.room.matchId === this.pending.matchId &&
      (this.pending.actionSeq !== undefined ||
        !!this.self && this.self.matchId === this.pending.matchId && this.self.revision >= this.ackRevision);
    if (
      this.pending.kind === "leave" ||
      oldMatch ||
      gameplayConfirmed ||
      (this.room &&
        this.room.revision >= this.ackRevision &&
        (this.room.phase === "waiting" ||
          (this.clientSelf?.board.revision ?? this.self?.revision ?? 0) >= this.ackRevision ||
          !!this.config.platform || !!this.clientSelf))
    ) {
      const completed = this.pending;
      const acceptedRevision = this.ackRevision;
      const left = completed.kind === "leave";
      const roomId = this.pending.roomId, matchId = this.pending.matchId;
      this.pending = null;
      this.ackRevision = 0;
      if (!this.config.platform && left && (!this.room ||
        (this.room.id === roomId && this.room.matchId === matchId))) {
        this.room = null;
        this.self = null;
        this.roomID = "";
      }
      this.save();
      if (completed.kind === "drop") this.onDropResolved?.(completed, "accepted", undefined, acceptedRevision);
    }
  }
  command(kind: string, args: Partial<Command> = {}): boolean {
    if (this.departing && kind !== 'leave') return false;
    if (kind === "leave" && this.config.platform && this.membershipLost) return false;
    // A read-only historical result has no live membership to leave. It can be
    // dismissed offline, but never by erasing another unresolved operation.
    if (!this.config.platform && kind === "leave" && this.canLeaveLocally) {
      if (this.pending) {
        this.error = "操作结果仍待确认，请联网同步后重试";
        this.onChange();
        return false;
      }
      this.room = null;
      this.self = null;
      this.roomID = "";
      this.membershipLostAt = "";
      this.error = "";
      this.save();
      const socket = this.socket;
      this.socket = null;
      ++this.generation;
      this.requests?.clear();
      this.ready = false;
      this.synced = false;
      this.refreshing = false;
      this.status = "连接中";
      this.reconnectAt = 0;
      socket?.close();
      this.onChange();
      return true;
    }
    if (kind === "next_round" && !this.canNextRound) return false;
    if (this.busy) return false;
    if (kind === "drop" || kind === "shake" || kind === "remove_fruit") {
      if (!this.room || this.room.phase !== "playing" || this.membershipLost || this.selfStatus !== "playing" ||
        this.room.players.find(player => player.id === this.config.userId)?.status !== "playing") return false;
      if (kind === "shake" && (args.fruitId !== undefined || args.x !== undefined)) return false;
      if (kind === "remove_fruit" && (!Number.isSafeInteger(args.fruitId) || args.fruitId! <= 0 || args.x !== undefined)) return false;
    }
    const action = (this.config.platform || this.clientSelf) && (kind === "drop" || kind === "shake" || kind === "remove_fruit");
    const local = action ? this.prepareAction(kind, args) : null;
    if (action && !local) return false;
    const c: Command = { kind, operationId: this.id(), ...args, ...local };
    if (this.config.platform && kind === "create") return false;
    if (this.config.platform || ["create", "join"].indexOf(kind) === -1) {
      if (!this.room) return false;
      c.roomId = this.room.id;
      c.matchId = this.room.matchId;
    }
    this.pending = c;
    this.ackRevision = 0;
    this.lastSend = 0;
    this.retryAt = 0;
    this.error = "";
    if (!this.save()) return false;
    if (kind === "drop") this.freshDropOperation = c.operationId;
    if (local) this.submittedAction = c.operationId;
    this.tick();
    this.onChange();
    return true;
  }
  /** A host departure drains the exact prior operation, then obtains a new
   * correlated sync. A cached spectator state or a leave ACK alone is not enough. */
  leave(): Promise<'left' | 'already_out'> {
    this.departing = true;
    if (this.departure) return this.departure;
    const perform = async (): Promise<'left' | 'already_out'> => {
      if (!this.config.platform) throw Error('platform_required');
      await this.waitDeparture(() => !this.pending && this.ready && this.synced && !!this.room);
      let sequence = this.syncSequence;
      this.sync("leave");
      await this.waitDeparture(() => this.syncSequence > sequence && this.ready && !this.pending && !!this.room);
      const inside = () => this.room!.players.some(p => p.id === this.config.userId && !p.left && p.status !== 'left');
      if (!inside()) return 'already_out';
      this.departureAck = undefined;
      if (!this.command('leave') || !this.pending) throw Error('not_ready');
      const operationId = this.pending.operationId;
      await this.waitDeparture(() => this.departureAck?.operationId === operationId && !this.pending);
      const revision = this.departureAck!.revision;
      sequence = this.syncSequence; this.sync("leave");
      await this.waitDeparture(() => this.syncSequence > sequence && this.ready && !!this.room && this.room.revision >= revision);
      if (inside()) throw Error('leave_unconfirmed');
      return 'left';
    };
    this.departure = perform().catch(error => { this.departure = undefined; throw error; });
    return this.departure;
  }
  private waitDeparture(confirmed: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => { clearTimeout(timer); this.departureWaiters.delete(check); if (error) reject(error); else resolve(); };
      const check = () => { if (this.disposed) finish(Error('not_ready')); else if (confirmed()) finish(); };
      const timer = setTimeout(() => finish(Error('departure_unconfirmed')), 15000);
      this.departureWaiters.add(check); check();
    });
  }
  private emitSyncDiagnostic(event: SyncDiagnostic["event"], reason: SyncReason): void {
    this.onSyncDiagnostic?.({ event, reason, generation: this.generation, syncOrdinal: this.syncCount });
  }
  private sendSync(reason: SyncReason): void {
    if (!this.send("sync")) return;
    this.syncCount = (this.syncCount || 0) + 1;
    this.syncReason = reason;
    this.emitSyncDiagnostic("sync_request", reason);
  }
  sync(reason: SyncReason = "host_request") {
    if (this.renewingWatch) this.resetWatchForAuthentication();
    this.clientSelf = null;
    if (this.watch) this.watch.clientBoard = undefined;
    this.submittedAction = "";
    this.freshDropOperation = "";
    this.ready = false;
    this.synced = false;
    this.syncRequestId = "";
    if (this.authRequestId) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.sendSync(reason);
    } else this.reconnectAt = 0;
  }
  private tick() {
    const now = Date.now();
    if (this.disposed) return;
    if (!this.socket && now >= this.reconnectAt) {
      this.reconnectAt = Infinity;
      void this.connect();
      return;
    }
    if (!this.ready) return;
    if (this.room && !this.membershipLost && now - this.lastHeartbeat > 10000) {
      this.lastHeartbeat = now;
      this.send("heartbeat", this.config.platform ? { matchId: this.room.matchId } : {});
    }
    if (this.pending && now >= this.retryAt && now - this.lastSend > 3000) {
      this.lastSend = now;
      const command = this.pending;
      const sent = this.send("command", { command });
      if (sent && command.kind === "drop" &&
        this.freshDropOperation === command.operationId && this.presentedDropOperation !== command.operationId) {
        this.presentedDropOperation = command.operationId;
        getFrameProfile()?.dropSubmitted(command.operationId);
        this.onDropSubmitted?.(command);
      }
      if (sent && this.submittedAction === command.operationId) {
        this.submittedAction = "";
        this.onActionSubmitted(command);
      }
    }
    if (!this.config.platform && now - this.authenticatedAt > 240000 && !this.refreshing) {
      const generation = this.generation;
      const socket = this.socket;
      const current = () => !this.disposed && generation === this.generation && socket === this.socket;
      this.refreshing = true;
      void this.token()
        .then((token) => {
          if (!current()) return;
          this.ready = false;
          this.synced = false;
          this.syncRequestId = "";
          this.onChange();
          if (current()) this.send("auth", { token, coreId: CORE_ID, presentationVersion: PRESENTATION_VERSION, roomId: this.roomID });
        })
        .then(
          () => {
            if (current()) this.refreshing = false;
          },
          () => {
            if (current()) {
              this.refreshing = false;
              socket?.close();
            }
          },
        );
    }
  }
  dispose() {
    this.disposed = true;
    for (const check of Array.from(this.departureWaiters ?? [])) check();
    ++this.generation;
    this.clearDiscovery();
    clearInterval(this.timer);
    this.socket?.close();
    this.socket = null;
    this.ready = false;
  }
}
