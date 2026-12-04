import type { SoundName } from './GameAudio';
import type { AuthorityRoom } from './AuthorityState';
import { LocalPotStreak } from './LocalPotStreak';

interface ViewState {
    scope: string; turn: number; actor: number; phase: string; breaking: boolean; remaining: number;
    own: boolean; active: boolean[]; version: string; foul: number;
}
interface PendingPot { turn: number; version: string; count: number; legal: boolean }
/** Presentation cues only: no result, timing, score or physics is written back to the game. */
export class GameSoundEvents {
    private previous?: ViewState;
    private pending?: PendingPot;
    private streak = new LocalPotStreak();
    private localStreak = [0, 0];
    private seen = new Set<string>();
    private countdown = '';
    private suspended = false;
    private roomContext = '';
    constructor(private play: (name: SoundName) => unknown) {}

    reset(): void {
        this.previous = this.pending = undefined; this.streak.reset(); this.localStreak = [0, 0];
        this.seen.clear(); this.countdown = this.roomContext = ''; this.suspended = false;
    }
    /** Reconnection/backgrounding establishes a new baseline; old announcements are discarded. */
    suspend(): void {
        this.previous = this.pending = undefined; this.streak.reset(); this.localStreak = [0, 0];
        this.countdown = ''; this.suspended = true;
    }
    private once(key: string, name: SoundName, audible: boolean): void {
        if (this.seen.has(key)) return;
        this.seen.add(key);
        if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value!);
        if (audible) this.play(name);
    }
    private transition(next: ViewState, audible: boolean, freshRack: boolean): void {
        const old = this.previous;
        const settled = next.phase === 'aim' || next.phase === 'placement';
        const rerack = !!old && old.scope === next.scope && old.phase === 'playing' && settled && next.breaking && next.turn !== old.turn;
        if (freshRack || rerack) this.once(`${next.scope}:rack:${next.turn}`, 'rack', audible);
        else if (old && old.scope === next.scope && settled && next.own && old.actor !== next.actor) {
            this.once(`${next.scope}:turn:${next.turn}`, 'you_are_turn', audible);
        }
        if (old && (old.scope !== next.scope || old.turn !== next.turn)) this.countdown = '';
        next.remaining = old && old.scope === next.scope && old.turn === next.turn ? old.remaining : Infinity;
        this.previous = next;
    }
    observeRoom(room: AuthorityRoom, user: string, seat: number, audible: boolean): void {
        const context = `${room.instanceId ?? ''}:${room.id}:${user}:${seat}`;
        const scope = `${context}:${room.matchId}`;
        const old = this.previous;
        const freshRack = !this.suspended && !!old && this.roomContext === context && old.phase === 'waiting' &&
            (room.phase === 'aim' || room.phase === 'placement') && !!room.snapshot?.rules.breaking;
        if (this.roomContext !== context || old?.scope !== scope) { this.pending = undefined; this.streak.reset(); }
        this.roomContext = context; this.suspended = false;
        const rules = room.snapshot?.rules;
        const next: ViewState = { scope, turn: room.turnId, actor: rules?.turn ?? -1, phase: room.phase,
            breaking: rules?.breaking ?? false, remaining: Infinity,
            own: seat >= 0 && rules?.turn === seat && room.seats[seat] === user && !room.departed?.[seat],
            active: room.snapshot?.balls.map(ball => ball.active) ?? [],
            version: room.snapshot?.stateVersion ?? '', foul: rules?.foul ?? 0 };
        // Playing snapshots already contain the next actor. Keep the visible shooter until settlement.
        if (room.phase === 'playing' && old?.scope === scope) next.actor = old.actor;
        const combo = this.streak.observeRoom(room, user, seat);
        if (room.phase === 'playing' && room.trajectory && old && old.scope === scope &&
            (old.phase === 'aim' || old.phase === 'placement') && old.own &&
            room.trajectory.expectedVersion === old.version) {
            const after = room.trajectory.after;
            const ids = new Set(room.trajectory.frames.filter(frame => frame.kind === 'POCKET' && frame.ball > 0 && frame.ball < 16 &&
                old.active[frame.ball] && !after.balls[frame.ball].active && !(frame.ball === 8 && room.trajectory!.respotEight)).map(frame => frame.ball));
            this.pending = { turn: room.turnId, version: after.stateVersion, count: ids.size,
                legal: after.rules.foul === 0 && after.phase === 'AIM' && after.rules.turn === seat };
        }
        if (room.phase === 'aim' && this.pending) {
            const shot = this.pending; this.pending = undefined;
            if (room.turnId === shot.turn + 1 && next.version === shot.version && shot.legal && next.own && !next.foul) {
                if (combo >= 2) this.once(`${scope}:pot:${shot.turn}`, 'combo', audible);
                else if (shot.count >= 2) this.once(`${scope}:pot:${shot.turn}`, 'amazing', audible);
            }
        }
        this.transition(next, audible, freshRack);
    }
    observeLocal(meta: Float64Array, balls: Float64Array, audible: boolean): void {
        const phase = ['waiting', 'aim', 'playing', 'placement', 'finished'][meta[0]] ?? 'waiting';
        const old = this.previous;
        const next: ViewState = { scope: this.roomContext || 'local', turn: meta[9], actor: meta[1], phase,
            breaking: !!meta[7], remaining: meta[14], own: true,
            active: Array.from({ length: 16 }, (_, id) => !!balls[id * 5 + 4]), version: String(meta[8]), foul: meta[5] };
        if (phase === 'playing' && old && old.phase !== 'playing') {
            this.pending = { turn: next.turn, version: '', count: 0, legal: true };
            // Preserve pre-shot active balls until the stroke is settled.
            this.localBefore = old.active.slice(); this.localActor = old.actor;
        }
        if (old?.phase === 'playing' && phase !== 'playing' && this.pending) {
            const actor = this.localActor, count = next.active.filter((active, id) => id > 0 && this.localBefore[id] && !active).length;
            this.pending = undefined;
            const legal = phase === 'aim' && actor === next.actor && !next.foul && count > 0;
            if (legal) {
                this.localStreak[actor]++;
                if (this.localStreak[actor] >= 2) this.once(`${next.scope}:pot:${next.turn}`, 'combo', audible);
                else if (count >= 2) this.once(`${next.scope}:pot:${next.turn}`, 'amazing', audible);
            } else this.localStreak = [0, 0];
        }
        this.transition(next, audible, !this.suspended && old?.phase === 'waiting' && phase !== 'waiting' && phase !== 'finished' && next.breaking);
        this.suspended = false;
        if (phase === 'finished' && meta[4] >= 0) this.presentResult(`local:${meta[8]}`, 'win', audible);
        this.tick(meta[14], audible);
    }
    private localBefore: boolean[] = [];
    private localActor = 0;
    tick(remaining: number, audible: boolean): void {
        const state = this.previous;
        if (!state || !Number.isFinite(remaining)) return;
        const key = `${state.scope}:${state.turn}`;
        if (state.own && (state.phase === 'aim' || state.phase === 'placement') && remaining > 0 && remaining <= 7.5 &&
            state.remaining > 7.5 && this.countdown === key) this.once(`${key}:clock`, 'clock', audible);
        this.countdown = key; state.remaining = remaining;
    }
    presentResult(match: string, outcome: 'win' | 'loss' | 'spectator', audible: boolean): void {
        if (outcome !== 'spectator') this.once(`result:${match}`, outcome === 'win' ? 'win' : 'lose', audible);
    }
}
