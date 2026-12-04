/** Opt-in development telemetry. No Cocos, storage, network, or game authority. */
export const FRAME_PROFILE_STAGES = ["input", "persist", "send", "receive", "protocol", "same_state", "restore", "prediction", "step", "history", "presentation", "network_ui", "update", "nodes", "tools", "draw_submit", "render_prepare", "render_pipeline", "present_tail"] as const;
export type FrameProfileStage = typeof FRAME_PROFILE_STAGES[number];
export interface ProfileClock { now(): number; }
export interface FrameProfileOptions { clock?: ProfileClock; warmupMs?: number; windowMs?: number; windows?: number; capacity?: number; }
export interface ProfileDistribution { count: number; p50: number; p95: number; p99: number; max: number; mean: number; }
export interface FrameProfileReport {
  schema: 1; kind: "watermelon-frame-profile"; metadata: Readonly<Record<string, string>>;
  windowIndex: number; requestedWindows: number; durationMs: number; complete: boolean; reason: string;
  frames: number; droppedSamples: number; frameIntervalsMs: ProfileDistribution;
  stagesMs: Record<string, ProfileDistribution>; counters: Record<string, number>;
  observations: Record<string, ProfileDistribution>;
  fruitCount: { min: number; max: number; groups: Record<string, number> };
  maxPredictionDebt: number; inputToDrawSubmitMs: ProfileDistribution;
  longIntervals: { over16_67Ms: number; over33_34Ms: number; over50Ms: number };
  scope: string;
}
const EMPTY = (): ProfileDistribution => ({ count: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 });
function distribution(values: number[]): ProfileDistribution {
  if (!values.length) return EMPTY();
  values.sort((a, b) => a - b);
  const at = (p: number) => values[Math.max(0, Math.ceil(values.length * p) - 1)];
  return { count: values.length, p50: at(.5), p95: at(.95), p99: at(.99), max: values[values.length - 1], mean: values.reduce((a, b) => a + b, 0) / values.length };
}
function option(value: number | undefined, fallback: number, min: number, max: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < min || result > max) throw Error("Invalid frame profile option");
  return result;
}
export class FrameProfile {
  onReport = (_report: FrameProfileReport): void => {};
  private readonly clock: ProfileClock;
  private readonly warmupMs: number;
  private readonly windowMs: number;
  private readonly windows: number;
  private readonly capacity: number;
  private readonly times: Float64Array;
  private readonly fruitCounts: Uint16Array;
  private readonly values: Float64Array;
  private readonly pending = new Float64Array(FRAME_PROFILE_STAGES.length);
  private readonly counters = new Map<string, number>();
  private readonly observations = new Map<string, number[]>();
  private readonly dropInputs = new Map<string, number>();
  private readonly visibleDrops = new Set<string>();
  private readonly inputLatencies: number[] = [];
  private started = -1;
  private windowStarted = -1;
  private lastFrame = -1;
  private lastInput = -1;
  private drawStarted = -1;
  private renderStarted = -1;
  private presentStarted = -1;
  private frameOpen = false;
  private frameCount = 0;
  private sampleCount = 0;
  private dropped = 0;
  private index = 0;
  private debt = 0;
  private stopped = false;
  readonly metadata: Readonly<Record<string, string>>;
  constructor(metadata: Record<string, string>, options: FrameProfileOptions = {}) {
    this.metadata = Object.freeze({ ...metadata });
    this.clock = options.clock ?? { now: () => typeof performance !== "undefined" ? performance.now() : Date.now() };
    this.warmupMs = option(options.warmupMs, 5000, 0, 60000);
    this.windowMs = option(options.windowMs, 30000, 1, 120000);
    this.windows = option(options.windows, 3, 1, 10);
    this.capacity = option(options.capacity, 4096, 1, 16384);
    this.times = new Float64Array(this.capacity);
    this.fruitCounts = new Uint16Array(this.capacity);
    this.values = new Float64Array(this.capacity * FRAME_PROFILE_STAGES.length);
  }
  now(): number { return this.clock.now(); }
  get elapsedMs(): number { return this.started < 0 ? 0 : Math.max(0, this.now() - this.started); }
  get windowIndex(): number { return this.index; }
  get isComplete(): boolean { return this.stopped; }
  private get collecting(): boolean { return !this.stopped && this.windowStarted >= 0; }
  beginFrame(fruitCount: number, _tick: number): void {
    if (this.stopped) return;
    const now = this.now();
    if (!Number.isFinite(now)) { this.stop("invalid_clock"); return; }
    if (this.started < 0) this.started = now;
    if (this.frameOpen) this.closeFrame(now);
    if (now - this.started < this.warmupMs) return;
    if (this.windowStarted < 0) this.windowStarted = now;
    if (now - this.windowStarted >= this.windowMs) {
      this.publish(now, true, "window_complete");
      if (this.stopped) return;
      this.windowStarted = now;
    }
    const row = this.sampleCount;
    this.frameCount++;
    if (row >= this.capacity) { this.dropped++; this.lastFrame = now; return; }
    this.times[row] = this.lastFrame < 0 ? 0 : Math.max(0, now - this.lastFrame);
    this.lastFrame = now;
    this.fruitCounts[row] = Math.max(0, Math.min(65535, Number.isFinite(fruitCount) ? Math.floor(fruitCount) : 0));
    const offset = row * FRAME_PROFILE_STAGES.length;
    for (let i = 0; i < this.pending.length; i++) { this.values[offset + i] = this.pending[i]; this.pending[i] = 0; }
    this.frameOpen = true;
  }
  record(stage: FrameProfileStage, startMs: number): void {
    if (!this.collecting) return;
    const elapsed = this.now() - startMs, index = FRAME_PROFILE_STAGES.indexOf(stage);
    if (index < 0 || !Number.isFinite(elapsed) || elapsed < 0) return;
    if (this.frameOpen) this.values[this.sampleCount * FRAME_PROFILE_STAGES.length + index] += elapsed;
    else this.pending[index] += elapsed;
  }
  count(name: string, amount = 1): void {
    if (!this.collecting || !Number.isFinite(amount)) return;
    if (!this.counters.has(name) && this.counters.size >= 32) return;
    this.counters.set(name, (this.counters.get(name) || 0) + amount);
  }
  observePredictionDebt(ticks: number): void {
    if (this.collecting && Number.isFinite(ticks)) this.debt = Math.max(this.debt, ticks);
  }
  observe(name: string, value: number): void {
    if (!this.collecting || !Number.isFinite(value)) return;
    let samples = this.observations.get(name);
    if (!samples) {
      if (this.observations.size >= 16) return;
      samples = []; this.observations.set(name, samples);
    }
    if (samples.length < this.capacity) samples.push(value);
  }
  noteDropInput(): void { if (this.collecting) this.lastInput = this.now(); }
  dropSubmitted(operationId: string): void {
    if (!this.collecting || !operationId || this.dropInputs.has(operationId)) return;
    if (this.dropInputs.size >= 128) this.dropInputs.delete(this.dropInputs.keys().next().value!);
    this.dropInputs.set(operationId, this.lastInput < 0 ? this.now() : this.lastInput); this.lastInput = -1;
  }
  dropVisible(operationId: string): void { if (!this.stopped && this.dropInputs.has(operationId)) this.visibleDrops.add(operationId); }
  beforeDraw(): void { if (this.frameOpen) { this.drawStarted = this.now(); this.renderStarted = this.presentStarted = -1; } }
  beforeRender(): void {
    if (this.drawStarted < 0) return;
    this.record("render_prepare", this.drawStarted); this.renderStarted = this.now();
  }
  afterRender(): void {
    if (this.renderStarted < 0) return;
    this.record("render_pipeline", this.renderStarted); this.renderStarted = -1; this.presentStarted = this.now();
  }
  afterDraw(): void {
    // Includes device.present and the remaining Root cleanup, not pure GPU time.
    if (this.presentStarted >= 0) this.record("present_tail", this.presentStarted);
    if (this.drawStarted >= 0) this.record("draw_submit", this.drawStarted);
    this.drawStarted = this.renderStarted = this.presentStarted = -1;
    if (this.frameOpen) this.closeFrame(this.now());
  }
  private closeFrame(now: number): void {
    for (const operationId of this.visibleDrops) {
      const input = this.dropInputs.get(operationId);
      if (input !== undefined && this.collecting && this.inputLatencies.length < this.capacity && now >= input) this.inputLatencies.push(now - input);
      this.dropInputs.delete(operationId);
    }
    this.visibleDrops.clear(); this.frameOpen = false; this.sampleCount++;
  }
  stop(reason = "stopped"): void {
    if (this.stopped) return;
    const now = this.now();
    if (this.frameOpen) this.closeFrame(now);
    if (this.windowStarted >= 0) this.publish(now, false, reason);
    this.stopped = true; this.dropInputs.clear(); this.visibleDrops.clear();
  }
  private publish(now: number, complete: boolean, reason: string): void {
    const intervals: number[] = [], stages: Record<string, ProfileDistribution> = {}, groups: Record<string, number> = {};
    let min = Infinity, max = 0, over16 = 0, over33 = 0, over50 = 0;
    for (let row = 0; row < this.sampleCount; row++) {
      const time = this.times[row]; if (time > 0) { intervals.push(time); if (time > 1000 / 60) over16++; if (time > 1000 / 30) over33++; if (time > 50) over50++; }
      const fruit = this.fruitCounts[row]; min = Math.min(min, fruit); max = Math.max(max, fruit);
      const group = fruit < 20 ? "0-19" : fruit < 60 ? "20-59" : fruit < 100 ? "60-99" : fruit < 160 ? "100-159" : "160+";
      groups[group] = (groups[group] || 0) + 1;
    }
    for (let stage = 0; stage < FRAME_PROFILE_STAGES.length; stage++) {
      const values: number[] = [];
      for (let row = 0; row < this.sampleCount; row++) values.push(this.values[row * FRAME_PROFILE_STAGES.length + stage]);
      stages[FRAME_PROFILE_STAGES[stage]] = distribution(values);
    }
    const counters: Record<string, number> = {};
    for (const [name, value] of this.counters) counters[name] = value;
    const observations: Record<string, ProfileDistribution> = {};
    for (const [name, values] of this.observations) observations[name] = distribution(values);
    const report: FrameProfileReport = { schema: 1, kind: "watermelon-frame-profile", metadata: this.metadata,
      windowIndex: this.index, requestedWindows: this.windows, durationMs: Math.max(0, now - this.windowStarted), complete, reason,
      frames: this.frameCount, droppedSamples: this.dropped, frameIntervalsMs: distribution(intervals), stagesMs: stages,
      counters, observations, fruitCount: { min: min === Infinity ? 0 : min, max, groups },
      maxPredictionDebt: this.debt, inputToDrawSubmitMs: distribution(this.inputLatencies),
      longIntervals: { over16_67Ms: over16, over33_34Ms: over33, over50Ms: over50 },
      scope: "Opt-in JS CPU and draw-submission timing only. Nested spans are not additive; intervals are not GPU/presentation FPS. Missing fruit-count groups are unverified. No credentials, source or remote upload." };
    this.index++; this.sampleCount = 0; this.frameCount = 0; this.dropped = 0; this.debt = 0;
    this.lastFrame = -1; this.frameOpen = false; this.pending.fill(0); this.counters.clear(); this.observations.clear(); this.inputLatencies.length = 0;
    if (!complete || this.index >= this.windows) this.stopped = true;
    this.onReport(report);
  }
}
let active: FrameProfile | null = null;
export function getFrameProfile(): FrameProfile | null { return active; }
export function setFrameProfile(profile: FrameProfile | null): void { active = profile; }
