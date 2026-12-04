import type { Growth, Result, Room } from './State';

// All scenes use the same game viewport and fit inside the host container.
export const UI = Object.freeze({ width: 720, height: 850, board: 675, boardY: 40,
    backgroundHeight: 720 * 1389 / 642,
    containerBackground: { width: 853, height: 1844 },
    title: { x: 0, y: 142, width: 520, height: 260 },
    lobbyAvatarY: -45, lobbyAvatarSize: 124, lobbyAvatarX: 132,
    lobbyNameY: -135, lobbyHintY: -205,
    lobbyButtonY: -284, hudY: -354, resultButtonY: -258,
    hudVs: { width: 310, height: 136 },
    mvpAvatarY: 278, mvpBannerY: 140,
    opening: { avatarX: 150, avatarY: 255, avatarSize: 175 },
    drawResult: { badgeWidth: 450, badgeHeight: 337.5, redY: 320, blueY: -96, barHeight: 96, avatar: 72, stone: 36 },
    caption: { x: -131, y: 402, width: 420, height: 34 },
    settings: { x: 316, y: 400, icon: 36, backdrop: 50, touch: 58 },
    growthBadge: { x: -310, y: 371, diameter: 72, trophyWidth: 55, trophyHeight: 55,
        trackX: 107, trackY: -7, trackWidth: 134, trackHeight: 17 },
    turnBanner: { y: -228, width: 675, height: 64 },
});
export function growthBadgeVisual(g?: Growth): { level: string; stars: string; progress: string; fraction: number } {
    if (!g) return { level: '同步中', stars: '—', progress: '— / —', fraction: 0 };
    const levels = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    const level = levels[g.level] ? `${levels[g.level]}级` : '—';
    const stars = Number.isInteger(g.stars) && g.stars >= 0 && g.stars <= 3 ? String(g.stars) : '—';
    if (!Number.isSafeInteger(g.starRequired) || g.starRequired <= 0 || !Number.isSafeInteger(g.starProgress) || g.starProgress < 0)
        return { level, stars, progress: '— / —', fraction: 0 };
    // The service keeps accumulating total trophies at the highest rank, but
    // returns zero starProgress. That is a completed bar, not a new empty star.
    const current = g.maxRank ? g.starRequired : Math.min(g.starProgress, g.starRequired);
    return { level, stars, progress: `${current} / ${g.starRequired}`, fraction: current / g.starRequired };
}
// Actual PTS: MVP mask 2.367 s, portrait 2.72 s, nameplate 2.82–3.2 s;
// result onset is obscured by an OS screenshot. Keep 5.85 s as its estimate.
export const FX = Object.freeze({ lineEnd: 2.4, mvpEnd: 5.4, resultAt: 5.85, mvpSoundAt: 2.43, resultSoundAt: 5.72,
    turnDuration: 1.25, openingDuration: 1.2 });
