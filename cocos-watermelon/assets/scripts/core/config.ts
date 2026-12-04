export const RULES_VERSION = 5;
export const WORLD = Object.freeze({
  width: 584,
  floor: 0,
  spawnY: 706,
  rimY: 620,
  gravity: 1600,
  fixedStep: 1 / 60,
  substeps: 3,
  solverIterations: 8,
  dropCooldown: 0.38,
  mergeGrace: 0.08,
  maxFruits: 160,
});

export const PHYSICS = Object.freeze({
  linearDamping: 0.08,
  angularDamping: 0.12,
  fruitFriction: 0.28,
  floorFriction: 0.45,
  wallFriction: 0.12,
  floorRollingResistance: 0.015,
  fruitRollingResistance: 0.015,
  staticContactSpeed: 12,
  staticSupportCross: 0.15,
  contactSlop: 0.015,
  bounceThreshold: 100,
  fruitRestitution: 0.38,
  floorRestitution: 0.18,
  wallRestitution: 0.16,
  impactThreshold: 180,
  impactMinDeltaVelocity: 12,
  impactVelocityScale: 800,
  maxImpactEventsPerTick: 8,
  axialContactTolerance: 0.0001,
  axialContactOffset: 0.01,
});

export const POWERUPS = Object.freeze({
  usesPerRound: 3,
  shakeTicks: 132,
  shakeLiftTicks: 18,
  shakeActiveTicks: 96,
  shakeDirectionTicks: 12,
  shakeAcceleration: 2800,
  shakeLiftVelocity: 360,
  removeWindupTicks: 48,
  comboWindowTicks: 60,
  comboPromptMinimum: 5,
  comboPromptUpperTier: 10,
});

export const FRUITS = Object.freeze([
  { name: "樱桃", radius: 20, color: "E85869", rim: "B83D59", points: 0 },
  { name: "草莓", radius: 27, color: "F77F89", rim: "D9566D", points: 1 },
  { name: "葡萄", radius: 35, color: "A88ACC", rim: "8063B1", points: 3 },
  { name: "橘子", radius: 43, color: "FFB455", rim: "E58D30", points: 6 },
  { name: "甜橙", radius: 52, color: "FFC94F", rim: "E5A631", points: 10 },
  { name: "苹果", radius: 63, color: "F58A75", rim: "D46759", points: 15 },
  { name: "梨子", radius: 73, color: "D5DB77", rim: "A4B454", points: 21 },
  { name: "桃子", radius: 84, color: "F6A6AB", rim: "DB828D", points: 28 },
  { name: "菠萝", radius: 96, color: "F1CB64", rim: "C7A441", points: 36 },
  { name: "蜜瓜", radius: 111, color: "BDD58A", rim: "8DAF64", points: 45 },
  { name: "西瓜", radius: 128, color: "6DAF7C", rim: "438362", points: 66 },
]);

export type RoundPhase = "playing" | "paused" | "over";
export interface FruitBody {
  id: number;
  level: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Radians, counterclockwise; contact friction transfers motion into spin. */
  angle: number;
  angularVelocity: number;
  bornAt: number;
}
export interface PendingRemoval {
  id: number;
  operationId: string;
  startedTick: number;
  impactTick: number;
}
export type ComboEffectType = "cool" | "sweet" | "delicious" | "fantastic";
export type RoundEvent =
  | { type: "drop"; id: number }
  | { type: "merge"; x: number; y: number; level: number; points: number }
  | { type: "shake"; untilTick: number }
  | { type: "remove_start"; id: number; operationId: string; startedTick: number; impactTick: number }
  | { type: "remove_cancel"; id: number; operationId: string; reason: "target_changed" | "round_over" }
  | { type: "remove"; id: number; x: number; y: number; level: number; operationId: string }
  | { type: "impact"; id: number; nx: number; ny: number; strength: number }
  | { type: "combo"; count: number; x: number; y: number }
  | { type: "combo_prompt"; count: number; effectType: ComboEffectType }
  | { type: "watermelon" }
  | { type: "over"; score: number; reason: string };

export interface RoundResult {
  rulesVersion: number;
  seed: number;
  score: number;
  highestLevel: number;
  drops: number;
  ticks: number;
  watermelons: number;
}
