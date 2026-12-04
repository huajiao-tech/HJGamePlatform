import type { AuthorityResult, AuthorityRoom, PlayerProfile } from './AuthorityState';

export interface ResultCard {
    matchId: string;
    profiles: [PlayerProfile | null, PlayerProfile | null];
    names: [string, string];
    winner: number;
    outcome: 'win' | 'loss' | 'spectator';
}
export interface ResultAction { kind: 'rematch' | 'ready'; matchId: string; ready?: boolean }
interface Players { ids: [string, string]; profiles: [PlayerProfile | null, PlayerProfile | null] }
interface ReturnIntent { source: string; target?: string; ready: boolean; failed: boolean }

/** Local result UI state only. ACKs never manufacture a room phase or a ready check. */
export class ResultFlow {
    card?: ResultCard;
    private room?: AuthorityRoom;
    private user = '';
    private seat = -1;
    private players: Players = { ids: ['', ''], profiles: [null, null] };
    private seen = new Set<string>();
    private deadline = 0;
    private cardNextMatch = '';
    private returned = '';
    private intent?: ReturnIntent;
    private action?: ResultAction;
    private query?: { matchId: string; target: string; players: Players; sent: boolean; deadline: number };
    private notice = '';
    private noticeUntil = 0;

    observe(room: AuthorityRoom, user: string, seat: number, now: number): void {
        const previous = this.room;
        if (previous && (previous.id !== room.id || this.user !== user)) this.clear();
        const changed = !!this.room && this.room.matchId !== room.matchId;
        if (changed && room.phase === 'waiting' && previous!.phase !== 'waiting' && !this.seen.has(previous!.matchId)) {
            this.query = { matchId: previous!.matchId, target: room.matchId, players: this.players, sent: false, deadline: 0 };
        }
        // A result may survive the next waiting room, never an already-started newer game.
        const active = room.phase !== 'waiting' && room.phase !== 'finished';
        if (changed && room.phase !== 'waiting' || active && (this.card || this.intent || this.query)) {
            this.card = undefined; this.intent = undefined; this.action = undefined;
            this.query = undefined; this.returned = ''; this.notice = '';
        }
        if (this.card && changed && room.phase === 'waiting') {
            if (this.cardNextMatch && this.cardNextMatch !== room.matchId) this.card = undefined;
            else this.cardNextMatch = room.matchId;
        }
        if (this.query && (this.query.target !== room.matchId || room.phase !== 'waiting')) this.query = undefined;
        if (changed) this.players = { ids: ['', ''], profiles: [null, null] };
        const ids = room.participants?.some(Boolean) ? room.participants : room.seats;
        const cached = this.players;
        this.players = {
            ids: [...ids] as [string, string],
            profiles: ids.map(id => {
                const index = room.seats.indexOf(id), old = cached.ids.indexOf(id);
                const profile = index >= 0 ? room.profiles?.[index] : undefined;
                return profile ? { ...profile } : old >= 0 ? cached.profiles[old] : null;
            }) as Players['profiles'],
        };
        this.room = room; this.user = user; this.seat = seat;
        if (seat < 0) this.cancelIntent();
        if (this.intent && room.matchId !== this.intent.source) {
            if (!this.intent.target) this.intent.target = room.matchId;
            if (this.intent.target !== room.matchId || room.phase !== 'waiting') this.cancelIntent();
        }
        if (this.action && (this.action.kind === 'rematch' ? room.matchId !== this.action.matchId :
            room.matchId === this.action.matchId && room.phase === 'waiting' && room.ready[seat] === this.action.ready)) {
            this.action = undefined;
        }
        if (this.intent && room.phase === 'waiting' && !this.action && room.ready[seat] === this.intent.ready) this.intent = undefined;
        if (room.phase === 'finished' && room.result) this.accept(room.result, this.players, now);
    }

    private accept(result: AuthorityResult, players: Players, now: number): void {
        if (this.seen.has(result.matchId)) return;
        this.seen.add(result.matchId);
        if (result.status === 'cancelled') {
            this.card = undefined; this.cancelIntent(); this.returned = this.room?.matchId || '';
            const reasons: Record<string, string> = { manual_end: '队长已结束本局', new_instance: '玩法已重新开启',
                engine_mode_mismatch: '玩法已重新开启', play_ended: '玩法已结束' };
            this.showNotice(reasons[result.reason] || '本局已结束', now); return;
        }
        const winner = players.ids.indexOf(result.winner);
        if (winner < 0) return;
        this.deadline = 0;
        this.cardNextMatch = this.room?.matchId !== result.matchId ? this.room?.matchId || '' : '';
        this.card = { matchId: result.matchId, profiles: players.profiles.map(p => p && { ...p }) as Players['profiles'],
            names: players.profiles.map((p, i) => p?.nickname || `玩家 ${i + 1}`) as [string, string], winner,
            outcome: this.user === result.winner ? 'win' : this.user === result.loser ? 'loss' : 'spectator' };
    }