// IDs correspond to the generated cue inventory in config/gomoku/audio-assets.json.
export function roomEventSounds(kind: string, seat: number, room: Room, now: number): number[] {
    if (['joined', 'left', 'kicked'].includes(kind) || kind === 'ready' && room.seats[seat]?.ready) return [1];
    if (kind === 'started') {
        const age = now - (room.openingEndsAtMs - FX.openingDuration * 1000);
        // The old >950ms-remaining check silently dropped VS after only 250ms.
        // Allow a fresh opening, but never replay one after its phase or on an old snapshot.
        return room.phase === 'starting' && age >= 0 && age < 700 ? [1,3] : [1];
    }
    if (kind === 'selected') return [10];
    if (kind === 'move') return [2];
    return [];
}
export function resultSoundId(result: Result, userId: string): number | undefined {
    if (isDrawResult(result)) return 9;
    const seat = result.participants.findIndex(p => p.userId === userId);
    return seat < 0 ? undefined : seat === result.winnerSeat ? 8 : 7;
}
export function countdownVisual(startedAt: number, deadline: number, now: number): { seconds: number; remaining: number; elapsed: number; boundary: number } {
    const duration = deadline - startedAt;
    const left = Math.max(0, deadline - now);
    const remaining = duration > 0 ? Math.max(0, Math.min(1, left / duration)) : 0;
    return { seconds: Math.max(0, Math.ceil(Math.min(left, Math.max(0,duration)) / 1000)), remaining,
        elapsed: 1 - remaining, boundary: Math.PI / 2 - Math.PI * 2 * (1 - remaining) };
}
export class EffectAudioGate {
    private match = '';
    private consumed = new Set<string>();
    poll(match: string, age: number, playback: boolean): ('mvp' | 'result')[] {
        if (this.match !== match) { this.match=match;this.consumed.clear(); }
        const due: ('mvp' | 'result')[]=[];
        for (const [event, at] of [['mvp',FX.mvpSoundAt],['result',FX.resultSoundAt]] as const) if (age>=at && !this.consumed.has(event)) {
            this.consumed.add(event);
            if (playback && age<at+.30) due.push(event);
        }
        return due;
    }
}
export function turnBannerMotion(age: number): { x: number; opacity: number; visible: boolean } {
    const enter = Math.min(1, Math.max(0, age / .18));
    const exit = Math.min(1, Math.max(0, (age - (FX.turnDuration - .15)) / .15));
    return { x: enter < 1 ? -720 * (1 - enter) ** 3 : 720 * exit ** 2,
        opacity: Math.min(1, Math.max(0, (FX.turnDuration - age) / .02)), visible: age >= 0 && age < FX.turnDuration };
}
export function boardTapCue(room: Pick<Room, 'phase' | 'turn'> | undefined, self: number): 'opponent-operating' | undefined {
    return room?.phase === 'turn' && room.turn && self >= 0 && self <= 1 && self !== room.turn.seat ? 'opponent-operating' : undefined;
}
export class TurnCueGate {
    private key = '';
    accept(room: { matchId: string; phase: string; turn: null | { turnId: number; startedAtMs: number } }, initial: boolean, now: number): boolean {
        if (room.phase !== 'turn' || !room.turn) { this.key = ''; return false; }
        const key = `${room.matchId}.${room.turn.turnId}`;
        if (key === this.key) return false;
        this.key = key;
        return !initial && now - room.turn.startedAtMs >= 0 && now - room.turn.startedAtMs < 700;
    }
}
export function mvpMotion(age: number): { portrait: number; banner: number; flash: number; exit: number } {
    const clamp = (x: number) => Math.max(0, Math.min(1, x));
    return { portrait: clamp((age - .27) / .18), banner: clamp((age - .42) / .36),
        flash: age < .36 ? Math.sin(clamp(age / .36) * Math.PI) : 0,
        exit: clamp((FX.mvpEnd - FX.lineEnd - age) / .20) };
}
export function resultBaseReward(result: Result, seat: number): number {
    if (isDrawResult(result)) return 2;
    if (seat === result.winnerSeat) return 3;
    return result.reason === 'autoplay_forfeit' ? 0 : 1;
}
export function resultReason(result: Result): string {
    return result.reason === 'autoplay_forfeit' ? '托管三回合' :
        result.reason === 'active_leave' ? '主动退出' :
        result.reason === 'captain_end_draw' ? '队长结束 · 平局' : result.reason === 'board_full_draw' ? '平局' : '五连获胜';
}
export function isDrawResult(result: Pick<Result, 'reason'>): boolean {
    return result.reason === 'board_full_draw' || result.reason === 'captain_end_draw';
}
export function canEndGame(room: Room | undefined, seat: number): boolean {
    return !!room && (room.phase === 'starting' || room.phase === 'turn') && seat >= 0 && !!room.seats[seat]?.captain;
}
export function avatarInitial(name: string): string {
    return Array.from(name.trim())[0] || '棋';
}
export function resultPhase(age: number, fiveInRow: boolean): 'line' | 'mvp' | 'transition' | 'result' {
    return !fiveInRow || age >= FX.resultAt ? 'result' : age >= FX.mvpEnd ? 'transition' : age >= FX.lineEnd ? 'mvp' : 'line';
}
export function resultTimeline(startedAt: number, now: number, openingDelay: number): { age: number; stage: 'line' | 'mvp' | 'transition' | 'result'; closed: boolean } {
    const age = Math.max(0, (now - startedAt) / 1000);
    return { age, stage: resultPhase(age, openingDelay > 0), closed: age >= openingDelay + 10 };
}
