import type { Predictor } from './Prediction';
import type { BallPose } from './AuthorityState';
import { createNativeDemoPractice } from './simulation/NativeDemo';
import { createWasmPractice } from './simulation/WasmPractice';

export interface PracticeExports {
    memory: { readonly buffer: ArrayBuffer };
    practice_version(): number;
    simulationId(): string;
    monotonicNow(): number;
    predictor?: Predictor;
    /** Full precision poses include Falling balls; active alone is not a visibility flag. */
    fullPoses(): BallPose[];
    restorePoseSettled(poses: BallPose[]): boolean;
    practice_step_seconds(): number;
    practice_physics_version(): number;
    practice_table_version(): number;
    practice_table_geometry(): number;
    practice_angular(): number;
    practice_motion(): number;
    practice_event_version(): number;
    practice_event_count(): number;
    practice_events(): number;
    practice_clear_events(): void;
    practice_events_dropped(): number;
    practice_reset(): void;
    practice_state(): number;
    practice_shoot(x: number, y: number, power: number): number;
    practice_step(): void;
    practice_moving(): number;
    practice_fault(): number;
    practice_aim(x: number, y: number): number;
    canPlace(x: number, y: number): boolean;
}
export interface MatchExports extends PracticeExports {
    match_version(): number;
    match_reset_version(physics: number): number;
    match_reset_config(physics: number, table: number): number;
    match_record_stride(): number;
    match_shoot_spin(actor: number, version: number, dx: number, dy: number, power: number, top: number, side: number): number;
    match_reset(): void;
    match_meta(): number;
    match_ready(actor: number, ready: number): number;
    match_shoot(actor: number, version: number, dx: number, dy: number, power: number): number;
    match_place(actor: number, version: number, x: number, y: number): number;
    match_can_place(x: number, y: number): number;
    match_resign(actor: number, version: number): number;
    match_step(): void;
    match_record_count(): number;
    match_records(): number;
}
export async function loadMatch(loadWasm: () => Promise<ArrayBuffer>, nativeDemo: boolean): Promise<MatchExports> {
    const native = nativeDemo ? createNativeDemoPractice() : undefined;
    const clock = globalThis.performance;
    if (!native && (!clock || typeof clock.now !== 'function')) throw new Error('monotonic_clock_unavailable');
    const core = native ?? await createWasmPractice(await loadWasm(), () => clock.now());
    if (core.match_version() !== 2 || core.practice_event_version() !== 1) throw new Error('billiards_core_unsupported');
    const physics = native ? 4 : 5, table = native ? 3 : 4;
    if (core.match_reset_config(physics, table) !== 1 || core.practice_table_version() !== table) {
        throw new Error('billiards_calculation_mode_unsupported');
    }
    return core;
}
