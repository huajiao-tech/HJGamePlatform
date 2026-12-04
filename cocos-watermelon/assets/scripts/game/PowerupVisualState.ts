/** Local targeting only. Uses and authority stay with the caller. */
export class RemoveFruitSelection {
  active = false;

  begin(allowed: boolean): boolean {
    this.active = !!allowed;
    return this.active;
  }
  cancel(): void { this.active = false; }
  reconcile(allowed: boolean): void { if (!allowed) this.active = false; }

  trustedId(visualId: number, resolve: (id: number) => number | null): number | null {
    if (!this.active || !Number.isSafeInteger(visualId)) return null;
    const id = resolve(visualId);
    return Number.isSafeInteger(id) && id! > 0 ? id : null;
  }
}

/** Pass actual in-board fruits only; a preview is not a selectable body. */
export function pickFruitVisualId(fruits: ReadonlyArray<{ id: number; x: number; y: number; radius: number; scaleX?: number; scaleY?: number; angle?: number }>,
  x: number, y: number): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  let chosen: number | null = null, nearest = Infinity;
  for (const fruit of fruits) {
    if (!Number.isSafeInteger(fruit.id) || !Number.isFinite(fruit.x) || !Number.isFinite(fruit.y) ||
      !Number.isFinite(fruit.radius) || fruit.radius <= 0) continue;
    const scaleX = fruit.scaleX ?? 1, scaleY = fruit.scaleY ?? 1, angle = fruit.angle ?? 0;
    if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || !Number.isFinite(angle) || scaleX <= 0 || scaleY <= 0) continue;
    const px = (x - fruit.x) / fruit.radius, py = (y - fruit.y) / fruit.radius;
    const dx = (px * Math.cos(angle) + py * Math.sin(angle)) / scaleX;
    const dy = (-px * Math.sin(angle) + py * Math.cos(angle)) / scaleY;
    const distance = dx * dx + dy * dy;
    // Dividing before squaring avoids treating overflowed Infinity <= Infinity
    // as an inside hit. A tie belongs to the later, visually higher fruit.
    if (Number.isFinite(distance) && distance <= 1 && distance <= nearest) {
      chosen = fruit.id; nearest = distance;
    }
  }
  return chosen;
}

/** Only the confirmed prompt chooses an English word; numeric combos are separate. */
export function comboText(effectType: unknown): string {
  switch (effectType) {
    case "cool": return "COOL";
    case "sweet": return "SWEET";
    case "delicious": return "DELICIOUS";
    case "fantastic": return "FANTASTIC";
    default: return "";
  }
}

export const COMBO_PROMPT_SECONDS = 1.4;
export interface ComboPromptFrame { scale: number; rise: number; opacity: number; }

/** Reuses the caller's frame: .3s pop in, .8s hold, .3s shrink and fade out. */
export function comboPromptFrame(life: number, frame: ComboPromptFrame): ComboPromptFrame {
  if (!Number.isFinite(life) || life <= 0) {
    frame.scale = 0; frame.rise = 0; frame.opacity = 0;
    return frame;
  }
  const remaining = Math.min(COMBO_PROMPT_SECONDS, life);
  const elapsed = COMBO_PROMPT_SECONDS - remaining;
  if (elapsed < 0.3 - 1e-9) {
    const progress = elapsed / 0.3;
    frame.scale = progress < 0.5 ? 0.72 + progress * 0.92 : 1.18 - (progress - 0.5) * 0.36;
    frame.rise = 0; frame.opacity = Math.floor(255 * progress);
  } else if (remaining >= 0.3 - 1e-9) {
    frame.scale = 1; frame.rise = 0; frame.opacity = 255;
  } else {
    const progress = Math.min(1, remaining / 0.3);
    frame.scale = progress; frame.rise = 18 * (1 - progress); frame.opacity = Math.floor(255 * progress);
  }
  return frame;
}

export const SCORE_FLOAT_SECONDS = 0.65;
export const SCORE_FLOAT_CAPACITY = 16;
export interface ScoreFloatSlot { x: number; y: number; level: number; points: number; life: number; }

/** Bounded animation payloads. Spawn and clear reuse the original slot objects. */
export class ScoreFloatPool {
  readonly slots: ScoreFloatSlot[];
  private recycle = 0;

  constructor(capacity = SCORE_FLOAT_CAPACITY) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > SCORE_FLOAT_CAPACITY)
      throw RangeError("Score float capacity must be an integer from 1 to 16");
    this.slots = Array.from({ length: capacity }, () => ({ x: 0, y: 0, level: 0, points: 0, life: 0 }));
  }

  /** Returns -1 for invalid payloads without changing the pool. */
  spawn(x: number, y: number, level: number, points: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isSafeInteger(level) || level < 0 ||
      !Number.isSafeInteger(points)) return -1;
    let index = -1;
    for (let candidate = 0; candidate < this.slots.length; candidate++) {
      if (this.slots[candidate].life <= 0) { index = candidate; break; }
    }
    if (index === -1) { index = this.recycle; this.recycle = (this.recycle + 1) % this.slots.length; }
    const slot = this.slots[index];
    slot.x = x; slot.y = y; slot.level = level; slot.points = points; slot.life = SCORE_FLOAT_SECONDS;
    return index;
  }

  advance(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    for (const slot of this.slots) if (slot.life > 0) slot.life = Math.max(0, slot.life - dt);
  }
  clear(): void {
    for (const slot of this.slots) { slot.x = 0; slot.y = 0; slot.level = 0; slot.points = 0; slot.life = 0; }
    this.recycle = 0;
  }
}

