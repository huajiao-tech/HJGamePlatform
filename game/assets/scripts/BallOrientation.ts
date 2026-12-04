export type Rotation = { x: number; y: number; z: number; w: number };
export function identity(): Rotation { return { x: 0, y: 0, z: 0, w: 1 }; }
/** Integrate world-space angular velocity without changing any physical state. */
export function rotateBall(q: Rotation, wx: number, wy: number, wz: number, dt: number): void {
    const speed = Math.hypot(wx, wy, wz);
    if (!Number.isFinite(speed) || speed < 1e-8 || dt <= 0 || !Number.isFinite(dt)) return;
    const half = speed * dt / 2, scale = Math.sin(half) / speed;
    const x = wx * scale, y = wy * scale, z = wz * scale, w = Math.cos(half);
    const nx = w * q.x + x * q.w + y * q.z - z * q.y;
    const ny = w * q.y - x * q.z + y * q.w + z * q.x;
    const nz = w * q.z + x * q.y - y * q.x + z * q.w;
    const nw = w * q.w - x * q.x - y * q.y - z * q.z;
    const length = Math.hypot(nx, ny, nz, nw);
    q.x = nx / length; q.y = ny / length; q.z = nz / length; q.w = nw / length;
}
/** Projection of the two opposite number patches on the ball's spherical surface. */
export function numberPose(q: Rotation): { x: number; y: number; facing: number; angle: number } {
    const x = 2 * (q.x * q.z + q.w * q.y), y = 2 * (q.y * q.z - q.w * q.x);
    const z = 1 - 2 * (q.x * q.x + q.y * q.y), sign = z < 0 ? -1 : 1;
    const tx = 1 - 2 * (q.y * q.y + q.z * q.z), ty = 2 * (q.x * q.y + q.w * q.z);
    return { x: x * sign, y: y * sign, facing: Math.abs(z), angle: Math.atan2(ty * sign, tx * sign) * 180 / Math.PI };
}
