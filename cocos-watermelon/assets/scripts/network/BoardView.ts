import { FRUITS, WORLD } from "../core/config";
import {
  PresentationDiagnostic, PresentationEvent, PresentationFrame,
  PresentationFruit, PresentationUpdate, validPowerupState, MAX_BUFFERED_PRESENTATION_FRAMES,
} from "./Presentation";

const MAX_EVENT_IDS = 512;
const MAX_DELIVERY_INTERVAL_TICKS = 12; // 200 ms; a late catch-up batch is not a new normal cadence.

/** One presentation clock for committed poses, topology, score and effects. */
export class BoardView {
  phase = "waiting";
  score = 0;
  drops = 0;
  time = 0;
  currentLevel = 0;
  nextLevel = 0;
  canDrop = false;
  shakeRemaining = 0;
  removeRemaining = 0;
  shakeUntilTick = 0;
  shakeProtected: PresentationFrame["shakeProtected"] = false;
  pendingRemoval: PresentationFrame["pendingRemoval"] = null;
  endReason: PresentationFrame["endReason"] = null;
  comboCount = 0;
  lastMergeTick = -181;
  fruits: PresentationFruit[] = [];
  onEvents = (_events: PresentationEvent[]): void => {};
  onDiagnostic?: (diagnostic: PresentationDiagnostic) => void;

  private frames: PresentationFrame[] = [];
  private playhead = 0;
  private matchId = "";
  private receivedSequence = 0;
  private advertisedSequence = 0;
  private displayedSequence = 0;
  private lastResetSequence = 0;
  private targetPhase = "waiting";
  private buffering = true;
  private rebuffering = false;
  private catchingUp = false;
  private awaitingReset = false;
  private seenEvents = new Set<string>();
  private pair = "";
  private destinations = new Map<number, PresentationFruit>();
  private poses = new Map<number, PresentationFruit>();
  private alive = new Set<number>();
  private interval = 3;
  private intervals: number[] = [];
  private deliveryInterval = 0;
  private deliveryIntervals: number[] = [];

  get lastDisplayedSequence(): number { return this.displayedSequence; }
  get displayedTick(): number { return this.playhead; }
  get lagTicks(): number { return Math.max(0, (this.frames[this.frames.length - 1]?.ticks ?? this.playhead) - this.playhead); }
  get targetBufferTicks(): number { return Math.max(this.interval * 2, Math.min(this.deliveryInterval, MAX_DELIVERY_INTERVAL_TICKS)); }
  get isCaughtUp(): boolean {
    return !this.awaitingReset && this.frames.length > 0 &&
      this.displayedSequence >= this.advertisedSequence;
  }
  hasDisplayedFruit(id: number): boolean { return this.fruits.some(fruit => fruit.id === id); }

