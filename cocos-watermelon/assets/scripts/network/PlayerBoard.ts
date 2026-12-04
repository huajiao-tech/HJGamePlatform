import { ClientBoard, ClientBoardUpdate } from "./ClientBoard";
import { FRUITS, RULES_VERSION, WORLD } from "../core/config";
import type { SimulationState } from "../core/WatermelonSimulation";
import { getFrameProfile } from "../diagnostics/FrameProfile";
import { BoardView } from "./BoardView";
import type { Command } from "./NetworkSession";
import { validPowerupState } from "./Presentation";
import type { PresentationDiagnostic, PresentationEvent, PresentationUpdate } from "./Presentation";

export interface PlayerBoardState extends PresentationUpdate {
  revision: number;
  checkpoint: SimulationState;
  stateAgeMs: number;
  canDrop: boolean;
  lastDropOperationId: string;
  lastDropTick: number;
}
export type RemovalTargetAnchor = Readonly<{
  kind: "confirmed"; matchId: string; fruitId: number; level: number; bornAt: number; visualId: number;
}>;
export interface RemovalTargetResolution {
  readonly status: "waiting" | "valid" | "gone";
  readonly visualId: number | null;
  readonly confirmedId: number | null;
}
const WAITING: RemovalTargetResolution = { status: "waiting", visualId: null, confirmedId: null };
const GONE: RemovalTargetResolution = { status: "gone", visualId: null, confirmedId: null };
const monotonicNow = () => typeof performance !== "undefined" ? performance.now() : Date.now();

// Check only the private fields consumed by input/identity. No physics world,
// velocity copy, RNG restoration, or historical state is needed for playback.
function validInputState(state: PlayerBoardState): boolean {
  const cp = state?.checkpoint;
  if (!cp || cp.schema !== 3 || cp.rulesVersion !== RULES_VERSION ||
    !Number.isSafeInteger(state.revision) || state.revision < 0 ||
    !Number.isSafeInteger(state.stateAgeMs) || state.stateAgeMs < 0 || typeof state.canDrop !== "boolean" ||
    !Number.isSafeInteger(cp.nextDropTick) || cp.nextDropTick < 0 ||
    ["playing", "paused", "over"].indexOf(cp.phase) === -1 || !validPowerupState(cp) ||
    !Number.isSafeInteger(cp.currentLevel) || !FRUITS[cp.currentLevel] ||
    !Number.isSafeInteger(cp.nextLevel) || !FRUITS[cp.nextLevel] ||
    !Array.isArray(cp.fruits) || cp.fruits.length > WORLD.maxFruits) return false;
  const ids = new Set<number>();
  for (const fruit of cp.fruits) {
    if (!fruit || !Number.isSafeInteger(fruit.id) || fruit.id <= 0 || ids.has(fruit.id) ||
      !Number.isSafeInteger(fruit.level) || !FRUITS[fruit.level] || !Number.isFinite(fruit.bornAt) ||
      fruit.bornAt < 0 || fruit.bornAt > cp.ticks * WORLD.fixedStep) return false;
    ids.add(fruit.id);
  }
  return true;
}

