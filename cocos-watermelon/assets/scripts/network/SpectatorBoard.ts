import { ClientBoard, ClientBoardUpdate } from "./ClientBoard";
import { FRUITS, POWERUPS, WORLD } from "../core/config";
import { getFrameProfile } from "../diagnostics/FrameProfile";
import type { WatchBoard } from "./PlatformWire";
import type { PresentationDiagnostic, VisualPresentationEvent } from "./Presentation";
import { MAX_BUFFERED_PRESENTATION_FRAMES } from "./Presentation";

type Frame = WatchBoard["frames"][number];
type Fruit = WatchBoard["fruits"][number];
const MAX_EVENTS = 512;
const MAX_DELIVERY_INTERVAL_TICKS = 12;
const integer = (v: unknown, min = 0): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Decode only public visual fields. Never import an operation credential. */
function visualEvent(value: unknown): VisualPresentationEvent | null {
  const v = value as Record<string, any> | null;
  if (!v || typeof v.eventId !== "string" || !v.eventId || v.eventId.length > 256 || !integer(v.tick)) return null;
  const base = { eventId: v.eventId, tick: v.tick };
  switch (v.type) {
    case "drop": return integer(v.id, 1) ? { ...base, type: "drop", id: v.id } : null;
    case "merge": return finite(v.x) && finite(v.y) && integer(v.level) && !!FRUITS[v.level] && integer(v.points)
      ? { ...base, type: "merge", x: v.x, y: v.y, level: v.level, points: v.points } : null;
    case "shake": return integer(v.untilTick, v.tick) ? { ...base, type: "shake", untilTick: v.untilTick } : null;
    case "remove_start": return integer(v.id, 1) && integer(v.startedTick) && integer(v.impactTick) &&
      v.impactTick - v.startedTick === POWERUPS.removeWindupTicks
      ? { ...base, type: "remove_start", id: v.id, startedTick: v.startedTick, impactTick: v.impactTick } : null;
    case "remove_cancel": return integer(v.id, 1) && (v.reason === "target_changed" || v.reason === "round_over")
      ? { ...base, type: "remove_cancel", id: v.id, reason: v.reason } : null;
    case "remove": return integer(v.id, 1) && finite(v.x) && finite(v.y) && integer(v.level) && !!FRUITS[v.level]
      ? { ...base, type: "remove", id: v.id, x: v.x, y: v.y, level: v.level } : null;
    case "impact": return integer(v.id, 1) && finite(v.nx) && finite(v.ny) && finite(v.strength)
      ? { ...base, type: "impact", id: v.id, nx: v.nx, ny: v.ny, strength: v.strength } : null;
    case "combo_prompt": return integer(v.count) && ["cool", "sweet", "delicious", "fantastic"].indexOf(v.effectType) !== -1
      ? { ...base, type: "combo_prompt", count: v.count, effectType: v.effectType } : null;
    case "watermelon": return { ...base, type: "watermelon" };
    default: return null;
  }
}

/** Presents the selected player's V4 replay or legacy committed poses. */
export class SpectatorBoard {
  fruits: Fruit[] = [];
  score = 0;
  currentLevel = 0;
  nextLevel = 0;
  ready = false;
  shakeUntilTick = 0;
  // This is a local visual key (eventId), never a command credential.
  pendingRemoval: { id: number; operationId: string; startedTick: number; impactTick: number } | null = null;
  onEvents = (_events: VisualPresentationEvent[]): void => {};
  onDiagnostic?: (value: PresentationDiagnostic) => void;
  private simulation?: ClientBoard;
  acceptClient(subscription: string, board: ClientBoardUpdate): void {
    if (!this.simulation || subscription !== this.subscription) {
      this.clear(); this.subscription = subscription;
      const client = this.simulation = new ClientBoard(true);
      client.onEvents = events => this.onEvents(events);
      client.onGap = () => this.diagnostic("sequence_gap");
      client.onReset = (fromTick, toTick) => this.diagnostic("reset", undefined, { fromTick, toTick });
      client.onWatchTerminal = (kind, fromTick, toTick) => this.diagnostic(kind, undefined, { fromTick, toTick });
    }
    this.simulation.accept(board);
    this.presentClient();
  }
  requireBaseline(): void { this.simulation?.requireBaseline(); }
  get isClientSimulation(): boolean { return !!this.simulation; }
  get draining(): boolean { return this.simulation?.watchDraining ?? false; }
  private presentClient(): void {
    const client = this.simulation, core = client?.core;
    if (!client || !core || client.awaitingBaseline) return;
    const playing = client.watchPlaybackReady;
    if (!playing && this.ready && client.matchId === this.match) return;
    this.match = client.matchId;
    // Keep the displayed baseline still during silent replay into the buffer.
    this.fruits = playing ? core.fruits : core.fruits.map(fruit => ({ ...fruit }));
    this.score = core.score;
    this.currentLevel = core.currentLevel;
    this.nextLevel = core.nextLevel;
    this.shakeUntilTick = core.shakeUntilTick;
    this.pendingRemoval = core.pendingRemoval;
    this.playhead = core.ticks;
    this.ready = true;
  }
  private subscription = "";
  private match = "";
  private sequence = 0;
  private resetSequence = 0;
  private frames: Frame[] = [];
  private playhead = 0;
  private buffering = true;
  private awaitingReset = false;
  private playing = true;
  private interval = 3;
  private intervals: number[] = [];
  private deliveryInterval = 0;
  private deliveryIntervals: number[] = [];
  private bufferingSince: number | null = null;
  private fromSequence = -1;
  private toSequence = -1;
  private destinations = new Map<number, Fruit>();
  private poses = new Map<number, Fruit>();
  private activeIds = new Set<number>();
  private seenEvents = new Set<string>();
  private lastBoard?: WatchBoard;
  get displayedTick(): number { return this.playhead; }
  get time(): number { return this.playhead * WORLD.fixedStep; }
  get lagTicks(): number { return Math.max(0, (this.frames[this.frames.length - 1]?.ticks ?? this.playhead) - this.playhead); }
  get targetBufferTicks(): number { return Math.max(this.interval * 2, Math.min(this.deliveryInterval, MAX_DELIVERY_INTERVAL_TICKS)); }