  accept(state: PresentationUpdate): void {
    if (this.matchId && state.matchId !== this.matchId && !state.presentationReset) return;
    if (state.matchId === this.matchId && state.frameSequence < this.receivedSequence) return;
    if (this.awaitingReset && !state.presentationReset) return;
    if (!Array.isArray(state.frames) || state.frames.some(frame => !validPowerupState(frame))) {
      this.requireReset("sequence_gap");
      return;
    }
    this.targetPhase = state.status === "playing" ? "playing" : "over";
    this.advertisedSequence = Math.max(
      state.matchId === this.matchId ? this.advertisedSequence : 0,
      state.frameSequence,
    );
    if (state.presentationReset) {
      const latest = state.frames[state.frames.length - 1];
      if (!latest) return;
      if (!this.awaitingReset && state.matchId === this.matchId && latest.sequence === this.lastResetSequence) {
        this.present();
        return;
      }
      this.matchId = state.matchId;
      this.frames = [latest];
      this.receivedSequence = latest.sequence;
      this.advertisedSequence = state.frameSequence;
      this.lastResetSequence = latest.sequence;
      this.playhead = latest.ticks;
      this.pair = "";
      this.poses.clear(); this.intervals.length = 0; this.interval = 3;
      this.deliveryIntervals.length = 0; this.deliveryInterval = 0;
      this.seenEvents.clear();
      this.buffering = true;
      this.rebuffering = false;
      this.catchingUp = false;
      this.awaitingReset = false;
      this.apply(latest, false);
      this.draw();
      this.diagnostic("reset");
      return;
    }
    if (!this.frames.length || state.matchId !== this.matchId) return;
    const previousDeliveryTick = this.frames[this.frames.length - 1].ticks;
    for (const frame of state.frames) {
      if (frame.sequence <= this.receivedSequence) continue;
      const previous = this.frames[this.frames.length - 1];
      if (frame.sequence !== this.receivedSequence + 1 || frame.ticks < previous.ticks) {
        this.requireReset("sequence_gap");
        return;
      }
      if (this.frames.length >= MAX_BUFFERED_PRESENTATION_FRAMES) {
        this.requireReset("buffer_budget");
        return;
      }
      this.frames.push(frame);
      this.receivedSequence = frame.sequence;
      const interval = frame.ticks - previous.ticks;
      if (interval > 0) {
        this.intervals.push(interval);
        if (this.intervals.length > 8) this.intervals.shift();
        const sorted = this.intervals.slice().sort((a, b) => a - b);
        this.interval = sorted[Math.floor(sorted.length / 2)];
      }
    }
    if (this.receivedSequence < state.frameSequence) {
      this.requireReset("sequence_gap");
      return;
    }
    const deliveredTicks = this.frames[this.frames.length - 1].ticks - previousDeliveryTick;
    if (deliveredTicks > 0) {
      this.deliveryIntervals.push(deliveredTicks);
      if (this.deliveryIntervals.length > 8) this.deliveryIntervals.shift();
      const sorted = this.deliveryIntervals.slice().sort((a, b) => a - b);
      this.deliveryInterval = sorted[Math.floor(sorted.length / 2)];
    }
    this.present();
  }

  animate(delta: number): void {
    if (this.awaitingReset || !this.frames.length || !Number.isFinite(delta) || delta < 0) return;
    const latestTick = this.frames[this.frames.length - 1]?.ticks ?? this.playhead;
    const lag = latestTick - this.playhead;
    // A packet can carry several samples. Cover its delivery span as well as
    // two sample intervals, rather than chasing the empty edge of each batch.
    const target = this.targetBufferTicks;
    if (this.buffering) {
      // Rebuild the buffer after a delivery gap instead of permanently running
      // at its empty edge. A final frame never waits for another sample.
      if (lag < target && this.targetPhase === "playing") return;
      this.buffering = false;
      if (this.rebuffering) this.diagnostic("buffer_ready");
      this.rebuffering = false;
    }
    const band = Math.max(this.interval, Math.min(this.deliveryInterval, MAX_DELIVERY_INTERVAL_TICKS) / 2);
    const speed = this.targetPhase !== "playing" ? 1 : lag > target + band ? 1.05 : lag < target - band ? .95 : 1;
    const catchingUp = speed > 1;
    if (catchingUp && !this.catchingUp) this.diagnostic("catch_up");
    this.catchingUp = catchingUp;
    this.playhead = Math.min(latestTick, this.playhead + Math.min(delta, .1) / WORLD.fixedStep * speed);
    this.present();
    if (this.playhead >= latestTick && this.targetPhase === "playing" && !this.buffering) {
      this.buffering = true;
      this.rebuffering = true;
      this.diagnostic("buffering");
    }
  }

