/** Aperture centres in source pixels with the runtime pocket IDs. */
export const TABLE_ARTWORK = {
    width: 1448, height: 2608, clothWidth: 1160, centreX: 724, centreY: 1304,
    pockets: [
        { id: 0, x: 112.6, y: 111.9 }, { id: 1, x: 1332.7, y: 112.0 },
        { id: 2, x: 1332.7, y: 2490.5 }, { id: 3, x: 112.6, y: 2490.5 },
        { id: 4, x: 72.7, y: 1302 }, { id: 5, x: 1373.4, y: 1302 },
    ],
} as const;

/** One uniform scale preserves corner caps, highlights and texture density.
 * The recovered cloth's 1.91/.954 ratio differs slightly from the source's 2:1;
 * do not stretch the image to conceal that subpixel difference. */
export function tableArtworkSize(clothWidth: number, tableVersion = 3): { width: number; height: number } {
    const scale = clothWidth / TABLE_ARTWORK.clothWidth * (tableVersion === 4 ? 1.0055 : 1);
    return { width: TABLE_ARTWORK.width * scale, height: TABLE_ARTWORK.height * scale };
}
export function artworkPoint(x: number, y: number, clothWidth: number, tableVersion = 3): { x: number; y: number } {
    const scale = tableArtworkSize(clothWidth, tableVersion).width / TABLE_ARTWORK.width;
    const offset = tableArtworkOffset(clothWidth, tableVersion);
    return { x: (x - TABLE_ARTWORK.centreX) * scale + offset.x, y: (TABLE_ARTWORK.centreY - y) * scale + offset.y };
}

/** Rigid whole-image calibration against the six apertures.
 * 0.55% uniform correction; material texels and corner aspect ratios stay intact. */
export function tableArtworkOffset(clothWidth: number, tableVersion: number): { x: number; y: number } {
    return tableVersion === 4 ? { x: clothWidth * .0008, y: -clothWidth * .0022 } : { x: 0, y: 0 };
}
