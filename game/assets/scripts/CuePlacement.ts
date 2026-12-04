/** UI preview only. Shared Native/Worker geometry remains the placement authority. */
export const BREAK_PLACEMENT_LINE_Y = -.5509;
export function openingCuePlacement(phase: number, breaking: number, foul: number): boolean {
    return phase === 1 && breaking === 1 && foul === 0;
}
export function clampOpeningCue(x: number, y: number, radius: number, width = .954, height = 1.91,
    lineY = BREAK_PLACEMENT_LINE_Y): { x: number; y: number } {
    return { x: Math.max(-width / 2 + radius, Math.min(width / 2 - radius, x)),
        y: Math.max(-height / 2 + radius, Math.min(lineY, y)) };
}
