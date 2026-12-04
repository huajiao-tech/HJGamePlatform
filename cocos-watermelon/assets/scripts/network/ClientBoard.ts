import { WORLD } from "../core/config";
import { WatermelonSimulation } from "../core/WatermelonSimulation";
import type { SimulationState } from "../core/WatermelonSimulation";
import { getFrameProfile } from "../diagnostics/FrameProfile";
import type { Command } from "./NetworkSession";
import type { PresentationEvent } from "./Presentation";
import { SimulationClock, simulationNow } from "./SimulationClock";

export interface ClientAction {
  actionSeq: number;
  tick: number;
  kind: string;
  x?: number;
  fruitId?: number;
}

export interface Checkpoint {
  stateSeq: number;
  includedActionSeq: number;
  tick: number;
  state: SimulationState;
}

export interface ClientBoardUpdate {
  matchId: string;
  serverTimeMs: number;
  reset: boolean;
  board: {
    status: string;
    reason?: string;
    startedAt: number;
    seed: number;
    revision: number;
    actionSeq: number;
    stateSeq: number;
    includedActionSeq: number;
    committedTick?: number;
    state?: SimulationState;
    actions: ClientAction[];
  };
}

type WatchCheckpoint = Pick<Checkpoint, "state" | "includedActionSeq">;

export class ClientBoard {
  core?: WatermelonSimulation;
  readonly clock: SimulationClock;
  matchId = "";
  status = "";
  reason = "";
  stateSeq = 0;
  appliedSeq = 0;
  awaitingBaseline = true;
  private receivedSeq = 0;
  private actions: ClientAction[] = [];
  private sampled?: ClientBoardUpdate;
  private watchCorrection?: WatchCheckpoint;
  private watchFinalCorrection?: WatchCheckpoint;
  private watchEndTick?: number;
  private recoveryAction?: { actionSeq: number; tick: number };
  private silent = true;
  private eventSeq = 0;
  onEvents = (_events: PresentationEvent[]): void => {};
  onGap = (): void => {};
  onReset = (_previousTick: number | null, _tick: number): void => {};
  onWatchTerminal = (_kind: "terminal_start" | "terminal_complete", _tick: number, _end: number): void => {};

  constructor(private readonly watch: boolean, private readonly now = simulationNow) {
    this.clock = new SimulationClock(watch, now);
  }

  get hasAppliedActions(): boolean { return !this.recoveryAction && this.appliedSeq === this.receivedSeq; }

  get ready(): boolean {
    return this.status === "playing" && this.stateSeq > 0 && !this.awaitingBaseline && this.hasAppliedActions;
  }

  get watchPlaybackReady(): boolean {
    return !this.awaitingBaseline && (this.clock.watchStarted || this.status !== "playing" && this.watchEndTick === undefined);
  }
  get watchDraining(): boolean { return this.watchEndTick !== undefined; }

