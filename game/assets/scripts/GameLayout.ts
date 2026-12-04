/** The recovered world is centred on the cloth; layout sizes remain UI units. */
export const PHYSICAL_TABLE = { width: .954, height: 1.91, radius: .028575 } as const;
export function worldToTable(x: number, y: number, scale: number): { x: number; y: number } {
    return { x: x * scale, y: y * scale };
}
export function tableToWorld(x: number, y: number, scale: number): { x: number; y: number } {
    return { x: x / scale, y: y / scale };
}
/** Normal release mapping from the original power control. Cancellation never calls this. */
export function releasedShotPower(dragRatio: number): number {
    if (!Number.isFinite(dragRatio) || dragRatio < .045) return 0;
    return .025 + .975 * (Math.min(1, dragRatio) - .045) / .955;
}
export const FINE_AIM_RADIANS_PER_UNIT = .65 * .0005;
/** Preserve the original cue offset relative to the displayed ball diameter. */
export function cueOffset(radius: number, dragRatio: number): { base: number; pullback: number } {
    const unit = radius / (PHYSICAL_TABLE.radius * 468.4085);
    return { base: 25 * unit, pullback: 180 * Math.max(0, Math.min(1, dragRatio)) * unit };
}
// Normalized measurements of the approved 474x672 reference. The playable
// rectangle is 290x580; every structural artwork dimension uses this unit.
export const TABLE3_REFERENCE = { clothWidth: 290, rail: 36, cushion: 12,
    cornerSupport: 28, sideSupport: 26 } as const;
export const STANDARD_LAYOUT = {
    tableWidth: 280, tableY: 20, dragPower: false,
    cueX: -173, cueY: -110, cueHeight: 142, cueTravel: 100,
    ballScale: 1.18, readableBallNumbers: false,
    playerX: 165, playerY: 236, playerScale: 1,
    menuX: 162, menuY: 396, menuTouchSize: 46,
    buttonX: -38, buttonY: -362, buttonWidth: 282, buttonHeight: 60,
    buttonFont: 17, helpFont: 11,
    spinX: 147, spinY: -355, spinWidth: 64, spinHeight: 81, spinRadius: 18,
    spinTouchX: 148, spinTouchY: -353.5, spinTouchWidth: 66, spinTouchHeight: 85,
    fineAimX: 0, fineAimY: 0, fineAimWidth: 0, fineAimHeight: 0, fineAimTouchWidth: 0,
    powerX: -143, powerY: -302, powerValueX: 77, powerValueY: -302,
    powerBarX: -38, powerBarY: -321, powerBarWidth: 282,
    statusY: 383, toastY: 365, panelScale: 1, panelY: 0,
};

// The host's microphone row occupies the top, and chat/actions cover the bottom.
// The native table uses ~75% of screen width including rails; compact side HUD
// and central transient actions stay inside the same 390 x 844 coordinate system.
export const LIVE_ROOM_LAYOUT: typeof STANDARD_LAYOUT = {
    tableWidth: 250, tableY: 0, dragPower: true,
    cueX: -170, cueY: -148, cueHeight: 192, cueTravel: 174,
    ballScale: 1, readableBallNumbers: false,
    playerX: 173, playerY: 204, playerScale: .62,
    menuX: 173, menuY: -36, menuTouchSize: 44,
    buttonX: 0, buttonY: -132, buttonWidth: 174, buttonHeight: 36,
    buttonFont: 12, helpFont: 8,
    spinX: 173, spinY: -82, spinWidth: 34, spinHeight: 44, spinRadius: 11,
    spinTouchX: 173, spinTouchY: -82, spinTouchWidth: 40, spinTouchHeight: 44,
    // Grow the roller upward; its lower edge still clears the lower overlay.
    // Move the preceding HUD up with it, retaining ball spacing and the distinct
    // menu/spin/roller touch regions. Embedded viewports place this stack below
    // their own ball column instead of using these Android coordinates.
    fineAimX: 173, fineAimY: -158, fineAimWidth: 34, fineAimHeight: 100, fineAimTouchWidth: 40,
    powerX: -173, powerY: -148, powerValueX: -173, powerValueY: -254,
    powerBarX: -173, powerBarY: -148, powerBarWidth: 32,
    statusY: 232, toastY: 232, panelScale: .72, panelY: 40,
};

