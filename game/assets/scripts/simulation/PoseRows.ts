// SPDX-FileCopyrightText: 2026 Game Platform contributors
// SPDX-License-Identifier: LGPL-2.1-only
import type { BallPose } from '../AuthorityState';

const poseStride = 12, poseCount = 16;
export const poseSize = poseStride * poseCount;
export const frameHeader = 7, frameStride = frameHeader + poseSize;
export const frameKinds = ['SAMPLE', 'CUE', 'BALL_CONTACT', 'CUSHION_CONTACT', 'POCKET', 'SETTLED', 'RULE_RESPOT', 'STATE_CHANGE'];

export function decodePoses(rows: ArrayLike<number>, offset = 0): BallPose[] {
    return Array.from({ length: poseCount }, (_, id) => {
        const i = offset + id * poseStride;
        return { id: rows[i], x: rows[i + 1], y: rows[i + 2], z: rows[i + 3], active: rows[i + 4] === 1,
            rot: { x: rows[i + 5], y: rows[i + 6], z: rows[i + 7], w: rows[i + 8] },
            state: rows[i + 9], pocket: rows[i + 10], pocketPathIdx: rows[i + 11] };
    });
}

export function encodePoses(balls: BallPose[]): number[] {
    const rows: number[] = [];
    for (const b of balls) rows.push(b.id, b.x, b.y, b.z, Number(b.active), b.rot.x, b.rot.y, b.rot.z, b.rot.w,
        b.state, b.pocket, b.pocketPathIdx);
    return rows;
}
