// SPDX-FileCopyrightText: 2026 Game Platform contributors
// SPDX-License-Identifier: LGPL-2.1-only
import type { BallPose, Snapshot, TrajectoryFrame } from '../AuthorityState';
import type { MatchExports } from '../PracticeCore';
import type { PredictionBatch, Predictor, ShotParameters, PredictionStats } from '../Prediction';
import { SIMULATION_ID } from '../SimulationIdentity';
import { decodePoses, encodePoses, frameKinds, frameHeader, frameStride, poseSize } from './PoseRows';

type WasmCore = Omit<MatchExports, 'simulationId' | 'monotonicNow' | 'predictor' | 'fullPoses' | 'restorePoseSettled' | 'canPlace'> & {
    _initialize(): void;
    practice_simulation_id(): number;
    practice_can_place(id: number, x: number, y: number): number;
    web_client_input(): number;
    web_client_poses(): number;
    web_client_restore(): number;
    web_prediction_start(): number;
    web_prediction_step(): number;
    web_prediction_frames(): number;
    web_prediction_frame_count(): number;
    web_prediction_steps(): number;
    web_prediction_duration(): number;
};

function rows(core: WasmCore, address: number, count: number): Float64Array {
    return new Float64Array(core.memory.buffer, address, count);
}

class WasmPredictor implements Predictor {
    readonly physicsHz = 200;
    private generation = 0;
    private active = false;
    private cursor = 0;
    private status = 0;
    private batchTimes: number[] = [];
    private maxStepMs = 0;

    constructor(private core: WasmCore, private now: () => number) {}

    start(snapshot: Snapshot, shot: ShotParameters): number {
        this.active = false;
        const v = snapshot.versions, r = snapshot.rules;
        if (v.protocol !== 2 || v.rules !== 1 || v.physics !== 5 || v.table !== 4 ||
            v.simulationId !== SIMULATION_ID || snapshot.phase !== 'AIM' || snapshot.balls.length !== 16) return 0;
        const input = rows(this.core, this.core.web_client_input(), poseSize + 12);
        input.set(encodePoses(snapshot.balls));
        input.set([r.turn, r.group0, r.group1, Number(r.breaking), r.winner, r.foul, r.outcome,
            shot.dx, shot.dy, shot.power, shot.top, shot.side], poseSize);
        this.status = this.core.web_prediction_start();
        if (this.status !== 1) return 0;
        this.cursor = 0;
        this.batchTimes = [];
        this.maxStepMs = 0;
        this.active = true;
        return ++this.generation;
    }

    poll(generation: number, targetSeconds?: number): PredictionBatch {
        if (!this.active || generation !== this.generation) return { frames: [], duration: -1, complete: false, error: 'prediction_cancelled' };
        if (targetSeconds !== undefined && (!Number.isFinite(targetSeconds) || targetSeconds < 0)) {
            return { frames: [], duration: -1, complete: false, error: 'invalid_prediction_target' };
        }
        const started = this.now();
        for (let steps = 0; this.status === 1 && steps < 64; ++steps) {
            const count = this.core.web_prediction_frame_count();
            const data = rows(this.core, this.core.web_prediction_frames(), count * frameStride);
            if (targetSeconds !== undefined && count && data[(count - 1) * frameStride + 1] >= targetSeconds) break;
            const stepStart = this.now();
            if (steps && stepStart - started >= 2) break;
            this.status = this.core.web_prediction_step();
            this.maxStepMs = Math.max(this.maxStepMs, this.now() - stepStart);
        }
        if (this.status < 0) return { frames: [], duration: -1, complete: false, error: 'wasm_prediction_failed' };
        const count = this.core.web_prediction_frame_count();
        const data = rows(this.core, this.core.web_prediction_frames(), count * frameStride);
        const frames: TrajectoryFrame[] = [];
        for (; this.cursor < count; ++this.cursor) {
            const i = this.cursor * frameStride;
            frames.push({ sequence: data[i], time: data[i + 1], kind: frameKinds[data[i + 2]], ball: data[i + 3],
                other: data[i + 4], strength: data[i + 5], tick: data[i + 6], balls: decodePoses(data, i + frameHeader) });
        }
        this.batchTimes.push(this.now() - started);
        return { frames, duration: this.core.web_prediction_duration(), complete: this.status === 2, stats: this.statistics(generation),
            targetReached: targetSeconds !== undefined && count > 0 && data[(count - 1) * frameStride + 1] >= targetSeconds };
    }

    statistics(generation: number): PredictionStats | undefined {
        if (!this.active || generation !== this.generation) return undefined;
        const steps = this.core.web_prediction_steps(), sorted = this.batchTimes.slice().sort((a, b) => a - b);
        const percentile = (q: number) => sorted[Math.ceil(q * sorted.length) - 1] ?? 0;
        return { physicsHz: this.physicsHz, steps, simulatedSeconds: steps / this.physicsHz,
            totalFrames: this.core.web_prediction_frame_count(), queuedFrames: 0, settled: this.status === 2,
            computeMs: sorted.reduce((a, b) => a + b, 0), batches: sorted.length,
            batchP95Ms: percentile(.95), batchP99Ms: percentile(.99), maxBatchMs: percentile(1), maxStepMs: this.maxStepMs };
    }

    cancel(generation: number): void {
        if (!generation || generation === this.generation) this.active = false;
    }
}

function instantiate(module: WebAssembly.Module): WasmCore {
    const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: {
        proc_exit: (code: number) => { throw Error(`billiards_wasm_exit_${code}`); },
        // The simulation has no standard I/O. WASI's libc can call these on failure.
        fd_close: () => 8, fd_seek: () => 8, fd_write: () => 8,
    } });
    const core = instance.exports as unknown as WasmCore;
    core._initialize();
    const memory = new Uint8Array(core.memory.buffer);
    let identity = '';
    for (let i = core.practice_simulation_id(); i < memory.length && memory[i] && identity.length < 69; ++i) {
        identity += String.fromCharCode(memory[i]);
    }
    if (identity !== SIMULATION_ID) throw Error('billiards_wasm_identity_mismatch');
    return core;
}

export async function createWasmPractice(bytes: ArrayBuffer, now: () => number): Promise<MatchExports> {
    if (typeof WebAssembly === 'undefined') throw Error('billiards_wasm_unavailable');
    const module = await WebAssembly.compile(bytes);
    const core = instantiate(module);
    const restorePoseSettled = (poses: BallPose[]) => {
        if (poses.length !== 16) return false;
        rows(core, core.web_client_input(), poseSize).set(encodePoses(poses));
        return core.web_client_restore() === 1;
    };
    return { ...core, simulationId: () => SIMULATION_ID, monotonicNow: now,
        predictor: new WasmPredictor(instantiate(module), now),
        fullPoses: () => decodePoses(rows(core, core.web_client_poses(), poseSize)), restorePoseSettled,
        canPlace: (x, y) => core.practice_can_place(0, x, y) === 1,
    };
}
