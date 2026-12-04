import { WORLD } from "../core/config";

export const BOARD_LIFT = 200;
export const FLOOR_Y = -380 + BOARD_LIFT;
export const FOOTER_Y = -452 + BOARD_LIFT;
const TOP_CONTROL_Y = FLOOR_Y + WORLD.rimY + 40;
// Fixed below the player strip, with artwork and input sharing one center.
export const MORE_BUTTON = { x: 270, y: -380, width: 96, height: 96 };
export const NEXT_FRUIT_PREVIEW = { x: -322, y: TOP_CONTROL_Y, radius: 34 };

/** Compress only the empty space above the rim; physical coordinates stay intact. */
export function fruitDisplayY(y: number): number {
  return FLOOR_Y + Math.min(y, WORLD.rimY) + Math.max(0, y - WORLD.rimY) * .8;
}

export function resultPanelLayout(playerCount: number, host: boolean) {
  const rows = Math.max(1, Math.min(8, playerCount));
  const listHeight = Math.max(280, rows * 76 + 20);
  const height = listHeight + 224;
  const actions: Array<{ id: "close" | "next"; x: number }> = host
    ? [{ id: "close", x: -145 }, { id: "next", x: 145 }]
    : [{ id: "close", x: 0 }];
  return { width: 610, height, listHeight, listTop: height / 2 - 85,
    firstRowY: height / 2 - 129, rowPitch: 76, buttonY: -height / 2 + 61, actions };
}

export function settlementRows<T extends { rank: number; score: number }>(players: readonly T[]): T[] {
  return [...players].sort((a, b) => a.rank - b.rank || b.score - a.score);
}
