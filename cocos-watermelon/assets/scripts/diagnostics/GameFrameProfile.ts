import { Director, director, Game, game, Node, native, sys } from "cc";
import { CORE_ID } from "../network/CoreIdentity";
import { FrameProfile, setFrameProfile } from "./FrameProfile";
import { frameProfileConfig, FrameProfileScenario } from "./FrameProfileScenario";

export function diagnosticConfig(): any | null {
  // Cocos 3.8.8 installs this build constant with its engine globals. Importing
  // cc/env here creates an extra shared chunk outside an independent Bundle.
  const debug = (globalThis as unknown as { CC_DEBUG?: boolean }).CC_DEBUG === true;
  let requested = false;
  if (!debug) return null;
  if (sys.isNative && sys.os === sys.OS.ANDROID) {
    try { requested = native.reflection.callStaticMethod("com/cocos/game/AppActivity", "consumeFrameProfileRequest", "()Z") === true; }
    catch { return null; }
  } else requested = (globalThis as any).WATERMELON_FRAME_PROFILE === true;
  return frameProfileConfig(debug, requested,
    (globalThis as any).WATERMELON_CONFIG || { server: "http://127.0.0.1:8130", allowLoopbackHttp: true },
    `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
}

/** Only installed on an explicit Debug cold start; normal play has no wrappers or timers. */
export function attachGameFrameProfile(owner: any, config: any): void {
  const profile = new FrameProfile({ coreId: CORE_ID, platform: sys.isNative ? "android" : "web", script: "normal-v1", runId: config.userId });
  const script = new FrameProfileScenario(), network = owner.network;
  const cleanup: Array<() => void> = [];
  let dropPending = false, lastDrop = "", playing = false, stopped = false, hammerAt = -1;
  const wrap = (target: any, key: string, callback: (original: (...args: any[]) => any, args: any[]) => any) => {
    if (typeof target?.[key] !== "function") return;
    const previous = target[key];
    target[key] = function (...args: any[]) { return callback(previous.bind(this), args); };
    cleanup.push(() => { target[key] = previous; });
  };
  const span = (target: any, key: string, stage: any) => wrap(target, key, (original, args) => {
    const start = profile.now(); try { return original(...args); } finally { profile.record(stage, start); }
  });
  const count = (name: string) => { profile.count(name); if (dropPending) profile.count(`drop_${name}`); };
  // Observe the existing tool instances, including the real Cocos setter.
  for (const button of [owner.powerups.shake, owner.powerups.remove]) {
    for (const graphics of [button.graphics, button.badge]) wrap(graphics, "clear", (original, args) => { count("tool_clear"); return original(...args); });
    for (const opacity of [button.opacity, button.iconOpacity]) {
      let prototype = Object.getPrototypeOf(opacity), descriptor: PropertyDescriptor | undefined;
      while (prototype && !(descriptor = Object.getOwnPropertyDescriptor(prototype, "opacity"))) prototype = Object.getPrototypeOf(prototype);
      if (!descriptor?.get || !descriptor.set) continue;
      const get = descriptor.get, set = descriptor.set;
      Object.defineProperty(opacity, "opacity", { configurable: true, get() { return get.call(this); }, set(value) {
        profile.count("tool_opacity_write"); if (get.call(this) !== value) count("tool_opacity_change"); set.call(this, value);
      } });
      cleanup.push(() => { delete opacity.opacity; });
    }
  }
  wrap(owner.powerups, "node", (original, args) => { count("tool_node_create"); return original(...args); });
  wrap(owner.powerups, "setArt", (original, args) => { count("tool_texture_rebuild"); return original(...args); });
  span(owner.powerups, "update", "tools");
  span(owner, "render", "nodes");
  span(owner, "end", "input");
  span(network, "receive", "receive");
  wrap(network, "onDropSubmitted", (original, args) => {
    dropPending = true; lastDrop = args[0].operationId; profile.dropSubmitted(lastDrop); profile.count("drop_submitted"); return original(...args);
  });
  wrap(network, "command", (original, args) => {
    const result = original(...args); if (result) profile.count(`command_${args[0]}`); return result;
  });
  const click = (x: number, y: number) => {
    const start = profile.now();
    owner.begin({ x, y, z: 0 }, -777); owner.end({ x, y, z: 0 }, -777);
    profile.record("input", start);
  };
  const finish = (reason: string) => {
    if (stopped) return; stopped = true; profile.stop(reason); setFrameProfile(null);
    director.off(Director.EVENT_BEFORE_DRAW, before); director.off(Director.EVENT_AFTER_DRAW, after);
    director.off(Director.EVENT_BEFORE_RENDER, beforeRender); director.off(Director.EVENT_AFTER_RENDER, afterRender);
    game.off(Game.EVENT_HIDE, hidden); owner.node.off(Node.EventType.NODE_DESTROYED, destroyed);
    for (const restore of cleanup.reverse()) restore();
  };
  profile.onReport = report => {
    const reportJson = JSON.stringify(report), total = Math.ceil(reportJson.length / 2800);
    for (let index = 0; index < total; index++) console.log(`WATERMELON_FRAME_PROFILE ${JSON.stringify({ runId: config.userId, windowIndex: report.windowIndex, index, total, reportJson: reportJson.slice(index * 2800, (index + 1) * 2800) })}`);
  };
  const before = () => profile.beforeDraw(), after = () => { profile.afterDraw(); if (profile.isComplete) finish("complete"); };
  const beforeRender = () => profile.beforeRender(), afterRender = () => profile.afterRender();
  const hidden = () => finish("background"), destroyed = () => finish("destroyed");
  director.on(Director.EVENT_BEFORE_DRAW, before); director.on(Director.EVENT_AFTER_DRAW, after);
  director.on(Director.EVENT_BEFORE_RENDER, beforeRender); director.on(Director.EVENT_AFTER_RENDER, afterRender);
  game.on(Game.EVENT_HIDE, hidden); owner.node.once(Node.EventType.NODE_DESTROYED, destroyed);
  wrap(owner, "update", (original, args) => {
    const room = network.room;
    if (playing && (!network.ready || room?.phase !== "playing" || network.selfStatus !== "playing")) finish("connection_or_game_changed");
    if (stopped) return original(...args);
    if (room?.phase === "playing" && network.selfStatus === "playing" && owner.appearanceReady) {
      playing = true; profile.beginFrame(owner.simulation.fruits.length, owner.simulation.displayedTick);
      for (const name of ["tool_clear", "tool_opacity_change", "tool_node_create", "tool_texture_rebuild"]) profile.count(`drop_${name}`, 0);
    }
    const start = profile.now();
    original(...args); profile.record("update", start);
    if (dropPending && !owner.simulation.client && owner.simulation.fruits.length) profile.dropVisible(lastDrop);
    if (dropPending && !network.busy && owner.simulation.toolReady && !owner.dropPreview.held) dropPending = false;
    if (hammerAt >= 0 && profile.now() >= hammerAt && owner.removeSelection.active) {
      const fruit = owner.simulation.fruits.find((body: any) => owner.simulation.confirmedFruitId(body.id) !== null);
      if (fruit) click(fruit.x - 292, fruit.y - 380); hammerAt = -1;
    }
    const action = script.next(profile.elapsedMs, profile.now(), {
      ready: network.ready && owner.appearanceReady && (room?.phase !== "playing" || playing), busy: network.busy,
      ownRoom: !room || (room.mode === "single" && room.host === config.userId && room.players.length === 1),
      roomPhase: room?.phase || "", selfReady: room?.players.find((p: any) => p.id === config.userId)?.ready || false,
      playing, dropReady: owner.canSubmitDrop(), toolReady: owner.canUseTools(), fruits: owner.simulation.fruits.length,
      shakeRemaining: owner.simulation.shakeRemaining, removeRemaining: owner.simulation.removeRemaining,
    });
    if (action === "create") network.command("create", { mode: "single" });
    else if (action === "ready") network.command("ready", { ready: true });
    else if (action === "start") network.command("start");
    else if (action === "drop") click(script.dropX * 584 - 292, 150);
    else if (action === "shake") click(-179, -452);
    else if (action === "remove") { click(-94, -452); hammerAt = profile.now() + 300; }
    if (action) script.accept(action, profile.now(), profile.elapsedMs);
    if (script.stopReason && script.stopReason !== "complete") finish(script.stopReason);
  });
  setFrameProfile(profile);
}
