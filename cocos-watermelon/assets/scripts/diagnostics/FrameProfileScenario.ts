/** Fixed diagnostic script, scoped to a fresh loopback test identity. */
export function frameProfileConfig(debug: boolean, requested: boolean, configured: Record<string, any>, runId: string): any | null {
  if (!debug || !requested || !configured.allowLoopbackHttp ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}$/.test(configured.server)) return null;
  return { server: configured.server, allowLoopbackHttp: true,
    userId: `perf_${runId.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 60)}`, nickname: "性能诊断" };
}
export interface ScenarioState {
  ready: boolean; busy: boolean; ownRoom: boolean; roomPhase: string; selfReady: boolean;
  playing: boolean; dropReady: boolean; toolReady: boolean; fruits: number; shakeRemaining: number; removeRemaining: number;
}
export type ScenarioAction = "create" | "ready" | "start" | "drop" | "shake" | "remove";
export class FrameProfileScenario {
  stopReason = "";
  dropX = .5;
  private lastDrop = -1000;
  private drops = 0;
  private shakes = new Set<number>();
  private removals = new Set<number>();
  next(elapsedMs: number, now: number, state: ScenarioState): ScenarioAction | null {
    if (this.stopReason) return null;
    if (!state.ownRoom) { this.stopReason = "foreign_room"; return null; }
    if (!state.ready || state.busy) return null;
    if (!state.roomPhase) return "create";
    if (state.roomPhase === "waiting") return state.selfReady ? "start" : "ready";
    if (!state.playing) { this.stopReason = "game_finished"; return null; }
    if (elapsedMs >= 95000) { this.stopReason = "complete"; return null; }
    const window = Math.max(0, Math.floor((elapsedMs - 5000) / 30000));
    const within = elapsedMs < 5000 ? elapsedMs : (elapsedMs - 5000) % 30000;
    if (elapsedMs >= 5000 && within >= 18000 && within < 23000 && !this.shakes.has(window) && state.toolReady && state.shakeRemaining > 0) return "shake";
    if (elapsedMs >= 5000 && within >= 24000 && !this.removals.has(window) && state.toolReady && state.fruits > 0 && state.removeRemaining > 0) return "remove";
    if (within < 12000 && state.dropReady && now - this.lastDrop >= 800) {
      this.dropX = [.18, .82, .34, .66, .5, .26, .74][this.drops % 7]; return "drop";
    }
    return null;
  }
  accept(action: ScenarioAction, now: number, elapsedMs = now): void {
    const window = Math.max(0, Math.floor((elapsedMs - 5000) / 30000));
    if (action === "drop") { this.lastDrop = now; this.drops++; }
    if (action === "shake") this.shakes.add(window);
    if (action === "remove") this.removals.add(window);
  }
}
