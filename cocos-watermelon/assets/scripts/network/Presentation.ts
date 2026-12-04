import { POWERUPS, RoundEvent } from "../core/config";
import type { SimulationState } from "../core/WatermelonSimulation";

// The authority can deliver a full 64-frame history in one message. Keep one
// displayed anchor plus two history windows so a legal catch-up batch does not
// force a network resync (and lock gameplay input) merely because it exceeds 32.
export const MAX_BUFFERED_PRESENTATION_FRAMES = 1 + 2 * 64;

export interface PresentationFruit {
  id: number;
  level: number;
  x: number;
  y: number;
  angle: number;
  bornAt: number;
}

export type PresentationEvent = RoundEvent & {
  eventId: string;
  tick: number;
  operationId?: string;
};

// Public presentation strips operation credentials; command processing still
// requires PresentationEvent. Rendering accepts either visual projection.
type OptionalOperation<T> = T extends unknown ? Omit<T, "operationId"> & { operationId?: string } : never;
export type VisualPresentationEvent = OptionalOperation<PresentationEvent>;

/** A committed sample or event boundary, ordered within one match. */
export interface PresentationFrame {
  sequence: number;
  ticks: number;
  score: number;
  drops: number;
  currentLevel: number;
  nextLevel: number;
  canDrop: boolean;
  shakeRemaining: number;
  removeRemaining: number;
  shakeUntilTick: number;
  shakeProtected: boolean;
  pendingRemoval: SimulationState["pendingRemoval"];
  endReason: SimulationState["endReason"];
  comboCount: number;
  lastMergeTick: number;
  fruits: PresentationFruit[];
  events: PresentationEvent[];
}

export interface PresentationUpdate {
  matchId: string;
  status: string;
  frameSequence: number;
  frames: PresentationFrame[];
  presentationReset: boolean;
}

/** Required gameplay data must never silently become fresh tool allowances. */
export function validPowerupState(value: any): boolean {
  const integer = (n: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
  if (!value || !integer(value.ticks, 0) || typeof value.shakeProtected !== "boolean" ||
    !(value.endReason === null || ["spill", "capacity", "left", "idle", "disconnected"].indexOf(value.endReason) !== -1)) return false;
  const pending = value.pendingRemoval;
  if (value.endReason !== null && (value.shakeProtected || pending !== null)) return false;
  if (pending !== null && (!pending || !integer(pending.id, 1) ||
    typeof pending.operationId !== "string" || !pending.operationId.trim() || pending.operationId.length > 128 ||
    !integer(pending.startedTick, 0, value.ticks) || !integer(pending.impactTick, value.ticks + 1) ||
    pending.impactTick - pending.startedTick !== POWERUPS.removeWindupTicks || value.removeRemaining > 2 ||
    value.shakeUntilTick > value.ticks)) return false;
  return integer(value.shakeRemaining, 0, 3) &&
    integer(value.removeRemaining, 0, 3) && integer(value.shakeUntilTick, 0) &&
    value.shakeUntilTick <= value.ticks + POWERUPS.shakeTicks &&
    (value.shakeUntilTick <= value.ticks || value.shakeProtected || value.endReason !== null) && integer(value.comboCount, 0) &&
    (value.comboCount === 0 ? value.lastMergeTick === -181 : integer(value.lastMergeTick, 0, value.ticks) &&
      value.ticks - value.lastMergeTick < POWERUPS.comboWindowTicks);
}

export interface PresentationDiagnostic {
  kind: "reset" | "buffering" | "buffer_ready" | "catch_up" | "sequence_gap" | "terminal_start" | "terminal_complete";
  reason?: "sequence_gap" | "buffer_budget";
  displayedTick: number;
  latestTick: number;
  sequence: number;
  lagTicks: number;
  clientTicks?: { fromTick: number | null; toTick: number };
}
