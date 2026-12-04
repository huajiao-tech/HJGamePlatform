import { AuthorityRoom } from './AuthorityState';

interface AimBaseline {
    turnId: number;
    stateVersion: string;
    actor: number;
    userId: string;
    active: boolean[];
}
interface PendingShot {
    key: string;
    turnId: number;
    actor: number;
    userId: string;
    afterVersion: string;
    retainedTurn: boolean;
    legalPot: boolean;
}

/** Session-local presentation only; never contributes to scores or authority. */
export class LocalPotStreak {
    private scope = '';
    private revision = 0;
    private baseline?: AimBaseline;
    private pending?: PendingShot;
    private streak = 0;

    get count(): number { return this.streak; }

    reset(): void {
        this.scope = '';
        this.revision = this.streak = 0;
        this.baseline = this.pending = undefined;
    }

    /** Returns a notice once, after a known own shot settles, starting at two. */
    observeRoom(room: AuthorityRoom, userId: string, seat: number): number {
        if (!userId || seat < 0 || seat > 1 || room.seats[seat] !== userId || room.departed?.[seat]) {
            this.reset(); return 0;
        }
        const scope = `${room.id}:${room.matchId}:${userId}:${seat}`;
        if (scope !== this.scope) { this.reset(); this.scope = scope; }
        if (room.revision <= this.revision) return 0;
        this.revision = room.revision;
        if (room.phase === 'waiting' || room.phase === 'finished' || !room.snapshot) {
            this.streak = 0; this.baseline = this.pending = undefined; return 0;
        }
        if (room.phase === 'playing') {
            const trajectory = room.trajectory;
            const key = trajectory ? `${scope}:${room.turnId}:${trajectory.operationId}` : '';
            if (this.pending?.key === key) return 0;
            if (this.pending) {
                this.streak = 0; this.baseline = this.pending = undefined; return 0;
            }
            const before = this.baseline;
            // The playing snapshot contains the AFTER turn, not the shooter.
            // A missing pre-shot state cannot be repaired by guessing that turn.
            if (!trajectory || !before || before.turnId !== room.turnId ||
                trajectory.turnId !== String(before.turnId) || trajectory.expectedVersion !== before.stateVersion ||
                room.seats[before.actor] !== before.userId) {
                this.streak = 0; this.baseline = this.pending = undefined; return 0;
            }
            const after = trajectory.after;
            const targetPot = trajectory.frames.some(frame => frame.kind === 'POCKET' &&
                Number.isInteger(frame.ball) && frame.ball > 0 && frame.ball < 16 &&
                before.active[frame.ball] && !after.balls[frame.ball].active);
            this.pending = { key, turnId: room.turnId, actor: before.actor, userId: before.userId,
                afterVersion: after.stateVersion,
                retainedTurn: after.phase === 'AIM' && after.rules.turn === before.actor,
                legalPot: after.rules.foul === 0 && targetPot };
            if (before.userId !== userId) this.streak = 0;
            return 0;
        }

        const rules = room.snapshot.rules;
        const pending = this.pending;
        let notice = 0;
        if (pending) {
            const settled = room.turnId === pending.turnId + 1 && room.snapshot.stateVersion === pending.afterVersion;
            if (settled && room.phase === 'aim' && pending.actor === seat && pending.userId === userId &&
                pending.retainedTurn && pending.legalPot && rules.foul === 0 && rules.turn === seat) {
                ++this.streak;
                if (this.streak >= 2) notice = this.streak;
            } else this.streak = 0;
            this.pending = undefined;
        } else if (this.baseline && (room.turnId !== this.baseline.turnId ||
            room.snapshot.stateVersion !== this.baseline.stateVersion)) {
            // A state jump means at least one unobserved action; do not carry a
            // streak across it even when the same player currently owns the turn.
            this.streak = 0;
        }
        if (room.phase !== 'aim' || rules.turn !== seat || rules.foul !== 0) this.streak = 0;
        this.baseline = room.phase === 'aim' ? { turnId: room.turnId, stateVersion: room.snapshot.stateVersion,
            actor: rules.turn, userId: room.seats[rules.turn], active: room.snapshot.balls.map(ball => ball.active) } : undefined;
        return this.streak >= 2 ? notice : 0;
    }
}