  accept(update: ClientBoardUpdate, pendingAction?: Command): void {
    if (this.sampled === update) return;
    this.sampled = update;
    const { board, reset } = update;
    if (!reset && (this.awaitingBaseline || this.matchId !== update.matchId)) return;
    const sameWatch = this.watch && !this.awaitingBaseline && this.matchId === update.matchId;
    const finished = board.status === "finished";
    const wasFinished = this.status === "finished";
    const continuingWatch = reset && sameWatch && !!board.state && board.includedActionSeq <= this.receivedSeq &&
      (this.core?.phase === "playing" || finished && this.core?.ticks === board.state.ticks);
    if (continuingWatch) {
      this.stageWatchCorrection(board.state!, board.includedActionSeq, finished);
    } else if (reset) {
      if (!board.state && board.stateSeq !== 0) {
        this.gap();
        return;
      }
      const previousTick = this.core?.ticks;
      if (!this.restore(board.state, board.seed)) return;
      this.watchCorrection = undefined;
      this.watchFinalCorrection = undefined;
      this.watchEndTick = undefined;
      if (this.watch) {
        this.clock.resetWatch(this.core!.ticks);
        const profile = getFrameProfile();
        profile?.count("watch_baseline_reset");
        if (previousTick !== undefined && this.matchId === update.matchId)
          profile?.observe("watch_checkpoint_jump_ticks", this.core!.ticks - previousTick);
      }
      this.appliedSeq = this.receivedSeq = board.includedActionSeq;
      this.actions = [];
      this.awaitingBaseline = false;
      this.matchId = update.matchId;
      this.stateSeq = board.stateSeq;
      this.recoveryAction = !this.watch && board.status === "playing" && pendingAction?.matchId === update.matchId &&
        pendingAction.actionSeq !== undefined && pendingAction.actionSeq > board.actionSeq && pendingAction.tick !== undefined
        ? { actionSeq: pendingAction.actionSeq, tick: pendingAction.tick } : undefined;
      this.silent = true;
      this.onReset(previousTick ?? null, this.core!.ticks);
    }
    if (!this.watch) this.clock.anchor(board.startedAt, update.serverTimeMs, reset);
    this.status = board.status;
    this.reason = board.reason || "";
    this.stateSeq = Math.max(this.stateSeq, board.stateSeq);
    for (const action of board.actions) {
      if (action.actionSeq <= this.receivedSeq) continue;
      if (action.actionSeq !== this.receivedSeq + 1 || action.tick < (this.core?.ticks ?? 0)) {
        this.gap();
        return;
      }
      this.actions.push(action);
      this.receivedSeq = action.actionSeq;
    }
    if (this.receivedSeq < board.actionSeq) {
      this.gap();
      return;
    }
    if (this.recoveryAction && (this.receivedSeq >= this.recoveryAction.actionSeq || board.status !== "playing"))
      this.recoveryAction = undefined;
    if (this.watch && board.committedTick !== undefined && board.committedTick >= (this.core?.ticks ?? 0)) {
      this.clock.acceptWatchTick(board.committedTick);
      if (finished && !wasFinished && sameWatch && (!reset || continuingWatch)) {
        this.watchEndTick = board.committedTick;
        this.onWatchTerminal("terminal_start", this.core!.ticks, board.committedTick);
      }
    }
  }

  describe(kind: string, args: Partial<Command>): Pick<ClientAction, "actionSeq" | "tick"> | null {
    const core = this.core;
    if (!this.ready || !core || core.phase !== "playing") return null;
    if (kind === "drop") {
      if (!core.canDrop || !Number.isFinite(args.x)) return null;
      if (core.fruits.length >= WORLD.maxFruits) {
        core.finish("capacity");
        return null;
      }
    } else if (core.isShaking || core.pendingRemoval || (kind === "shake"
      ? !core.shakeRemaining || !core.fruits.length
      : !core.removeRemaining || !core.fruits.some(fruit => fruit.id === args.fruitId))) return null;
    return { actionSeq: this.appliedSeq + 1, tick: core.ticks };
  }

  submit(command: Command): void {
    if (command.matchId !== this.matchId || command.actionSeq !== this.appliedSeq + 1 || command.tick !== this.core?.ticks) {
      this.gap();
      return;
    }
    this.silent = false;
    if (this.apply(command as ClientAction, command.operationId)) this.receivedSeq = this.appliedSeq;
    else this.gap();
  }

  checkpointAcknowledged(sequence: number): void { this.stateSeq = Math.max(this.stateSeq, sequence); }

  requireBaseline(): void {
    this.awaitingBaseline = true;
    this.sampled = undefined;
    this.watchCorrection = undefined;
    this.watchFinalCorrection = undefined;
    this.watchEndTick = undefined;
    this.recoveryAction = undefined;
  }

  advance(): void {
    if (!this.core || this.awaitingBaseline || this.stateSeq === 0) return;
    // A finished public board still replays its committed tail when restored.
    const boundary = () => {
      const correction = this.watchCorrection ?? this.watchFinalCorrection;
      // A checkpoint may include an action at its own tick. Emit it before the
      // correction, then apply any newer actions at that same boundary.
      if (correction?.state.ticks === this.core!.ticks && !this.applyActions(correction.includedActionSeq)) return false;
      return this.applyWatchCorrection(correction) && this.applyActions();
    };
    const draining = this.watchEndTick !== undefined;
    const through = !this.watch || this.status !== "playing" && !draining ? (this.actions[this.actions.length - 1]?.tick ?? 0) : 0;
    this.clock.run(() => this.core!.ticks, () => {
      if (!boundary()) return false;
      const core = this.core!;
      if (core.phase !== "playing" || this.status !== "playing" && !draining && core.ticks >= through ||
          this.recoveryAction && core.ticks >= this.recoveryAction.tick) return false;
      const profile = getFrameProfile(), started = profile?.now();
      core.step();
      if (profile) {
        profile.observe("physics_step_ms", profile.now() - started!);
        profile.record("step", started!);
      }
      this.emitEvents();
      return true;
    }, through, this.status === "playing", draining);
    if (!this.awaitingBaseline) boundary();
    if (this.watchEndTick !== undefined && this.core.ticks >= this.watchEndTick) {
      const endTick = this.watchEndTick;
      this.watchEndTick = undefined;
      this.onWatchTerminal("terminal_complete", this.core.ticks, endTick);
    }
    if (this.watch ? this.watchPlaybackReady :
        this.hasAppliedActions || !this.clock.recovering || this.status !== "playing") this.silent = false;
  }

