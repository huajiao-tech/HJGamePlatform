/** Layout protocol 1. All rectangles use the host View's logical units, top-left origin.
 * This file is synchronized into Gomoku by scripts/sync-game-view-layout.py. */
export interface LayoutRect { x: number; y: number; width: number; height: number }
export interface LayoutInsets { left: number; top: number; right: number; bottom: number }
export interface LayoutRequest {
    version: 1; revision: number; surface: number;
    viewSize: { width: number; height: number };
    safeInsets: LayoutInsets; autoScale: 0 | 1; inputEnabled: boolean;
}
export interface LayoutResult {
    version: 1; revision: number; surface: number;
    status: 'applied' | 'insufficient_space' | 'rejected'; reason: string;
    viewSize: { width: number; height: number }; safeRect: LayoutRect;
    contentRect: LayoutRect; inputRegions: LayoutRect[];
    scale: number; autoScale: 0 | 1; inputEnabled: boolean;
}
export function isLayoutRequest(value: unknown): value is LayoutRequest {
    const v = value as LayoutRequest;
    return !!v && v.version === 1 && Number.isSafeInteger(v.revision) && v.revision > 0 &&
        Number.isSafeInteger(v.surface) && v.surface > 0 && !!v.viewSize &&
        [v.viewSize.width, v.viewSize.height].every(n => Number.isFinite(n) && n > 0) &&
        !!v.safeInsets && ['left', 'top', 'right', 'bottom'].every(k => {
            const n = v.safeInsets[k as keyof LayoutInsets]; return Number.isFinite(n) && n >= 0;
        }) && (v.autoScale === 0 || v.autoScale === 1) && typeof v.inputEnabled === 'boolean';
}
export function resolveGameViewLayout(request: LayoutRequest, width: number, height: number): LayoutResult {
    if (!isLayoutRequest(request) || ![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error('invalid_layout');
    const { viewSize, safeInsets: inset } = request;
    const safeRect = { x: Math.min(viewSize.width, inset.left), y: Math.min(viewSize.height, inset.top),
        width: Math.max(0, viewSize.width - inset.left - inset.right),
        height: Math.max(0, viewSize.height - inset.top - inset.bottom) };
    const baseScale = Math.min(viewSize.width / width, viewSize.height / height);
    const fit = Math.min(safeRect.width / width, safeRect.height / height);
    const scale = request.autoScale === 1 && fit > 0 ? fit : baseScale;
    const fits = fit > 0 && scale <= fit + 1e-9;
    const contentRect = { x: safeRect.x + (safeRect.width - width * scale) / 2,
        y: safeRect.y + (safeRect.height - height * scale) / 2, width: width * scale, height: height * scale };
    return { version: 1, revision: request.revision, surface: request.surface,
        status: fits ? 'applied' : 'insufficient_space', reason: fits ? '' : 'content_does_not_fit',
        viewSize: { ...viewSize }, safeRect, contentRect, scale, autoScale: request.autoScale,
        inputEnabled: fits && request.inputEnabled, inputRegions: fits && request.inputEnabled ? [{ ...contentRect }] : [] };
}
export function containsLayoutPoint(result: LayoutResult, x: number, y: number): boolean {
    return result.inputRegions.some(r => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
}