export interface BoardMotionFrame { x: number; y: number; angle: number; }
export interface ShakeVisualTiming { shakeTicks: number; shakeLiftTicks: number; shakeActiveTicks: number; shakeDirectionTicks: number; }
/** One transform for frame, fruit, effects and inverse picking. Absolute authority ticks survive reconnect. */
export function boardMotionFrame(untilTick: number, tick: number, frame: BoardMotionFrame, timing: ShakeVisualTiming): BoardMotionFrame {
  const duration = timing?.shakeTicks, lift = timing?.shakeLiftTicks, active = timing?.shakeActiveTicks;
  const direction = timing?.shakeDirectionTicks, remaining = untilTick - tick;
  if (!Number.isFinite(duration) || !Number.isFinite(lift) || !Number.isFinite(active) || !Number.isFinite(direction) || duration <= 0 || lift <= 0 || active <= 0 || direction <= 0 || lift + active >= duration) {
    frame.x = 0; frame.y = 0; frame.angle = 0; return frame;
  }
  if (!Number.isFinite(remaining) || remaining <= 0 || remaining >= duration) {
    frame.x = 0; frame.y = 0; frame.angle = 0; return frame;
  }
  const elapsed = duration - remaining;
  if (elapsed < lift) {
    const p = elapsed / lift; frame.x = 0; frame.angle = 0; frame.y = 35 * p * p * (3 - 2 * p);
  } else if (elapsed <= lift + active) {
    const cycles = active / (4 * direction);
    const p = (elapsed - lift) / active, oscillation = Math.sin(p * Math.PI * 2 * cycles);
    // Tilt opposite the translation. At rim y=240, the former same-phase
    // rotation cancelled most of the 18px shift (only 5.4px remained).
    // This rocks around the lower box and gives the mouth a clear 30.6px swing.
    frame.x = 18 * oscillation; frame.y = 35; frame.angle = -3 * oscillation;
  } else {
    const p = remaining / (duration - lift - active); frame.x = 0; frame.angle = 0; frame.y = 35 * p * p * (3 - 2 * p);
  }
  return frame;
}
export function inverseBoardPoint(x: number, y: number, frame: BoardMotionFrame, point: { x: number; y: number }): typeof point {
  const angle = -frame.angle * Math.PI / 180, dx = x - frame.x, dy = y - frame.y;
  point.x = dx * Math.cos(angle) - dy * Math.sin(angle);
  point.y = dx * Math.sin(angle) + dy * Math.cos(angle); return point;
}
export interface HammerFrame { angle: number; lift: number; smoke: number; visible: boolean; }
export function hammerFrame(pending: { startedTick: number; impactTick: number } | null, tick: number, frame: HammerFrame): HammerFrame {
  frame.angle = 0; frame.lift = 0; frame.smoke = 0; frame.visible = false;
  if (!pending || !Number.isFinite(tick) || tick < pending.startedTick || tick >= pending.impactTick + 24) return frame;
  frame.visible = true;
  if (tick >= pending.impactTick) { frame.smoke = Math.max(0, 1 - (tick - pending.impactTick) / 24); return frame; }
  const progress = Math.max(0, Math.min(1, (tick - pending.startedTick) / Math.max(1, pending.impactTick - pending.startedTick)));
  const lift = progress < 0.75 ? Math.sin(progress / 0.75 * Math.PI / 2) : Math.cos((progress - 0.75) / 0.25 * Math.PI / 2);
  frame.angle = -65 * lift; frame.lift = 72 * lift; return frame;
}
export function impactScale(age: number, strength: number, frame: { x: number; y: number }): typeof frame {
  const squash = Number.isFinite(age) && age >= 0 && age < 0.18 ? Math.sin(age / 0.18 * Math.PI) * Math.max(0, Math.min(1, strength)) * 0.16 : 0;
  frame.x = 1 + squash; frame.y = 1 / frame.x; return frame;
}
/** Squash local Y into the collision normal; counter-rotate art to retain its real pose. */
export function collisionArtAngles(nx: number, ny: number, bodyDegrees: number, frame: { outer: number; inner: number }): typeof frame {
  frame.outer = Number.isFinite(nx) && Number.isFinite(ny) && Math.hypot(nx, ny) > 0 ? Math.atan2(ny, nx) * 180 / Math.PI - 90 : 0;
  frame.inner = bodyDegrees - frame.outer; return frame;
}
export function scorePulseScale(life: number): number {
  return Number.isFinite(life) && life > 0 && life < .22 ? 1 + .12 * Math.sin(life / .22 * Math.PI) : 1;
}

export interface ComboPromptLayout { width: number; height: number; maxScale: number; }
/** Keep each tier modest; the full sticker, including pop overshoot, fits 55% of the box. */
export function comboPromptLayout(effect: unknown, boxWidth: number, frame: ComboPromptLayout): ComboPromptLayout {
  const width = effect === "cool" ? 300 : effect === "sweet" ? 304 : effect === "delicious" ? 308 : effect === "fantastic" ? 310 : 0;
  if (!width || !Number.isFinite(boxWidth) || boxWidth <= 0) {
    frame.width = 0; frame.height = 0; frame.maxScale = 0; return frame;
  }
  frame.width = Math.min(width, boxWidth * .55); frame.height = frame.width / 3;
  frame.maxScale = Math.min(1.18, boxWidth * .55 / frame.width); return frame;
}
/** Compress overshoot smoothly, rather than clipping its peak into a flat plateau. */
export function comboPromptDisplayScale(scale: number, maxScale: number): number {
  if (!Number.isFinite(scale) || !Number.isFinite(maxScale) || scale <= 0 || maxScale < 1) return 0;
  return scale <= 1 ? scale : 1 + Math.min(1, (scale - 1) / .18) * (maxScale - 1);
}
