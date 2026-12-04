import { validEndpoint } from './ConnectionDiscovery';
import { CueInput, CuePose, RemoteCue } from './CuePose';
import { SIMULATION_ID } from './SimulationIdentity';
import { ShotParameters } from './Prediction';
import { opaqueID, gameID } from './PlatformIdentity';
import { AuthorityRoom, AuthorityResult, validateResult, validCalculationMode, validateRoom } from './AuthorityState';
import { OperationLogCommand, OperationLogInput, OperationLogSink } from './OperationLog';

export interface EngineMode { protocol: number; physics: number; rules: number; table: number; simulationId: string }
export interface NetworkConfig { hostContract: 2; environment: string; appId: string; mgId: string; module: 'billiards' | 'lobby-probe'; endpoint: string; wss_endpoint?: string; roomId: string; token: string; sessionId: string; clientId: string; generation: number; expectedUserId: string; mode?: EngineMode }
export type ConnectionState = 'connecting' | 'authenticating' | 'synchronizing' | 'connected' | 'reconnecting' | 'credential-required' | 'left' | 'error' | 'destroyed';
export type NetworkEvent = { type: 'connection'; state: ConnectionState } | { type: 'state'; room: AuthorityRoom } |
    { type: 'credential-required' } | { type: 'error'; code: string } | { type: 'ack'; operationId: string } | { type: 'result'; roomId: string; result: AuthorityResult } | { type: 'shot-started'; ticket: ShotTicket } | { type: 'shot-rejected'; operationId: string; code: string };
export interface ShotTicket { operationId: string; room: AuthorityRoom; shot: ShotParameters }
interface Command { roomId: string; matchId?: string; operationId: string; expectedRevision: number; turnId: number; kind: string; ready?: boolean; shot?: { dx: number; dy: number; power: number; top: number; side: number }; placement?: { x: number; y: number } }
type Payload = Pick<Command, 'ready' | 'shot' | 'placement'>;
interface Pending { command: Command; attempts: number; resolve(): void; reject(error: Error): void; shotRoom?: AuthorityRoom; predictionStarted?: boolean }
interface Request { type: string; sent: number; operation?: string; matchId?: string; onResultError?: () => void }
const idValid = (s: string): boolean => typeof s === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(s);
const matchValid = (s: string): boolean => typeof s === 'string' && /^m-[0-9a-f]{32}$/.test(s);
function operationUUID(): string {
    const bytes = new Uint8Array(16);
    const source = (globalThis as any).crypto;
    if (source && typeof source.getRandomValues === 'function') source.getRandomValues(bytes);
    else {
        let seed = Date.now();
        for (let i = 0; i < bytes.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; bytes[i] = (seed ^ Math.floor(Math.random() * 256)) & 255; }
    }
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, value => ('0' + value.toString(16)).slice(-2)).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const currentMode: EngineMode = { protocol: 2, physics: 5, rules: 1, table: 4, simulationId: SIMULATION_ID };
const sameMode = (a: any, b: EngineMode): boolean => !!a && a.protocol === b.protocol && a.physics === b.physics && a.rules === b.rules && a.table === b.table && a.simulationId === b.simulationId;
export function validateNetworkConfig(config: NetworkConfig): void {
    const allowed = ['hostContract','environment','appId','mgId','module','endpoint','wss_endpoint','roomId','token','sessionId','clientId','generation','expectedUserId','mode'];
    if (!config || Object.keys(config).some(key => allowed.indexOf(key) < 0) || config.hostContract !== 2 ||
        !validEndpoint(config.endpoint) || config.wss_endpoint !== undefined && !validEndpoint(config.wss_endpoint) || !opaqueID(config.roomId, 128) || !opaqueID(config.expectedUserId, 200) ||
        (['test','prod'].indexOf(config.environment) < 0) || !idValid(config.appId) || !gameID(config.mgId) ||
        (['billiards','lobby-probe'].indexOf(config.module) < 0) || !idValid(config.sessionId) || !idValid(config.clientId) ||
        !Number.isSafeInteger(config.generation) || config.generation < 1 || typeof config.token !== 'string' || !config.token || config.token.length > 2048 ||
        config.mode !== undefined && (!validCalculationMode(config.mode) || config.mode.physics === 4 && config.environment !== 'test')) throw new Error('invalid_network_config');
}

