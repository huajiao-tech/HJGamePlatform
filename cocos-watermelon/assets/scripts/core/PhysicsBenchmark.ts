import { FRUITS, RULES_VERSION, WORLD } from "./config";
import { SimulationState, WatermelonSimulation } from "./WatermelonSimulation";

export const PHYSICS_BENCHMARK_COUNTS = Object.freeze([20, 60, 100, 160]);
const DEFAULT_SAMPLES = 400;
const DEFAULT_WARMUP = 32;
const DEFAULT_BATCH_STEPS = 4;
const CLOCK_PROBE_READS = 4096;

export interface BenchmarkClock {
  readonly name: string;
  now(): number;
}
export interface PhysicsBenchmarkOptions {
  /** Programmatic test/tool configuration; never populated from an Intent. */
  samplesPerFixture?: number;
  warmupStepsPerFixture?: number;
  batchSteps?: number;
  clock?: BenchmarkClock;
}
export interface DurationSummary {
  count: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
  zeroSamples: number;
}
export interface PhysicsBenchmarkRow {
  targetFruitCount: number;
  measuredSteps: number;
  warmupSteps: number;
  measuredBatches: number;
  resetsAfterFruitCountChange: number;
  resetsAfterPhaseChange: number;
  actualFruitCount: { beforeMin: number; beforeMax: number; afterMin: number; afterMax: number };
  stepMs: DurationSummary;
  restoreMs: DurationSummary;
}
export interface PhysicsBenchmarkReport {
  schema: 1;
  kind: "watermelon-physics-cpu";
  rulesVersion: number;
  fixedStepMs: number;
  samplesPerFixture: number;
  warmupStepsPerFixture: number;
  batchSteps: number;
  fixture: string;
  clock: {
    name: string;
    probeReads: number;
    minObservedPositiveDeltaMs: number | null;
    zeroProbeDeltas: number;
  };
  rows: PhysicsBenchmarkRow[];
  scope: string;
}
interface Samples {
  target: number;
  fixture: SimulationState;
  warmup: number;
  steps: number[];
  restores: number[];
  countChanges: number;
  phaseChanges: number;
  beforeMin: number;
  beforeMax: number;
  afterMin: number;
  afterMax: number;
}

/** Synthetic, mature fruit: real collision and merge work, no player state. */
export function makePhysicsBenchmarkFixture(count: number): SimulationState {
  if (PHYSICS_BENCHMARK_COUNTS.indexOf(count) === -1) throw Error("Unsupported benchmark fruit count");
  const state = new WatermelonSimulation(0x5eed1000 + count).save();
  state.ticks = 120;
  state.drops = count;
  state.highestLevel = 1;
  state.nextId = count + 1;
  state.fruits = Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / 12), column = index % 12;
    const level = (row + column) % 2;
    const radius = FRUITS[level].radius;
    return { id: index + 1, level,
      x: Math.max(radius, Math.min(WORLD.width - radius, 28 + column * 47)),
      y: 28 + row * 47,
      vx: ((index % 5) - 2) * 8, vy: -(index % 3) * 5,
      angle: (index % 11) * 0.11, angularVelocity: ((index % 7) - 3) * 0.05,
      bornAt: 0 };
  });
  return state;
}

function defaultClock(): BenchmarkClock {
  if (typeof performance !== "undefined" && typeof performance.now === "function")
    return { name: "performance.now", now: () => performance.now() };
  return { name: "Date.now", now: () => Date.now() };
}
function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error(`Invalid benchmark ${name}`);
  return value;
}
function duration(start: number, end: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw Error("Benchmark clock is not finite and monotonic");
  return end - start;
}
function summarize(samples: number[]): DurationSummary {
  const ordered = [...samples].sort((a, b) => a - b);
  if (!ordered.length) throw Error("Benchmark has no timing samples");
  const percentile = (p: number) => ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)];
  return { count: ordered.length, min: ordered[0], p50: percentile(0.5), p95: percentile(0.95),
    p99: percentile(0.99), max: ordered[ordered.length - 1],
    mean: ordered.reduce((sum, value) => sum + value, 0) / ordered.length,
    zeroSamples: ordered.filter(value => value === 0).length };
}

/**
 * CPU diagnostic only. Call runBatch once per scheduled callback on JSB so a
 * long device run can yield between bounded batches. It never reads/writes
 * storage, networking, Cocos nodes, or a live simulation.
 */
export class PhysicsBenchmarkRunner {
  private readonly clock: BenchmarkClock;
  private readonly samplesPerFixture: number;
  private readonly warmupStepsPerFixture: number;
  private readonly batchSteps: number;
  private readonly clockProbe: PhysicsBenchmarkReport["clock"];
  private readonly samples: Samples[];
  private current = 0;
  private completed = 0;
  private result: PhysicsBenchmarkReport | null = null;

