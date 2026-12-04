import { Director, director, game, native, sys } from "cc";
import { CORE_ID } from "../network/CoreIdentity";
import type { NetworkSession, SyncDiagnostic } from "../network/NetworkSession";
import type { ClientBoardUpdate } from "../network/ClientBoard";
import type { PresentationDiagnostic } from "../network/Presentation";
import { FrameProfile, getFrameProfile, setFrameProfile } from "./FrameProfile";
import type { FrameProfileReport } from "./FrameProfile";

const STORED_WATCH_WINDOWS = 15;
const STORED_SYNC_EVENTS = 64;
type BoardTrace = SyncDiagnostic | {
  event: "baseline" | "terminal_start" | "terminal_complete";
  role: "participant" | "spectator";
  generation: number;
  syncOrdinal: number;
  fromTick: number | null;
  toTick: number;
};

/** TEST platform sessions only. No commands, scripted gestures or remote upload. */
export class PassiveGameProfile {
  private profile?: FrameProfile;
  private context = "";
  private serial = 0;
  private run = Date.now().toString(36);
  private sampleSequence = -1;
  private clientSample?: ClientBoardUpdate;
  private receivedAt = -1;
  private lastWatchTick = -1;
  private lastWatchStepAt = -1;
  private drainingWatch = false;
  private readonly watchReports: FrameProfileReport[] = [];
  private readonly syncEvents: Array<BoardTrace & { runId: string; atMs: number }> = [];
  private readonly before = () => this.profile?.beforeDraw();
  private readonly beforeRender = () => this.profile?.beforeRender();
  private readonly afterRender = () => this.profile?.afterRender();
  private readonly after = () => {
    const draws = director.root?.device.numDrawCalls;
    if (Number.isFinite(draws)) this.profile?.observe("draw_calls", draws!);
    this.profile?.afterDraw();
  };
  constructor() {
    director.on(Director.EVENT_BEFORE_DRAW, this.before);
    director.on(Director.EVENT_BEFORE_RENDER, this.beforeRender);
    director.on(Director.EVENT_AFTER_RENDER, this.afterRender);
    director.on(Director.EVENT_AFTER_DRAW, this.after);
  }
  trace(diagnostic: BoardTrace): void {
    const event = { ...diagnostic, runId: this.run, atMs: Date.now() };
    this.syncEvents.push(event);
    if (this.syncEvents.length > STORED_SYNC_EVENTS) this.syncEvents.shift();
    this.persist("watermelon-sync-profile.json", this.syncEvents);
    console.log("WATERMELON_V4_SYNC " + JSON.stringify(event));
  }
  board(network: NetworkSession, role: "participant" | "spectator", diagnostic: PresentationDiagnostic): void {
    if (!diagnostic.clientTicks) return;
    const kind = diagnostic.kind;
    if (kind !== "reset" && kind !== "terminal_start" && kind !== "terminal_complete") return;
    this.trace({ event: kind === "reset" ? "baseline" : kind, role, generation: network.connectionGeneration,
      syncOrdinal: network.syncOrdinal, ...diagnostic.clientTicks });
  }
  private persist(file: string, value: unknown): void {
    if (!sys.isNative || !native.fileUtils) return;
    try {
      const path = native.fileUtils.getWritablePath();
      if (path) native.fileUtils.writeStringToFile(JSON.stringify(value), path.replace(/\/?$/, "/") + file);
    } catch { /* Profiling must never interrupt playback. */ }
  }
  frame(network: NetworkSession, fruits: number, tick: number, draining = false): void {
    const role = network.watch ? "spectator" : network.selfStatus === "playing" ? "participant" : "";
    const board = network.watch?.clientBoard?.board;
    const terminalTail = !!board && (draining || this.drainingWatch);
    const room = network.room;
    if ((!network.ready && !network.retainingWatch) || !room || !role ||
      room.phase !== "playing" && !terminalTail && board?.status !== "playing") { this.stop("inactive"); return; }
    const context = [network.connectionGeneration, room.matchId, network.watch?.subscriptionId || "", role, room.mode].join("/");
    if (this.context !== context || !this.profile || this.profile.isComplete) {
      this.stop("context_changed"); this.context = context;
      const profile = this.profile = new FrameProfile({ coreId: CORE_ID, platform: sys.isNative ? String(sys.os) : "web",
        script: "passive-multiplayer-v1", presentation: "client-simulation-v4", runId: this.run + "-" + (++this.serial), role, mode: room.mode || "",
        connectionGeneration: String(network.connectionGeneration),
        participants: String(room.players.length), engineFrameRate: String(game.frameRate),
        ...(network.watch?.clientBoard ? { watchClock: "committed-tick-buffer" } : {}) },
        { warmupMs: 0, windowMs: 10000, windows: 10, capacity: 1024 });
      profile.onReport = report => {
        const reportJson = JSON.stringify(report), total = Math.ceil(reportJson.length / 2800);
        if (report.metadata.role === "spectator" && sys.isNative && native.fileUtils) {
          this.watchReports.push(report);
          if (this.watchReports.length > STORED_WATCH_WINDOWS) this.watchReports.shift();
          this.persist("watermelon-watch-profile.json", this.watchReports);
        }
        for (let index = 0; index < total; index++) console.log("WATERMELON_PASSIVE_PROFILE " + JSON.stringify({
          runId: report.metadata.runId, windowIndex: report.windowIndex, index, total,
          reportJson: reportJson.slice(index * 2800, (index + 1) * 2800) }));
      };
      setFrameProfile(profile);
    }
    this.drainingWatch = draining;
    this.profile.beginFrame(fruits, tick);
    if (!board?.stateSeq || board.status !== "playing" && !terminalTail) {
      this.lastWatchTick = this.lastWatchStepAt = -1;
    } else if (tick !== this.lastWatchTick) {
      const now = this.profile.now();
      if (this.lastWatchStepAt >= 0 && tick > this.lastWatchTick)
        this.profile.observe("watch_tick_interval_ms", now - this.lastWatchStepAt);
      this.lastWatchTick = tick;
      this.lastWatchStepAt = now;
    }
  }
  network(network: NetworkSession): void {
    const local = network.watch?.clientBoard ?? network.clientSelf;
    if (local) {
      const profile = this.profile;
      if (!profile || local === this.clientSample) return;
      this.clientSample = local;
      profile.observe("actions_per_message", local.board.actions.length);
      if (local.board.stateSeq === this.sampleSequence) return;
      this.sampleSequence = local.board.stateSeq;
      const now = profile.now();
      if (this.receivedAt >= 0) profile.observe("checkpoint_interval_ms", now - this.receivedAt);
      this.receivedAt = now;
      return;
    }
    const sample = network.watch?.board ?? network.self;
    const profile = this.profile;
    if (!sample || !profile || sample.frameSequence === this.sampleSequence) return;
    this.sampleSequence = sample.frameSequence;
    const now = profile.now();
    if (this.receivedAt >= 0) profile.observe("snapshot_arrival_ms", now - this.receivedAt);
    this.receivedAt = now;
    profile.observe("samples_per_message", sample.frames.length);
    if (network.self && !network.watch) profile.observe("state_age_ms", network.self.stateAgeMs);
  }
  stop(reason: string): void {
    this.profile?.stop(reason);
    if (this.profile && getFrameProfile() === this.profile) setFrameProfile(null);
    this.profile = undefined; this.context = ""; this.sampleSequence = this.receivedAt = -1;
    this.clientSample = undefined;
    this.drainingWatch = false;
    this.lastWatchTick = this.lastWatchStepAt = -1;
    if (reason === "destroyed") {
      director.off(Director.EVENT_BEFORE_DRAW, this.before);
      director.off(Director.EVENT_BEFORE_RENDER, this.beforeRender);
      director.off(Director.EVENT_AFTER_RENDER, this.afterRender);
      director.off(Director.EVENT_AFTER_DRAW, this.after);
    }
  }
}
