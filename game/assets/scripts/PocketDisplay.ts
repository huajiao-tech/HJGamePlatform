import type { BallPose } from './AuthorityState';
/** Visible object-ball history. Physics and rule decisions remain core-owned. */
export class PocketDisplay {
    readonly balls: number[] = [];
    reset(): void { this.balls.length = 0; }
    record(id: number): void {
        if (Number.isInteger(id) && id >= 1 && id <= 15 && this.balls.indexOf(id) < 0) this.balls.push(id);
    }
    reconcile(state: Float64Array, poses: readonly BallPose[]): void {
        // Respotting the eight removes it from the tray. The scratched cue never enters it.
        for (let i = this.balls.length - 1; i >= 0; i--) if (state[this.balls[i] * 5 + 4]) this.balls.splice(i, 1);
        // A late snapshot has membership but no historical order; append missing IDs deterministically.
        for (const pose of poses) if (pose.state === 4) this.record(pose.id);
    }
}

/** A falling sphere remains visible until its physical pipe path has ended. */
export function ballVisible(pose: BallPose): boolean { return pose.state !== 4; }
export function pocketClip(pose: BallPose, geometry: Float64Array, scale: number):
    { x: number; y: number; radius: number; depth: number } | undefined {
    if (pose.state !== 3) return undefined;
    const offset = 8 + geometry[4] * 4;
    for (let i = 0; i < geometry[5]; i++) {
        const j = offset + i * 8;
        if (geometry[j + 7] === pose.pocket) return { x: geometry[j] * scale,
            y: geometry[j + 1] * scale, radius: geometry[j + 2] * scale, depth: pose.z * scale };
    }
    return undefined;
}

/** z is displacement from the resting ball centre. The cloth is one radius
 * below that centre. Project only the spherical cap still above the cloth;
 * the rest can be seen through the pocket aperture, never through the rail. */
export function aboveClothRadius(radius: number, depth: number): number {
    if (radius <= 0 || !Number.isFinite(depth)) return 0;
    const centreHeight = radius + depth;
    if (centreHeight >= 0) return radius;
    if (centreHeight <= -radius) return 0;
    return Math.sqrt(radius * radius - centreHeight * centreHeight);
}
