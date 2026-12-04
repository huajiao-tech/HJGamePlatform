export type Point = { row: number; column: number };
export type Seat = { userId: string; membershipId: string; color: 'white' | 'black'; captain: boolean; ready: boolean;
    profile?: { nickname: string; avatarUrl: string }; autoplay: { enabled: boolean; count: number }; expiresAtMs: number };
export type Result = { matchId: string; status: 'completed' | 'cancelled'; reason: string; winnerSeat?: number; loserSeat?: number;
    winningLine?: Point[]; matchEndedAtMs: number; participants: { userId: string; membershipId?: string; color: string; profile?: Seat['profile'] }[] };
export type Room = { schema: 1; gameId: 'gomoku'; roomId: string; instanceId: string; matchId: string; revision: number;
    phase: 'waiting' | 'starting' | 'turn' | 'closed'; seats: (Seat | null)[]; board: number[]; moveCount: number;
    openingEndsAtMs: number; turnSequence: number; turn: null | { turnId: number; seat: number; mode: 'manual' | 'autoplay'; startedAtMs: number; deadlineAtMs: number };
    selection: null | (Point & { selectionId: string; seat: number; commitAtMs: number });
    lastMove: null | (Point & { number: number; seat: number; source: string }); result: Result | null;
    events: { id: number; kind: string; seat: number; atMs: number; membershipId?: string }[] };
export type Growth = { growthVersion: number; lifetimeTrophies: number; rank: string; level: number; stars: number; starProgress: number;
    starRequired: number; maxRank: boolean; businessDate: string; todayEarned: number; dailyLimit: number; bucketVersion: number };
export type Settlement = { status: 'pending' | 'settled'; settlementId?: string; matchId: string; baseReward: number; grantedReward: number;
    limitedReward: number; businessDate: string; reason: string; afterTrophies: number; growthVersion: number };
export function validRoom(value: unknown): value is Room {
    const r = value as Room;
    if (!r || r.schema !== 1 || r.gameId !== 'gomoku' || !Number.isSafeInteger(r.revision) || r.revision < 1 ||
        typeof r.matchId !== 'string' || !/^m-[a-f0-9]{32}$/.test(r.matchId) || !Array.isArray(r.board) || r.board.length !== 225 ||
        !r.board.every(v => v === 0 || v === 1 || v === 2) || !Array.isArray(r.seats) || r.seats.length !== 2 ||
        !['waiting', 'starting', 'turn', 'closed'].includes(r.phase) || !Array.isArray(r.events)) return false;
    if (r.phase === 'turn' && (!r.turn || ![0, 1].includes(r.turn.seat) || !Number.isSafeInteger(r.turn.turnId) || !Number.isFinite(r.turn.deadlineAtMs))) return false;
    return r.seats.every(s => !s || typeof s.userId === 'string' && typeof s.membershipId === 'string' && !!s.autoplay);
}
export class StateStore {
    room?: Room;
    growth?: Growth;
    private eventBaseline = 0;
    mergeRoom(r: unknown, instance: string, initial = false): Room['events'] | undefined {
        if (!validRoom(r) || r.instanceId !== instance || this.room && r.revision <= this.room.revision) return undefined;
        const events = initial || !this.room ? [] : r.events.filter(e => e.id > this.eventBaseline);
        this.eventBaseline = Math.max(this.eventBaseline, r.revision); this.room = r;
        return events;
    }
    mergeGrowth(g: Growth): boolean {
        if (!g || !Number.isSafeInteger(g.growthVersion) || !Number.isSafeInteger(g.lifetimeTrophies) || g.lifetimeTrophies < 0) return false;
        const old = this.growth;
        if (old && (g.growthVersion < old.growthVersion || g.businessDate < old.businessDate ||
            g.businessDate === old.businessDate && g.bucketVersion < old.bucketVersion)) return false;
        this.growth = g; return true;
    }
}
export function shouldCancelAutoplay(room: Room | undefined, seat: number): boolean {
    return room?.phase === 'turn' && seat >= 0 && room.seats[seat]?.autoplay.enabled === true;
}
export function boardPoint(x: number, y: number, size: number): Point | undefined {
    const origin = size * 36 / 1204, span = size * 1131 / 1204, step = span / 14;
    const column = Math.round((x + size / 2 - origin) / step), row = Math.round((size / 2 - y - size * 37 / 1204) / step);
    if (row < 0 || row > 14 || column < 0 || column > 14) return undefined;
    if (Math.abs(x + size / 2 - origin - column * step) > step * .48 || Math.abs(size / 2 - y - size * 37 / 1204 - row * step) > step * .48) return undefined;
    return { row, column };
}

type BoardTapScope = { roomId: string; instanceId: string; matchId: string; turnId: number; membershipId: string };
export type BoardPress = BoardTapScope & { selection: (Point & { selectionId: string }) | null; confirmAtStart: boolean };
export type BoardTap = BoardTapScope & Point & ({ kind: 'select' } | { kind: 'confirm'; selectionId: string });
function inConfirmationCenter(point: Point, x: number, y: number, size: number): boolean {
    const step = size * 1131 / 1204 / 14;
    const cx = -size / 2 + size * (36 + point.column * 1131 / 14) / 1204;
    const cy = size / 2 - size * (37 + point.row * 1131 / 14) / 1204;
    return Math.hypot(x - cx, y - cy) <= step / 4;
}
export function beginBoardPress(room: Room | undefined, seat: number, x: number, y: number, size: number): BoardPress | undefined {
    if (room?.phase !== 'turn' || !room.turn || room.turn.seat !== seat || room.turn.mode !== 'manual' || !room.seats[seat]) return;
    const selection = room.selection && room.selection.seat === seat
        ? { row: room.selection.row, column: room.selection.column, selectionId: room.selection.selectionId } : null;
    return { roomId: room.roomId, instanceId: room.instanceId, matchId: room.matchId, turnId: room.turn.turnId,
        membershipId: room.seats[seat]!.membershipId, selection,
        confirmAtStart: !!selection && inConfirmationCenter(selection, x, y, size) };
}
export function endBoardPress(press: BoardPress, x: number, y: number, size: number): BoardTap | undefined {
    const point = boardPoint(x, y, size); if (!point) return;
    const { roomId, instanceId, matchId, turnId, membershipId, selection } = press;
    const scope = { roomId, instanceId, matchId, turnId, membershipId };
    if (selection?.row === point.row && selection.column === point.column) {
        if (!press.confirmAtStart || !inConfirmationCenter(selection, x, y, size)) return;
        return { ...scope, ...point, kind: 'confirm', selectionId: selection.selectionId };
    }
    return { ...scope, ...point, kind: 'select' };
}
