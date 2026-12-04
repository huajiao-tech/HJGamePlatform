import { WORLD } from "../core/config";
import { getFrameProfile } from "../diagnostics/FrameProfile";

const WATCH_BUFFER_MS = 1600;
const MAX_WATCH_MARKS = 128;
const MAX_WATCH_TICKS_PER_SECOND = 63;
const MAX_WATCH_FRAME_MS = 50;
const RECOVERY_DIAGNOSTIC_MS = 12000;
const NORMAL_BUDGET_MS = 4;
const RECOVERY_BUDGET_MS = 8;
const WATCH_CATCH_UP_BUDGET_MS = 18;

export const simulationNow = (): number => typeof performance !== "undefined" ? performance.now() : Date.now();

class WatchPlaybackClock {
  private readonly marks: { at: number; tick: number }[] = [];
  private first?: { at: number; tick: number };
  private playhead = 0;
  private lastFrameAt = 0;
  private waitingAt?: number;
  started = false;

  reset(tick: number): void {
    this.marks.length = 0;
    this.first = undefined;
    this.playhead = tick;
    this.lastFrameAt = 0;
    this.waitingAt = undefined;
    this.started = false;
  }

  accept(tick: number, now: number): void {
    const last = this.marks[this.marks.length - 1];
    if (!Number.isSafeInteger(tick) || tick < 0 || last && tick <= last.tick) return;
    const at = Math.max(last?.at ?? now, now);
    if (last?.at === at) {
      last.tick = tick;
      return;
    }
    if (last) getFrameProfile()?.observe("watch_watermark_interval_ms", at - last.at);
    const mark = { at, tick };
    this.first ??= mark;
    this.marks.push(mark);
    if (this.marks.length > MAX_WATCH_MARKS) this.marks.shift();
  }

  target(current: number, now: number): number {
    if (!this.first) return current;
    if (!this.started) {
      if (current >= this.first.tick && this.marks.length >= 2 && now >= this.first.at + WATCH_BUFFER_MS) {
        this.started = true;
        this.playhead = current;
        this.lastFrameAt = now;
      }
      return this.first.tick;
    }
    const desiredAt = now - WATCH_BUFFER_MS;
    while (this.marks.length > 1 && this.marks[1].at <= desiredAt) this.marks.shift();
    const [earlier, later] = this.marks;
    const ideal = later
      ? earlier.tick + Math.max(0, (desiredAt - earlier.at) / (later.at - earlier.at)) * (later.tick - earlier.tick)
      : earlier.tick;
    const elapsed = Math.min(MAX_WATCH_FRAME_MS, Math.max(0, now - this.lastFrameAt));
    this.lastFrameAt = Math.max(now, this.lastFrameAt);
    this.playhead = Math.max(this.playhead, Math.min(ideal, this.playhead + elapsed * MAX_WATCH_TICKS_PER_SECOND / 1000));
    return Math.floor(this.playhead);
  }

  observe(current: number, now: number, playing: boolean): void {
    const last = this.marks[this.marks.length - 1];
    const profile = getFrameProfile();
    if (last) profile?.observe("watch_confirmed_headroom_ticks", Math.max(0, last.tick - current));
    if (playing && this.started && last && now - WATCH_BUFFER_MS >= last.at && current === last.tick) {
      if (this.waitingAt === undefined) {
        this.waitingAt = now;
        profile?.count("watch_watermark_waits");
      }
      profile?.count("watch_watermark_wait_frames");
    } else if (this.waitingAt !== undefined) {
      profile?.observe("watch_watermark_wait_ms", Math.max(0, now - this.waitingAt));
      this.waitingAt = undefined;
    }
  }
}

export class SimulationClock {
  private receivedAt = 0;
  private serverAt = 0;
  private startedAt = 0;
  private readonly watchPlayback?: WatchPlaybackClock;
  private watchTarget = 0;
  private recoveringAt: number | undefined;
  private reportedSlowRecovery = false;
  recovering = true;

  constructor(watch: boolean, private readonly now = simulationNow) {
    if (watch) this.watchPlayback = new WatchPlaybackClock();
  }

  anchor(startedAt: number, serverAt: number, reset: boolean): void {
    this.startedAt = startedAt;
    this.serverAt = serverAt;
    this.receivedAt = this.now();
    if (reset) {
      this.recoveringAt = this.receivedAt;
      this.recovering = true;
      this.reportedSlowRecovery = false;
    }
  }

  resetWatch(tick: number): void {
    this.watchPlayback?.reset(tick);
    this.watchTarget = tick;
  }

  acceptWatchTick(tick: number): void {
    this.watchPlayback?.accept(tick, this.now());
  }

  get watchStarted(): boolean { return this.watchPlayback?.started ?? false; }

  get target(): number {
    if (this.watchPlayback) return this.watchTarget;
    const elapsed = this.serverAt - this.startedAt + Math.max(0, this.now() - this.receivedAt);
    return Math.max(0, Math.floor(elapsed / (WORLD.fixedStep * 1000)));
  }

  run(current: () => number, step: () => boolean, through: number, playing = true, draining = false): void {
    const start = this.now();
    if (this.watchPlayback && (playing || draining)) this.watchTarget = this.watchPlayback.target(current(), start);
    const target = Math.max(this.target, through);
    const recovering = !this.watchPlayback && (this.recovering || target - current() > 6);
    if (recovering && this.recoveringAt === undefined) this.recoveringAt = start;
    const catchUpWatch = this.watchPlayback && target - current() > 2;
    const budget = catchUpWatch ? WATCH_CATCH_UP_BUDGET_MS : recovering ? RECOVERY_BUDGET_MS : NORMAL_BUDGET_MS;
    let steps = 0;
    while (current() < target && step()) {
      steps++;
      // Give a lagging spectator one extra complete step if the first fits.
      if ((this.watchPlayback && steps === 2) || this.now() - start >= budget) break;
    }
    if (this.watchPlayback) {
      const profile = getFrameProfile();
      this.watchPlayback.observe(current(), start, playing);
      profile?.observe("watch_steps_per_frame", steps);
      profile?.observe("watch_clock_debt_ticks", Math.max(0, target - current()));
    }
    this.recovering = current() < (recovering ? target : target - 6);
    if (!this.recovering && this.recoveringAt !== undefined) {
      getFrameProfile()?.observe("client_recovery_ms", this.now() - this.recoveringAt);
      this.recoveringAt = undefined;
      this.reportedSlowRecovery = false;
    } else if (recovering && this.recoveringAt !== undefined && !this.reportedSlowRecovery &&
        this.now() - this.recoveringAt > RECOVERY_DIAGNOSTIC_MS) {
      this.reportedSlowRecovery = true;
      const profile = getFrameProfile();
      profile?.count("client_recovery_slow");
      profile?.observe("client_recovery_lag_ticks", target - current());
    }
  }
}
