import { FruitBody, RoundEvent, RoundPhase, RULES_VERSION } from "./config";
import { SimulationState, WatermelonSimulation } from "./WatermelonSimulation";

export const PHYSICS_TRAJECTORY_SEEDS: readonly number[] = Object.freeze([0x5eed, 20261022, 0xc0ffee]);
const DROP_XS: readonly number[] = Object.freeze([48, 536, 160, 424, 292, 104, 480, 216, 368, 76, 508, 244, 340]);
const DROP_INTERVAL = 23;
const SAMPLE_INTERVAL = 60;
const SHAKE_TICKS: readonly number[] = Object.freeze([240, 720, 1200]);
const REMOVE_TICKS: readonly number[] = Object.freeze([420, 900, 1380]);
const QUANTIZATION_SCALE = 1000000;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const STATE_INTEGER_FIELDS = ["schema", "rulesVersion", "seed", "score", "highestLevel", "drops", "ticks",
  "watermelons", "currentLevel", "nextLevel", "randomState", "nextId", "nextDropTick",
  "shakeRemaining", "removeRemaining", "shakeUntilTick", "comboCount", "lastMergeTick"] as const;
const FRUIT_FLOAT_FIELDS = ["x", "y", "vx", "vy", "angle", "angularVelocity", "bornAt"] as const;

export interface PhysicsTrajectoryOptions {
  maxTicksPerSeed?: number;
  batchSteps?: number;
}
export interface PhysicsTrajectoryEvent { tick: number; event: RoundEvent; }
export interface PhysicsTrajectorySample {
  tick: number;
  stateHash: string;
  eventHash: string;
  eventCount: number;
  fruitCount: number;
  score: number;
  phase: RoundPhase;
}
export interface PhysicsTrajectorySeedReport {
  seed: number;
  samples: PhysicsTrajectorySample[];
  actualTicks: number;
  dropAttempts: number;
  acceptedDrops: number;
  rejectedDrops: number;
  shakeAttempts: number;
  acceptedShakes: number;
  removeAttempts: number;
  acceptedRemoves: number;
  checkpointRestores: number;
  eventCount: number;
  finalStateHash: string;
  finalEventHash: string;
  finalFruitCount: number;
  finalScore: number;
  finalPhase: RoundPhase;
  terminalReason: "tick_limit" | "spill" | "capacity";
}
export interface PhysicsTrajectoryReport {
  schema: 1;
  kind: "watermelon-physics-trajectory";
  rulesVersion: number;
  maxTicksPerSeed: number;
  batchSteps: number;
  dropEveryTicks: number;
  dropXs: number[];
  sampleEveryTicks: number;
  shakeAtTicks: number[];
  removeAtTicks: number[];
  restoreAtTick: number;
  seeds: number[];
  hashing: {
    algorithm: string;
    quantizationScale: number;
    floatingPointQuantum: number;
    rounding: string;
    canonicalFormat: string;
    stateFieldOrder: string[];
    fruitFieldOrder: string[];
    eventFieldsByType: Record<string, string[]>;
  };
  rows: PhysicsTrajectorySeedReport[];
  scope: string;
}
interface RunningSeed {
  simulation: WatermelonSimulation;
  samples: PhysicsTrajectorySample[];
  eventHash: number;
  eventCount: number;
  dropAttempts: number;
  acceptedDrops: number;
  shakeAttempts: number;
  acceptedShakes: number;
  removeAttempts: number;
  acceptedRemoves: number;
  checkpointRestores: number;
  terminalReason?: "spill" | "capacity";
}

