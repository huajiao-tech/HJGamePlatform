// SPDX-FileCopyrightText: 2026 Game Platform contributors
// SPDX-License-Identifier: LGPL-2.1-only
import type { Snapshot, TrajectoryFrame, Versions } from '../AuthorityState';
import type { MatchExports } from '../PracticeCore';
import type { PredictionBatch, Predictor, ShotParameters } from '../Prediction';
import { NATIVE_DEMO_SIMULATION_ID } from '../SimulationIdentity';
import { decodePoses, encodePoses, frameKinds, frameHeader, frameStride } from './PoseRows';

type Bridge = (command: number, ...args: (number | string | number[])[]) => unknown;
const globals = globalThis as typeof globalThis & { billiardsNativeDemo?: Bridge; billiardsPractice?: Bridge };
const offsetX = 1.27 / 2, offsetY = 2.54 / 2;

export function isNativeDemoMode(mode: Versions): boolean {
    return mode.protocol === 2 && mode.rules === 1 && mode.physics === 4 && mode.table === 3 &&
        mode.simulationId === NATIVE_DEMO_SIMULATION_ID;
}

class NativeDemoPredictor implements Predictor {
    readonly physicsHz = 240;
    constructor(private bridge: Bridge) {}

    start(snapshot: Snapshot, shot: ShotParameters): number {
        if (!isNativeDemoMode(snapshot.versions) || snapshot.phase !== 'AIM' || snapshot.balls.length !== 16) return 0;
        const r = snapshot.rules;
        return Number(this.bridge(3, encodePoses(snapshot.balls), [r.turn, r.group0, r.group1, Number(r.breaking), r.winner, r.foul, r.outcome],
            [shot.dx, shot.dy, shot.power, shot.top, shot.side], NATIVE_DEMO_SIMULATION_ID));
    }

    poll(generation: number, targetSeconds?: number): PredictionBatch {
        const rows = this.bridge(4, generation);
        if (!Array.isArray(rows) || rows.length < 4 || rows[0] < 0 || rows.length !== 4 + rows[3] * frameStride)
            return { frames: [], complete: false, duration: -1, error: 'native_demo_prediction_failed' };
        const frames: TrajectoryFrame[] = [];
        for (let i = 4; i < rows.length; i += frameStride) {
            frames.push({ sequence: rows[i], time: rows[i + 1], kind: frameKinds[rows[i + 2]], ball: rows[i + 3],
                other: rows[i + 4], strength: rows[i + 5], tick: rows[i + 6], balls: decodePoses(rows, i + frameHeader) });
        }
        return { frames, complete: rows[0] === 2, duration: rows[1],
            targetReached: targetSeconds !== undefined && frames.some(frame => frame.time >= targetSeconds) };
    }

    cancel(generation: number): void { this.bridge(5, generation); }
}

export function createNativeDemoPractice(): MatchExports | undefined {
    const bridge = globals.billiardsNativeDemo, native = globals.billiardsPractice;
    if (!bridge || !native || bridge(0) !== NATIVE_DEMO_SIMULATION_ID) return undefined;
    const buffer = new ArrayBuffer((1320 + 4096 * 10) * 8), state = new Float64Array(buffer);
    const rows = (command: number, ...args: number[]) => native(command, ...args) as number[];
    const call = (command: number, ...args: (number | number[])[]) => Number(native(command, ...args));
    const write = (values: number[], offset: number) => { state.set(values, offset); return offset * 8; };
    const centered = (values: number[], offset: number, count: number, stride: number) => {
        for (let i = 0; i < count; i++) { values[offset + i * stride] -= offsetX; values[offset + i * stride + 1] -= offsetY; }
        return values;
    };
    const reset = () => call(31, 4, 3);
    const aim = (dx: number, dy: number) => write(centered(rows(5, dx, dy), 0, 1, 4), 80);
    const matchCanPlace = (x: number, y: number) => call(12, x + offsetX, y + offsetY);
    const fullPoses = () => decodePoses(bridge(1) as number[]);
    const geometry = () => {
        const g = rows(30);
        centered(g, 8, g[4] * 2, 2);
        centered(g, 8 + g[4] * 4, g[5], 8);
        return write(g, 1192);
    };
    return {
        memory: { buffer }, simulationId: () => NATIVE_DEMO_SIMULATION_ID, monotonicNow: () => call(38),
        predictor: new NativeDemoPredictor(bridge), practice_version: () => 2,
        fullPoses,
        restorePoseSettled: values => bridge(2, encodePoses(values)) === 1,
        practice_step_seconds: () => 1 / 240,
        practice_physics_version: () => call(21), practice_table_version: () => call(29), practice_table_geometry: geometry,
        practice_angular: () => write(rows(19), 104), practice_motion: () => write(rows(20), 152),
        practice_event_version: () => call(28), practice_event_count: () => call(24),
        practice_events: () => write(centered(rows(25), 5, call(24), 8), 168), practice_clear_events: () => { call(26); },
        practice_events_dropped: () => call(27), practice_reset: () => { reset(); },
        practice_state: () => write(centered(rows(1), 0, 16, 5), 0), practice_shoot: (x, y, power) => call(2, x, y, power),
        practice_step: () => { call(3); }, practice_moving: () => call(4), practice_fault: () => call(6), practice_aim: aim,
        canPlace: (x, y) => call(33, x + offsetX, y + offsetY) === 1,
        match_version: () => call(17), match_record_stride: () => call(23), match_reset: () => { reset(); },
        match_reset_version: physics => call(31, physics, 3), match_reset_config: (physics, table) => call(31, physics, table),
        match_meta: () => write(rows(8), 84), match_ready: (actor, ready) => call(9, actor, ready),
        match_shoot: (actor, ver, x, y, power) => call(10, actor, ver, x, y, power),
        match_shoot_spin: (actor, ver, x, y, power, top, side) => call(18, actor, ver, x, y, power, top, side),
        match_place: (actor, ver, x, y) => call(11, actor, ver, x + offsetX, y + offsetY),
        match_can_place: matchCanPlace, match_resign: (actor, ver) => call(14, actor, ver),
        match_step: () => { call(13); }, match_record_count: () => call(15), match_records: () => write(rows(16), 1320),
    };
}
