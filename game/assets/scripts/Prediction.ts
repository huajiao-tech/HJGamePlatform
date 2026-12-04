import { Snapshot, TrajectoryFrame } from './AuthorityState';

export interface ShotParameters { dx: number; dy: number; power: number; top: number; side: number }
export interface PredictionStats {
    physicsHz: number; steps: number; computeMs: number; batches: number; batchP95Ms: number; batchP99Ms: number;
    maxBatchMs: number; maxStepMs: number; simulatedSeconds: number; totalFrames: number; queuedFrames: number; settled: boolean;
}
export interface PredictionBatch { frames: TrajectoryFrame[]; complete: boolean; duration: number; error?: string; targetReached?: boolean; stats?: PredictionStats }
export interface Predictor {
    readonly physicsHz?: number;
    start(snapshot: Snapshot, shot: ShotParameters): number;
    poll(generation: number, targetSeconds?: number): PredictionBatch;
    cancel(generation: number, reason?: string): void;
    statistics?(generation: number): PredictionStats | undefined;
}
