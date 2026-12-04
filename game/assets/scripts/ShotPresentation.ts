import { BallPose, AuthorityRoom, Snapshot, Trajectory, TrajectoryFrame } from './AuthorityState';
import { AuthorityPlayback, samplePoses, sampleFullPoses } from './AuthorityPlayback';
import { PredictionStats, Predictor } from './Prediction';
import { ShotTicket } from './NetworkSession';

export interface PredictionDefect {
    operationId: string; simulationId: string; seconds: number; reason: string; errorM: number;
    before?: Snapshot; shot?: ShotTicket['shot']; predicted: TrajectoryFrame[]; authority: TrajectoryFrame[];
}
export interface PresentationDiagnostic { event: 'shot_prediction' | 'trajectory_switch' | 'prediction_defect' | 'presentation_overflow'; operationId: string; reason: string; seconds: number; errorM?: number; errorPx?: number; frameGapMs?: number; latencyMs?: number;
    metrics?: Record<string, number | boolean | string | undefined>;
}
interface Options {
    now(): number;
    serverNow(): number;
    predictor(): Predictor | undefined;
    scale(): number;
    project?(x: number, y: number): { x: number; y: number };
    viewport?(): Record<string, number>;
    start(): void;
    present(room: AuthorityRoom): void;
    diagnostic(event: PresentationDiagnostic): void;
    defect(event: PredictionDefect): void;
    synchronize(): void;
}
interface Active {
    key: string; room: AuthorityRoom; ticket?: ShotTicket; generation: number; driver?: Predictor;
    player: AuthorityPlayback; authority?: Trajectory; frames: TrajectoryFrame[];
    lastNow: number; created: number; firstFrame: boolean; synchronized: boolean; gapLogged: boolean; maxGap: number;
    targetSeconds?: number; generatedTarget?: number; sequence?: number; stats?: PredictionStats; playedEvents?: { kind: string; ball: number; other: number; time: number }[];
    startMs?: number;
    pollHistogram?: Uint32Array; pollCount?: number; pollMs?: number; maxPollMs?: number;
    frameGaps?: number[];
    suppressedAuthorityEvents?: Set<number>;
    eventOverflow?: boolean; exhausted?: number; debt?: number; residentPeak?: number;
    residual?: Float64Array; residualStart: number;
}
const keyOf = (room: AuthorityRoom): string => `${room.instanceId}/${room.matchId}/${room.trajectory?.operationId ?? ''}`;
const eventsUntil = (frames: TrajectoryFrame[], p: number): TrajectoryFrame[] => frames.filter(f => f.kind !== 'SAMPLE' && f.kind !== 'STATE_CHANGE' && f.time <= p);

