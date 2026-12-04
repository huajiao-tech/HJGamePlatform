import { PlatformNetwork, platformNetwork, platformScope } from "../network/PlatformWire";
import type { PublicRoomState } from "../network/PlatformWire";
import { getFrameProfile } from "../diagnostics/FrameProfile";

interface HostActions {
  ticket(token: string): void;
  command(kind: string, payload: { ready?: boolean }): void;
  leave?(): Promise<'left' | 'already_out'>;
  sync(): void;
  audio(enabled: boolean, volume: number): void;
  destroy(): void;
  viewport(width?: number, height?: number): void;
  layout?(value: unknown): void;
  cancelInput?(): void;
}
function object(value: any): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

interface RuntimeApi {
  context(): { gameId: string; bundleName: string; platform: Record<string, unknown> };
  attach(handler: (event: any) => void): () => void;
  ready(): void; released(): void; error(message: string): void; event(value: Record<string, unknown>): void;
}
function runtime(): RuntimeApi | undefined {
  return (globalThis as unknown as { cocosGameRuntime?: RuntimeApi }).cocosGameRuntime;
}
export function launchNetwork(): PlatformNetwork | undefined {
  const api = runtime();
  if (!api) return undefined;
  const context = api.context();
  if (context.gameId !== "watermelon") throw Error("游戏包与会话不匹配");
  return platformNetwork(context.platform.network);
}
/** Session commands and public states only. Network, audio and boards stay in Cocos. */
export class PlatformHost {
  private api = runtime();
  private detach?: () => void;
  private released = false;
  private visible = true;
  private soundEnabled = true;
  private volume = 1;
  private players = new Set<string>();
  private publishedMatch = "";
  private gameState?: number;
  private playerStates = new Map<string, { inside: boolean; index: number; ready: boolean; playing: boolean; match: string }>();
  private scope?: Record<string, unknown>;
  constructor(network: PlatformNetwork | undefined, callbacks: HostActions) {
    if (!network || !this.api) return;
    const scope = platformScope(network);
    this.scope = scope;
    const initial = this.api.context().platform;
    if (typeof initial.soundEnabled === "boolean") this.soundEnabled = initial.soundEnabled;
    if (typeof initial.volume === "number" && Number.isFinite(initial.volume)) this.volume = Math.max(0, Math.min(1, initial.volume));
    const audio = () => {
      // The fixed Launcher/Native backend applies the host volume. Keep game
      // gains local, so a host gain of .5 is applied once rather than squared.
      callbacks.audio(this.visible && this.soundEnabled && this.volume > 0, 1);
    };
    audio();
    this.detach = this.api.attach(event => {
      if (this.released) return;
      if (event.type === "destroy") { callbacks.destroy(); return; }
      if (event.type === "pause") { this.visible = false; callbacks.cancelInput?.(); }
      if (event.type === "resume") this.visible = true;
      if (event.type === "setAudio") {
        if (typeof event.enabled === "boolean") this.soundEnabled = event.enabled;
        if (typeof event.volume === "number" && Number.isFinite(event.volume)) this.volume = Math.max(0, Math.min(1, event.volume));
      }
      if (event.type === "platform" && event.event === "set-audio") {
        if (typeof event.payload?.enabled === "boolean") this.soundEnabled = event.payload.enabled;
        if (typeof event.payload?.volume === "number" && Number.isFinite(event.payload.volume)) this.volume = Math.max(0, Math.min(1, event.payload.volume));
      }
      if (["pause", "resume", "setAudio"].indexOf(event.type) !== -1 || event.type === "platform" && event.event === "set-audio") audio();
      if (event.type === "viewport") callbacks.viewport(event.width, event.height);
      if (event.type === "platform" && event.event === "game-view-layout") callbacks.layout?.(event.payload);
      if (event.type !== "platform" || event.event !== "platform") return;
      let value: any = event.payload;
      if (typeof value === "string") { try { value = JSON.parse(value); } catch { return; } }
      if (!object(value) || value.schema !== 2 || Object.keys(value).some(key => ["schema", "type", "context", "payload"].indexOf(key) < 0) ||
        !object(value.context) || Object.keys(value.context).length !== Object.keys(scope).length ||
        Object.keys(scope).some(key => value.context[key] !== scope[key]) || !object(value.payload)) return;
      if ((value.type === "ticket" || value.type === "load") && typeof value.payload?.token === "string" && value.payload.token !== network.token) {
        network.token = value.payload.token;
        callbacks.ticket(network.token);
      }
      if (value.type === "sync" && Object.keys(value.payload).length === 0) { this.resetPublishedState(); callbacks.sync(); }
      if (value.type !== "command" || !object(value.payload.payload)) return;
      const command = value.payload, input = command.payload;
      if (Object.keys(command).some(key => key !== "name" && key !== "payload")) return;
      switch (command.name) {
        case "app_common_self_in":
          if (typeof input.isIn !== "boolean" || Object.keys(input).some(key => ["isIn", "seatIndex", "teamId", "requestId"].indexOf(key) < 0) ||
            input.seatIndex !== undefined && input.seatIndex !== -1 || input.teamId !== undefined && input.teamId !== 1) return;
          if (input.requestId !== undefined) {
            if (input.isIn || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(input.requestId) || !callbacks.leave) return;
            const requestId = input.requestId;
            const reply = (acknowledged: boolean, code: string) => {
              if (!this.released) this.api?.event({ type: 'game-state', payload: {
                state: 'gp_host_departure', value: { ...scope, requestId, acknowledged, code } } });
            };
            void callbacks.leave().then(code => reply(true, code), error => reply(false, error.message));
          } else callbacks.command(input.isIn ? "join" : "leave", {});
          break;
        case "app_common_self_ready":
          if (typeof input.isReady !== "boolean" || Object.keys(input).some(key => key !== "isReady")) return;
          callbacks.command("ready", { ready: input.isReady }); break;
        case "app_common_self_playing":
          if (input.isPlaying !== true || Object.keys(input).some(key => key !== "isPlaying")) return;
          callbacks.command("start", {}); break;
      }
    });
    if (callbacks.layout) this.api.event({ type: "game-view-layout-capabilities", payload: { version: 1 } });
  }
  layoutApplied(value: Record<string, unknown>): void {
    if (!this.released) this.api?.event({ type: "game-view-layout", payload: value });
  }
  ready(): void { if (!this.released) this.api?.ready(); }
  startupFailed(): void { if (!this.released) this.api?.error("watermelon_startup_failed"); }
  event(value: Record<string, unknown>): void {
    if (this.released || !this.scope || value.schema !== 2 || Object.keys(this.scope).some(key => value[key] !== this.scope![key])) return;
    this.api?.event({ type: "network", payload: value });
    if (value.type === "connection" && value.state === "connected") this.resetPublishedState();
    if (value.type === "state") this.publishState(value.room as PublicRoomState);
  }
  private resetPublishedState(): void { this.gameState = undefined; this.playerStates.clear(); }
  private publishState(room: PublicRoomState): void {
    if (this.publishedMatch !== room.matchId) { this.resetPublishedState(); this.publishedMatch = room.matchId; }
    const gameState = room.phase === "playing" ? 2 : 0;
    if (gameState !== this.gameState) {
      this.api?.event({ type: "game-state", payload: { state: "mg_common_game_state", value: { gameState } } });
      this.gameState = gameState; getFrameProfile()?.count("host_state_emitted");
    }
    const current = new Set(room.players.filter(p => !p.left && p.status !== "left").map(p => p.id));
    for (const uid of new Set([...Array.from(this.players), ...Array.from(current), String(this.scope!.userId)])) {
      const index = room.players.findIndex(p => p.id === uid), player = room.players[index], inside = current.has(uid);
      const next = { inside, index: inside ? index : -1, ready: inside && player.ready === true,
        playing: inside && room.phase === "playing" && player.status === "playing", match: room.matchId };
      const previous = this.playerStates.get(uid);
      const emit = (state: string, value: Record<string, unknown>) => {
        this.api?.event({ type: "player-state", payload: { uid, state, value } }); getFrameProfile()?.count("host_state_emitted");
      };
      if (!previous || previous.inside !== next.inside || previous.index !== next.index)
        emit("mg_common_player_in", { isIn: inside, seatIndex: next.index, teamId: 1, reason: -1 });
      if (!previous || previous.ready !== next.ready) emit("mg_common_player_ready", { isReady: next.ready });
      if (!previous || previous.playing !== next.playing || previous.match !== next.match)
        emit("mg_common_player_playing", { isPlaying: next.playing, gameRoundId: room.matchId });
      this.playerStates.set(uid, next);
    }
    // Retain only current members and self, after publishing each departure once.
    for (const uid of this.playerStates.keys()) if (!current.has(uid) && uid !== String(this.scope!.userId)) this.playerStates.delete(uid);
    this.players = current;
  }
  release(): void {
    if (this.released) return;
    this.released = true; this.detach?.(); this.detach = undefined;
    this.players.clear();
    this.resetPublishedState();
    this.api?.released(); this.api = undefined;
  }
}
