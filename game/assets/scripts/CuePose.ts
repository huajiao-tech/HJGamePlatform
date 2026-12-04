import { opaqueID } from './PlatformIdentity';
import { AuthorityRoom } from './AuthorityState';

export interface CueInput {
    matchId: string; revision: number; turnId: number; seq: number;
    dx: number; dy: number; pullback: number; visible: boolean;
}
export interface CuePose extends CueInput { userId: string; clientId: string; streamId: string }
export const CUE_TTL_MS = 1500;
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
export function validCue(c: any): c is CuePose {
    const id = (v: unknown): boolean => typeof v === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(v);
    return !!c && id(c.matchId) && opaqueID(c.userId, 200) && id(c.clientId) && id(c.streamId) && positive(c.revision) &&
        positive(c.seq) && Number.isSafeInteger(c.turnId) && c.turnId >= 0 &&
        Number.isFinite(c.dx) && Number.isFinite(c.dy) && Math.abs(c.dx*c.dx+c.dy*c.dy-1) <= .001 &&
        Number.isFinite(c.pullback) && c.pullback >= 0 && c.pullback <= 2 && typeof c.visible === 'boolean';
}
export function matchesCue(c: CueInput, room: AuthorityRoom, now: number): boolean {
    return room.phase === 'aim' && room.deadlineMs > now && c.matchId === room.matchId &&
        c.revision === room.revision && c.turnId === room.turnId;
}
/** Ephemeral presentation only. Never modifies room state or the local aim. */
export class RemoteCue {
    constructor(private readonly enforceSeatSession = true) {}
    private key = '';
    private seq = 0;
    private current?: CuePose;
    private fromAngle = 0;
    private fromPullback = 0;
    private arrived = 0;
    private expires = 0;
    clear(): void { this.key = ''; this.seq = 0; this.current = undefined; }
    observe(room?: AuthorityRoom): void {
        const key = room?.phase === 'aim' ? `${room.matchId}:${room.revision}:${room.turnId}` : '';
        if (key !== this.key) { this.clear(); this.key = key; }
    }
    receive(c: CuePose, room: AuthorityRoom, serverTime: number, now: number): void {
        this.observe(room);
        const actor = room.snapshot?.rules.turn ?? -1;
        if (!validCue(c) || !matchesCue(c,room,now) || actor < 0 || actor > 1 || room.departed?.[actor] ||
            room.seats[actor] !== c.userId || this.enforceSeatSession && room.seatSessions?.[actor] !== c.clientId ||
            c.seq <= this.seq || serverTime + CUE_TTL_MS <= now || serverTime > now + 1000) return;
        const previous = this.sample(room,now);
        this.seq = c.seq;
        this.current = c.visible ? {...c} : undefined;
        this.fromAngle = previous && previous.streamId === c.streamId ? Math.atan2(previous.dy,previous.dx) : Math.atan2(c.dy,c.dx);
        this.fromPullback = previous && previous.streamId === c.streamId ? previous.pullback : c.pullback;
        this.arrived = now; this.expires = serverTime + CUE_TTL_MS;
    }
    sample(room: AuthorityRoom | undefined, now: number): CuePose | undefined {
        this.observe(room);
        const c = this.current;
        if (!c || !room || !matchesCue(c,room,now) || now >= this.expires) return undefined;
        const actor = room.snapshot?.rules.turn ?? -1;
        if (actor < 0 || room.departed?.[actor] || room.seats[actor] !== c.userId || this.enforceSeatSession && room.seatSessions?.[actor] !== c.clientId) return undefined;
        const target = Math.atan2(c.dy,c.dx), delta = Math.atan2(Math.sin(target-this.fromAngle),Math.cos(target-this.fromAngle));
        const t = Math.max(0,Math.min(1,(now-this.arrived)/100)), angle = this.fromAngle + delta*t;
        return {...c,dx:Math.cos(angle),dy:Math.sin(angle),pullback:this.fromPullback+(c.pullback-this.fromPullback)*t};
    }
}