function decimalInteger(value: number): string {
  if (!Number.isSafeInteger(value)) throw Error("Trajectory integer is outside the safe integer range");
  // Safe integers are below 1e21, so String has no exponent notation. Both
  // integer and rounded floating-point negative zero canonicalize to "0".
  return String(value);
}
function quantized(value: number): string {
  if (!Number.isFinite(value)) throw Error("Trajectory floating-point value is not finite");
  return decimalInteger(Math.round(value * QUANTIZATION_SCALE));
}
function fnvUpdate(hash: number, canonical: string): number {
  // Every field name, enum, separator and canonical number below is ASCII;
  // charCodeAt is therefore the same byte sequence as UTF-8.
  for (let index = 0; index < canonical.length; index++)
    hash = Math.imul(hash ^ canonical.charCodeAt(index), FNV_PRIME) >>> 0;
  return hash;
}
function hex(hash: number): string { return ("00000000" + (hash >>> 0).toString(16)).slice(-8); }
function canonicalFruit(body: FruitBody): string {
  let text = `fruit|id=${decimalInteger(body.id)}|level=${decimalInteger(body.level)}`;
  for (const field of FRUIT_FLOAT_FIELDS) text += `|${field}=${quantized(body[field])}`;
  return text + "\n";
}
function canonicalEvent(item: PhysicsTrajectoryEvent): string {
  const event = item.event;
  let text = `event-v3|tick=${decimalInteger(item.tick)}|type=${event.type}`;
  switch (event.type) {
    case "drop": text += `|id=${decimalInteger(event.id)}`; break;
    case "merge": text += `|x=${quantized(event.x)}|y=${quantized(event.y)}|level=${decimalInteger(event.level)}|points=${decimalInteger(event.points)}`; break;
    case "shake": text += `|untilTick=${decimalInteger(event.untilTick)}`; break;
    case "remove_start": text += `|id=${decimalInteger(event.id)}|operationId=${event.operationId}|startedTick=${decimalInteger(event.startedTick)}|impactTick=${decimalInteger(event.impactTick)}`; break;
    case "remove_cancel": text += `|id=${decimalInteger(event.id)}|operationId=${event.operationId}|reason=${event.reason}`; break;
    case "remove": text += `|id=${decimalInteger(event.id)}|x=${quantized(event.x)}|y=${quantized(event.y)}|level=${decimalInteger(event.level)}|operationId=${event.operationId}`; break;
    case "impact": text += `|id=${decimalInteger(event.id)}|nx=${quantized(event.nx)}|ny=${quantized(event.ny)}|strength=${quantized(event.strength)}`; break;
    case "combo": text += `|count=${decimalInteger(event.count)}|x=${quantized(event.x)}|y=${quantized(event.y)}`; break;
    case "combo_prompt": text += `|count=${decimalInteger(event.count)}|effectType=${event.effectType}`; break;
    case "watermelon": break;
    case "over": text += `|score=${decimalInteger(event.score)}|reason=${event.reason}`; break;
    default: {
      const unreachable: never = event;
      throw Error(`Unsupported trajectory event: ${String(unreachable)}`);
    }
  }
  return text + "\n";
}

/** Hash every declared checkpoint field; preserve the physics fruit-array order. */
export function hashPhysicsTrajectoryState(state: SimulationState): string {
  let canonical = "state-v3";
  for (const field of STATE_INTEGER_FIELDS) canonical += `|${field}=${decimalInteger(state[field])}`;
  canonical += `|shakeProtected=${state.shakeProtected}|pendingRemoval=`;
  canonical += state.pendingRemoval === null ? "null" : `${decimalInteger(state.pendingRemoval.id)},${state.pendingRemoval.operationId},${decimalInteger(state.pendingRemoval.startedTick)},${decimalInteger(state.pendingRemoval.impactTick)}`;
  canonical += `|endReason=${state.endReason === null ? "null" : state.endReason}|phase=${state.phase}|fruitCount=${decimalInteger(state.fruits.length)}\n`;
  for (const body of state.fruits) canonical += canonicalFruit(body);
  return hex(fnvUpdate(FNV_OFFSET, canonical));
}

/** Cumulative ordered event digest. An empty event sequence is FNV's offset basis. */
export function hashPhysicsTrajectoryEvents(events: readonly PhysicsTrajectoryEvent[]): string {
  let hash = FNV_OFFSET;
  for (const event of events) hash = fnvUpdate(hash, canonicalEvent(event));
  return hex(hash);
}

/** Offline deterministic trace; no wall clock, Cocos nodes, player data or I/O. */
export class PhysicsTrajectoryRunner {
  private readonly maxTicks: number;
  private readonly batchSteps: number;
  private seedIndex = 0;
  private completedTicks = 0;
  private running: RunningSeed | null = null;
  private rows: PhysicsTrajectorySeedReport[] = [];
  private result: PhysicsTrajectoryReport | null = null;