  accept(subscription: string, board: WatchBoard | null): void {
    if (subscription !== this.subscription) { this.clear(); this.subscription = subscription; }
    if (!board || board === this.lastBoard || board.matchId === this.match && board.frameSequence < this.sequence) return;
    if (this.match && board.matchId !== this.match && !board.presentationReset) return;
    if (this.awaitingReset && !board.presentationReset) return;
    this.lastBoard = board;
    this.playing = board.status === "playing";
    const latest = board.frames[board.frames.length - 1];
    if (board.presentationReset || this.sequence === 0) {
      if (!latest || !this.awaitingReset && this.match === board.matchId && latest.sequence === this.resetSequence) return;
      this.match = board.matchId; this.sequence = this.resetSequence = latest.sequence;
      this.frames = [latest]; this.playhead = latest.ticks;
      this.fromSequence = this.toSequence = -1; this.seenEvents.clear();
      this.pendingRemoval = null; this.shakeUntilTick = 0;
      this.buffering = true; this.awaitingReset = false; this.intervals.length = 0; this.interval = 3;
      this.deliveryIntervals.length = 0; this.deliveryInterval = 0; this.bufferingSince = null;
      this.apply(latest, false); this.draw(); this.diagnostic("reset"); return;
    }
    const previousDeliveryTick = this.frames[this.frames.length - 1]?.ticks ?? 0;
    for (const frame of board.frames) {
      if (frame.sequence <= this.sequence) continue;
      const previous = this.frames[this.frames.length - 1];
      if (!previous || frame.sequence !== this.sequence + 1 || frame.ticks < previous.ticks) { this.requireReset("sequence_gap"); return; }
      if (this.frames.length >= MAX_BUFFERED_PRESENTATION_FRAMES) { this.requireReset("buffer_budget"); return; }
      const interval = frame.ticks - previous.ticks;
      if (interval > 0) {
        this.intervals.push(interval); if (this.intervals.length > 8) this.intervals.shift();
        const sorted = this.intervals.slice().sort((a, b) => a - b);
        this.interval = sorted[Math.floor(sorted.length / 2)];
      }
      this.frames.push(frame); this.sequence = frame.sequence;
    }
    if (this.sequence < board.frameSequence) { this.requireReset("sequence_gap"); return; }
    const deliveredTicks = this.frames[this.frames.length - 1].ticks - previousDeliveryTick;
    if (deliveredTicks > 0) {
      this.deliveryIntervals.push(deliveredTicks);
      if (this.deliveryIntervals.length > 8) this.deliveryIntervals.shift();
      const sorted = this.deliveryIntervals.slice().sort((a, b) => a - b);
      this.deliveryInterval = sorted[Math.floor(sorted.length / 2)];
    }
    this.present();
  }
  advance(delta: number): void {
    if (this.simulation) { this.simulation.advance(); this.presentClient(); return; }
    if (!this.frames.length || this.awaitingReset || !Number.isFinite(delta) || delta < 0) return;
    const latest = this.frames[this.frames.length - 1].ticks, lag = latest - this.playhead, target = this.targetBufferTicks;
    if (this.buffering) {
      if (this.playing && lag < target) return;
      this.buffering = false;
      if (this.bufferingSince !== null) this.diagnostic("buffer_ready");
    }
    // Use the same bounded delivery-aware policy as the participant BoardView.
    const band = Math.max(this.interval, Math.min(this.deliveryInterval, MAX_DELIVERY_INTERVAL_TICKS) / 2);
    const speed = !this.playing ? 1 : lag > target + band ? 1.05 : lag < target - band ? .95 : 1;
    this.playhead = Math.min(latest, this.playhead + Math.min(delta, .1) / WORLD.fixedStep * speed);
    this.present();
    if (this.playing && this.playhead >= latest && !this.buffering) { this.buffering = true; this.diagnostic("buffering"); }
  }
  private apply(frame: Frame, emit: boolean): VisualPresentationEvent[] {
    this.score = frame.score; this.currentLevel = frame.currentLevel; this.nextLevel = frame.nextLevel; this.ready = true;
    const events: VisualPresentationEvent[] = [];
    for (const raw of frame.events) {
      const event = visualEvent(raw);
      if (!event || this.seenEvents.has(event.eventId)) continue;
      this.seenEvents.add(event.eventId);
      if (this.seenEvents.size > MAX_EVENTS) this.seenEvents.delete(this.seenEvents.values().next().value!);
      if (event.type === "shake") this.shakeUntilTick = event.untilTick;
      else if (event.type === "remove_start") this.pendingRemoval = { id: event.id, operationId: event.eventId,
        startedTick: event.startedTick, impactTick: event.impactTick };
      else if (event.type === "remove" || event.type === "remove_cancel") this.pendingRemoval = null;
      if (emit) events.push(event);
    }
    return events;
  }
  private present(): void {
    const events: VisualPresentationEvent[] = [];
    while (this.frames.length > 1 && this.frames[1].ticks <= this.playhead) {
      this.frames.shift(); events.push(...this.apply(this.frames[0], true));
    }
    this.draw();
    if (events.length) this.onEvents(events);
  }
  private draw(): void {
    const a = this.frames[0], b = this.frames[1] || a;
    if (!a) return;
    if (a.sequence !== this.fromSequence || b.sequence !== this.toSequence) {
      this.fromSequence = a.sequence; this.toSequence = b.sequence; this.destinations.clear(); this.activeIds.clear();
      for (const fruit of b.fruits) this.destinations.set(fruit.id, fruit);
      this.fruits.length = a.fruits.length;
      for (let i = 0; i < a.fruits.length; i++) {
        const from = a.fruits[i]; let pose = this.poses.get(from.id);
        if (!pose) { pose = { ...from }; this.poses.set(from.id, pose); }
        pose.level = from.level; pose.bornAt = from.bornAt; this.fruits[i] = pose; this.activeIds.add(from.id);
      }
      for (const id of this.poses.keys()) if (!this.activeIds.has(id)) this.poses.delete(id);
    }
    const ratio = b.ticks > a.ticks ? Math.max(0, Math.min(1, (this.playhead - a.ticks) / (b.ticks - a.ticks))) : 0;
    for (let i = 0; i < this.fruits.length; i++) {
      const pose = this.fruits[i], from = a.fruits[i], candidate = this.destinations.get(from.id);
      const to = candidate?.level === from.level ? candidate : from;
      pose.x = from.x + (to.x - from.x) * ratio; pose.y = from.y + (to.y - from.y) * ratio;
      pose.angle = from.angle + Math.atan2(Math.sin(to.angle - from.angle), Math.cos(to.angle - from.angle)) * ratio;
    }
  }
  private requireReset(reason: "sequence_gap" | "buffer_budget"): void {
    this.awaitingReset = true; this.diagnostic("sequence_gap", reason);
  }
  private diagnostic(kind: PresentationDiagnostic["kind"], reason?: PresentationDiagnostic["reason"],
    clientTicks?: PresentationDiagnostic["clientTicks"]): void {
    const profile = getFrameProfile();
    if (kind === "buffering") this.bufferingSince = profile?.now() ?? null;
    if (kind === "buffer_ready" && this.bufferingSince !== null) {
      const duration = Math.max(0, (profile?.now() ?? this.bufferingSince) - this.bufferingSince);
      profile?.observe("watch_buffering_duration_ms", duration); profile?.count("watch_buffering_ms", duration);
      this.bufferingSince = null;
    }
    if (kind === "sequence_gap") this.bufferingSince = null;
    profile?.count("watch_" + kind);
    if (kind === "sequence_gap") profile?.count("watch_recovery_" + (reason || "sequence_gap"));
    this.onDiagnostic?.({ kind, reason, ...(clientTicks ? { clientTicks } : {}), displayedTick: this.playhead, latestTick: this.playhead + this.lagTicks,
      sequence: this.sequence, lagTicks: this.lagTicks });
  }
  clear(): void {
    this.simulation = undefined;
    this.subscription = this.match = ""; this.sequence = this.resetSequence = 0; this.frames.length = 0;
    this.fruits.length = 0; this.score = this.currentLevel = this.nextLevel = 0; this.ready = false;
    this.playhead = this.shakeUntilTick = 0; this.pendingRemoval = null; this.lastBoard = undefined;
    this.fromSequence = this.toSequence = -1; this.poses.clear(); this.destinations.clear(); this.activeIds.clear(); this.seenEvents.clear();
    this.buffering = true; this.awaitingReset = false;
    this.intervals.length = this.deliveryIntervals.length = 0; this.interval = 3; this.deliveryInterval = 0; this.bufferingSince = null;
  }
}