    /** Called only when the view is actually presented. Hiding/resyncing never restarts it. */
    present(now: number): void {
        if (!this.card) return;
        if (!this.deadline) this.deadline = now + 10000;
        if (now >= this.deadline) this.dismiss(false);
    }
    seconds(now: number): number { return this.deadline ? Math.max(0, Math.ceil((this.deadline - now) / 1000)) : 10; }
    dismiss(ready: boolean): void {
        if (!this.card) return;
        const card = this.card; this.card = undefined; this.returned = card.matchId;
        if (card.outcome !== 'spectator' && this.seat >= 0) {
            this.intent = { source: card.matchId, target: this.room?.matchId !== card.matchId ? this.room?.matchId : undefined,
                ready, failed: false };
        }
    }
    chooseReady(ready: boolean): void {
        if (this.seat < 0 || !this.room) return;
        if (this.intent) { this.intent.ready = ready; this.intent.failed = false; }
        else this.intent = { source: this.room.matchId, ready, failed: false };
    }
    retry(): void { if (this.intent) this.intent.failed = false; }
    cancelIntent(): void { this.intent = undefined; this.action = undefined; }
    get transition(): { pendingReady: boolean; failed: boolean; submitting: boolean } | undefined {
        if (!this.room || this.card) return undefined;
        if (this.room.phase === 'finished' && this.returned || this.intent) {
            return { pendingReady: !!this.intent?.ready, failed: !!this.intent?.failed, submitting: !!this.action };
        }
        return undefined;
    }
    nextAction(connected: boolean, busy: boolean): ResultAction | undefined {
        const room = this.room, intent = this.intent;
        if (!connected || busy || !room || !intent || intent.failed || this.action || this.seat < 0) return;
        if (room.phase === 'finished' && room.matchId === intent.source) {
            const captain = room.seats.findIndex((id, i) => !!id && !room.departed?.[i]);
            if (captain !== this.seat) return;
            return this.action = { kind: 'rematch', matchId: room.matchId };
        }
        if (room.phase === 'waiting') {
            if (room.ready[this.seat] === intent.ready) { this.intent = undefined; return; }
            return this.action = { kind: 'ready', matchId: room.matchId, ready: intent.ready };
        }
    }
    rejected(action: ResultAction): boolean {
        if (this.action !== action) return false;
        this.action = undefined;
        if (this.intent) this.intent.failed = true;
        return true;
    }
    takeQuery(connected: boolean, now: number): string | undefined {
        const query = this.query;
        if (!query || !connected || query.sent) return;
        query.sent = true; query.deadline = now + 12000; return query.matchId;
    }
    receiveResult(result: AuthorityResult, now: number): void {
        const query = this.query;
        if (!query || result.matchId !== query.matchId || this.room?.matchId !== query.target || this.room.phase !== 'waiting') return;
        this.query = undefined; this.accept(result, query.players, now);
    }
    queryFailed(now: number, matchId = this.query?.matchId): void {
        if (!this.query?.sent || this.query.matchId !== matchId) return;
        this.seen.add(this.query.matchId); this.query = undefined;
        this.showNotice('本局已结束，暂未获取到结束原因', now);
    }
    noticeText(now: number): string {
        if (this.query?.sent && now >= this.query.deadline) this.queryFailed(now);
        return now < this.noticeUntil ? this.notice : '';
    }
    private showNotice(text: string, now: number): void { this.notice = text; this.noticeUntil = now + 5000; }
    clear(): void {
        this.card = undefined; this.room = undefined; this.user = ''; this.seat = -1;
        this.players = { ids: ['', ''], profiles: [null, null] }; this.seen.clear(); this.deadline = 0;
        this.returned = ''; this.cardNextMatch = ''; this.cancelIntent(); this.query = undefined; this.notice = ''; this.noticeUntil = 0;
    }
}
