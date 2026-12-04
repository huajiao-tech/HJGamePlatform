/** Short geometric object-ball guide, in physical table coordinates. No
 * simulation mutation and no claim to predict spin/throw or later rebounds. */
export interface GuideSegment { x1: number; y1: number; x2: number; y2: number }
/** Nearest legal center-directed target whose first physical contact is itself. */
export function nearestVisibleTarget(state: Float64Array, actor: number, groups: ArrayLike<number>,
                                     firstContact: (dx: number, dy: number) => number): number | undefined {
    if ((actor !== 0 && actor !== 1) || !state[4]) return undefined;
    const own = groups[actor], assigned = own === 1 || own === 2;
    const first = own === 1 ? 1 : 9;
    let hasOwn = false;
    if (assigned) for (let id = first; id < first + 7; id++) if (state[id * 5 + 4]) hasOwn = true;
    const candidates: { id: number; dx: number; dy: number; distance: number }[] = [];
    for (let id = 1; id <= 15; id++) {
        if (!state[id * 5 + 4]) continue;
        const eligible = !assigned ? id !== 8 : hasOwn ? id >= first && id < first + 7 : id === 8;
        if (!eligible) continue;
        const dx = state[id * 5] - state[0], dy = state[id * 5 + 1] - state[1], distance = dx * dx + dy * dy;
        if (Number.isFinite(distance) && distance > 1e-12) candidates.push({ id, dx, dy, distance });
    }
    candidates.sort((a, b) => a.distance - b.distance || a.id - b.id);
    for (const candidate of candidates) {
        if (firstContact(candidate.dx, candidate.dy) === candidate.id) return candidate.id;
    }
    return undefined;
}
/** A visual warning for the predicted first contact. The referee still owns fouls. */
export function forbiddenFirstContact(state: Float64Array, hit: ArrayLike<number>, actor: number,
                                      groups: ArrayLike<number>): boolean {
    const id = hit[3];
    if ((actor !== 0 && actor !== 1) || !Number.isInteger(id) || id < 1 || id > 15 || !state[id * 5 + 4]) return false;
    const own = groups[actor], other = groups[1 - actor];
    if (!((own === 1 && other === 2) || (own === 2 && other === 1))) return false;
    if (id === 8) {
        const first = own === 1 ? 1 : 9;
        for (let ball = first; ball < first + 7; ball++) if (state[ball * 5 + 4]) return true;
        return false;
    }
    return own === 1 ? id >= 9 : id <= 7;
}
export function targetGuide(state: Float64Array, hit: ArrayLike<number>, geometry: Float64Array): GuideSegment | undefined {
    const id = hit[3], r = geometry[3];
    if (!Number.isInteger(id) || id < 1 || id > 15 || !state[id * 5 + 4] || !(r > 0)) return undefined;
    const x = state[id * 5], y = state[id * 5 + 1], nx = x - hit[0], ny = y - hit[1], norm = Math.hypot(nx, ny);
    if (!Number.isFinite(norm) || norm < 1e-10) return undefined;
    const dx = nx / norm, dy = ny / norm, x1 = x + dx * r, y1 = y + dy * r;
    let length = 6 * r;
    const ellipse = (cx: number, cy: number, rx: number, ry: number): void => {
        const px = (x1 - cx) / rx, py = (y1 - cy) / ry, vx = dx / rx, vy = dy / ry;
        const a = vx * vx + vy * vy, b = px * vx + py * vy, c = px * px + py * py - 1;
        if (c <= 0) { length = 0; return; }
        const disc = b * b - a * c;
        if (b >= 0 || disc < 0) return;
        length = Math.min(length, c / (-b + Math.sqrt(disc)));
    };
    // Clip the visible line at the first ball silhouette, rail/jaw face or well.
    for (let other = 1; other < 16; other++) if (other !== id && state[other * 5 + 4]) ellipse(state[other * 5], state[other * 5 + 1], r, r);
    for (let i = 0; i < geometry[4]; i++) {
        const j = 8 + i * 4, ax = geometry[j], ay = geometry[j + 1], ex = geometry[j + 2] - ax, ey = geometry[j + 3] - ay;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const px = ax - x1, py = ay - y1, t = (px * ey - py * ex) / den, u = (px * dy - py * dx) / den;
        if (t >= -1e-10 && u >= 0 && u <= 1) length = Math.min(length, Math.max(0, t));
    }
    const offset = 8 + geometry[4] * 4;
    for (let i = 0; i < geometry[5]; i++) {
        const j = offset + i * 8;
        ellipse(geometry[j], geometry[j + 1], geometry[j + 2], geometry[j + 3]);
    }
    if (length <= 1e-8) return undefined;
    return { x1, y1, x2: x1 + dx * length, y2: y1 + dy * length };
}