  constructor(options: PhysicsTrajectoryOptions = {}) {
    const maxTicks = options.maxTicksPerSeed ?? 1800, batchSteps = options.batchSteps ?? 4;
    if (!Number.isSafeInteger(maxTicks) || maxTicks < 1 || maxTicks > Math.floor(Number.MAX_SAFE_INTEGER / PHYSICS_TRAJECTORY_SEEDS.length))
      throw Error("Invalid trajectory tick limit");
    if (!Number.isSafeInteger(batchSteps) || batchSteps < 1 || batchSteps > 4) throw Error("Invalid trajectory batch length");
    this.maxTicks = maxTicks; this.batchSteps = batchSteps;
    this.beginSeed();
  }

  get progress(): { seedIndex: number; seedCount: number; tick: number; maxTicks: number; completedTicks: number; maxTotalTicks: number } {
    return { seedIndex: Math.min(this.seedIndex + 1, PHYSICS_TRAJECTORY_SEEDS.length), seedCount: PHYSICS_TRAJECTORY_SEEDS.length,
      tick: this.running?.simulation.ticks ?? (this.seedIndex < PHYSICS_TRAJECTORY_SEEDS.length ? 0 : this.rows[this.rows.length - 1]?.actualTicks ?? 0),
      maxTicks: this.maxTicks, completedTicks: this.completedTicks, maxTotalTicks: this.maxTicks * PHYSICS_TRAJECTORY_SEEDS.length };
  }
  get report(): PhysicsTrajectoryReport | null { return this.result; }

  /** At most batchSteps real physics steps across all seeds; complete calls are inert. */
  runBatch(): boolean {
    if (this.result) return true;
    let steps = 0;
    while (steps < this.batchSteps && this.seedIndex < PHYSICS_TRAJECTORY_SEEDS.length) {
      if (!this.running) this.beginSeed();
      const current = this.running!;
      let simulation = current.simulation;
      if (simulation.ticks === Math.floor(this.maxTicks / 2) && current.checkpointRestores === 0) {
        this.consumeEvents(current);
        simulation = WatermelonSimulation.restore(simulation.save());
        current.simulation = simulation;
        current.checkpointRestores++;
      }
      if (simulation.ticks % DROP_INTERVAL === 0) {
        const x = DROP_XS[current.dropAttempts % DROP_XS.length];
        current.dropAttempts++;
        if (simulation.drop(x)) current.acceptedDrops++;
        this.consumeEvents(current);
      }
      if (SHAKE_TICKS.indexOf(simulation.ticks) !== -1) {
        current.shakeAttempts++;
        if (simulation.shake()) current.acceptedShakes++;
        this.consumeEvents(current);
      }
      if (REMOVE_TICKS.indexOf(simulation.ticks) !== -1) {
        current.removeAttempts++;
        // Fruit-array order is part of the deterministic checkpoint contract.
        // A mature first survivor is a reproducible target on every runtime.
        if (simulation.removeFruit(simulation.fruits[0]?.id ?? 0, `trajectory-${simulation.seed}-${simulation.ticks}`)) current.acceptedRemoves++;
        this.consumeEvents(current);
      }
      if (simulation.phase === "playing") {
        simulation.step(); steps++; this.completedTicks++;
        this.consumeEvents(current);
      }
      if (simulation.ticks % SAMPLE_INTERVAL === 0) this.sample(current);
      if (simulation.phase === "over" || simulation.ticks >= this.maxTicks) this.finishSeed();
    }
    if (this.seedIndex === PHYSICS_TRAJECTORY_SEEDS.length) this.finishReport();
    return !!this.result;
  }