/** Latest authority controls input; the independent committed clock controls artwork and effects. */
export class PlayerBoard {
  client?: ClientBoard;
  private readonly board = new BoardView();
  private latest?: PlayerBoardState;
  private lastSample?: PlayerBoardState;
  private connected = false;
  private awaitingReset = true;
  private recoveryRequested = false;
  private retiredMatches = new Set<string>();
  private pending?: Command;
  private localSounds = new Set<string>();
  private visualGeneration = 0;
  private receivedAt = 0;
  private bufferingSince: number | null = null;
  private readonly now: () => number;
  onEvents = (_events: PresentationEvent[]): void => {};
  onDiagnostic?: (diagnostic: PresentationDiagnostic) => void;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? monotonicNow;
    this.board.onEvents = events => this.onEvents(events);
    this.board.onDiagnostic = diagnostic => {
      if (diagnostic.kind === "buffering") this.bufferingSince = this.now();
      if (diagnostic.kind === "buffer_ready" && this.bufferingSince !== null) {
        const duration = Math.max(0, this.now() - this.bufferingSince), profile = getFrameProfile();
        profile?.observe("player_buffering_duration_ms", duration);
        profile?.count("player_buffering_ms", duration);
        this.bufferingSince = null;
      }
      if (diagnostic.kind === "reset" || diagnostic.kind === "sequence_gap") this.bufferingSince = null;
      if (diagnostic.kind === "sequence_gap") this.awaitingReset = this.recoveryRequested = true;
      if (diagnostic.kind === "reset") { this.awaitingReset = this.recoveryRequested = false; this.visualGeneration++; }
      this.onDiagnostic?.(diagnostic);
    };
  }
  acceptClient(update: ClientBoardUpdate, pendingAction?: Command): void {
    if (!this.client) {
      const client = this.client = new ClientBoard(false, this.now);
      client.onEvents = events => this.onEvents(events);
      client.onReset = (fromTick, toTick) => {
        this.visualGeneration++;
        this.clientDiagnostic("reset", { fromTick, toTick });
      };
      client.onGap = () => this.clientDiagnostic("sequence_gap");
    }
    this.client.accept(update, pendingAction);
  }
  private clientDiagnostic(kind: PresentationDiagnostic["kind"], clientTicks?: PresentationDiagnostic["clientTicks"]): void {
    this.onDiagnostic?.({ kind, ...(clientTicks ? { clientTicks } : {}), displayedTick: this.displayedTick, latestTick: this.client?.clock.target ?? 0,
      sequence: this.lastDisplayedSequence, lagTicks: this.lagTicks });
  }
  private get core() { return this.client?.core; }
  get generation(): number { return this.visualGeneration; }
  get fruits() { return this.core?.fruits ?? (this.board.fruits); }
  get score(): number { return this.core?.score ?? (this.board.score); }
  get phase(): string { return this.client?.status === "finished" ? "over" : this.core?.phase ?? this.board.phase; }
  get time(): number { return this.core?.time ?? (this.board.time); }
  get displayedTick(): number { return this.core?.ticks ?? (this.board.displayedTick); }
  get lastDisplayedSequence(): number { return this.client?.appliedSeq ?? (this.board.lastDisplayedSequence); }
  get isCaughtUp(): boolean { return this.client?.ready ?? (!this.awaitingReset && this.board.isCaughtUp); }
  get lagTicks(): number { return this.client ? Math.max(0, this.client.clock.target - this.displayedTick) : this.board.lagTicks; }
  get drops(): number { return this.core?.drops ?? (this.board.drops); }
  // Waiting artwork and available uses describe the next request, not the delayed board.
  get currentLevel(): number { return this.core?.currentLevel ?? (this.latest?.checkpoint.currentLevel ?? 0); }
  get nextLevel(): number { return this.core?.nextLevel ?? (this.latest?.checkpoint.nextLevel ?? 0); }
  get shakeRemaining(): number { return this.core?.shakeRemaining ?? (this.latest?.checkpoint.shakeRemaining ?? 0); }
  get removeRemaining(): number { return this.core?.removeRemaining ?? (this.latest?.checkpoint.removeRemaining ?? 0); }
  get shakeUntilTick(): number { return this.core?.shakeUntilTick ?? (this.board.shakeUntilTick); }
  get shakeProtected(): boolean { return this.core?.shakeProtected ?? (this.board.shakeProtected); }
  get pendingRemoval(): SimulationState["pendingRemoval"] { return this.core ? this.core.pendingRemoval : this.board.pendingRemoval; }
  get endReason(): SimulationState["endReason"] { return this.core?.endReason ?? this.latest?.checkpoint.endReason ?? null; }
  get isShaking(): boolean {
    if (this.core) return this.core.isShaking;
    const cp = this.latest?.checkpoint;
    return !!cp && cp.phase === "playing" && cp.ticks < cp.shakeUntilTick;
  }
  get isRemoving(): boolean { return !!(this.core ? this.core.pendingRemoval : this.latest?.checkpoint.pendingRemoval); }
  private get inputReady(): boolean {
    if (this.client) return this.connected && this.client.ready && this.core?.phase === "playing" && !this.isShaking && !this.isRemoving;
    return this.connected && !this.awaitingReset && !this.pending && this.latest?.status === "playing" &&
      this.latest.checkpoint.phase === "playing" && !this.isShaking && !this.isRemoving;
  }
  get canDrop(): boolean {
    if (this.core) return this.inputReady && this.core.canDrop;
    if (!this.inputReady || !this.latest) return false;
    if (this.latest.canDrop) return true;
    const cp = this.latest.checkpoint;
    // A false sample caused solely by a known cooldown need not wait for the
    // next packet. Estimate only its expiry, never a body's state or a result.
    // Receive-time anchoring excludes unmeasured network transit, so this is
    // conservative; the server still advances and validates every request.
    if (cp.nextDropTick <= cp.ticks) return false;
    const age = this.latest.stateAgeMs + Math.max(0, this.now() - this.receivedAt);
    return age >= (cp.nextDropTick - cp.ticks) * WORLD.fixedStep * 1000;
  }
  get toolReady(): boolean { return this.inputReady; }
  setConnected(connected: boolean): void {
    if (!connected && this.connected) this.client?.requireBaseline();
    this.connected = connected;
  }
  hasDisplayedFruit(id: number): boolean { return this.core ? this.core.fruits.some(fruit => fruit.id === id) : this.board.hasDisplayedFruit(id); }
  visualFruitId(id: number): number { return id; }
  shouldPlayDropSound(operationId?: string): boolean { return !operationId || !this.localSounds.has(operationId); }
  clampDropX(x: number): number {
    const radius = FRUITS[this.currentLevel].radius;
    return Math.max(radius, Math.min(WORLD.width - radius, x));
  }

  accept(state: PlayerBoardState): void {
    if (state === this.lastSample || this.retiredMatches.has(state.matchId)) return;
    if (!validInputState(state)) {
      this.awaitingReset = true;
      if (!this.recoveryRequested) {
        this.recoveryRequested = true;
        getFrameProfile()?.count("player_invalid_input_state");
        this.onDiagnostic?.({ kind: "sequence_gap", reason: "sequence_gap", displayedTick: this.displayedTick,
          latestTick: this.latest?.checkpoint.ticks ?? this.displayedTick, sequence: this.lastDisplayedSequence, lagTicks: this.lagTicks });
      }
      return;
    }
    const previous = this.latest, changed = !!previous && previous.matchId !== state.matchId;
    if (changed && !state.presentationReset) return;
    if (!changed && previous && (state.revision < previous.revision || state.frameSequence < previous.frameSequence ||
      state.checkpoint.ticks < previous.checkpoint.ticks)) return;
    if (this.awaitingReset && !state.presentationReset) return;
    if (changed) {
      this.retiredMatches.add(previous!.matchId);
      if (this.retiredMatches.size > 8) this.retiredMatches.delete(this.retiredMatches.values().next().value!);
      this.pending = undefined; this.localSounds.clear();
    }
    this.lastSample = this.latest = state;
    this.receivedAt = this.now();
    this.board.accept(state);
  }
  animate(delta: number): void {
    if (this.client) { if (this.connected) this.client.advance(); return; }
    if (!this.connected || this.awaitingReset) return;
    const profile = getFrameProfile(), started = profile?.now();
    this.board.animate(delta);
    if (profile) {
      profile.record("presentation", started!);
      profile.observe("player_lag_ms", this.board.lagTicks * WORLD.fixedStep * 1000);
      profile.observe("player_buffer_target_ms", this.board.targetBufferTicks * WORLD.fixedStep * 1000);
    }
  }
  /** Tracks one durable request for input/audio only. Never creates or steps a fruit. */
  submitDrop(command: Command): boolean {
    if (command.kind !== "drop" || command.matchId !== this.latest?.matchId || !command.operationId ||
      !Number.isFinite(command.x) || this.localSounds.has(command.operationId)) return false;
    this.pending = { ...command };
    this.localSounds.add(command.operationId);
    if (this.localSounds.size > 128) this.localSounds.delete(this.localSounds.values().next().value!);
    return true;
  }
  resolveDrop(command: Command, _outcome: "accepted" | "rejected", _acceptedRevision?: number): void {
    if (command.matchId === this.latest?.matchId && command.operationId === this.pending?.operationId)
      this.pending = undefined;
  }
  captureRemovalTarget(visualId: number, _afterDropOperationId?: string): RemovalTargetAnchor | null {
    const shown = this.fruits.find(fruit => fruit.id === visualId);
    const latest = (this.core?.fruits ?? this.latest?.checkpoint.fruits)?.find(fruit => fruit.id === visualId);
    if (!shown || !latest || shown.level !== latest.level || shown.bornAt !== latest.bornAt || !(this.client || this.latest)) return null;
    return { kind: "confirmed", matchId: this.client?.matchId ?? this.latest!.matchId, fruitId: latest.id,
      level: latest.level, bornAt: latest.bornAt, visualId };
  }
  resolveRemovalTarget(anchor: RemovalTargetAnchor): RemovalTargetResolution {
    if (anchor.matchId !== (this.client?.matchId ?? this.latest?.matchId)) return GONE;
    const latest = (this.core?.fruits ?? this.latest?.checkpoint.fruits)?.find(fruit => fruit.id === anchor.fruitId);
    if (!latest || latest.level !== anchor.level || latest.bornAt !== anchor.bornAt) return GONE;
    if (!this.toolReady) return WAITING;
    const shown = this.fruits.find(fruit => fruit.id === anchor.visualId);
    return shown?.level === anchor.level && shown.bornAt === anchor.bornAt
      ? { status: "valid", visualId: shown.id, confirmedId: latest.id } : GONE;
  }
  confirmedFruitId(visualId: number): number | null {
    const anchor = this.captureRemovalTarget(visualId);
    return anchor ? this.resolveRemovalTarget(anchor).confirmedId : null;
  }
}