  constructor(options: PhysicsBenchmarkOptions = {}) {
    this.samplesPerFixture = integer(options.samplesPerFixture ?? DEFAULT_SAMPLES, 1, 10000, "sample count");
    this.warmupStepsPerFixture = integer(options.warmupStepsPerFixture ?? DEFAULT_WARMUP, 0, 1000, "warmup count");
    this.batchSteps = integer(options.batchSteps ?? DEFAULT_BATCH_STEPS, 1, 4, "batch length");
    this.clock = options.clock ?? defaultClock();
    let previous = this.clock.now(), minPositive = Infinity, zeroDeltas = 0;
    for (let index = 1; index < CLOCK_PROBE_READS; index++) {
      const now = this.clock.now(), delta = duration(previous, now);
      if (delta > 0) minPositive = Math.min(minPositive, delta);
      else zeroDeltas++;
      previous = now;
    }
    this.clockProbe = { name: this.clock.name, probeReads: CLOCK_PROBE_READS,
      minObservedPositiveDeltaMs: minPositive === Infinity ? null : minPositive, zeroProbeDeltas: zeroDeltas };
    this.samples = PHYSICS_BENCHMARK_COUNTS.map(target => ({ target, fixture: makePhysicsBenchmarkFixture(target),
      warmup: 0, steps: [], restores: [], countChanges: 0, phaseChanges: 0,
      beforeMin: Infinity, beforeMax: -Infinity, afterMin: Infinity, afterMax: -Infinity }));
  }

  get progress(): { completedSteps: number; totalSteps: number; targetFruitCount: number | null } {
    return { completedSteps: this.completed,
      totalSteps: PHYSICS_BENCHMARK_COUNTS.length * (this.samplesPerFixture + this.warmupStepsPerFixture),
      targetFruitCount: this.samples[this.current]?.target ?? null };
  }
  get report(): PhysicsBenchmarkReport | null { return this.result; }

  /** Returns true once the entire fixed suite is complete; further calls are inert. */
  runBatch(): boolean {
    if (this.result) return true;
    const row = this.samples[this.current];
    const warming = row.warmup < this.warmupStepsPerFixture;
    const remaining = warming ? this.warmupStepsPerFixture - row.warmup : this.samplesPerFixture - row.steps.length;
    const restoreStart = this.clock.now();
    const simulation = WatermelonSimulation.restore(row.fixture);
    const restoreEnd = this.clock.now();
    if (!warming) row.restores.push(duration(restoreStart, restoreEnd));
    else duration(restoreStart, restoreEnd);
    for (let index = 0; index < Math.min(this.batchSteps, remaining); index++) {
      const before = simulation.fruits.length;
      if (before !== row.target || simulation.phase !== "playing") throw Error("Benchmark fixture lost integrity");
      if (warming) { simulation.step(); row.warmup++; }
      else {
        const start = this.clock.now();
        simulation.step();
        const end = this.clock.now();
        row.steps.push(duration(start, end));
        row.beforeMin = Math.min(row.beforeMin, before); row.beforeMax = Math.max(row.beforeMax, before);
        row.afterMin = Math.min(row.afterMin, simulation.fruits.length); row.afterMax = Math.max(row.afterMax, simulation.fruits.length);
      }
      this.completed++;
      // A merge is real work inside this step. Do not then time later steps at
      // a silently reduced N: restore the fixed fixture before continuing.
      if (simulation.fruits.length !== row.target) { if (!warming) row.countChanges++; break; }
      if (simulation.phase !== "playing") { if (!warming) row.phaseChanges++; break; }
    }
    if (row.warmup >= this.warmupStepsPerFixture && row.steps.length >= this.samplesPerFixture) this.current++;
    if (this.current === this.samples.length) {
      this.result = { schema: 1, kind: "watermelon-physics-cpu", rulesVersion: RULES_VERSION,
        fixedStepMs: WORLD.fixedStep * 1000, samplesPerFixture: this.samplesPerFixture,
        warmupStepsPerFixture: this.warmupStepsPerFixture, batchSteps: this.batchSteps,
        fixture: "Mature level 0/1 checkerboard, 12 columns at 47px contact spacing, deterministic velocities; restored after at most four steps. The 160-fruit synthetic fixture reaches the capacity ceiling, so it is restored after each real step; its phase resets are reported separately.",
        clock: this.clockProbe, rows: this.samples.map(samples => ({ targetFruitCount: samples.target,
          measuredSteps: samples.steps.length, warmupSteps: samples.warmup, measuredBatches: samples.restores.length,
          resetsAfterFruitCountChange: samples.countChanges, resetsAfterPhaseChange: samples.phaseChanges,
          actualFruitCount: { beforeMin: samples.beforeMin, beforeMax: samples.beforeMax, afterMin: samples.afterMin, afterMax: samples.afterMax },
          stepMs: summarize(samples.steps), restoreMs: summarize(samples.restores) })),
        scope: "Synthetic mature fruit CPU step/restore only; excludes rendering, GPU, FPS, networking, serialization and full prediction/reconciliation. Every timed step starts at the target N; mergers may reduce N within a step. Timer deltas are observed granularity, not a hardware precision guarantee. Zero durations may be below timer granularity. No clock-overhead subtraction." };
    }
    return !!this.result;
  }
}

/** Synchronous convenience for Node/tools; JSB should schedule runBatch calls. */
export function runPhysicsBenchmark(options: PhysicsBenchmarkOptions = {}): PhysicsBenchmarkReport {
  const runner = new PhysicsBenchmarkRunner(options);
  while (!runner.runBatch()) { /* intentionally synchronous for command-line tools */ }
  return runner.report!;
}