/** Authority is received immediately; only ordinary scene transitions wait for playback. */
export class ShotPresentation {
    latest?: AuthorityRoom;
    poses: BallPose[] = [];
    private active?: Active;
    private queue: AuthorityRoom[] = [];
    private completed = new Set<string>();
    private suspended = false;
    private overflow = false;
    private presentationSequence = 0;
    constructor(private options: Options) {}
    get busy(): boolean { return !!this.active || this.queue.length > 0; }
    get predicting(): boolean { return !!this.active && !this.active.authority; }
    get seconds(): number { return this.active?.player.seconds ?? 0; }
    private cancelTask(a: Active, reason = 'cancelled'): void {
        if (a.generation) {
            a.stats = a.driver?.statistics?.(a.generation) ?? a.stats;
            this.report('shot_prediction', reason);
            a.driver?.cancel(a.generation, reason); a.generation = 0;
        }
    }
    clear(reason = 'clear'): void {
        if (this.active) this.cancelTask(this.active, reason);
        this.active = undefined; this.poses = []; this.queue = []; this.completed.clear(); this.overflow = false;
    }
    suspend(): void { this.suspended = true; this.clear('background'); }
    resume(room: AuthorityRoom | undefined): void {
        this.suspended = false; this.clear('resume');
        if (!room) return;
        this.latest = room;
        this.receive(room);
        if (this.active?.authority) this.active.player.seek(Math.max(0, (this.options.serverNow() - room.playbackStartMs) / 1000));
    }
    start(ticket: ShotTicket): void {
        if (this.suspended || this.active || !ticket.room.snapshot) return;
        const now = this.options.now(), driver = this.options.predictor();
        let generation = 0;
        try { generation = driver?.start(ticket.room.snapshot, ticket.shot) ?? 0; } catch {}
        this.active = { key: `${ticket.room.instanceId}/${ticket.room.matchId}/${ticket.operationId}`, room: ticket.room,
            ticket, generation, driver, player: new AuthorityPlayback(), frames: [], lastNow: now, created: now,
            firstFrame: false, synchronized: false, gapLogged: false, maxGap: 0, residualStart: 0,
            startMs: Math.max(0, this.options.now() - now), targetSeconds: driver?.physicsHz === 200 ? .5 : undefined, sequence: 0, playedEvents: [], exhausted: 0, debt: 0, residentPeak: 0 };
        this.options.start();
        this.report('shot_prediction', generation ? 'started' : 'waiting_authority');
    }
    rejected(operationId: string): void {
        if (!this.active?.ticket || this.active.ticket.operationId !== operationId || this.active.authority) return;
        this.cancelTask(this.active, 'rejected'); this.active = undefined; this.queue = [];
        if (this.latest) this.receive(this.latest);
        this.options.synchronize();
    }
    receive(room: AuthorityRoom): void {
        if (this.latest && room.instanceId !== this.latest.instanceId) { this.clear('instance_changed'); this.latest = undefined; }
        if (this.latest && room.revision < this.latest.revision) return;
        this.latest = room;
        if (room.closed) { this.clear('closed'); this.options.present(room); return; }
        if (this.suspended) return;
        const a = this.active;
        if (a) {
            // A later aim/finished snapshot may still carry this shot's full authority.
            if (room.trajectory && keyOf(room) === a.key && !this.authorize(room.trajectory)) return;
            if (room.phase === 'playing' && keyOf(room) === a.key) {
                a.room = room; this.options.present(room); return;
            }
            this.enqueue(room); return;
        }
        if (room.trajectory && !this.completed.has(keyOf(room))) {
            const now = this.options.now(), player = new AuthorityPlayback();
            player.attach(room.trajectory.frames, room.trajectory.duration, true);
            this.active = { key: keyOf(room), room, generation: 0, player, authority: room.trajectory,
                frames: [], lastNow: now, created: now, firstFrame: false, synchronized: false, gapLogged: false, maxGap: 0, residualStart: 0 };
            this.options.start();
            if (room.phase !== 'playing') {
                // Even an already-advanced authority can be the first receipt of this rod.
                this.enqueue(room);
                this.options.present({...room,phase:'playing',snapshot:room.trajectory.after});
                return;
            }
        }
        this.options.present(room);
    }
    private enqueue(room: AuthorityRoom): void {
        const last = this.queue[this.queue.length - 1];
        const sameView = last && last.matchId === room.matchId && last.phase === room.phase && last.turnId === room.turnId &&
            (last.phase !== 'playing' || keyOf(last) === keyOf(room));
        if (sameView) this.queue[this.queue.length - 1] = room; else this.queue.push(room);
        const bytes = this.queue.reduce((n, r) => n + (r.trajectory?.frames.length ?? 0) * 4096 + 1024, 0);
        if (this.queue.length > 8 || bytes > 16 * 1024 * 1024) {
            this.queue = []; this.overflow = true; this.report('presentation_overflow', 'queue_budget');
        }
    }
    private authorize(t: Trajectory): boolean {
        const a = this.active!;
        if (a.authority) return true;
        let difference = '';
        if (a.ticket && (t.turnId !== String(a.ticket.room.turnId) || t.expectedVersion !== a.ticket.room.snapshot?.stateVersion ||
            t.after.versions.simulationId !== a.ticket.room.versions.simulationId)) {
            this.recordDefect(t, 'identity_or_start', 0);
            this.options.synchronize(); return false;
        }
        const p = a.player.seconds, before = new Float64Array(80), after = new Float64Array(80);
        let error = 0, errorPx = 0, eventTimeErrorMs = 0, activeMismatchMask = 0, eventMismatch = false;
        const errors: Record<string, number | boolean> = {};
        const pixels = (x: number, y: number, u: number, v: number): number => {
            if (!this.options.project) return Math.hypot(x - u, y - v) * this.options.scale();
            const a = this.options.project(x, y), b = this.options.project(u, v);
            return Math.hypot(a.x - b.x, a.y - b.y);
        };
        if (a.frames.length && a.player.rendered) {
            samplePoses(a.frames, p, before); samplePoses(t.frames, p, after);
            const predicted=sampleFullPoses(a.frames,p), confirmed=sampleFullPoses(t.frames,p);
            for(let id=0;id<16;id++) {
                const x=predicted[id],y=confirmed[id];
                if(x.state!==y.state || x.pocket!==y.pocket || x.pocketPathIdx!==y.pocketPathIdx) difference=difference||'motion_state';
                if(Math.abs(x.z-y.z)*this.options.scale()>.5)difference=difference||'height';
                const dot=Math.abs(x.rot.x*y.rot.x+x.rot.y*y.rot.y+x.rot.z*y.rot.z+x.rot.w*y.rot.w)/(Math.hypot(x.rot.x,x.rot.y,x.rot.z,x.rot.w)*Math.hypot(y.rot.x,y.rot.y,y.rot.z,y.rot.w));
                if(2*Math.acos(Math.min(1,dot))>.1*Math.PI/180)difference=difference||'rotation';
            }
            for (let id = 0; id < 16; id++) {
                if (before[id * 5 + 4] !== after[id * 5 + 4]) { difference = difference || 'active'; activeMismatchMask |= 1 << id; }
                if (before[id * 5 + 4]) error = Math.max(error, Math.hypot(before[id * 5] - after[id * 5], before[id * 5 + 1] - after[id * 5 + 1]));
            }
            const actual = eventsUntil(t.frames, p), played = a.playedEvents ?? [];
            const occurrences = new Map<string, number[]>();
            for (const f of t.frames) if (f.kind !== 'SAMPLE' && f.kind !== 'STATE_CHANGE') {
                const key = `${f.kind}/${f.ball}/${f.other}`, times = occurrences.get(key) ?? [];
                times.push(f.time); occurrences.set(key, times);
            }
            for (const f of played) {
                const time = occurrences.get(`${f.kind}/${f.ball}/${f.other}`)?.shift();
                if (time !== undefined) eventTimeErrorMs = Math.max(eventTimeErrorMs, Math.abs(f.time - time) * 1000);
            }
            eventMismatch = !!a.eventOverflow || played.length !== actual.length || played.some((f, i) =>
                f.kind !== actual[i].kind || f.ball !== actual[i].ball || f.other !== actual[i].other);
            if (eventMismatch) difference = difference || 'event_order';
            if (eventTimeErrorMs > 1000 / 200 + 1e-6) difference = difference || 'event_time';
            for (let id = 0; id < 16; ++id) if (before[id * 5 + 4] && after[id * 5 + 4]) {
                const m = Math.hypot(before[id * 5] - after[id * 5], before[id * 5 + 1] - after[id * 5 + 1]);
                const px = pixels(before[id * 5], before[id * 5 + 1], after[id * 5], after[id * 5 + 1]);
                errors[`ball${id}ErrorM`] = m; errors[`ball${id}ErrorPx`] = px;
                errorPx = Math.max(errorPx, px);
            }
            if (a.player.complete && Math.abs(a.player.duration - t.duration) > 1 / 200) difference = difference || 'duration';
            if (!Number.isFinite(errorPx) || errorPx > .5) difference = difference || 'position';
            if (!difference && error > 0) {
                a.residual = new Float64Array(32);
                for (let id = 0; id < 16; id++) { a.residual[id * 2] = before[id * 5] - after[id * 5]; a.residual[id * 2 + 1] = before[id * 5 + 1] - after[id * 5 + 1]; }
                a.residualStart = p;
            }
        }
        errors.finalCompared = a.player.complete;
        if (a.player.complete && a.frames.length) {
            const last = a.frames[a.frames.length - 1]; let finalM = 0, finalPx = 0, finalActiveMask = 0;
            for (let id = 0; id < 16; ++id) {
                const predicted = last.balls[id], actual = t.after.balls[id];
                if (predicted.active !== actual.active) finalActiveMask |= 1 << id;
                if (predicted.active && actual.active) {
                    finalM = Math.max(finalM, Math.hypot(predicted.x - actual.x, predicted.y - actual.y));
                    finalPx = Math.max(finalPx, pixels(predicted.x, predicted.y, actual.x, actual.y));
                }
            }
            Object.assign(errors, { finalErrorM: finalM, finalErrorPx: finalPx, finalActiveMismatchMask: finalActiveMask, durationErrorMs: Math.abs(a.player.duration - t.duration) * 1000 });
        }
        if (difference) this.recordDefect(t, difference, error);
        this.report('trajectory_switch', difference || 'continuous', error, undefined, errorPx, { ...errors, activeMismatchMask, authorityLatencyMs: Math.max(0, this.options.now() - a.created), eventTimeErrorMs, eventMismatch, ...this.options.viewport?.() });
        // Events that predicted slightly early must not sound again when authority crosses them.
        const remaining = new Map<string, number>();
        const eventKey = (f: { kind: string; ball: number; other: number }) => `${f.kind}/${f.ball}/${f.other}`;
        for (const f of a.playedEvents ?? []) remaining.set(eventKey(f), (remaining.get(eventKey(f)) ?? 0) + 1);
        a.suppressedAuthorityEvents = new Set<number>();
        for (const f of t.frames) if (f.kind !== 'SAMPLE' && f.kind !== 'STATE_CHANGE') {
            const key = eventKey(f), count = remaining.get(key) ?? 0;
            if (count) { remaining.set(key, count - 1); if (f.time > p) a.suppressedAuthorityEvents.add(f.sequence); }
        }
        this.cancelTask(a, 'authority'); a.authority = t;
        a.player.attach(t.frames, t.duration, true, true);
        a.frames = []; a.playedEvents = [];
        return true;
    }
    private recordDefect(t: Trajectory, reason: string, errorM: number): void {
        const a = this.active!, p = a.player.seconds;
        const nearby = (frames: TrajectoryFrame[]): TrajectoryFrame[] => {
            const index = frames.findIndex(f => f.time >= p);
            const at = index < 0 ? frames.length - 1 : index;
            return frames.slice(Math.max(0, at - 3), Math.min(frames.length, at + 4));
        };
        this.report('prediction_defect', reason, Number.isFinite(errorM) ? errorM : 0);
        this.options.defect({ operationId: t.operationId, simulationId: t.after.versions.simulationId, seconds: p,
            reason, errorM: Number.isFinite(errorM) ? errorM : 0, before: a.ticket?.room.snapshot ?? undefined,
            shot: a.ticket?.shot, predicted: nearby(a.frames), authority: nearby(t.frames) });
    }
    private report(event: PresentationDiagnostic['event'], reason: string, errorM?: number, frameGapMs?: number, errorPx?: number, extra?: Record<string, number | boolean | string>): void {
        const a = this.active, gaps = [...(a?.frameGaps ?? [])].sort((x, y) => x - y);
        const percentile = (p: number) => gaps[Math.max(0, Math.ceil(gaps.length * p) - 1)] ?? 0;
        const pollPercentile = (fraction: number): number => {
            const target = Math.ceil((a?.pollCount ?? 0) * fraction); if (!target || !a?.pollHistogram) return 0;
            let count = 0;
            for (let i = 0; i < a.pollHistogram.length; ++i) {
                count += a.pollHistogram[i];
                if (count >= target) return i === 2048 ? a.maxPollMs ?? 0 : i * .05;
            }
            return 0;
        };
        this.options.diagnostic({ event, operationId: a?.ticket?.operationId ?? a?.authority?.operationId ?? '', reason,
            seconds: a?.player.seconds ?? 0, errorM, errorPx, frameGapMs, latencyMs: a ? Math.max(0, this.options.now() - a.created) : 0,
            metrics: { ...a?.stats, physicsComputeMs: a?.stats?.computeMs,
                physicsBatchP95Ms: a?.stats?.batchP95Ms, physicsBatchP99Ms: a?.stats?.batchP99Ms,
                startMs: a?.startMs ?? 0, computeMs: (a?.pollMs ?? 0) + (a?.startMs ?? 0), batches: a?.pollCount ?? 0, batchP95Ms: pollPercentile(.95), batchP99Ms: pollPercentile(.99),
                maxBatchMs: a?.maxPollMs ?? 0, batchQuantileResolutionMs: .05, bufferMs: a?.frames.length ? Math.max(0, a.frames[a.frames.length - 1].time - a.player.seconds) * 1000 : 0,
                targetMs: (a?.targetSeconds ?? 0) * 1000, exhausted: a?.exhausted, debt: a?.debt, residentFrames: a?.frames.length ?? 0,
                residentPeak: a?.residentPeak, frameP95Ms: percentile(.95), frameP99Ms: percentile(.99), ...extra } });
    }
    tick(out: Float64Array): (TrajectoryFrame & { presentationSequence: number })[] {
        const a = this.active; if (!a || this.suspended) return [];
        const now = this.options.now(), gap = Math.max(0, now - a.lastNow); a.lastNow = now; a.maxGap = Math.max(a.maxGap, gap);
        const gaps = a.frameGaps ?? (a.frameGaps = []); if (gaps.length === 512) gaps.shift(); gaps.push(gap);
        if (gap > 50 && !a.gapLogged) { a.gapLogged = true; this.report('shot_prediction', 'long_frame', undefined, gap); }
        if (!a.authority && !a.synchronized && now - a.created > 12000) { a.synchronized = true; this.options.synchronize(); }
        if (a.generation && a.driver && !a.authority && !a.player.complete) {
            try {
                const end = a.frames[a.frames.length - 1]?.time ?? 0;
                // One in-flight target; do not grow it until fully generated and drained.
                // 200Hz computation targets need not land on a 50Hz display sample.
                // Track drained computation progress separately from the last visible frame.
                const generated = a.generatedTarget ?? end;
                if (a.targetSeconds !== undefined && generated + 1e-8 >= a.targetSeconds && end - a.player.seconds <= .25 + 1e-8) a.targetSeconds += .25;
                const needsFill = a.targetSeconds === undefined || generated + 1e-8 < a.targetSeconds;
                let batch;
                if (needsFill) {
                    const started = this.options.now();
                    batch = a.driver.poll(a.generation, a.targetSeconds);
                    const elapsed = Math.max(0, this.options.now() - started);
                    a.pollMs = (a.pollMs ?? 0) + elapsed; a.pollCount = (a.pollCount ?? 0) + 1;
                    a.maxPollMs = Math.max(a.maxPollMs ?? 0, elapsed);
                    const histogram = a.pollHistogram ?? (a.pollHistogram = new Uint32Array(2049));
                    // Conservative 0.05ms quantiles; the overflow bucket reports the true maximum.
                    ++histogram[Math.min(2048, Math.ceil(elapsed / .05))];
                }
                if (batch) {
                    a.stats = batch.stats ?? a.stats;
                    if (batch.targetReached && !batch.stats?.queuedFrames) a.generatedTarget = a.targetSeconds;
                    if (batch.error) { this.report('prediction_defect', batch.error); this.cancelTask(a, batch.error); this.recover(a); }
                    else {
                        for (const f of batch.frames) {
                            const previous = a.frames[a.frames.length - 1];
                            if (f.sequence !== (a.sequence ?? 0) + 1 || f.time < (previous?.time ?? 0) || a.frames.length >= 4096) throw new Error('prediction_order');
                            a.sequence = f.sequence; a.frames.push(f);
                        }
                        if (!a.player.frames.length && a.frames.length) a.player.attach(a.frames, batch.duration, batch.complete);
                        a.player.duration = batch.duration; a.player.complete = batch.complete;
                        a.residentPeak = Math.max(a.residentPeak ?? 0, a.frames.length);
                        if (batch.targetReached || batch.complete) this.report('shot_prediction', batch.complete ? 'settled' : 'buffer_filled');
                    }
                }
            } catch { this.report('prediction_defect', 'invalid_prefix'); this.cancelTask(a, 'invalid_prefix'); this.recover(a); }
        }
        if (!a.player.frames.length) return [];
        const target = a.player.rendered ? a.player.seconds + Math.min(gap / 1000, 1 / 30) : 0;
        const events = a.player.sample(target, out).filter(f => {
            if (!a.authority || !a.suppressedAuthorityEvents?.has(f.sequence)) return true;
            a.suppressedAuthorityEvents.delete(f.sequence); return false;
        });
        this.poses=a.player.poses;
        if (!a.authority) {
            for (const f of events) {
                if ((a.playedEvents?.length ?? 0) >= 2048) {
                    if (!a.eventOverflow) { a.eventOverflow = true; this.report('prediction_defect', 'event_capacity'); this.cancelTask(a, 'event_capacity'); this.recover(a); }
                } else a.playedEvents?.push({ kind: f.kind, ball: f.ball, other: f.other, time: f.time });
            }
            if (!a.player.complete && target > a.player.seconds + 1e-8) { a.exhausted = (a.exhausted ?? 0) + 1; a.debt = (a.debt ?? 0) + target - a.player.seconds; }
            a.player.prune();
        }
        if (a.residual) {
            // Do not carry a display offset across a physical event endpoint.
            const weight = events.length ? 0 : Math.max(0, 1 - (a.player.seconds - a.residualStart) / .1);
            for (let id = 0; id < 16; id++) if (out[id * 5 + 4]) { out[id * 5] += a.residual[id * 2] * weight; out[id * 5 + 1] += a.residual[id * 2 + 1] * weight; }
            if (!weight) a.residual = undefined;
        }
        if (!a.firstFrame) { a.firstFrame = true; this.report('shot_prediction', 'first_frame'); }
        if (a.player.ended && a.authority) this.finish();
        return events.map(frame => ({ ...frame, presentationSequence: ++this.presentationSequence }));
    }
    private recover(a: Active): void { if (!a.synchronized) { a.synchronized = true; this.options.synchronize(); } }
    private finish(): void {
        const a = this.active!; this.report('shot_prediction', 'completed', undefined, a.maxGap); this.cancelTask(a, 'completed'); this.completed.add(a.key);
        if (this.completed.size > 32) this.completed.delete(this.completed.values().next().value!);
        this.active = undefined;
        if (this.overflow) { this.overflow = false; const latest = this.latest; this.resume(latest); return; }
        while (!this.active && this.queue.length) {
            const next = this.queue.shift()!;
            // latestAuthority may already be newer, but presentation retains each queued shot.
            const latest = this.latest; this.latest = undefined; this.receive(next); this.latest = latest;
        }
    }
}