  private apply(frame: PresentationFrame, emit: boolean): PresentationEvent[] {
    this.displayedSequence = frame.sequence;
    this.score = frame.score;
    this.drops = frame.drops;
    this.currentLevel = frame.currentLevel;
    this.nextLevel = frame.nextLevel;
    this.canDrop = frame.canDrop;
    this.shakeRemaining = frame.shakeRemaining;
    this.removeRemaining = frame.removeRemaining;
    this.shakeUntilTick = frame.shakeUntilTick;
    this.shakeProtected = frame.shakeProtected;
    this.pendingRemoval = frame.pendingRemoval ? { ...frame.pendingRemoval } : null;
    this.endReason = frame.endReason;
    this.comboCount = frame.comboCount;
    this.lastMergeTick = frame.lastMergeTick;
    const events: PresentationEvent[] = [];
    for (const event of frame.events) {
      if (this.seenEvents.has(event.eventId)) continue;
      this.seenEvents.add(event.eventId);
      if (this.seenEvents.size > MAX_EVENT_IDS)
        this.seenEvents.delete(this.seenEvents.values().next().value!);
      if (emit) events.push(event);
    }
    return events;
  }

  private present(): void {
    const events: PresentationEvent[] = [];
    while (this.frames.length > 1 && this.frames[1].ticks <= this.playhead) {
      this.frames.shift();
      events.push(...this.apply(this.frames[0], true));
    }
    this.draw();
    this.phase = this.targetPhase === "over" && this.isCaughtUp ? "over" : "playing";
    if (events.length) this.onEvents(events);
  }

  private draw(): void {
    const a = this.frames[0], b = this.frames[1] || a;
    const alpha = b.ticks > a.ticks
      ? Math.max(0, Math.min(1, (this.playhead - a.ticks) / (b.ticks - a.ticks))) : 0;
    const pair = `${a.sequence}:${b.sequence}`;
    if (this.pair !== pair) {
      this.pair = pair;
      this.destinations.clear(); this.alive.clear();
      for (const fruit of b.fruits) this.destinations.set(fruit.id, fruit);
      this.fruits.length = a.fruits.length;
      for (let index = 0; index < a.fruits.length; index++) {
        const from = a.fruits[index]; let pose = this.poses.get(from.id);
        if (!pose) { pose = { ...from }; this.poses.set(from.id, pose); }
        pose.level = from.level; pose.bornAt = from.bornAt;
        this.fruits[index] = pose; this.alive.add(from.id);
      }
      for (const id of this.poses.keys()) if (!this.alive.has(id)) this.poses.delete(id);
    }
    for (let index = 0; index < this.fruits.length; index++) {
      const fruit = this.fruits[index], from = a.fruits[index];
      const candidate = this.destinations.get(fruit.id);
      const to = candidate?.level === from.level && candidate.bornAt === from.bornAt ? candidate : from;
      fruit.x = from.x + (to.x - from.x) * alpha;
      fruit.y = from.y + (to.y - from.y) * alpha;
      const angle = Math.atan2(Math.sin(to.angle - from.angle), Math.cos(to.angle - from.angle));
      fruit.angle = from.angle + angle * alpha;
    }
    this.time = this.playhead * WORLD.fixedStep;
    this.phase = this.targetPhase === "over" && this.isCaughtUp ? "over" : "playing";
  }

  private requireReset(reason: NonNullable<PresentationDiagnostic["reason"]>): void {
    if (this.awaitingReset) return;
    // Fence before notifying: a synchronous onChange or sync callback may
    // immediately offer this same update again. Release unplayed history and
    // wait for an explicit silent baseline instead of emitting stale effects.
    const latestTick = this.frames[this.frames.length - 1]?.ticks ?? this.playhead;
    this.awaitingReset = true;
    this.canDrop = false;
    this.catchingUp = false;
    this.frames = this.frames.length ? [this.frames[0]] : [];
    this.diagnostic("sequence_gap", reason, latestTick);
  }

  private diagnostic(kind: PresentationDiagnostic["kind"],
    reason?: PresentationDiagnostic["reason"],
    latestTick = this.frames[this.frames.length - 1]?.ticks ?? this.playhead): void {
    this.onDiagnostic?.({ kind, displayedTick: this.playhead, latestTick,
      sequence: this.displayedSequence, lagTicks: latestTick - this.playhead, ...(reason ? { reason } : {}) });
  }

  clampDropX(x: number): number {
    const radius = FRUITS[this.currentLevel].radius;
    return Math.max(radius, Math.min(WORLD.width - radius, x));
  }
}