export function containsControl(x: number, y: number, cx: number, cy: number, width: number, height: number, margin = 0): boolean {
    return Math.abs(x - cx) < width / 2 + margin && Math.abs(y - cy) < height / 2 + margin;
}

export interface EmbeddedViewport {
    width: number; height: number; scale: number;
    layout: typeof STANDARD_LAYOUT;
    outerWidth: number; outerHeight: number;
    tableTop: number; tableBottom: number;
    groupY: number; groupStep: number;
    trayY: number; trayWidth: number; statusWidth: number;
}

/** The table stays in the host's playable region while its drawing surface may
 * extend behind the room chrome. Coordinates are UIKit points from top-left. */
export interface PlayableRegion { x: number; y: number; width: number; height: number; }
export interface ExpandedEmbeddedViewport extends EmbeddedViewport {
    renderWidth: number; renderHeight: number;
    offsetX: number; offsetY: number;
}

/** A native Surface fills its host without changing the 390-unit table width. */
export function widthLockedViewport(frameWidth: number, frameHeight: number, designWidth = 390):
    { width: number; height: number } | undefined {
    if (![frameWidth, frameHeight, designWidth].every(Number.isFinite) ||
        frameWidth <= 0 || frameHeight <= 0 || designWidth <= 0) return undefined;
    return { width: designWidth, height: designWidth * frameHeight / frameWidth };
}

/** Preserve Android's room controls and outer table top across authoritative rail versions. */
export function compactHostLayout(tableVersion = 2): typeof STANDARD_LAYOUT {
    const oldRail = tableRailRatio(2), rail = tableRailRatio(tableVersion);
    const tableWidth = LIVE_ROOM_LAYOUT.tableWidth * (1 + 2 * oldRail) / (1 + 2 * rail);
    const top = LIVE_ROOM_LAYOUT.tableY + LIVE_ROOM_LAYOUT.tableWidth * (2 + 2 * oldRail) / 2;
    return { ...LIVE_ROOM_LAYOUT, tableWidth, tableY: top - tableWidth * (2 + 2 * rail) / 2 };
}

/** Local UIKit points after host clipping/H5 insets. Short viewports scale the
 * complete portrait HUD; networking and the physical 1.27 x 2.54 table stay fixed. */
