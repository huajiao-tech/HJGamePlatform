import { Config as NetworkConfig, validateConfig as validateNetworkConfig } from './Session';

export interface PlatformContext {
    generation: number; environment: string; appId: string; mgId: string;
    roomId: string; userId: string; sessionId: string;
}
export interface PlatformActions {
    load(config: NetworkConfig): void;
    ticket(token: string): void;
    command(kind: string, payload: any): void;
    sync(): void;
    destroy(): void;
}
const keys: (keyof PlatformContext)[] = ['generation','environment','appId','mgId','roomId','userId','sessionId'];
/** Private native bridge. Only a new generation may replace a destroyed load. */
export class PlatformBridge {
    context?: PlatformContext;
    private latest = 0;
    constructor(private actions: PlatformActions) {}
    dispatch = (raw: unknown): boolean => {
        try {
            const message: any = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!message || message.schema !== 2 || Object.keys(message).some(k => (['schema','type','context','payload'].indexOf(k) < 0))) return false;
            const c = message.context, p = message.payload;
            if (!c || keys.some(k => c[k] === undefined) || Object.keys(c).length !== keys.length || !p || typeof p !== 'object' || Array.isArray(p)) return false;
            if (message.type === 'load') {
                validateNetworkConfig(p);
                if (this.context || c.generation <= this.latest || keys.some(k => c[k] !== p[k === 'userId' ? 'expectedUserId' : k])) return false;
                this.context = { ...c }; this.latest = c.generation;
                try { this.actions.load({ ...p }); }
                catch { try { this.actions.destroy(); } finally { this.context = undefined; } return false; }
                return true;
            }
            if (!this.context || keys.some(k => c[k] !== this.context![k])) return false;
            switch (message.type) {
                case 'ticket':
                    if (Object.keys(p).sort().join(',') !== 'expire_date,token' || typeof p.token !== 'string' || !p.token || p.token.length > 2048 || !Number.isSafeInteger(p.expire_date) || p.expire_date <= 0) return false;
                    this.actions.ticket(p.token); return true;
                case 'command':
                    if (!p.payload || typeof p.payload !== 'object' || Array.isArray(p.payload)) return false;
                    if (typeof p.name === 'string') {
                        const input = p.payload;
                        switch (p.name) {
                            case 'app_common_self_in':
                                if (typeof input.isIn !== 'boolean' || input.seatIndex !== undefined && input.seatIndex !== -1 || input.teamId !== undefined && input.teamId !== 1) return false;
                                this.actions.command(input.isIn ? 'join' : 'leave', {}); return true;
                            case 'app_common_self_ready':
                                if (typeof input.isReady !== 'boolean') return false;
                                this.actions.command('ready', { ready: input.isReady }); return true;
                            case 'app_common_self_playing':
                                if (input.isPlaying !== true || input.reportGameInfoExtras) return false;
                                this.actions.command('start', {}); return true;
                            default: return false;
                        }
                    }
                    if (Object.keys(p).sort().join(',') !== 'kind,payload' || (['join','leave','ready','start','select','commit_move','cancel_autoplay','kick','end_game'].indexOf(p.kind) < 0)) return false;
                    this.actions.command(p.kind, p.payload); return true;
                case 'sync': if (Object.keys(p).length) return false; this.actions.sync(); return true;
                case 'destroy':
                    if (Object.keys(p).length) return false;
                    try { this.actions.destroy(); } finally { this.context = undefined; } return true;
                default: return false;
            }
        } catch { return false; }
    };
    event(data: Record<string, unknown>): Record<string, unknown> | undefined {
        return this.context ? { ...data, schema: 2, ...this.context } : undefined;
    }
}