/** Shared Cocos native/H5 transport. No engine objects, local physics or dev login. */
export class NetworkSession {
    room?: AuthorityRoom;
    userId = '';
    connection: ConnectionState = 'connecting';
    private socket?: WebSocket;
    private generation = 0;
    private sequence = 0;
    private readonly prefix: string;
    private pending?: Pending;
    private leavePending?: Promise<'left' | 'already_out'>;
    private lastAcknowledgedRevision = 0;
    private authorityWaiters: { minimum: number; resolve(): void; reject(error: Error): void }[] = [];
    private requests = new Map<string, Request>();
    private timer?: ReturnType<typeof setTimeout>;
    private watchdog?: ReturnType<typeof setTimeout>;
    private renewal?: ReturnType<typeof setTimeout>;
    private busyRetry?: ReturnType<typeof setTimeout>;
    private busyAttempts = 0;
    private retry = 0;
    private dead = false;
    private authenticated = false;
    private offset = 0;
    private bestRTT = Infinity;
    private expiresAt = 0;
    private notifiedCredential = false;
    private renewingCredential = false;
    private unsupported = false;
    private loggedResults = new Set<string>();
    private readonly remoteCue = new RemoteCue(false);
    private cueSequence = 0;
    private cueSent?: CueInput;
    private cueSentAt = -Infinity;
    get cuePose(): CuePose | undefined {
        return this.connection === 'connected' && this.seat !== this.room?.snapshot?.rules.turn ?
            this.remoteCue.sample(this.room,this.serverNow()) : undefined;
    }
    private cueReady(): boolean {
        const room = this.room, actor = room?.snapshot?.rules.turn;
        return !this.dead && this.authenticated && this.connection === 'connected' && this.socket?.readyState === 1 &&
            !!room && room.phase === 'aim' && this.seat >= 0 && this.seat === actor && room.deadlineMs > this.serverNow();
    }
    publishCue(dx: number, dy: number, pullback: number, visible: boolean): void {
        if (!this.cueReady()) return;
        const room = this.room!, old = this.cueSent;
        const changed = !old || old.visible !== visible || Math.abs(old.dx-dx) > .00001 ||
            Math.abs(old.dy-dy) > .00001 || Math.abs(old.pullback-pullback) > .00001;
        const now = this.now();
        if (old && (changed ? visible && old.visible && now-this.cueSentAt < 1000/15 : now-this.cueSentAt < 500)) return;
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx*dx+dy*dy-1) > .001 ||
            !Number.isFinite(pullback) || pullback < 0 || pullback > 2) return;
        if (!visible && !old?.visible) return;
        const cue: CueInput = {matchId:room.matchId,revision:room.revision,turnId:room.turnId,
            seq:++this.cueSequence,dx,dy,pullback,visible};
        // Poses have no ACK, pending action, watchdog or replay after reconnect.
        try { this.socket!.send(JSON.stringify({type:'cue_pose',hostContract:2,requestId:`cue-${cue.seq}`,roomId:room.id,cue})); }
        catch { this.disconnect(); return; }
        this.cueSent = cue; this.cueSentAt = now;
    }
    hideCue(): void {
        if (this.cueSent?.visible) this.publishCue(this.cueSent.dx,this.cueSent.dy,0,false);
    }
    constructor(private config: NetworkConfig, private emit: (event: NetworkEvent) => void,
        private openSocket: (url: string) => WebSocket = url => new WebSocket(url), private now: () => number = Date.now,
        private operationLog: OperationLogSink = () => {}) {
        validateNetworkConfig(config);
        this.config = { ...config }; this.prefix = config.clientId; this.connect();
    }
    get busy(): boolean { return !!this.pending; }
    get seat(): number {
        const seat = this.room?.seats.indexOf(this.userId) ?? -1;
        return seat < 0 || this.room?.departed?.[seat] || this.room?.seatSessions?.[seat] && this.room.seatSessions[seat] !== this.prefix ? -1 : seat;
    }
    serverNow(): number { return this.now() + this.offset; }
    private event(e: NetworkEvent): void {
        if (this.dead) return;
        if (e.type === 'error') this.log({ event: 'sdk_error', matchId: this.room?.matchId,
            revision: this.room?.revision, turnId: this.room?.turnId, seat: this.seat,
            result: 'error', reason: e.code });
        this.emit(e);
    }
    private log(input: OperationLogInput): void {
        if (this.dead) return;
        try { this.operationLog({ roomId: this.config.roomId, ...input }); } catch {}
    }
    private setConnection(state: ConnectionState): void {
        if (state === 'connected' && this.connection === state) return;
        this.connection = state; this.log({ event: 'connection_state', result: state, params: { state } });
        this.event({ type: 'connection', state });
    }
    private credentialRequired(): void {
        if (!this.notifiedCredential) {
            this.notifiedCredential = true; this.renewingCredential = true;
            this.log({ event: 'credential_renewal', result: 'required' });
            this.event({ type: 'credential-required' });
        }
    }
    private connect(credentialRotation = false): void {
        if (this.dead || this.connection === 'left') return;
        if (this.socket) this.detach();
        this.bestRTT = Infinity;
        clearTimeout(this.timer); clearTimeout(this.watchdog); this.requests.clear(); this.authenticated = false;
        this.setConnection(credentialRotation ? 'synchronizing' : this.generation ? 'reconnecting' : 'connecting');
        const generation = ++this.generation;
        const live = (): boolean => !this.dead && generation === this.generation;
        let socket: WebSocket;
        try { socket = this.openSocket(this.config.endpoint); } catch { this.reconnect(); return; }
        this.socket = socket;
        this.watchdog = setTimeout(() => { if (live()) this.disconnect(); }, 12000);
        socket.onopen = () => { if (live()) { this.setConnection(credentialRotation ? 'synchronizing' : 'authenticating'); this.send('auth', { token: this.config.token, sessionId: this.config.sessionId, clientId: this.prefix }); } };
        socket.onmessage = event => {
            if (!live()) return;
            try { if (typeof event.data !== 'string' || event.data.length > 25 * 1024 * 1024) throw new Error('invalid_server_message'); this.receive(JSON.parse(event.data)); }
            catch (error) { const code = error instanceof Error ? error.message : 'invalid_server_message'; if (code === 'unsupported_game_version') this.unsupported = true; this.event({ type: 'error', code }); this.setConnection('error'); this.detach(); }
        };
        socket.onerror = () => { if (live()) this.disconnect(); };
        socket.onclose = event => {
            if (!live()) return;
            if (event.code === 4001) { this.setConnection('credential-required'); this.credentialRequired(); this.detach(); }
            else if (event.code === 4002) { this.pending?.reject(new Error('game_closed')); this.pending = undefined; this.event({ type: 'error', code: 'game_closed' }); this.setConnection('left'); this.detach(); }
            else this.reconnect();
        };
    }
    private detach(exit = false): void {
        this.remoteCue.clear(); this.cueSent = undefined; this.cueSentAt = -Infinity;
        ++this.generation; clearTimeout(this.watchdog); clearTimeout(this.busyRetry); this.busyRetry = undefined; this.requests.clear(); this.authenticated = false;
        const socket = this.socket; this.socket = undefined;
        if (socket) { socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null; try { socket.close(exit ? 3001 : 3000, exit ? 'host-exit' : 'resynchronize'); } catch {} }
    }
    private disconnect(): void { this.detach(); this.reconnect(); }
    private reconnect(): void {
        if (this.dead || this.connection === 'left' || this.connection === 'credential-required' || this.connection === 'error') return;
        this.detach(); this.setConnection('reconnecting'); clearTimeout(this.timer);
        this.timer = setTimeout(() => this.connect(), Math.min(5000, 250 * 2 ** Math.min(5, this.retry++)));
    }
    private send(type: string, body: Record<string, unknown> = {}, operation?: string, onResultError?: () => void): boolean {
        if (!this.socket || this.socket.readyState !== 1) throw new Error('connection_unavailable');
        const requestId = `request-${++this.sequence}`;
        this.requests.set(requestId, { type, sent: this.now(), operation, matchId: typeof body.matchId === 'string' ? body.matchId : undefined, onResultError });
        try { this.socket.send(JSON.stringify({ type, requestId, hostContract: 2, ...body })); } catch { this.disconnect(); return false; }
        this.armWatchdog();
        return true;
    }
    private armWatchdog(): void {
        clearTimeout(this.watchdog);
        if (!this.requests.size) return;
        const oldest = Math.min(...Array.from(this.requests.values()).map(q => q.sent)), generation = this.generation;
        this.watchdog = setTimeout(() => { if (!this.dead && generation === this.generation && this.requests.size) this.disconnect(); }, Math.max(0, oldest + 12000 - this.now()));
    }
    private receive(m: any): void {
        if (!m || m.protocol !== 2 || m.hostContract !== 2 || !Number.isSafeInteger(m.serverTimeMs)) throw new Error('unsupported_server_protocol');
        const q = this.requests.get(m.requestId);
        // Correlated responses provide a clock estimate; unsolicited pushes
        // never reset the clock to their delayed arrival time.
        if (q) {
            const rtt = Math.max(0, this.now() - q.sent);
            if (rtt <= this.bestRTT + 20) { this.bestRTT = Math.min(this.bestRTT, rtt); this.offset = m.serverTimeMs - (q.sent + this.now()) / 2; }
            this.requests.delete(m.requestId); this.armWatchdog();
        }
        switch (m.type) {
            case 'authenticated':
                if (!q || q.type !== 'auth' || this.config.expectedUserId && m.userId !== this.config.expectedUserId || !opaqueID(m.userId, 200) || m.roomId !== this.config.roomId || !Number.isSafeInteger(m.expiresAt) || this.userId && this.userId !== m.userId) throw new Error('invalid_authenticated_identity');
                if (this.config.module === 'billiards' && !sameMode(m.mode, this.config.mode ?? currentMode)) throw new Error('unsupported_game_version');
                if (this.renewingCredential) this.log({ event: 'credential_renewal', result: 'accepted' });
                this.renewingCredential = false;
                this.userId = m.userId; this.authenticated = true; this.expiresAt = m.expiresAt; this.notifiedCredential = false;
                if (m.matchId !== undefined && !matchValid(m.matchId) || m.revision !== undefined && (!Number.isSafeInteger(m.revision) || m.revision < 1)) throw new Error('invalid_authenticated_room_hint');
                clearTimeout(this.renewal); this.renewal = setTimeout(() => this.credentialRequired(), Math.max(0, m.expiresAt - this.serverNow()));
                this.setConnection('synchronizing'); this.send('watch', { roomId: this.config.roomId }); break;
            case 'state': {
                if (!this.authenticated) throw new Error('state_before_authentication');
                const room = validateRoom(m.state, this.config.roomId, this.config.module);
                // Room revisions never reset on rematch. Newer matches replace
                // old ones, while delayed states/ACKs cannot roll a client back.
                if (!this.room || room.revision > this.room.revision) {
                    this.room = room;
                    this.remoteCue.observe(room); this.cueSent = undefined; this.cueSentAt = -Infinity;
                    this.log({ event: 'room_phase', matchId: room.matchId, revision: room.revision,
                        turnId: room.turnId, seat: this.seat, result: room.phase, params: { phase: room.phase } });
                    this.logResult(room.result);
                    this.event({ type: 'state', room });
                }
                this.retry = 0; this.setConnection('connected');
                const waiting = this.authorityWaiters;
                this.authorityWaiters = [];
                for (const waiter of waiting) {
                    if (this.room && this.room.revision >= waiter.minimum) waiter.resolve();
                    else this.authorityWaiters.push(waiter);
                }
                if (q && ['sync', 'watch'].indexOf(q.type) >= 0) this.resendPending();
                break;
            }
            case 'cue_pose':
                if (this.authenticated && m.roomId === this.config.roomId && this.room) {
                    this.remoteCue.receive(m.cue,this.room,m.serverTimeMs,this.serverNow());
                }
                break;
            case 'ack':
                if (!q || q.type !== 'command' || !m.ack || q.operation !== m.ack.operationId ||
                    !Number.isSafeInteger(m.ack.acceptedRevision) || m.ack.acceptedRevision < 1 || m.ack.state !== undefined) throw new Error('invalid_operation_ack');
                if (this.pending?.command.operationId === m.ack.operationId) {
                    const pending = this.pending!;
                    this.lastAcknowledgedRevision = Math.max(this.lastAcknowledgedRevision, m.ack.acceptedRevision);
                    this.logCommand('command_ack', pending.command, 'accepted');
                    this.pending = undefined; clearTimeout(this.busyRetry); this.busyRetry = undefined; this.busyAttempts = 0; pending.resolve(); this.event({ type: 'ack', operationId: m.ack.operationId });
                }
                // The receipt confirms persistence; only an independent state renders the room.
                break;
            case 'result': {
                if (!this.authenticated || !q || q.type !== 'result' || m.roomId !== this.config.roomId) throw new Error('invalid_result_response');
                const result = validateResult(m.result);
                if (result.matchId !== q.matchId) throw new Error('invalid_result_response');
                this.logResult(result);
                this.event({type:'result',roomId:this.config.roomId,result}); break;
            }
            case 'left':
                if (m.roomId !== this.config.roomId || !Number.isSafeInteger(m.revision)) throw new Error('invalid_left');
                if (!this.room || m.revision >= this.room.revision) { this.pending?.reject(new Error('left_room')); this.pending = undefined; this.setConnection('left'); this.detach(); } break;
            case 'error': this.failure(m.code, q, m); break;
            default: throw new Error('unknown_server_message');
        }
    }
    private failure(code: string, q?: Request, message?: any): void {
        if (typeof code !== 'string') throw new Error('invalid_server_error');
        if (code === 'unauthenticated' || code === 'needs_auth') { this.setConnection('credential-required'); this.credentialRequired(); this.detach(); return; }
        if ((['unsupported_game_version','upgrade_required','maintenance','app_disabled','game_not_allowed'].indexOf(code) >= 0)) { this.unsupported = true; this.event({ type: 'error', code }); this.setConnection('error'); this.detach(); return; }
        if (code === 'compute_busy' && q?.type === 'command' && this.pending?.command.operationId === q.operation) {
            this.event({ type: 'error', code });
            if (++this.busyAttempts > 3) {
                const pending = this.pending!; this.logCommand('command_reject', pending.command, 'rejected', code);
                this.pending = undefined; this.busyAttempts = 0; if (pending.command.kind === 'shot') this.event({ type: 'shot-rejected', operationId: pending.command.operationId, code }); pending.reject(new Error(code));
                return;
            }
            clearTimeout(this.busyRetry);
            this.busyRetry = setTimeout(() => { this.busyRetry = undefined; if (!this.dead && this.authenticated && this.socket?.readyState === 1) this.resendPending(); }, 100 * 2 ** (this.busyAttempts - 1));
            return;
        }
        if (['temporarily_unavailable', 'sync_unavailable'].indexOf(code) >= 0) { this.event({ type: 'error', code }); this.disconnect(); return; }
        if (q?.type === 'command' && this.pending?.command.operationId === q.operation) {
            const pending = this.pending!; this.logCommand('command_reject', pending.command, 'rejected', code);
            this.pending = undefined; if (pending.command.kind === 'shot') this.event({ type: 'shot-rejected', operationId: pending.command.operationId, code }); pending.reject(new Error(code));
        }
        // Internal result UI owns this optional lookup's failure. Host-initiated
        // queries retain their existing error events; no wire/Native API changes.
        if (q?.type === 'result' && q.onResultError) { q.onResultError(); return; }
        this.event({ type: 'error', code });
        if (code === 'stale_state' || code === 'operation_expired') {
            if (this.seat >= 0) this.send('sync', { roomId: this.config.roomId });
            else this.send('watch', { roomId: this.config.roomId });
            // An unseated joiner receives the latest state after the error.
        }
        else if (q && ['sync', 'watch'].indexOf(q.type) >= 0 || q?.type === 'command' && !this.room) { this.setConnection('error'); this.detach(); }
    }
    private resendPending(): void {
        if (this.pending && !this.busyRetry && !Array.from(this.requests.values()).some(q => q.operation === this.pending!.command.operationId)) {
            if (this.pending.attempts > 0) this.logCommand('command_retry', this.pending.command, 'retrying', undefined, this.pending.attempts + 1);
            this.pending.attempts++;
            const pending = this.pending;
            const sent = this.send('command', { command: pending.command }, pending.command.operationId);
            if (sent && pending.command.kind === 'shot' && pending.command.shot && pending.shotRoom && !pending.predictionStarted) {
                pending.predictionStarted = true;
                this.event({ type: 'shot-started', ticket: { operationId: pending.command.operationId, room: pending.shotRoom, shot: { ...pending.command.shot } } });
            }
        }
    }
    command(kind: string, payload: Payload = {}): Promise<void> {
        if (this.config.module === 'lobby-probe' && (['join','leave'].indexOf(kind) < 0)) return Promise.reject(new Error('capability_unsupported'));
        const captain = this.room?.seats.findIndex((user, index) => !!user && !this.room?.departed?.[index]) ?? -1;
        const mayEnd = kind === 'end_match' && captain >= 0 && this.room?.seats[captain] === this.userId;
        if (this.dead || !this.authenticated || !this.socket || this.socket.readyState !== 1 || !this.room || this.pending || this.seat < 0 && kind !== 'join' && !mayEnd) return Promise.reject(new Error('not_ready'));
        if (this.connection !== 'connected') return Promise.reject(new Error('not_ready'));
        if (!(['join', 'ready', 'start', 'shot', 'place', 'resign', 'leave', 'rematch', 'end_match'].indexOf(kind) >= 0)) return Promise.reject(new Error('invalid_command'));
        if (kind === 'shot') {
            const shot = payload.shot;
            if (this.room.phase !== 'aim' || this.room.snapshot?.rules.turn !== this.seat || !shot ||
                ![shot.dx, shot.dy, shot.power, shot.top, shot.side].every(Number.isFinite) || Math.hypot(shot.dx, shot.dy) < 1e-10 ||
                Math.max(Math.abs(shot.dx), Math.abs(shot.dy)) > 1e6 || shot.power < .02 || shot.power > 1 || shot.top ** 2 + shot.side ** 2 > 1.000000001) return Promise.reject(new Error('invalid_command'));
        }
        if (kind === 'shot' || kind === 'leave' || kind === 'resign' || kind === 'end_match') this.hideCue();
        const command: Command = { roomId: this.config.roomId, matchId: this.room.matchId, operationId: `${this.room.matchId}.${operationUUID()}`, expectedRevision: this.room.revision, turnId: this.room.turnId, kind, ...payload };
        this.logCommand('command_submit', command, 'submitted');
        return new Promise((resolve, reject) => { this.busyAttempts = 0; this.pending = { command, attempts: 0, resolve, reject, shotRoom: kind === 'shot' ? this.room : undefined }; this.resendPending(); });
    }
    /** Explicit departure waits for an in-flight command and its fresh state.
     * The host owns the bounded wait; destroying rejects all remaining work. */
    leave(): Promise<'left' | 'already_out'> {
        if (this.leavePending) return this.leavePending;
        const perform = async (): Promise<'left' | 'already_out'> => {
            const pending = this.pending;
            if (pending) await new Promise<void>(resolve => {
                const accepted = pending.resolve, rejected = pending.reject;
                pending.resolve = () => { accepted(); resolve(); };
                pending.reject = error => { rejected(error); resolve(); };
            });
            if (this.dead || !this.authenticated || this.connection !== 'connected' || !this.room) throw new Error('not_ready');
            if (this.room.revision < this.lastAcknowledgedRevision) {
                await new Promise<void>((resolve, reject) => {
                    this.authorityWaiters.push({ minimum: this.lastAcknowledgedRevision, resolve, reject });
                    this.synchronize();
                });
            }
            if (this.dead || this.connection !== 'connected' || !this.room) throw new Error('not_ready');
            if (this.seat < 0) return 'already_out';
            await this.command('leave');
            return 'left';
        };
        const result = perform().then(value => { this.leavePending = undefined; return value; },
            error => { this.leavePending = undefined; throw error; });
        this.leavePending = result;
        return result;
    }
    updateToken(token: string): void {
        if (this.dead) return;
        if (typeof token !== 'string' || !token || token.length > 2048) {
            this.log({ event: 'credential_renewal', result: 'rejected', reason: 'invalid_token' });
            this.event({ type: 'error', code: 'invalid_token' }); return;
        }
        this.config.token = token;
        this.renewingCredential = true;
        this.log({ event: 'credential_renewal', result: 'submitted' });
        if (this.unsupported) {
            this.log({ event: 'credential_renewal', result: 'rejected', reason: 'unsupported_game_version' });
            this.renewingCredential = false; return;
        }
        // A new socket fences queued pushes/ACKs belonging to the previous ticket.
        const preservePresentation = this.connection === 'connected' && !!this.room;
        clearTimeout(this.renewal); this.detach(); this.connect(preservePresentation);
    }
    synchronize(): void {
        if (this.dead || this.connection === 'left' || this.unsupported) return;
        if (this.authenticated && this.socket?.readyState === 1) this.send(this.seat >= 0 ? 'sync' : 'watch', { roomId: this.config.roomId }); else { this.connection = 'connecting'; this.connect(); }
    }
    queryResult(matchId: string, onResultError?: () => void): void {
        if (!idValid(matchId) || this.dead || !this.authenticated || this.connection !== 'connected') throw new Error('not_ready');
        this.send('result', {roomId:this.config.roomId, matchId}, undefined, onResultError);
    }
    private logCommand(event: 'command_submit' | 'command_retry' | 'command_ack' | 'command_reject', command: Command,
        result: string, reason?: string, attempt?: number): void {
        const params: Record<string, unknown> = {};
        if (command.ready !== undefined) params.ready = command.ready;
        if (command.shot) Object.assign(params, { directionX: command.shot.dx, directionY: command.shot.dy,
            power: command.shot.power, spinTop: command.shot.top, spinSide: command.shot.side });
        if (command.placement) Object.assign(params, { x: command.placement.x, y: command.placement.y });
        if (attempt !== undefined) params.attempt = attempt;
        this.log({ event, matchId: command.matchId, revision: command.expectedRevision, turnId: command.turnId,
            seat: this.seat, operationId: command.operationId, command: command.kind as OperationLogCommand,
            result, reason, params });
    }
    private logResult(result?: AuthorityResult): void {
        if (!result || this.loggedResults.has(result.matchId)) return;
        this.loggedResults.add(result.matchId);
        // Historical results have no seat/turn context in the current room. For
        // this match, participants preserve player identity after a seat is vacated.
        const room = this.room?.matchId === result.matchId ? this.room : undefined;
        const players = room?.participants?.some(Boolean) ? room.participants : room?.seats;
        const winner = players?.indexOf(result.winner);
        const winnerSeat = result.status === 'cancelled' ? -1 : winner !== undefined && winner >= 0 ? winner : undefined;
        this.log({ event: 'match_result', matchId: result.matchId, revision: room?.revision,
            turnId: room?.turnId, seat: room ? this.seat : undefined, result: result.reason,
            params: { outcome: result.reason, winnerSeat } });
    }
    destroy(exit = true): void {
        this.hideCue(); this.remoteCue.clear();
        if (this.dead) return;
        this.dead = true; this.connection = 'destroyed'; clearTimeout(this.timer); clearTimeout(this.renewal); clearTimeout(this.busyRetry); this.detach(exit);
        this.pending?.reject(new Error('session_destroyed')); this.pending = undefined;
        for (const waiter of this.authorityWaiters) waiter.reject(new Error('session_destroyed'));
        this.authorityWaiters = [];
    }
}