  private applyActions(throughSeq = Infinity): boolean {
    while (this.actions[0]?.tick === this.core!.ticks && this.actions[0].actionSeq <= throughSeq) {
      if (!this.apply(this.actions.shift()!)) { this.gap(); return false; }
    }
    return true;
  }

  private restore(state: SimulationState | undefined, seed: number): boolean {
    try {
      this.core = state ? WatermelonSimulation.restore(state) : new WatermelonSimulation(seed);
      return true;
    } catch {
      this.gap();
      return false;
    }
  }

  private stageWatchCorrection(state: SimulationState, includedActionSeq: number, finished: boolean): void {
    const lead = state.ticks - this.core!.ticks;
    getFrameProfile()?.observe("watch_checkpoint_lead_ticks", lead);
    if (lead < 0 || includedActionSeq < this.appliedSeq) {
      getFrameProfile()?.count("watch_checkpoint_late");
      return;
    }
    if (finished) {
      this.watchFinalCorrection = { state, includedActionSeq };
      if (this.watchCorrection && this.watchCorrection.state.ticks >= state.ticks) this.watchCorrection = undefined;
    } else if (!this.watchCorrection || state.ticks <= this.watchCorrection.state.ticks) {
      // Keep the earliest eligible periodic checkpoint until playback reaches it.
      this.watchCorrection = { state, includedActionSeq };
    }
  }

  private applyWatchCorrection(correction?: WatchCheckpoint): boolean {
    const core = this.core!;
    if (!correction) return true;
    if (core.ticks < correction.state.ticks) {
      if (core.phase === "playing" || this.clock.target < correction.state.ticks) return true;
      getFrameProfile()?.count("watch_local_terminal_mismatch");
      this.gap();
      return false;
    }
    if (correction === this.watchFinalCorrection) this.watchFinalCorrection = undefined;
    else this.watchCorrection = undefined;
    if (core.ticks > correction.state.ticks || this.appliedSeq > correction.includedActionSeq) return true;
    if (this.appliedSeq < correction.includedActionSeq) { this.gap(); return false; }
    if (!this.restore(correction.state, correction.state.seed)) return false;
    const profile = getFrameProfile();
    profile?.count("watch_checkpoint_correction");
    profile?.observe("watch_checkpoint_jump_ticks", correction.state.ticks - core.ticks);
    if (profile) {
      const previous = new Map(core.fruits.map(fruit => [fruit.id, fruit]));
      let distance = 0;
      for (const fruit of this.core!.fruits) {
        const body = previous.get(fruit.id);
        if (body) distance = Math.max(distance, Math.hypot(fruit.x - body.x, fruit.y - body.y));
      }
      profile.observe("watch_correction_distance", distance);
    }
    return true;
  }

  private apply(action: ClientAction, operationId?: string): boolean {
    const core = this.core!;
    const applied = action.kind === "drop" ? core.drop(action.x!) :
      action.kind === "shake" ? core.shake() :
      action.kind === "remove_fruit" && core.removeFruit(action.fruitId!, "a-" + action.actionSeq);
    if (!applied) return false;
    this.appliedSeq = action.actionSeq;
    this.emitEvents(operationId);
    return true;
  }

  private emitEvents(operationId?: string): void {
    const core = this.core!;
    const events = core.drainEvents();
    if (events.length && !this.silent) {
      this.onEvents(events.map(event => ({
        ...event, ...(event.type === "drop" ? { operationId } : {}),
        tick: core.ticks, eventId: "local-" + ++this.eventSeq,
      })));
    }
  }

  private gap(): void {
    this.requireBaseline();
    getFrameProfile()?.count(this.watch ? "watch_replay_gap" : "player_replay_gap");
    this.onGap();
  }
}
