import { opaqueID } from './PlatformIdentity';
import { SIMULATION_ID } from './SimulationIdentity';
import { isNativeDemoMode } from './simulation/NativeDemo';
/** Game state protocol 2 (WebSocket envelope protocol 2). The server owns phase/revision and all settled results. */
export interface BallPose { id: number; x: number; y: number; z: number; active: boolean; rot: { x: number; y: number; z: number; w: number }; state: number; pocket: number; pocketPathIdx: number }
export interface Versions { protocol: number; physics: number; rules: number; table: number; simulationId: string }
export interface PlayerProfile { nickname: string; avatarUrl: string }
export interface AuthorityResult { matchId: string; winner: string; loser: string; reason: string; status?: 'cancelled' }
export interface Snapshot {
    versions: Versions; stateVersion: string; phase: string;
    rules: { turn: number; group0: number; group1: number; breaking: boolean; winner: number; foul: number; outcome: number };
    balls: BallPose[];
}
export interface TrajectoryFrame { sequence: number; time: number; kind: string; ball: number; other: number; balls: BallPose[]; strength: number; tick: number }
export interface Trajectory { matchId: string; operationId: string; turnId: string; expectedVersion: string; after: Snapshot; frames: TrajectoryFrame[]; duration: number; respotEight: boolean }
export interface AuthorityRoom {
    closed?: boolean; schema: number; versions: Versions; id: string; instanceId?: string; matchId: string; revision: number; turnId: number;
    seats: [string, string]; ready: [boolean, boolean]; phase: 'waiting' | 'aim' | 'placement' | 'playing' | 'finished';
    profiles?: [PlayerProfile | null, PlayerProfile | null];
    participants?: [string, string]; seatSessions?: [string, string]; departed?: [boolean, boolean];
    snapshot: Snapshot | null; trajectory: Trajectory | null;
    playbackStartMs: number; playbackEndMs: number; deadlineMs: number;
    result?: AuthorityResult;
}
export function validateResult(value: unknown): AuthorityResult {
    const r = value as AuthorityResult, id = (s: unknown): boolean => typeof s === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(s);
    if (!r || !id(r.matchId)) throw new Error('invalid_server_result');
    if (r.status === 'cancelled') {
        if (r.winner !== '' || r.loser !== '' || ['manual_end', 'engine_mode_mismatch', 'new_instance', 'play_ended', 'maintenance'].indexOf(r.reason) < 0) throw new Error('invalid_server_result');
        return r;
    }
    if (r.status !== undefined || !opaqueID(r.winner, 200) || !opaqueID(r.loser, 200) || r.winner === r.loser || ['legal-eight', 'illegal-eight', 'resign', 'leave', 'disconnect'].indexOf(r.reason) < 0) throw new Error('invalid_server_result');
    return r;
}
const safe = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
export function validCalculationMode(v: Versions): boolean {
    return !!v && v.protocol === 2 && v.rules === 1 &&
        (v.physics === 5 && v.table === 4 && v.simulationId === SIMULATION_ID || isNativeDemoMode(v));
}
function sameVersions(a: Versions, b: Versions): boolean { return a.protocol === b.protocol && a.physics === b.physics && a.rules === b.rules && a.table === b.table && a.simulationId === b.simulationId; }
export function validBallPose(b: BallPose, i: number, settled = false): boolean {
    return !!b && b.id === i && [b.x,b.y,b.z,b.rot?.x,b.rot?.y,b.rot?.z,b.rot?.w].every(finite) &&
        Math.abs(b.x) <= 2 && Math.abs(b.y) <= 2 && b.z >= -1 && b.z <= .1 &&
        Math.abs(Math.hypot(b.rot.x,b.rot.y,b.rot.z,b.rot.w)-1) < 1e-4 &&
        safe(b.state) && b.state <= 4 && b.active === (b.state <= 2) &&
        (!settled || b.state === 0 || b.state === 4) && Number.isInteger(b.pocket) && b.pocket >= -1 && b.pocket <= 5 &&
        safe(b.pocketPathIdx) && b.pocketPathIdx <= 3 &&
        (b.state <= 2 ? b.z === 0 && b.pocket === -1 && b.pocketPathIdx === 0 : b.pocket >= 0);
}
function balls(rows: BallPose[], settled = false): boolean {
    return Array.isArray(rows) && rows.length === 16 && rows.every((b,i) => validBallPose(b,i,settled));
}
/** Compare a quantized display endpoint with an exact settled checkpoint. */
export function poseMatches(a: BallPose, b: BallPose): boolean {
    const q = (v: number): number => Math.round(v*1e5)/1e5;
    return a.id === b.id && a.active === b.active && a.state === b.state && a.pocket === b.pocket && a.pocketPathIdx === b.pocketPathIdx &&
        a.x === q(b.x) && a.y === q(b.y) && a.z === q(b.z) && ['x','y','z','w'].every(k => a.rot[k as keyof typeof a.rot] === q(b.rot[k as keyof typeof b.rot]));
}
function snapshot(s: Snapshot): boolean {
    const r = s?.rules;
    return !!s && validCalculationMode(s.versions) && typeof s.stateVersion === 'string' && /^[1-9][0-9]*$/.test(s.stateVersion) && safe(Number(s.stateVersion)) &&
        !!r && ([0, 1].indexOf(r.turn) >= 0) && ([0, 1, 2].indexOf(r.group0) >= 0) && ([0, 1, 2].indexOf(r.group1) >= 0) && ([-1, 0, 1].indexOf(r.winner) >= 0) &&
        safe(r.foul) && safe(r.outcome) && typeof r.breaking === 'boolean' && (['AIM', 'BALL_IN_HAND', 'FINISHED'].indexOf(s.phase) >= 0) && balls(s.balls, true);
}
export function validateTrajectory(value: unknown, mode: Versions, matchId: string): Trajectory {
    const t = value as Trajectory;
    if (!t || t.matchId !== matchId || typeof t.operationId !== 'string' || !t.operationId || t.operationId.length > 128 ||
        !safe(Number(t.turnId)) || Number(t.turnId) < 1 || !safe(Number(t.expectedVersion)) || Number(t.expectedVersion) < 1 ||
        !finite(t.duration) || t.duration < 0 || t.duration > 50 || !snapshot(t.after) || !sameVersions(mode, t.after.versions) ||
        Number(t.after.stateVersion) !== Number(t.expectedVersion) + 1 || !Array.isArray(t.frames) || t.frames.length < 2 || t.frames.length > 4096) throw new Error('invalid_server_trajectory');
    let time = -1;
    const nativeDemo = isNativeDemoMode(mode), maxTick = nativeDemo ? 12000 : 10000;
    for (let i = 0; i < t.frames.length; i++) {
        const f = t.frames[i];
        if (!f || f.sequence !== i + 1 || !finite(f.time) || f.time < time || f.time < 0 || f.time > t.duration || !balls(f.balls) || !finite(f.strength) || f.strength < 0 || f.strength > 1 || !safe(f.tick) || f.tick > maxTick || (nativeDemo ? f.tick !== Math.ceil(f.time * 240 - 1e-9) : Math.abs(f.tick*.005-f.time)>1e-9) ||
            !(['SAMPLE', 'CUE', 'BALL_CONTACT', 'CUSHION_CONTACT', 'POCKET', 'SETTLED', 'RULE_RESPOT', 'STATE_CHANGE'].indexOf(f.kind) >= 0)) throw new Error('invalid_server_frame');
        time = f.time;
    }
    if (t.frames[0].time !== 0 || t.frames[0].kind !== 'SAMPLE' || t.frames[1]?.kind !== 'CUE' || t.frames[1]?.time !== 0 || time !== t.duration) throw new Error('invalid_server_timeline');
    if (t.frames[t.frames.length - 1].balls.some((b, i) => !poseMatches(b,t.after.balls[i]))) throw new Error('invalid_server_ending');
    return t;
}
export function validateRoom(value: unknown, id: string, module: 'billiards' | 'lobby-probe' = 'billiards'): AuthorityRoom {
    const r = value as AuthorityRoom;
    if (module === 'billiards' && r?.versions && !validCalculationMode(r.versions)) throw new Error('unsupported_game_version');
    if (!r || r.schema !== 1 || module === 'billiards' && !validCalculationMode(r.versions) || r.id !== id || typeof r.matchId !== 'string' || !r.matchId || !safe(r.revision) || !r.revision || !safe(r.turnId) ||
        !Array.isArray(r.seats) || r.seats.length !== 2 || r.seats.some(s => typeof s !== 'string' || s !== '' && !opaqueID(s, 200)) || !Array.isArray(r.ready) || r.ready.length !== 2 || r.ready.some(s => typeof s !== 'boolean') ||
        !(['waiting', 'aim', 'placement', 'playing', 'finished'].indexOf(r.phase) >= 0) || !safe(r.playbackStartMs) || !safe(r.playbackEndMs) || !safe(r.deadlineMs)) throw new Error('invalid_server_state');
    if (module === 'lobby-probe' && r.phase !== 'waiting') throw new Error('invalid_module_state');
    if (r.closed !== undefined && (typeof r.closed !== 'boolean' || r.closed && r.phase !== 'waiting')) throw new Error('invalid_server_room');
    if (r.phase !== 'waiting' && (!snapshot(r.snapshot!) || !sameVersions(r.versions, r.snapshot!.versions))) throw new Error('invalid_server_snapshot');
    for (const ids of [r.participants]) if (ids !== undefined && (!Array.isArray(ids) || ids.length !== 2 || ids.some(s => typeof s !== 'string' || s !== '' && !opaqueID(s, 200)))) throw new Error('invalid_server_identity');
    if (r.departed !== undefined && (!Array.isArray(r.departed) || r.departed.length !== 2 || r.departed.some(s => typeof s !== 'boolean'))) throw new Error('invalid_server_identity');
    if (r.profiles !== undefined && (!Array.isArray(r.profiles) || r.profiles.length !== 2 || r.profiles.some((p, i) => p !== null &&
        (!r.seats[i] || !p || typeof p.nickname !== 'string' || Array.from(p.nickname).length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(p.nickname) ||
        typeof p.avatarUrl !== 'string' || p.avatarUrl.length > 512 || p.avatarUrl !== '' && !/^https:\/\/[^/\s@?#]+(?:\/[^\s#]*)?$/.test(p.avatarUrl))))) throw new Error('invalid_player_profile');
    if (r.phase === 'waiting' && (r.snapshot !== null || r.trajectory !== null) || r.seats[0] && r.seats[0] === r.seats[1]) throw new Error('invalid_server_room');
    if (r.phase === 'aim' && r.snapshot!.phase !== 'AIM' || r.phase === 'placement' && r.snapshot!.phase !== 'BALL_IN_HAND' || r.phase === 'finished' && r.snapshot!.phase !== 'FINISHED') throw new Error('invalid_server_phase');
    if (r.trajectory) validateTrajectory(r.trajectory, r.versions, r.matchId);
    if (r.phase === 'playing') {
        const t = r.trajectory;
        if (!t || r.playbackEndMs < r.playbackStartMs || r.playbackEndMs - r.playbackStartMs !== Math.ceil(t.duration * 1000)) throw new Error('invalid_server_trajectory');
        if (t.turnId !== String(r.turnId) || t.after.stateVersion !== r.snapshot!.stateVersion ||
            t.after.balls.some((b, i) => b.x !== r.snapshot!.balls[i].x || b.y !== r.snapshot!.balls[i].y || b.active !== r.snapshot!.balls[i].active)) throw new Error('invalid_server_ending');
    }
    if (r.phase === 'finished') {
        const result = validateResult(r.result), participants = r.participants?.some(Boolean) ? r.participants : r.seats;
        if (result.matchId !== r.matchId || r.snapshot!.rules.winner < 0 || participants[r.snapshot!.rules.winner] !== result.winner || participants[1-r.snapshot!.rules.winner] !== result.loser) throw new Error('invalid_server_result');
    }
    return r;
}
export function writePoses(poses: BallPose[], out: Float64Array): void {
    for (let i = 0; i < 16; i++) { out[i * 5] = poses[i].x; out[i * 5 + 1] = poses[i].y; out[i * 5 + 2] = out[i * 5 + 3] = 0; out[i * 5 + 4] = poses[i].active ? 1 : 0; }
}
