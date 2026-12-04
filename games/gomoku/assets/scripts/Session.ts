import { BoardTap, StateStore, Settlement, Growth, validRoom } from './State';

export type Config = { hostContract: 2; environment: string; appId: string; mgId: string; module: 'gomoku';
 endpoint: string; roomId: string; instanceId?: string; token: string; sessionId: string; clientId: string; generation: number; expectedUserId: string };
export type Socket = { readyState: number; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null;
    onclose: (() => void) | null; onerror: (() => void) | null; send(data: string): void; close(): void };
export function validateConfig(c: Config): void {
    // Native JSB does not provide the browser URL constructor.
    const endpoint = /^(wss?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?\/v2\/ws$/.exec(c.endpoint);
    if (!endpoint || endpoint[1] === 'ws' && !['localhost', '127.0.0.1', '[::1]'].includes(endpoint[2]) ||
        endpoint[3] && (Number(endpoint[3]) < 1 || Number(endpoint[3]) > 65535) || !c.token || c.token.length > 2048 ||
        !/^[A-Za-z0-9_.-]{1,128}$/.test(c.roomId) || c.hostContract !== 2 || c.module !== 'gomoku' ||
        !['test', 'prod'].includes(c.environment) || !/^[1-9][0-9]{0,18}$/.test(c.mgId) ||
        ![c.appId,c.sessionId,c.clientId,c.expectedUserId].every(v => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(v)) ||
        !Number.isSafeInteger(c.generation) || c.generation < 1 || c.instanceId !== undefined && !/^[1-9][0-9]{0,63}$/.test(c.instanceId)) throw Error('invalid_configuration');
}
function uuid(): string {
    const bytes = new Uint8Array(16);
    const source = (globalThis as unknown as {crypto?: Crypto}).crypto;
    if (source) source.getRandomValues(bytes);
    else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
type Pending = { command: Record<string, unknown>; resolve: () => void; reject: (e: Error) => void; acceptedRevision?: number };
export type SessionEvent = { type: string; value?: unknown };
export class Session {
    readonly state = new StateStore();
    userId = '';
    connected = false;
    private socket?: Socket;
    private dead = false;
    private terminal = false;
    private sequence = 0;
    private generation = 0;
    private offset = 0;
    private pending?: Pending;
    private leavePending?: Promise<'left' | 'already_out'>;
    private reconnect?: ReturnType<typeof setTimeout>;
    private renewal?: ReturnType<typeof setTimeout>;
    private heartbeat?: ReturnType<typeof setInterval>;
    private retry?: ReturnType<typeof setTimeout>;
    private initial = true;
    private authenticated = false;
    private commandRequests = new Set<string>();
    constructor(readonly config: Config, private emit: (e: SessionEvent) => void,
        private create: (url: string) => Socket = url => new WebSocket(url) as unknown as Socket) { validateConfig(config); }
    serverNow(): number { return Date.now() + this.offset; }
    seat(): number { return this.state.room?.seats.findIndex(s => s?.userId === this.userId) ?? -1; }
    start(): void {
        if (this.dead || this.terminal) return;
        if (this.socket) {
            this.socket.onopen = this.socket.onmessage = this.socket.onclose = this.socket.onerror = null;
            this.socket.close();
        }
        clearTimeout(this.reconnect); this.connected = false; this.authenticated = false; this.initial = true;
        const generation = ++this.generation;
        this.emit({ type: 'connection', value: 'connecting' });
        const socket = this.create(this.config.endpoint); this.socket = socket;
        socket.onopen = () => { if (generation === this.generation && !this.dead) this.authenticate(); };
        socket.onmessage = e => { if (generation === this.generation && !this.dead) this.receive(e.data); };
        const lost = () => {
            if (generation !== this.generation || this.dead) return;
            socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; socket.close();
            this.connected = false; clearInterval(this.heartbeat); clearTimeout(this.retry);
            this.emit({ type: 'connection', value: 'reconnecting' });
            if (!this.terminal) this.reconnect = setTimeout(() => this.start(), 1000);
        };
        socket.onclose = lost; socket.onerror = lost;
    }
    private send(type: string, fields: Record<string, unknown> = {}): void {
        if (this.socket?.readyState === 1) {
            const requestId = `g-${++this.sequence}`;
            if (type === 'command') this.commandRequests.add(requestId);
            this.socket.send(JSON.stringify({ type, requestId, hostContract: 2, ...fields }));
        }
    }
    private authenticate(): void { this.send('auth', { token: this.config.token, sessionId: this.config.sessionId, clientId: this.config.clientId }); }
    private receive(json: string): void {
        if (json.length > 256 * 1024) { this.destroy(); return; }
        let m: any; try { m = JSON.parse(json); } catch { return; }
        if (m.protocol !== 2 || m.hostContract !== 2 || !Number.isFinite(m.serverTimeMs)) return;
        this.offset = m.serverTimeMs - Date.now();
        switch (m.type) {
        case 'authenticated':
            if (m.userId !== this.config.expectedUserId || m.roomId !== this.config.roomId || !Number.isSafeInteger(m.expiresAt) || m.expiresAt <= this.serverNow()) { this.destroy(); return; }
            this.authenticated = true;
            this.userId = m.userId;
            // After credential expiry the room may be unchanged. Accept that
            // same-revision sync as a new connection baseline, or input stays
            // permanently disabled despite a successful renewal.
            if (!this.connected) this.initial = true;
            clearTimeout(this.renewal); this.renewal = setTimeout(() => this.emit({ type: 'credential-required' }), Math.max(0, (m.expiresAt - this.serverNow()) - Math.min(60000, (m.expiresAt - this.serverNow()) / 3)));
            this.send('watch', { roomId: this.config.roomId }); this.send('growth_get'); this.send('settlements_get');
            clearInterval(this.heartbeat); this.heartbeat = setInterval(() => { this.send('sync', { roomId: this.config.roomId }); this.send('growth_get'); }, 20000);
            break;
        case 'state': {
            if (!this.authenticated || !validRoom(m.state) || m.state.roomId !== this.config.roomId || this.config.instanceId && m.state.instanceId !== this.config.instanceId) return;
            this.config.instanceId = m.state.instanceId;
            const first = this.initial;
            const events = this.state.mergeRoom(m.state, m.state.instanceId, first);
            if (events !== undefined || first && validRoom(m.state) && m.state.roomId === this.config.roomId && m.state.instanceId === this.config.instanceId && this.state.room && m.state.revision === this.state.room.revision) {
                this.initial = false; this.connected = true;
                if (first) this.emit({ type: 'connection', value: 'connected' });
                this.emit({ type: 'state', value: { events: events ?? [], initial: first } });
                this.completePending();
                if (this.pending && first) this.resend();
                if (this.pending && Number(this.pending.command.expectedRevision) < m.state.revision) {
                    // A committed state is not a receipt. Retry the original ID
                    // to distinguish our own commit from another transition.
                    clearTimeout(this.retry); this.retry = setTimeout(() => this.resend(), 200);
                }
            }
            break;
        }
        case 'ack':
            if (this.pending && this.pending.command.operationId === m.ack?.operationId && Number.isSafeInteger(m.ack.acceptedRevision)) {
                clearTimeout(this.retry); this.pending.acceptedRevision = m.ack.acceptedRevision; this.completePending();
                if (this.pending) { this.send('sync', { roomId: this.config.roomId }); this.retry = setTimeout(() => this.resend(), 2000); }
            }
            break;
        case 'growth': if (this.state.mergeGrowth(m.growth as Growth)) this.emit({ type: 'growth', value: this.state.growth }); break;
        case 'settlement': this.emit({ type: 'settlement', value: m.settlement as Settlement }); break;
        case 'settlements': this.emit({ type: 'settlements', value: m.matchIds }); break;
        case 'result': this.emit({ type: 'result', value: m.result }); break;
        case 'error':
            if (m.code === 'unauthenticated' || m.code === 'needs_auth') { this.connected = false; this.authenticated = false; this.terminal = true; this.emit({ type: 'credential-required' }); return; }
            if (m.code === 'game_closed') { this.terminal = true; this.connected = false; }
            if (m.code === 'temporarily_unavailable') { this.send('sync', { roomId: this.config.roomId }); return; }
            if (this.pending && this.commandRequests.has(m.requestId)) { const p = this.pending; this.pending = undefined; this.commandRequests.clear(); clearTimeout(this.retry); p.reject(Error(m.code)); this.send('sync', { roomId: this.config.roomId }); }
            this.emit({ type: 'error', value: m.code }); break;
        }
    }
    command(kind: string, fields: Record<string, unknown> = {}): Promise<void> {
        const r = this.state.room;
        if (this.dead || !this.connected || !r || this.pending) return Promise.reject(Error('not_ready'));
        const command = { roomId: r.roomId, instanceId: r.instanceId, matchId: r.matchId,
            operationId: `${r.matchId}.${uuid()}`, expectedRevision: r.revision, turnId: r.turn?.turnId ?? 0, kind, ...fields };
        return new Promise((resolve, reject) => { this.pending = { command, resolve, reject }; this.resend(); });
    }
    /** Keeps a host departure behind the current receipt/state fence. */
    leave(): Promise<'left' | 'already_out'> {
        if (this.leavePending) return this.leavePending;
        const perform = async (): Promise<'left' | 'already_out'> => {
            const pending = this.pending;
            if (pending) await new Promise<void>(resolve => {
                const accepted = pending.resolve, rejected = pending.reject;
                pending.resolve = () => { accepted(); resolve(); };
                pending.reject = error => { rejected(error); resolve(); };
            });
            if (this.dead || !this.connected || !this.state.room) throw Error('not_ready');
            if (this.seat() < 0) return 'already_out';
            await this.command('leave');
            return 'left';
        };
        this.leavePending = perform().finally(() => { this.leavePending = undefined; });
        return this.leavePending;
    }
    private resend(): void {
        if (!this.pending || !this.connected) return;
        this.send('command', { command: this.pending.command });
        clearTimeout(this.retry); this.retry = setTimeout(() => this.resend(), 2000);
    }
    private completePending(): void {
        const p = this.pending;
        if (p?.acceptedRevision && this.state.room && this.state.room.revision >= p.acceptedRevision) {
            clearTimeout(this.retry); this.pending = undefined; this.commandRequests.clear(); p.resolve();
        }
    }
    async tap(intent: BoardTap): Promise<void> {
        const r = this.state.room;
        const seat = this.seat();
        if (r?.phase !== 'turn' || !r.turn || seat !== r.turn.seat) throw Error('opponent_turn');
        if (r.roomId !== intent.roomId || r.instanceId !== intent.instanceId || r.matchId !== intent.matchId ||
            r.turn.turnId !== intent.turnId || r.seats[seat]?.membershipId !== intent.membershipId) throw Error('stale_state');
        const point = { row: intent.row, column: intent.column };
        if (intent.kind === 'confirm') {
            const selected = r.selection;
            if (selected?.selectionId !== intent.selectionId || selected.row !== point.row || selected.column !== point.column) throw Error('stale_state');
            await this.command('commit_move', { ...point, selectionId: intent.selectionId });
        } else await this.command('select', point);
    }
    updateToken(token: string): void {
        if (this.dead || !token || token.length > 2048) return;
        this.config.token = token;
        this.terminal = false;
        clearTimeout(this.renewal);
        clearTimeout(this.retry);
        clearInterval(this.heartbeat);
        if (this.socket?.readyState === 1) {
            // An open socket still needs a fresh authenticated room baseline for the new ticket.
            this.connected = false;
            this.authenticated = false;
            this.authenticate();
        } else this.start();
    }
    synchronize(): void { this.send('sync', { roomId: this.config.roomId }); this.send('growth_get'); }
    querySettlement(matchId: string): void { this.send('settlement_get', { matchId }); }
    settlementSeen(matchId: string): void { this.send('settlement_seen', { matchId }); }
    queryGrowth(): void { this.send('growth_get'); }
    destroy(): void {
        if (this.dead) return; this.dead = true; ++this.generation;
        clearTimeout(this.reconnect); clearTimeout(this.renewal); clearTimeout(this.retry); clearInterval(this.heartbeat);
        if (this.pending) this.pending.reject(Error('destroyed')); this.pending = undefined;
        if (this.socket) { this.socket.onopen = this.socket.onclose = this.socket.onmessage = this.socket.onerror = null; this.socket.close(); }
        this.connected = false;
    }
}
