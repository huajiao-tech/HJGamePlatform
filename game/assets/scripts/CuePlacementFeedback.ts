/** Opening-placement presentation only; no timers or simulation state. Times are milliseconds. */
export const OPENING_PLACEMENT_STYLE = {
    color: [232, 255, 246] as const,
    peakOpacity: .6,
    restingOpacity: .2,
    lineOpacity: .1,
    riseMs: 200,
    settleMs: 200,
    releaseMs: 200,
};

export class CuePlacementFeedback {
    private grabbedAt?: number;
    private releasedAt?: number;
    private releasedOpacity = 0;

    get fading(): boolean { return this.releasedAt !== undefined; }
    get active(): boolean { return this.grabbedAt !== undefined; }

    grab(now: number): void {
        this.grabbedAt = now;
        this.releasedAt = undefined;
        this.releasedOpacity = 0;
    }

    release(now: number): void {
        if (!this.active || this.fading) return;
        this.releasedOpacity = this.opacity(now);
        this.releasedAt = now;
    }

    clear(): void {
        this.grabbedAt = this.releasedAt = undefined;
        this.releasedOpacity = 0;
    }

    opacity(now: number): number {
        if (this.grabbedAt === undefined) return 0;
        const style = OPENING_PLACEMENT_STYLE;
        if (this.releasedAt !== undefined) {
            const elapsed = Math.max(0, now - this.releasedAt);
            if (elapsed >= style.releaseMs) { this.clear(); return 0; }
            return this.releasedOpacity * (1 - elapsed / style.releaseMs);
        }
        const elapsed = Math.max(0, now - this.grabbedAt);
        if (elapsed < style.riseMs) return style.peakOpacity * elapsed / style.riseMs;
        if (elapsed < style.riseMs + style.settleMs) {
            return style.peakOpacity + (style.restingOpacity - style.peakOpacity) *
                (elapsed - style.riseMs) / style.settleMs;
        }
        return style.restingOpacity;
    }
}

export function openingPlacementVisuals(width: number, height: number, ballRadius: number, lineY: number) {
    const scale = width / 290;
    const x = -width / 2 + ballRadius, y = -height / 2 + ballRadius;
    const maskWidth = width - 2 * ballRadius, maskHeight = lineY - y;
    return { x, y, width: maskWidth, height: maskHeight,
        radius: Math.min(3 * scale, maskWidth / 2, maskHeight / 2), lineThickness: .75 * scale };
}