  private beginSeed(): void {
    this.running = { simulation: new WatermelonSimulation(PHYSICS_TRAJECTORY_SEEDS[this.seedIndex]),
      samples: [], eventHash: FNV_OFFSET, eventCount: 0, dropAttempts: 0, acceptedDrops: 0,
      shakeAttempts: 0, acceptedShakes: 0, removeAttempts: 0, acceptedRemoves: 0, checkpointRestores: 0 };
    // Explicit baseline before tick-zero input; subsequent event hashes include
    // the first drop at tick zero and every event emitted after it.
    this.sample(this.running);
  }
  private consumeEvents(current: RunningSeed): void {
    for (const event of current.simulation.drainEvents()) {
      current.eventHash = fnvUpdate(current.eventHash, canonicalEvent({ tick: current.simulation.ticks, event }));
      current.eventCount++;
      if (event.type === "over" && (event.reason === "spill" || event.reason === "capacity")) current.terminalReason = event.reason;
    }
  }
  private sample(current: RunningSeed): void {
    const state = current.simulation.save();
    const sample: PhysicsTrajectorySample = { tick: state.ticks, stateHash: hashPhysicsTrajectoryState(state),
      eventHash: hex(current.eventHash), eventCount: current.eventCount, fruitCount: state.fruits.length,
      score: state.score, phase: state.phase };
    if (current.samples[current.samples.length - 1]?.tick === sample.tick) current.samples[current.samples.length - 1] = sample;
    else current.samples.push(sample);
  }
  private finishSeed(): void {
    const current = this.running!;
    this.sample(current);
    const simulation = current.simulation, final = current.samples[current.samples.length - 1];
    this.rows.push({ seed: simulation.seed, samples: current.samples, actualTicks: simulation.ticks,
      dropAttempts: current.dropAttempts, acceptedDrops: current.acceptedDrops,
      rejectedDrops: current.dropAttempts - current.acceptedDrops,
      shakeAttempts: current.shakeAttempts, acceptedShakes: current.acceptedShakes,
      removeAttempts: current.removeAttempts, acceptedRemoves: current.acceptedRemoves,
      checkpointRestores: current.checkpointRestores, eventCount: current.eventCount,
      finalStateHash: final.stateHash, finalEventHash: final.eventHash,
      finalFruitCount: final.fruitCount, finalScore: final.score, finalPhase: final.phase,
      terminalReason: current.terminalReason ?? "tick_limit" });
    this.seedIndex++; this.running = null;
  }
  private finishReport(): void {
    this.result = { schema: 1, kind: "watermelon-physics-trajectory", rulesVersion: RULES_VERSION,
      maxTicksPerSeed: this.maxTicks, batchSteps: this.batchSteps, dropEveryTicks: DROP_INTERVAL,
      dropXs: [...DROP_XS], sampleEveryTicks: SAMPLE_INTERVAL, seeds: [...PHYSICS_TRAJECTORY_SEEDS],
      shakeAtTicks: [...SHAKE_TICKS], removeAtTicks: [...REMOVE_TICKS], restoreAtTick: Math.floor(this.maxTicks / 2),
      hashing: { algorithm: "FNV-1a 32-bit, offset 0x811c9dc5, prime 0x01000193, Math.imul",
        quantizationScale: QUANTIZATION_SCALE, floatingPointQuantum: 1 / QUANTIZATION_SCALE,
        rounding: "Math.round(value*1000000) to canonical decimal integer; -0 becomes 0",
        canonicalFormat: "ASCII state-v3|field=value... newline, fruit|field=value... newline, event-v3|field=value... newline; pendingRemoval=id,operationId,startedTick,impactTick or null; fruit/event order preserved; tick-zero sample precedes input",
        stateFieldOrder: [...STATE_INTEGER_FIELDS, "shakeProtected", "pendingRemoval", "endReason", "phase", "fruitCount", "fruits"],
        fruitFieldOrder: ["id", "level", ...FRUIT_FLOAT_FIELDS],
        eventFieldsByType: { drop: ["tick", "type", "id"], merge: ["tick", "type", "x", "y", "level", "points"],
          shake: ["tick", "type", "untilTick"], remove: ["tick", "type", "id", "x", "y", "level", "operationId"],
          remove_start: ["tick", "type", "id", "operationId", "startedTick", "impactTick"],
          remove_cancel: ["tick", "type", "id", "operationId", "reason"],
          impact: ["tick", "type", "id", "nx", "ny", "strength"],
          combo: ["tick", "type", "count", "x", "y"],
          combo_prompt: ["tick", "type", "count", "effectType"],
          watermelon: ["tick", "type"], over: ["tick", "type", "score", "reason"] } },
      rows: this.rows,
      scope: "Offline fixed-seed CPU trajectories with deterministic drops, shake/remove inputs and one save/restore at half the requested tick limit when reached. Complete declared save-state and ordered event fields are hashed. Quantized hashes can hide sub-quantum differences and 32-bit collisions; equal hashes are not a bitwise equality proof. This is not a player state, server trust, FPS or GPU result." };
  }
}

/** Synchronous Node/tool convenience; Android should schedule runBatch between frames. */
export function runPhysicsTrajectory(options: PhysicsTrajectoryOptions = {}): PhysicsTrajectoryReport {
  const runner = new PhysicsTrajectoryRunner(options);
  while (!runner.runBatch()) { /* deterministic bounded batches; no wall clock */ }
  return runner.report!;
}