export function embeddedViewport(pointWidth: number, pointHeight: number, tableVersion = 2): EmbeddedViewport | undefined {
    if (!Number.isFinite(pointWidth) || !Number.isFinite(pointHeight) || pointWidth <= 0 || pointHeight <= 0) return undefined;
    const scale = Math.min(1, pointWidth / 320, pointHeight / 540);
    const width = pointWidth / scale, height = pointHeight / scale;
    // Frame thickness is selected with authoritative table geometry. Table 2
    // keeps its old ratio; table 3 uses the measured reference rail.
    const railRatio = tableRailRatio(tableVersion);
    const targetOuterWidth = Math.min(width * .75, width - 92);
    const tableWidth = Math.min(targetOuterWidth / (1 + 2 * railRatio), (height - 8 - 28) / (2 + 2 * railRatio));
    const outerWidth = tableWidth * (1 + 2 * railRatio), outerHeight = tableWidth * (2 + 2 * railRatio);
    const top = height / 2 - 8, bottom = top - outerHeight;
    const sideX = outerWidth / 2 + Math.min((width - outerWidth) / 4, 28);
    // Keep seven 20-unit balls distinct: 24-unit centers leave a 4-unit gap.
    // Starting 12 units higher balances the extra column height around the
    // previous HUD placement and keeps the first ball clear of the nickname.
    const groupY = top - 86, groupStep = 24;
    const groupBottom = groupY - 6 * groupStep - 10;
    const cueHeight = Math.min(190, outerHeight - (top - groupBottom) - 42);
    const cueY = groupBottom - 16 - cueHeight / 2;
    // Keep dialogs in the upper part of the viewport, above the host chat.
    const panelScale = Math.min(.72, (width - 16) / 332, (height * .58 - 16) / 440);
    const layout: typeof STANDARD_LAYOUT = {
        ...LIVE_ROOM_LAYOUT, tableWidth, tableY: top - outerHeight / 2,
        cueX: -sideX, cueY, cueHeight, cueTravel: cueHeight - 18,
        playerX: sideX, playerY: top - 26, playerScale: .64,
        menuX: sideX, menuY: groupBottom - 24,
        spinX: sideX, spinY: groupBottom - 70, spinTouchX: sideX, spinTouchY: groupBottom - 70,
        fineAimX: sideX, fineAimY: groupBottom - 70 - LIVE_ROOM_LAYOUT.spinTouchHeight / 2 - 4 - LIVE_ROOM_LAYOUT.fineAimHeight / 2,
        powerX: -sideX, powerY: cueY, powerValueX: -sideX, powerValueY: cueY - cueHeight / 2 - 10,
        powerBarX: -sideX, powerBarY: cueY, powerBarWidth: 32,
        statusY: top - 54, toastY: top - 54,
        buttonX: 0, buttonY: top - 100, buttonWidth: Math.min(220, tableWidth - 16), buttonHeight: 40,
        buttonFont: 12, helpFont: 8,
        panelScale, panelY: top - 12 - 220 * panelScale,
    };
    return { width, height, scale, layout, outerWidth, outerHeight, tableTop: top, tableBottom: bottom,
        // A 20-unit tray leaves 6 units below the table and at least 2 units
        // above the clipped viewport edge, including the shortest host frame.
        groupY, groupStep, trayY: bottom - 16,
        trayWidth: outerWidth - 12, statusWidth: Math.min(260, tableWidth - 8) };
}

/** Width-locked vertical viewport expansion: retain the old table layout in
 * playable while rendering the cue across the larger host surface. */
export function expandedEmbeddedViewport(renderWidth: number, renderHeight: number,
                                         playable: PlayableRegion, tableVersion = 2): ExpandedEmbeddedViewport | undefined {
    if (![renderWidth, renderHeight, playable.x, playable.y, playable.width, playable.height].every(Number.isFinite) ||
        renderWidth <= 0 || renderHeight <= 0 || playable.width <= 0 || playable.height <= 0 ||
        playable.x < 0 || playable.y < 0 || playable.x + playable.width > renderWidth + .01 ||
        playable.y + playable.height > renderHeight + .01) return undefined;
    const viewport = embeddedViewport(playable.width, playable.height, tableVersion);
    if (!viewport) return undefined;
    const scale = viewport.scale;
    return { ...viewport, renderWidth: renderWidth / scale, renderHeight: renderHeight / scale,
        offsetX: (playable.x + playable.width / 2 - renderWidth / 2) / scale,
        offsetY: (renderHeight / 2 - playable.y - playable.height / 2) / scale };
}

/** Rail art and viewport must use the same versioned ratio. */
export function tableRailRatio(tableVersion: number): number { return tableVersion >= 3 ? TABLE3_REFERENCE.rail / TABLE3_REFERENCE.clothWidth : 3.8 * .028575 / 1.27; }

// Safe pre-scene default; native viewport delivery replaces it before gameplay.
export const EMBEDDED_LAYOUT: typeof STANDARD_LAYOUT = embeddedViewport(376, 360)!.layout;

/** Internal H5 device-comparison preset. Default preview stays 390x844. */
export function portraitPreviewHeight(search: string): number {
    const match = /(?:^|[?&])previewHeight=([0-9]+(?:\.[0-9]+)?)(?:&|$)/.exec(search);
    const height = match ? Number(match[1]) : 844;
    return Number.isFinite(height) && height >= 374 && height <= 1200 ? height : 844;
}
