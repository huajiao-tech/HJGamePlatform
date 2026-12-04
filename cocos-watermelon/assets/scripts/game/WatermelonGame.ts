import type { Checkpoint } from "../network/ClientBoard";
import { PlatformHost, launchNetwork } from "../platform/PlatformHost";
import { containsLayoutPoint, isLayoutRequest, LayoutResult, resolveGameViewLayout } from "../platform/GameViewLayout";
import { SpectatorBoard } from "../network/SpectatorBoard";
import { GameAudio } from "./GameAudio";
import type { AudioCue } from "../platform/AudioMixer";
import {
  _decorator, BlockInputEvents, Camera, Canvas, Color, Component, director, Director, EventTouch,
  Game, game, Graphics, Input, input, isValid, Label, LabelOutline, Layers, Mask, native, Node, profiler,
  ResolutionPolicy, resources, screen, ScrollView, Sprite, SpriteFrame, sys, UIOpacity, UITransform, Vec3, view,
} from "cc";
import { FRUITS, POWERUPS, WORLD } from "../core/config";
import { PHYSICS_BENCHMARK_COUNTS, PhysicsBenchmarkRunner } from "../core/PhysicsBenchmark";
import { PhysicsTrajectoryRunner } from "../core/PhysicsTrajectory";
import { PlayerBoard, RemovalTargetAnchor } from "../network/PlayerBoard";
import { EntryScreen } from "./EntryScreen";
import { DropPreviewState } from "./DropPreviewState";
import { diagnosticConfig, attachGameFrameProfile } from "../diagnostics/GameFrameProfile";
import { PassiveGameProfile } from "../diagnostics/PassiveGameProfile";
import { getFrameProfile } from "../diagnostics/FrameProfile";
import { PowerupAction, PowerupControls, PowerupControlsState } from "./PowerupControls";
import { DeferredToolIntent, ToolIntentScope } from "./DeferredToolIntent";
import { comboPromptLayout, comboPromptDisplayScale, collisionArtAngles, boardMotionFrame, inverseBoardPoint, hammerFrame, impactScale, comboPromptFrame, comboText, COMBO_PROMPT_SECONDS, pickFruitVisualId, RemoveFruitSelection, SCORE_FLOAT_SECONDS, ScoreFloatPool } from "./PowerupVisualState";
import { BitmapNumber, PowerupArt } from "./PowerupArt";
import { Command, NetworkSession } from "../network/NetworkSession";
import { PresentationDiagnostic, PresentationEvent, VisualPresentationEvent } from "../network/Presentation";
import { clientConfig } from "../network/ClientConfig";
import { GameHost, LocalGameHost } from "../platform/GameHost";
import { AppearanceLease, FixedAppearance } from "./FixedAppearance";
import { createAppearanceImageLoader, loadPortraitImage } from "./CocosAppearance";
import { MENU_ACTIONS } from "./FooterActions";
import { BOARD_LIFT, FLOOR_Y, FOOTER_Y, MORE_BUTTON, NEXT_FRUIT_PREVIEW, fruitDisplayY, resultPanelLayout } from "./GamePresentation";
import { ResultPanel } from "./ResultPanel";

const { ccclass } = _decorator;
const INK = "453D35", MUTED = "958875", GREEN = "548C63", CREAM = "FFF9EB";
type Modal = "none" | "pause" | "rules" | "over" | "player-over" | "loading" | "lobby" | "waiting";
interface BurstNode { label: BitmapNumber; opacity: UIOpacity; text: string; }
interface FruitNode { node: Node; art: Node; normalX: number; normalY: number; motionAngle: number; x: number; y: number; angle: number; scale: number; squashX: number; squashY: number; impactAt: number; impactStrength: number; }
interface ScoreEntry {
  root: Node; label: Label; number: Label; ring: Graphics; avatar: Sprite; portraitFallback: Node;
  text: string; name: string; score: number; mine: boolean; index: number; selected: boolean; avatarUrl: string; portraitRevision: number;
  x: number; inputEnabled?: boolean;
  portrait?: AppearanceLease<SpriteFrame>;
}

@ccclass("WatermelonGame")
export class WatermelonGame extends Component {
  private contentRoot!: Node;
  private fullWidth = 720;
  private fullHeight = 1280;
  private offsetX = 0;
  private offsetY = 0;
  private layout?: LayoutResult;
  private layoutGeneration = 0;
  private layoutFrame?: () => void;
  private inputBlocker?: Node;
  private modalVeil?: Node;
  private simulation = new PlayerBoard();
  private readonly pendingDropDraws = new Map<number, string>();
  private checkpoint?: Checkpoint;
  private checkpointSentAt = 0;
  private checkpointDueAt = 0;
  private network!: NetworkSession;
  private platformHost?: PlatformHost;
  private disposed = false;
  private gameAudio?: GameAudio;
  private spectatorBoard = new SpectatorBoard();
  private displayedSubscription = "";
  private scoreboard!: Node;
  private scoreEntries = new Map<string, ScoreEntry>();
  private scoreboardWidth = 0;
  private scoreboardScore = -1;
  private scoreboardPhase = "";
  private readonly scoreboardIds = new Set<string>();
  private scoreboardInputEnabled?: boolean;
  private passiveProfile?: PassiveGameProfile;
  private entryScreen!: EntryScreen;
  private entryMode: "single" | "multiplayer" = "multiplayer";
  private initialLoading = false;
  private initialLoadFailed = false;
  private resourceProgress = 0;
  private appearanceReady = false;
  private seenMatch = "";
  private shownResultMatch = "";
  private shownPlayerResults = new Set<string>();
  private endedPlayerId = "";
  private host!: GameHost;
  private aimX = WORLD.width / 2;
  private pointer: number | null = null;
  private pointerIsGameplay = false;
  private readonly pressScope: ToolIntentScope & { modal: Modal; ready: boolean } = {
    session: null!, connectionGeneration: -1, userId: "", roomId: "", matchId: "", modal: "none", ready: false,
  };
  private readonly heldTouches = new Set<number>();
  private modal: Modal = "none";
  private fruitRoot!: Node;
  private boardClip!: Node;
  private boardMotion!: Node;
  private readonly motion = { x: 0, y: 0, angle: 0 };
  private readonly pickPoint = { x: 0, y: 0 };
  private selectionShade!: Node;
  private selectionOpacity!: UIOpacity;
  private headerRoot!: Node;
  private headerSelectionOpacity!: UIOpacity;
  private targetOutline!: Graphics;
  private hammerArt!: Node;
  private hammerOpacity!: UIOpacity;
  private hammerSmoke!: Graphics;
  private readonly hammerVisual = { angle: 0, lift: 0, smoke: 0, visible: false };
  private pendingHammer: { id: number; operationId: string; startedTick: number; impactTick: number; x: number; y: number; radius: number } | null = null;
  private targetId: number | null = null;
  private uiArt: PowerupArt | null = null;
  private footerRoot!: Node;
  private readonly squash = { x: 1, y: 1 };
  private readonly impactAngles = { outer: 0, inner: 0 };
  private effectRoot!: Node;
  private effects!: Graphics;
  private preview!: Node;
  private previewOpacity!: UIOpacity;
  private previewArt!: Node;
  private previewLevel = -1;
  private previewX = NaN;
  private previewY = NaN;
  private dropPreview = new DropPreviewState();
  private nextFruit!: Node;
  private nextArt!: Node;
  private nextLevel = -1;
  private fruitNodes = new Map<number, FruitNode>();
  private aliveFruits = new Set<number>();
  private effectsDrawn = false;
  private bursts: BurstNode[] = [];
  private scoreFloats = new ScoreFloatPool();
  private particleTint = new Color();
  private powerups!: PowerupControls;
  private removeSelection = new RemoveFruitSelection();
  private readonly deferredTools = new DeferredToolIntent<RemovalTargetAnchor>();
  private readonly toolScopeRecord: ToolIntentScope = { session: null!, connectionGeneration: -1,
    userId: "", roomId: "", matchId: "" };
  private powerupView: PowerupControlsState = { visible: false, shakeRemaining: 0, removeRemaining: 0,
    enabled: false, selecting: false, busy: false, shaking: false };
  private comboLabel!: Sprite;
  private comboOpacity!: UIOpacity;
  private comboTransform!: UITransform;
  private readonly comboLayout = { width: 300, height: 100, maxScale: WORLD.width * .55 / 300 };
  private comboLife = 0;
  private readonly comboFrame = { scale: 0, rise: 0, opacity: 0 };
  private toolHint = "";
  private hudSelecting: boolean | null = null;
  private removalOutlineDrawn = false;
  private removalSmokeDrawn = false;
  private hintLabel!: Label;
  private modalRoot: Node | null = null;
  private resultPanel?: ResultPanel;
  private watchingOverlay!: Node;
  private watchingOpacity!: UIOpacity;
  private watchingText!: Label;
  private modalTitle!: Label;
  private modalDescription!: Label;
  private modalScore!: Label;
  private primaryLabel!: Label;
  private primaryButton!: Graphics;
  private primaryEnabled = true;
  private secondaryLabel!: Label;
  private celebration = 0;
  private appearance = new FixedAppearance(createAppearanceImageLoader());
  private fruitArt = new Map<Node, { level: number; radius: number }>();
  private pageArt!: Node;
  private frameArt!: Node;
  private benchmarkMode = false;
  private benchmarkRunner: PhysicsBenchmarkRunner | null = null;
  private benchmarkDone = false;
  private benchmarkProgressKey = "";
  private benchmarkStatus!: Label;
  private benchmarkFooter!: Label;
  private benchmarkRows: Label[] = [];
  private trajectoryRunner: PhysicsTrajectoryRunner | null = null;
  private trajectoryProgressKey = "";
  private diagnosticStartedAt = 0;
  private diagnosticDone = false;
  private presentationSyncPending = false;
  private readonly presentationEvents = (events: PresentationEvent[]): void => { if (!this.network?.watch) this.animateEvents(events); };
  private pointerIsTool = false;
  private readonly presentationDiagnostic = (diagnostic: PresentationDiagnostic): void => {
    getFrameProfile()?.count(`player_${diagnostic.kind}`);
    this.passiveProfile?.board(this.network, "participant", diagnostic);
    if (diagnostic.kind === "reset") {
      this.presentationSyncPending = false;
      if (!this.network?.watch) this.clearVisualEffects();
      // A board press depends on old fruit geometry; a footer button does
      // not. Its release still rechecks the session scope and tool permission.
      if (!this.pointerIsTool) this.cancelGameplayPointer();
      if (!this.deferredTools.current) this.cancelRemoveSelection();
    }
    else if (diagnostic.kind === "sequence_gap" && !this.presentationSyncPending) {
      getFrameProfile()?.count("player_recovery_" + (diagnostic.reason || "sequence_gap"));
      this.presentationSyncPending = true;
      this.clearToolIntent(); this.cancelGameplayPointer();
      this.network?.sync("player_replay_gap");
    }
  };

  private bindSimulation(simulation: PlayerBoard): PlayerBoard {
    this.presentationSyncPending = false;
    simulation.onEvents = this.presentationEvents;
    simulation.onDiagnostic = this.presentationDiagnostic;
    simulation.setConnected(this.network?.ready ?? false);
    return simulation;
  }

  protected onLoad(): void {
    profiler.hideStats();
    view.setDesignResolutionSize(720, 1280, ResolutionPolicy.SHOW_ALL);
    this.contentRoot = this.uiNode("Content", this.node);
    if (this.consumePhysicsBenchmarkRequest()) {
      this.beginPhysicsBenchmark();
      return;
    }
    this.host = new LocalGameHost(sys.localStorage);
    this.gameAudio = new GameAudio(this.node);
    this.gameAudio.mixer.setPreferences(this.host.readMusicEnabled(), this.host.readSoundEnabled());
    this.createScene();
    this.entryScreen = new EntryScreen(this.node, (level, radius) => this.makeFruit(level, radius));
    const profileConfig = diagnosticConfig();
    const platform = launchNetwork();
    const config = platform ? { platform, server: platform.endpoint.replace(/^ws/, "http").replace(/\/v2\/ws$/, ""),
      allowLoopbackHttp: platform.endpoint.startsWith("ws:"), userId: platform.expectedUserId, nickname: "我" }
      : profileConfig ?? clientConfig(sys.localStorage);
    this.network = new NetworkSession(config, sys.localStorage);
    this.platformHost = new PlatformHost(platform, {
      ticket: token => this.network.updateTicket(token),
      command: (kind, payload) => { this.network.command(kind, payload); },
      leave: () => this.network.leave(),
      sync: () => this.network.sync(),
      audio: (enabled, volume) => this.gameAudio?.mixer.setHost(enabled, volume),
      destroy: () => this.destroyGame(),
      viewport: (width, height) => this.applyViewport(width, height),
      layout: value => this.applyLayout(value),
      cancelInput: () => this.cancelLayoutGesture(),
    });
    this.applyViewport(screen.windowSize.width, screen.windowSize.height);
    this.network.onPublicEvent = event => this.platformHost?.event(event);
    this.network.onChange = () => {
      const profile = this.passiveProfile ? getFrameProfile() : null, started = profile?.now();
      this.networkChanged(); this.passiveProfile?.network(this.network);
      if (profile) profile.record("network_ui", started!);
    };
    this.spectatorBoard.onEvents = events => { if (this.network.watch) this.animateEvents(events); };
    this.spectatorBoard.onDiagnostic = diagnostic => {
      this.passiveProfile?.board(this.network, "spectator", diagnostic);
      if (diagnostic.kind === "reset") this.clearVisualEffects();
      if (diagnostic.kind === "sequence_gap") this.network.sync("watch_replay_gap");
    };
    this.bindSimulation(this.simulation);
    this.network.prepareAction = (kind, args) => this.simulation.client?.describe(kind, args) ?? null;
    this.network.onActionSubmitted = command => this.simulation.client?.submit(command);
    this.network.onCheckpointAck = sequence => {
      const client = this.simulation.client;
      if (!client || this.checkpoint?.stateSeq !== sequence) return;
      client.checkpointAcknowledged(sequence);
      this.checkpoint = undefined;
      this.checkpointDueAt = this.checkpointSentAt + 1000;
    };
    this.network.onCheckpointRejected = code => {
      if (!this.checkpoint || code === "temporarily_unavailable") return;
      this.checkpoint = undefined;
      this.simulation.client?.requireBaseline();
      this.network.sync("checkpoint_rejected");
    };
    this.network.onDropSubmitted = command => {
      if (command.matchId !== this.seenMatch || command.x === undefined) return;
      this.noteToolDrop(command);
      const level = this.simulation.currentLevel;
      this.dropPreview.submit(command.operationId, level, command.x);
      if (command.actionSeq === undefined && this.simulation.submitDrop(command)) this.play("drop");
    };
    this.network.onDropResolved = (command, outcome, _code, acceptedRevision) => {
      this.simulation.resolveDrop(command, outcome, acceptedRevision);
      this.dropPreview.resolve(command.operationId, outcome);
      this.resolveToolDrop(command, outcome);
    };
    if (profileConfig) attachGameFrameProfile(this, profileConfig);
    else if (platform?.environment === "test") {
      const profile = this.passiveProfile = new PassiveGameProfile();
      this.network.onSyncDiagnostic = event => profile.trace(event);
    }
    void this.loadInitialAppearance();
    this.openModal("loading");
    input.on(Input.EventType.TOUCH_START, this.onTouchStart, this);
    input.on(Input.EventType.TOUCH_MOVE, this.onTouchMove, this);
    input.on(Input.EventType.TOUCH_END, this.onTouchEnd, this);
    input.on(Input.EventType.TOUCH_CANCEL, this.onTouchCancel, this);
    // Cocos 3.8 already converts desktop mouse events to touch events.
    game.on(Game.EVENT_HIDE, this.onHide, this);
    game.on(Game.EVENT_SHOW, this.onShow, this);
    this.render();
  }

  private sceneAlive(): boolean { return !this.disposed && isValid(this, true); }

  private destroyGame(): void {
    // Runtime can close after the Surface is detached: no later Cocos frame is guaranteed.
    this.disposeGame();
    this.node.destroy();
  }

  protected onDestroy(): void { this.disposeGame(); }

  private disposeGame(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.passiveProfile?.stop("destroyed");
    if (this.layoutFrame) director.off(Director.EVENT_AFTER_DRAW, this.layoutFrame);
    this.layoutFrame = undefined;
    this.benchmarkRunner = null;
    this.trajectoryRunner = null;
    this.diagnosticDone = true;
    this.benchmarkRows.length = 0;
    if (this.benchmarkMode) return;
    this.gameAudio?.dispose(); this.network?.dispose(); this.appearance?.dispose(); this.resultPanel?.dispose(); this.uiArt?.release(); this.uiArt = null; this.fruitArt.clear();
    for (const entry of this.scoreEntries.values()) this.releaseScoreEntry(entry);
    this.scoreEntries.clear();
    input.off(Input.EventType.TOUCH_START, this.onTouchStart, this);
    input.off(Input.EventType.TOUCH_MOVE, this.onTouchMove, this);
    input.off(Input.EventType.TOUCH_END, this.onTouchEnd, this);
    input.off(Input.EventType.TOUCH_CANCEL, this.onTouchCancel, this);
    game.off(Game.EVENT_HIDE, this.onHide, this);
    game.off(Game.EVENT_SHOW, this.onShow, this);
    this.platformHost?.release();
  }

  protected update(delta: number): void {
    if (this.disposed) return;
    if (this.benchmarkMode) {
      this.updatePhysicsBenchmark();
      return;
    }
    const elapsed = Math.max(0, Math.min(delta, 0.1));
    const watch = !!this.network.watch, source = watch ? this.spectatorBoard : this.simulation;
    this.passiveProfile?.frame(this.network, source.fruits.length, source.displayedTick, watch && this.spectatorBoard.draining);
    const profile = this.passiveProfile ? getFrameProfile() : null, started = profile?.now();
    this.simulation.animate(Math.max(0, delta));
    this.pumpCheckpoint();
    if (watch) {
      const before = profile?.now(); this.spectatorBoard.advance(delta);
      if (profile) {
        profile.record("presentation", before!);
        if (!this.spectatorBoard.isClientSimulation) {
          profile.observe("watch_lag_ms", this.spectatorBoard.lagTicks * WORLD.fixedStep * 1000);
          profile.observe("watch_buffer_target_ms", this.spectatorBoard.targetBufferTicks * WORLD.fixedStep * 1000);
        }
      }
    }
    this.pumpToolIntent();
    this.entryScreen.animate(elapsed);
    this.celebration = Math.max(0, this.celebration - elapsed);

    // Praise has a fixed wall-clock duration even after a slow rendering frame.
    const promptElapsed = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    this.scoreFloats.advance(promptElapsed);
    this.comboLife = Math.max(0, this.comboLife - promptElapsed);
    this.showFinishedResult();
    this.showPlayerResult();
    if (this.scoreboardScore !== this.simulation.score || this.scoreboardPhase !== this.simulation.phase) this.updateScoreboard();
    this.render();
    if (this.modal === "none" && !watch)
      this.network.sendAim(this.simulation.clampDropX(this.dropPreview.held?.x ?? this.aimX));
    this.gameAudio?.mixer.setShake(this.network.ready && this.network.room?.phase === "playing" && source.shakeUntilTick > source.displayedTick);
    this.gameAudio?.mixer.advance(Number.isFinite(delta) ? Math.max(0, delta) : 0);
    if (profile) profile.record("update", started!);
  }

  private consumePhysicsBenchmarkRequest(): boolean {
    if (!sys.isNative || sys.os !== sys.OS.ANDROID || typeof native === "undefined" || !native.reflection) return false;
    try {
      return native.reflection.callStaticMethod("com/cocos/game/AppActivity", "consumePhysicsBenchmarkRequest", "()Z") === true;
    } catch (error) {
      console.warn("[WatermelonBenchmark] native diagnostic request unavailable", error);
      return false;
    }
  }

  private beginPhysicsBenchmark(): void {
    // Consume only at scene startup. Existing games never poll this flag or
    // switch into the diagnostic while their identity/room is active.
    this.benchmarkMode = true;
    this.diagnosticStartedAt = Date.now();
    const background = this.graphics("PhysicsBenchmarkBackground");
    this.round(background, -370, -670, 740, 1340, 0, "FFF5DE");
    this.round(background, -330, -550, 660, 1120, 28, CREAM);
    this.text("本地物理 CPU 基准", 0, 525, 31, INK, 610, 58, true);
    this.text("CPU-only · 不是 FPS / GPU 测试", 0, 468, 22, GREEN, 610, 42, true);
    this.text("CPU 四档采样后采集 3 组固定轨迹，预计 30～45 秒\n每帧最多执行 4 步；不连接游戏服务", 0, 388, 19, MUTED, 610, 95);
    this.benchmarkStatus = this.text("准备独立夹具…", 0, 288, 21, GREEN, 610, 65, true);
    this.benchmarkRows = PHYSICS_BENCHMARK_COUNTS.map((count, index) =>
      this.text(`${count} 果 · 等待采样`, 0, 165 - index * 155, 19, INK, 610, 145));
    this.benchmarkFooter = this.text("仅测 CPU step / restore；不代表渲染帧率或完整预测性能。\n不连接游戏服务，不读取或修改玩家对局。", 0, -510, 16, MUTED, 610, 75);
    try { this.benchmarkRunner = new PhysicsBenchmarkRunner(); }
    catch (error) { this.failPhysicsBenchmark(error); }
  }

  private updatePhysicsBenchmark(): void {
    if (this.diagnosticDone) return;
    // At 160 fruits one CPU batch may take several render intervals. Keep a
    // generous total bound without turning this tool into a long blocking run.
    if (Date.now() - this.diagnosticStartedAt > 45000) {
      const error = Error("诊断超过 45 秒，已停止；本次不能形成完整对照结论");
      if (this.trajectoryRunner) this.failPhysicsTrajectory(error);
      else this.failPhysicsBenchmark(error);
      return;
    }
    if (this.trajectoryRunner) { this.updatePhysicsTrajectory(); return; }
    if (this.benchmarkDone || !this.benchmarkRunner) return;
    try {
      const completed = this.benchmarkRunner.runBatch();
      const progress = this.benchmarkRunner.progress;
      const percent = Math.floor(100 * progress.completedSteps / progress.totalSteps);
      const key = `${progress.targetFruitCount}:${percent}`;
      if (key !== this.benchmarkProgressKey) {
        this.benchmarkProgressKey = key;
        this.benchmarkStatus.string = `CPU 采样 ${percent}% · ${progress.targetFruitCount ?? "全部"} 果`;
      }
      if (!completed) return;
      const report = this.benchmarkRunner.report!;
      this.benchmarkDone = true;
      this.benchmarkRunner = null;
      this.benchmarkStatus.string = "CPU 基准完成 · 正在准备轨迹核对";
      report.rows.forEach((row, index) => {
        const count = row.actualFruitCount;
        this.benchmarkRows[index].string = `${row.targetFruitCount} 果 · 实际 ${count.beforeMin}–${count.beforeMax} → ${count.afterMin}–${count.afterMax}\n` +
          `step p50 ${row.stepMs.p50.toFixed(3)} / p95 ${row.stepMs.p95.toFixed(3)} ms\n` +
          `p99 ${row.stepMs.p99.toFixed(3)} / max ${row.stepMs.max.toFixed(3)} ms\n` +
          `restore p95 ${row.restoreMs.p95.toFixed(3)} ms · 零样本 ${row.stepMs.zeroSamples}/${row.stepMs.count}`;
      });
      const resolution = report.clock.minObservedPositiveDeltaMs;
      this.benchmarkFooter.string = `${report.clock.name} · 观测计时间隔 ${resolution === null ? "未检出" : resolution.toExponential(2) + " ms"}\n` +
        "仅为 CPU 基准；零耗时可能低于计时粒度，不代表 FPS / GPU 结果。";
      this.logDiagnosticReport("WATERMELON_PHYSICS_BENCHMARK", report);
      this.beginPhysicsTrajectory();
    } catch (error) { this.failPhysicsBenchmark(error); }
  }

  private logDiagnosticReport(name: string, report: object): void {
    const prefix = name + " ";
    // Native Log.cpp has a 4096-byte buffer. Seven significant digits retain
    // useful timer precision while keeping the normal fixed report below it.
    // Seeds, ticks and other integer evidence must retain every digit.
    const json = JSON.stringify({ ...report, fractionalSignificantDigits: 7 }, (_key, value) =>
      typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(7)) : value);
    if (json.length <= 3500) { console.log(prefix + json); return; }
    // Preserve a complete machine-readable report if its schema grows later.
    const runId = Date.now().toString(36), total = Math.ceil(json.length / 1600);
    for (let index = 0; index < total; index++) console.log(prefix + JSON.stringify({
      kind: "report_chunk", runId, index: index + 1, total, reportJson: json.slice(index * 1600, (index + 1) * 1600),
    }));
  }

  private failPhysicsBenchmark(error: unknown): void {
    this.benchmarkDone = true;
    this.diagnosticDone = true;
    this.benchmarkRunner = null;
    const message = error instanceof Error ? error.message : String(error);
    this.benchmarkStatus.string = `CPU 基准未完成\n${message}`;
    this.benchmarkStatus.color = this.color("B86551");
    this.benchmarkFooter.string = "诊断已停止，不能据此作出性能结论。\n关闭页面后正常启动游戏。";
    console.error("WATERMELON_PHYSICS_BENCHMARK_ERROR " + JSON.stringify({ message }));
  }

  private beginPhysicsTrajectory(): void {
    this.benchmarkFooter.string = "正在采集固定轨迹：每 23 tick 投放、每 60 tick 采样。\n浮点量化 1e-6；不读取或修改玩家对局。";
    try { this.trajectoryRunner = new PhysicsTrajectoryRunner(); }
    catch (error) { this.failPhysicsTrajectory(error); }
  }

  private updatePhysicsTrajectory(): void {
    const runner = this.trajectoryRunner;
    if (!runner || this.diagnosticDone) return;
    try {
      const completed = runner.runBatch(), progress = runner.progress;
      const percent = Math.floor(100 * progress.tick / progress.maxTicks);
      const key = `${progress.seedIndex}:${percent}`;
      if (key !== this.trajectoryProgressKey) {
        this.trajectoryProgressKey = key;
        this.benchmarkStatus.string = `轨迹采样 ${progress.seedIndex}/${progress.seedCount} · ${progress.tick}/${progress.maxTicks} tick`;
      }
      if (!completed) return;
      const report = runner.report!;
      this.trajectoryRunner = null;
      this.diagnosticDone = true;
      this.benchmarkStatus.string = `CPU 与轨迹采样完成 · ${report.rows.length} 组`;
      const summaries = report.rows.map(row => `${row.seed.toString(16)}:${row.finalStateHash}`).join(" / ");
      this.benchmarkFooter.string = `轨迹终态摘要 ${summaries}\n` +
        "待与 Node 报告对照；量化哈希不代表逐位一致。";
      this.logDiagnosticReport("WATERMELON_PHYSICS_TRAJECTORY", report);
    } catch (error) { this.failPhysicsTrajectory(error); }
  }

  private failPhysicsTrajectory(error: unknown): void {
    this.diagnosticDone = true;
    this.trajectoryRunner = null;
    const message = error instanceof Error ? error.message : String(error);
    this.benchmarkStatus.string = `轨迹核对未完成\n${message}`;
    this.benchmarkStatus.color = this.color("B86551");
    this.benchmarkFooter.string = "本次未形成完整轨迹报告，不能据此宣称跨端一致。\n已完成的 CPU 结果仍只是 CPU 耗时，不是 FPS / GPU 验收。";
    console.error("WATERMELON_PHYSICS_TRAJECTORY_ERROR " + JSON.stringify({ message }));
  }

  private createScene(): void {
    this.pageArt = this.uiNode("PageAppearance", this.node);
    this.pageArt.setSiblingIndex(0);
    this.drawSurface("background", this.pageArt);
    this.headerRoot = this.uiNode("CompactHUD", this.contentRoot);
    this.headerSelectionOpacity = this.headerRoot.addComponent(UIOpacity);
    this.headerSelectionOpacity.opacity = 255;
    const bubble = this.uiNode("NextFruitBubble", this.headerRoot);
    bubble.setPosition(NEXT_FRUIT_PREVIEW.x, NEXT_FRUIT_PREVIEW.y);
    const bubbleInk = bubble.addComponent(Graphics);
    this.circle(bubbleInk, 0, -3, NEXT_FRUIT_PREVIEW.radius + 3, "D8B895", 160);
    this.circle(bubbleInk, 0, 0, NEXT_FRUIT_PREVIEW.radius, "FFFFFF");
    this.nextFruit = this.uiNode("NextFruit", bubble);

    // Footer stays fixed while the single board transform carries its frame,
    // fruit, targeting outline, hammer and world-space merge particles.
    this.footerRoot = this.uiNode("FixedFooter", this.contentRoot);
    this.boardMotion = this.uiNode("BoardMotion", this.contentRoot);
    this.frameArt = this.uiNode("FrameAppearance", this.boardMotion);
    this.frameArt.setPosition(0, BOARD_LIFT);
    this.drawSurface("frame", this.frameArt);
    this.selectionShade = this.uiNode("SelectionShade", this.boardMotion);
    this.selectionOpacity = this.selectionShade.addComponent(UIOpacity); this.selectionOpacity.opacity = 0;
    this.selectionShade.addComponent(Graphics);
    this.drawSelectionShade();
    // Held artwork stays above the dimmer but behind every dropped fruit.
    // Its inverse board pose keeps it screen-fixed while the box shakes.
    this.preview = this.uiNode("DropPreview", this.boardMotion);
    // Keeping the Graphics hierarchy active preserves native drawInfos.
    this.previewOpacity = this.preview.addComponent(UIOpacity);
    this.previewOpacity.opacity = 0;
    const clip = this.boardClip = this.uiNode("BoxClip", this.boardMotion);
    // The shaded outline extends 2 units past the collision circle. Keep its
    // antialiased edge visible at the floor and walls without raising the top clip.
    const clipTop = 640;
    const clipBottom = -640;
    const clipCenterY = (clipTop + clipBottom) / 2;
    clip.getComponent(UITransform)!.setContentSize(960, clipTop - clipBottom);
    clip.setPosition(0, clipCenterY);
    clip.addComponent(Mask);
    this.fruitRoot = this.uiNode("Fruits", clip);
    this.fruitRoot.setPosition(0, -clipCenterY);
    this.effectRoot = this.uiNode("Effects", clip);
    this.effectRoot.setPosition(0, -clipCenterY);
    this.effects = this.effectRoot.addComponent(Graphics);
    for (let i = 0; i < this.scoreFloats.slots.length; i++) {
      const label = new BitmapNumber(this.effectRoot, 46);
      label.node.name = `MergeScore-${i}`;
      const opacity = label.node.addComponent(UIOpacity); opacity.opacity = 0;
      this.bursts.push({ label, opacity, text: "" });
    }
    this.targetOutline = this.uiNode("RemovalTargetOutline", this.effectRoot).addComponent(Graphics);
    this.hammerSmoke = this.uiNode("HammerSmoke", this.effectRoot).addComponent(Graphics);
    this.hammerArt = this.uiNode("RemovalHammer", this.effectRoot);
    this.hammerArt.getComponent(UITransform)!.setContentSize(112, 112);
    const hammerSprite = this.hammerArt.addComponent(Sprite); hammerSprite.sizeMode = Sprite.SizeMode.CUSTOM; hammerSprite.trim = false;
    this.hammerOpacity = this.hammerArt.addComponent(UIOpacity); this.hammerOpacity.opacity = 0;
    this.comboLabel = this.uiNode("ConfirmedCombo", this.contentRoot).addComponent(Sprite);
    this.comboLabel.sizeMode = Sprite.SizeMode.CUSTOM; this.comboLabel.trim = false;
    this.comboTransform = this.comboLabel.node.getComponent(UITransform)!;
    this.comboTransform.setContentSize(this.comboLayout.width, this.comboLayout.height);
    this.comboLabel.node.setPosition(0, 20);
    this.comboOpacity = this.comboLabel.node.addComponent(UIOpacity); this.comboOpacity.opacity = 0;
    this.hintLabel = this.text("", 0, 340, 21, "FFFFFF", 620, 38);
    this.hintLabel.node.active = false;
    this.powerups = new PowerupControls(this.contentRoot);

    const evolution = this.uiNode("FruitEvolutionWheel", this.footerRoot).addComponent(Graphics);
    this.circle(evolution, -282, FOOTER_Y, 48, "D7B98E"); this.circle(evolution, -282, FOOTER_Y + 2, 44, "F4E5C8");
    this.circle(evolution, -282, FOOTER_Y + 2, 25, "FFF7E6");
    for (let i = 0; i < FRUITS.length; i++) {
      const a = Math.PI / 2 - i / FRUITS.length * Math.PI * 2;
      const mini = this.makeFruit(i, 8.5 + i * .24);
      mini.setParent(this.footerRoot); mini.setPosition(-282 + Math.cos(a) * 34, FOOTER_Y + 2 + Math.sin(a) * 34);
    }
    this.scoreboard = this.uiNode("Scoreboard", this.footerRoot);
    this.scoreboard.setPosition(141, FOOTER_Y);
    this.scoreboard.getComponent(UITransform)!.setContentSize(350, 116);
    this.scoreboard.addComponent(Mask);
    const scroll = this.scoreboard.addComponent(ScrollView);
    scroll.horizontal = true; scroll.vertical = false; scroll.inertia = true;
    const content = this.uiNode("Scores", this.scoreboard);
    content.getComponent(UITransform)!.setAnchorPoint(0, 0.5); content.setPosition(-175, 0);
    scroll.content = content;
    const more = this.uiNode("MoreButton", this.footerRoot);
    more.setPosition(MORE_BUTTON.x, MORE_BUTTON.y);
    more.getComponent(UITransform)!.setContentSize(MORE_BUTTON.width, MORE_BUTTON.height);
    this.circle(more.addComponent(Graphics), 0, 0, 27, "E9EEDB");
    this.label(more, "≡", 30, GREEN, 50, 50).isBold = true;
    this.watchingOverlay = this.uiNode("WatchingOverlay", this.node);
    this.watchingOverlay.addComponent(Graphics);
    // Keep native draw data alive when entering/leaving watch mode.
    this.watchingOpacity = this.watchingOverlay.addComponent(UIOpacity);
    this.watchingOpacity.opacity = 0;
    this.watchingText = this.label(this.watchingOverlay, "观看中", 44, "FFDF6B", 320, 84);
    this.watchingText.isBold = true;
    const watchingOutline = this.watchingText.node.addComponent(LabelOutline);
    watchingOutline.color = this.color("453D35"); watchingOutline.width = 3;
    this.drawWatchingOverlay();
    this.headerRoot.setSiblingIndex(this.contentRoot.children.length - 1);
  }

  private createModal(): void {
    this.modalVeil = this.uiNode("FullViewModalVeil", this.node);
    this.modalVeil.addComponent(Graphics);
    this.drawModalVeil();
    this.modalRoot = this.uiNode("Modal", this.node);
    this.modalRoot.setPosition(this.offsetX, this.offsetY);
    const g = this.modalRoot.addComponent(Graphics);
    this.round(g, -278, -282, 556, 562, 34, "D3BD95");
    this.round(g, -278, -270, 556, 562, 34, CREAM);
    if (this.modal !== "pause") {
      const fruit = this.makeFruit(10, 43);
      fruit.setParent(this.modalRoot); fruit.setPosition(0, 212);
    }
    this.modalTitle = this.label(this.modalRoot, "", 35, INK, 490, 52);
    this.modalTitle.isBold = true; this.modalTitle.node.setPosition(0, 127);
    this.modalDescription = this.label(this.modalRoot, "", 21, MUTED, 480, 110);
    this.modalDescription.node.setPosition(0, 45);
    this.modalScore = this.label(this.modalRoot, "", 31, GREEN, 490, 64);
    this.modalScore.isBold = true; this.modalScore.node.setPosition(0, -50);
    this.primaryButton = this.uiNode("ModalPrimaryButton", this.modalRoot).addComponent(Graphics);
    this.round(this.primaryButton, -218, -160, 436, 65, 23, GREEN);
    this.primaryEnabled = true;
    this.primaryLabel = this.label(this.modalRoot, "", 24, "FFFFFF", 420, 60);
    this.primaryLabel.node.setPosition(0, -128);
    this.inputBlocker?.setSiblingIndex(this.node.children.length - 1);
    this.secondaryLabel = this.label(this.modalRoot, "", 21, MUTED, 420, 55);
    this.secondaryLabel.node.setPosition(0, -213);
  }

  private render(): void {
    const profile = this.passiveProfile ? getFrameProfile() : null, started = profile?.now();
    this.renderHud();
    this.updatePowerupControls();
    const oldX = this.motion.x, oldY = this.motion.y, oldAngle = this.motion.angle;
    const source = this.network?.watch ? this.spectatorBoard : this.simulation;
    boardMotionFrame(source.shakeUntilTick, source.displayedTick, this.motion, POWERUPS);
    if (oldX !== this.motion.x || oldY !== this.motion.y || oldAngle !== this.motion.angle) {
      this.boardMotion.setPosition(this.motion.x, this.motion.y); this.boardMotion.angle = this.motion.angle;
      // The dimmer stays screen-fixed while the bright fruit layer shakes.
      inverseBoardPoint(-this.offsetX, -this.offsetY, this.motion, this.pickPoint);
      this.selectionShade.setPosition(this.pickPoint.x, this.pickPoint.y); this.selectionShade.angle = -this.motion.angle;
    }
    const selectionOpacity = this.removeSelection.active ? 255 : 0;
    if (this.selectionOpacity.opacity !== selectionOpacity) this.selectionOpacity.opacity = selectionOpacity;
    const headerOpacity = this.removeSelection.active ? 140 : 255;
    if (this.headerSelectionOpacity.opacity !== headerOpacity) this.headerSelectionOpacity.opacity = headerOpacity;
    const displayedFruits = this.network?.watch ? this.spectatorBoard.fruits : this.simulation.fruits;
    this.aliveFruits.clear();
    for (const body of displayedFruits) this.aliveFruits.add(body.id);
    for (const id of this.fruitNodes.keys()) if (!this.aliveFruits.has(id)) this.releaseFruitVisual(id);
    for (const body of displayedFruits) {
      let fruit = this.fruitNodes.get(body.id);
      if (!fruit) {
        const node = this.uiNode("FruitPose", this.fruitRoot);
        const art = this.makeFruit(body.level, FRUITS[body.level].radius); art.setParent(node);
        fruit = { node, art, normalX: 0, normalY: 1, motionAngle: 0, x: NaN, y: NaN, angle: NaN, scale: NaN,
          squashX: 1, squashY: 1, impactAt: -1, impactStrength: 0 };
        this.fruitNodes.set(body.id, fruit);
      }
      const x = body.x - WORLD.width / 2, y = fruitDisplayY(body.y);
      if (fruit.x !== x || fruit.y !== y) { fruit.node.setPosition(x, y); fruit.x = x; fruit.y = y; }
      const age = this.network?.watch ? 1 : this.simulation.time - body.bornAt;
      const scale = age < 0.16 ? 0.85 + 0.15 * Math.max(0, Math.min(1, age / 0.16)) : 1;
      impactScale(fruit.impactAt < 0 ? 1 : source.time - fruit.impactAt, fruit.impactStrength, this.squash);
      if (fruit.scale !== scale || fruit.squashX !== this.squash.x || fruit.squashY !== this.squash.y) {
        fruit.node.setScale(scale * this.squash.x, scale * this.squash.y, 1);
        fruit.scale = scale; fruit.squashX = this.squash.x; fruit.squashY = this.squash.y;
      }
      const angle = body.angle * 180 / Math.PI;
      const outer = this.squash.x === 1 ? 0 : collisionArtAngles(fruit.normalX, fruit.normalY, angle, this.impactAngles).outer;
      if (fruit.angle !== angle || fruit.motionAngle !== outer) {
        fruit.node.angle = outer; fruit.art.angle = angle - outer; fruit.angle = angle; fruit.motionAngle = outer;
      }
      if (this.pendingDropDraws.size) {
        const operation = this.pendingDropDraws.get(body.id);
        if (operation) { getFrameProfile()?.dropVisible(operation); this.pendingDropDraws.delete(body.id); }
      }
    }
    this.renderDropPreview();
    this.renderRemoval();
    const floating = this.scoreFloats.slots;
    const hasEffects = floating.some(burst => burst.life > 0);
    if (hasEffects || this.effectsDrawn) this.effects.clear();
    this.effectsDrawn = hasEffects;
    for (let index = 0; index < floating.length; index++) {
      const burst = floating[index], visual = this.bursts[index];
      if (burst.life <= 0) { if (visual.opacity.opacity) visual.opacity.opacity = 0; continue; }
      const progress = 1 - burst.life / SCORE_FLOAT_SECONDS;
      Color.fromHEX(this.particleTint, FRUITS[burst.level].color);
      this.particleTint.a = Math.floor((1 - progress) * 220);
      this.effects.fillColor = this.particleTint;
      for (let i = 0; i < 10; i++) {
        const angle = i * Math.PI * 0.2;
        const distance = 20 + progress * (50 + burst.level * 4);
        this.effects.circle(burst.x + Math.cos(angle) * distance, burst.y + Math.sin(angle) * distance, 4 * (1 - progress) + 1);
        this.effects.fill();
      }
      visual.label.node.setPosition(burst.x, burst.y + 24 + progress * 78);
      const scale = progress < 0.18 ? 0.7 + progress / 0.18 * 0.55 : progress < 0.36 ? 1.25 - (progress - 0.18) / 0.18 * 0.25 : 1;
      visual.label.node.setScale(scale, scale, 1);
      visual.opacity.opacity = Math.floor(255 * Math.min(1, burst.life / 0.3));
    }
    if (this.comboLife > 0) {
      const previousScale = this.comboFrame.scale, previousRise = this.comboFrame.rise;
      const frame = comboPromptFrame(this.comboLife, this.comboFrame);
      if (frame.scale !== previousScale) {
        const scale = comboPromptDisplayScale(frame.scale, this.comboLayout.maxScale);
        this.comboLabel.node.setScale(scale, scale, 1);
      }
      if (frame.rise !== previousRise) this.comboLabel.node.setPosition(0, 20 + frame.rise);
      if (this.comboOpacity.opacity !== frame.opacity) this.comboOpacity.opacity = frame.opacity;
    } else if (this.comboOpacity.opacity) this.comboOpacity.opacity = 0;
    if (profile) profile.record("nodes", started!);
  }
  private renderDropPreview(): void {
    const held = this.dropPreview.held;
    // Prediction catch-up, command ACKs and drop cooldowns only fence input.
    // They must not toggle the stationary artwork on every state refresh.
    const watch = this.network?.watch;
    const source = watch ? this.spectatorBoard : this.simulation;
    const watching = !!watch && this.spectatorBoard.ready;
    const showPreview = this.appearanceReady && this.modal === "none" && this.network.room?.phase === "playing" &&
      (watching || !watch && !this.network.membershipLost && this.selfStatus === "playing" && this.simulation.phase === "playing");
    const previewLevel = watching ? source.currentLevel : held?.level ?? source.currentLevel;
    if (showPreview && this.previewLevel !== previewLevel) {
      if (!this.previewArt) { this.previewArt = this.makeFruit(previewLevel, FRUITS[previewLevel].radius); this.previewArt.setParent(this.preview); }
      else {
        this.fruitArt.set(this.previewArt, { level: previewLevel, radius: FRUITS[previewLevel].radius });
        this.drawFruit(this.previewArt, previewLevel, FRUITS[previewLevel].radius);
      }
      this.previewLevel = previewLevel;
    }
    const opacity = showPreview ? this.removeSelection.active ? 140 : 255 : 0;
    if (this.previewOpacity.opacity !== opacity) this.previewOpacity.opacity = opacity;
    if (this.nextLevel !== source.nextLevel) {
      if (!this.nextArt) { this.nextArt = this.makeFruit(source.nextLevel, 25); this.nextArt.setParent(this.nextFruit); }
      else { this.fruitArt.set(this.nextArt, { level: source.nextLevel, radius: 25 }); this.drawFruit(this.nextArt, source.nextLevel, 25); }
      this.nextLevel = source.nextLevel;
    }
    const radius = FRUITS[previewLevel].radius;
    const aim = watching ? Math.max(radius, Math.min(WORLD.width - radius, watch?.aimX ?? WORLD.width / 2))
      : held?.x ?? this.simulation.clampDropX(this.aimX);
    const point = inverseBoardPoint(aim - WORLD.width / 2, fruitDisplayY(WORLD.spawnY), this.motion, this.pickPoint);
    if (point.x !== this.previewX || point.y !== this.previewY) {
      this.preview.setPosition(point.x, point.y); this.previewX = point.x; this.previewY = point.y;
    }
    if (this.preview.angle !== -this.motion.angle) this.preview.angle = -this.motion.angle;
  }

  private renderHud(): void {
    const watching = !!this.network?.watch && this.spectatorBoard.ready;
    const privateBoard = !this.network?.watch && this.selfStatus === "playing" && !this.network.membershipLost;
    if (this.nextFruit) this.nextFruit.active = privateBoard || watching;
    const watchingOpacity = watching && this.modal === "none" ? 255 : 0;
    if (this.watchingOpacity && this.watchingOpacity.opacity !== watchingOpacity) this.watchingOpacity.opacity = watchingOpacity;
    // No persistent footer instructions, connection status or end reason.
    // Only the temporary removal tool owns a prompt, inside its board shade.
    const hint = this.toolHint || "点击任意水果可将其消除";
    if (this.removeSelection.active && this.hintLabel.string !== hint) this.hintLabel.string = hint;
    if (this.hudSelecting !== this.removeSelection.active) {
      this.hudSelecting = this.removeSelection.active;
      this.hintLabel.node.active = this.hudSelecting;
    }
  }

  /** The server's pending action is the clock. Reconnect resumes the windup;
   * no local timer or animation callback can remove a physical fruit. */
  private renderRemoval(): void {
    const watching = !!this.network?.watch;
    const source = watching ? this.spectatorBoard : this.simulation;
    const pending = source.pendingRemoval;
    if (!pending && !this.removeSelection.active && !this.pendingHammer) {
      if (this.removalOutlineDrawn) { this.targetOutline.clear(); this.removalOutlineDrawn = false; }
      if (this.removalSmokeDrawn) { this.hammerSmoke.clear(); this.removalSmokeDrawn = false; }
      if (this.hammerOpacity.opacity) this.hammerOpacity.opacity = 0;
      return;
    }
    if (pending) {
      const id = watching ? pending.id : this.simulation.visualFruitId(pending.id);
      const fruit = this.fruitNodes.get(id);
      const body = source.fruits.find(body => body.id === id);
      if (fruit && body) {
        if (!this.pendingHammer || this.pendingHammer.operationId !== pending.operationId)
          this.pendingHammer = { ...pending, id, x: fruit.x, y: fruit.y, radius: FRUITS[body.level].radius };
        else { this.pendingHammer.id = id; this.pendingHammer.x = fruit.x; this.pendingHammer.y = fruit.y; }
      }
    }
    const graphics = this.targetOutline;
    graphics.clear(); this.removalOutlineDrawn = false;
    const target = pending ? this.pendingHammer : this.removeSelection.active && this.targetId !== null ? (() => {
      const fruit = this.fruitNodes.get(this.targetId!);
      const body = this.simulation.fruits.find(body => body.id === this.targetId);
      return fruit && body ? { x: fruit.x, y: fruit.y, radius: FRUITS[body.level].radius } : null;
    })() : null;
    if (this.removeSelection.active) {
      // Every eligible fruit remains bright and gains a fine outline. A finger
      // target gets a stronger yellow ring before committing the operation.
      for (const body of this.simulation.fruits) {
        const fruit = this.fruitNodes.get(body.id); if (!fruit) continue;
        graphics.strokeColor = this.color("FFF3B3", 190); graphics.lineWidth = 2;
        graphics.circle(fruit.x, fruit.y, FRUITS[body.level].radius + 3); graphics.stroke();
        this.removalOutlineDrawn = true;
      }
    }
    if (target && (this.removeSelection.active || !!pending)) {
      graphics.strokeColor = this.color("FFCE38"); graphics.lineWidth = 5;
      graphics.circle(target.x, target.y, target.radius + 6); graphics.stroke();
      graphics.strokeColor = this.color("FFFFFF", 220); graphics.lineWidth = 2;
      graphics.circle(target.x, target.y, target.radius + 10); graphics.stroke();
      this.removalOutlineDrawn = true;
    }
    const frame = hammerFrame(this.pendingHammer, source.displayedTick, this.hammerVisual);
    this.hammerOpacity.opacity = frame.visible && frame.smoke === 0 ? 255 : 0;
    if (this.removalSmokeDrawn) { this.hammerSmoke.clear(); this.removalSmokeDrawn = false; }
    if (frame.visible && this.pendingHammer) {
      const action = this.pendingHammer;
      this.hammerArt.setPosition(action.x + 28, action.y + action.radius + 28 + frame.lift);
      this.hammerArt.angle = frame.angle;
      if (frame.smoke > 0) {
        this.removalSmokeDrawn = true;
        const progress = 1 - frame.smoke;
        for (let i = 0; i < 7; i++) {
          const angle = i / 7 * Math.PI * 2, distance = (14 + progress * 46);
          this.circle(this.hammerSmoke, action.x + Math.cos(angle) * distance, action.y + Math.sin(angle) * distance,
            (15 + i % 3 * 4) * frame.smoke, "FFFFFF", Math.floor(245 * frame.smoke));
        }
        this.hammerSmoke.strokeColor = this.color("FFF4CD", Math.floor(220 * frame.smoke));
        this.hammerSmoke.lineWidth = 5 * frame.smoke;
        this.hammerSmoke.circle(action.x, action.y, 12 + progress * 65); this.hammerSmoke.stroke();
      }
    } else if (this.pendingHammer && !pending) this.pendingHammer = null;
    if (!pending && this.removeSelection.active && target) {
      this.hammerOpacity.opacity = 255;
      this.hammerArt.setPosition(target.x + target.radius * .4 + 24, target.y + target.radius + 45);
      this.hammerArt.angle = -22;
    }
  }

  private targetAt(p: Vec3): number | null {
    const point = inverseBoardPoint(p.x, p.y, this.motion, this.pickPoint);
    // Resolve the displayed fruit geometry, never the next/drop preview.
    const fruits = this.simulation.fruits.map(body => ({ id: body.id, x: body.x - WORLD.width / 2,
      y: fruitDisplayY(body.y), radius: FRUITS[body.level].radius * (this.fruitNodes.get(body.id)?.scale || 1),
      scaleX: this.fruitNodes.get(body.id)?.squashX || 1, scaleY: this.fruitNodes.get(body.id)?.squashY || 1, angle: (this.fruitNodes.get(body.id)?.motionAngle || 0) * Math.PI / 180 }));
    return pickFruitVisualId(fruits, point.x, point.y);
  }

  private openModal(modal: Modal): void {
    this.clearToolIntent();
    this.resultPanel?.dispose(); this.resultPanel = undefined;
    this.modal = modal; this.pointer = null;
    if (this.modalRoot) { this.modalRoot.active = false; this.modalRoot.destroy(); this.modalRoot = null; }
    this.modalVeil?.destroy(); this.modalVeil = undefined;
    const entry = modal === "loading" || modal === "lobby" || modal === "waiting";
    this.entryScreen.root.active = entry;
    this.updateScoreboardInput();
    if (entry) { this.updateEntryScreen(); return; }
    if (modal === "none") return;
    if (modal === "over") {
      this.modalVeil = this.uiNode("FullViewResultVeil", this.node); this.modalVeil.addComponent(Graphics); this.drawModalVeil();
      this.modalRoot = this.uiNode("ResultPanel", this.node); this.modalRoot.setPosition(this.offsetX, this.offsetY);
      this.resultPanel = new ResultPanel(this.modalRoot); this.updateRoomModal(); return;
    }
    this.createModal();
    const content = {
      pause: ["更多", "", "返回游戏", "退出参赛"],
      rules: ["小水果，大快乐", "拖动水果选择位置，松手投放\n相同水果碰撞合成；掉到箱外结束\n断线 90 秒或 2 分钟未成功投放结束", "返回", ""],
      "player-over": ["当前游戏已结束", "当前玩家已结束本局\n可选择其他玩家继续观看", "继续观看", ""],
    }[modal];
    this.modalTitle.string = content[0]; this.modalDescription.string = content[1];
    this.modalScore.string = `当前得分  ${this.simulation.score}`;
    if (modal === "player-over") {
      const ended = this.network.room?.players.find(player => player.id === this.endedPlayerId);
      this.modalScore.string = `本局得分  ${ended?.score ?? 0}`;
      this.secondaryLabel.node.active = false;
    }
    this.primaryLabel.string = content[2]; this.secondaryLabel.string = content[3];
    if (modal === "pause" && this.network?.config.platform) this.secondaryLabel.string = "退出参赛";
    if (modal === "pause") {
      this.modalTitle.node.setPosition(0, 215);
      this.modalScore.node.active = false; this.modalDescription.node.active = false;
      for (const action of MENU_ACTIONS) {
        const button = this.uiNode("Menu-" + action.id, this.modalRoot!).addComponent(Graphics);
        this.round(button, action.x - action.width / 2, action.y - action.height / 2, action.width, action.height, 18, "E6ECD8");
        const text = action.id === "sound" ? this.host.readSoundEnabled() ? "音效 开" : "音效 关"
          : action.id === "music" ? this.host.readMusicEnabled() ? "音乐 开" : "音乐 关" : action.text;
        this.label(this.modalRoot!, text, 24, GREEN, action.width, action.height).node.setPosition(action.x, action.y);
      }
      if (this.resultReady) this.primaryLabel.string = "查看排名";
      if (this.network.membershipLost) this.secondaryLabel.color = this.color("B9AA98");
    }
    this.updateRoomModal();
  }

  private updateEntryScreen(): void {
    if (!this.entryScreen || !this.network) return;
    if (this.modal !== "loading" && this.modal !== "lobby" && this.modal !== "waiting") return;
    const room = this.network.room;
    // Finished-room Ready belongs to the previous match. Present the next
    // waiting page unready without mutating the authoritative room snapshot.
    const players = room?.players.filter(player => !player.left).map(player =>
      room.phase === "finished" && player.ready ? { ...player, ready: false } : player) || [];
    const me = players.find(player => player.id === this.network.config.userId);
    const host = room?.host === this.network.config.userId;
    const publicRoom = !!this.network.config.platform;
    const finished = publicRoom && room?.phase === "finished";
    const next = finished && host;
    const single = publicRoom && room?.mode === "single";
    const starting = this.modal === "waiting" && host && (single || !!me?.ready);
    const canStart = single ? host && players.length === 1 : players.length >= 2 && players.every(player => player.ready);
    const primaryLabel = publicRoom
      ? !me ? "加入游戏" : single || host && !!me.ready ? "开始" : me.ready ? "取消准备" : "准备"
      : this.modal === "waiting"
      ? !me?.ready ? "准备" : host ? "开始游戏" : "取消准备"
      : this.entryMode === "single" ? "开始游戏" : "创建房间";
    const connectionFailed = !this.network.ready && this.network.status !== "连接中";
    this.entryScreen.update({
      phase: this.modal === "loading" ? "loading" : this.modal === "waiting" ? "waiting" : "lobby",
      mode: publicRoom ? room?.mode === "single" ? "single" : "multiplayer" : this.modal === "waiting" ? "multiplayer" : this.entryMode,
      publicRoom, canSelectMode: publicRoom && host,
      progress: this.resourceProgress + (this.network.ready ? 0.1 : 0),
      nickname: this.network.config.nickname,
      connected: this.network.ready,
      busy: this.network.busy && this.network.ready,
      error: this.network.error,
      loadingFailed: !this.initialLoading && (this.initialLoadFailed || connectionFailed),
      roomCode: room?.code || "", userId: this.network.config.userId, hostId: room?.host || "",
      players, primaryLabel,
      secondaryEnabled: !!me && !this.network.membershipLost,
      primaryEnabled: this.appearanceReady && (!finished || host || !room?.host) && (!publicRoom || !!room?.mode || !room?.host) && (!publicRoom || !!me || !room?.host || room?.mode === "multiplayer") && (!starting || canStart || next),
      status: this.modal === "loading"
        ? this.appearanceReady ? "水果已就绪，正在连接房间服务" : "正在加载水果与场景资源"
        : !this.network.ready ? this.network.status
        : this.modal === "waiting"
          ? publicRoom && !room?.mode ? "请房主选择单人或多人模式" : single ? "单人模式由房主点击开始" : players.length < 2 ? "等待好友加入，至少 2 人即可开始"
            : !canStart ? `已准备 ${players.filter(player => player.ready).length} / ${players.length} · 等待全员准备`
            : host ? "大家准备好了，开始吧" : "已准备，等待房主开始"
          : "选择喜欢的模式，开始合成吧",
    });
  }

  private async loadInitialAppearance(): Promise<void> {
    if (this.initialLoading) return;
    this.initialLoading = true; this.initialLoadFailed = false; this.resourceProgress = 0;
    this.network.error = ""; this.updateEntryScreen();
    const audioReady = this.gameAudio?.load();
    try {
      if (!this.uiArt) {
        const art = await PowerupArt.load();
        if (!this.sceneAlive()) { art.release(); return; }
        this.uiArt = art; this.powerups.setArt(art);
        for (const burst of this.bursts) burst.label.setArt(art);
        this.hammerArt.getComponent(Sprite)!.spriteFrame = art.frame("hammer");
      }
      const loaded = await this.appearance.load((completed, total) => {
        if (this.sceneAlive()) { this.resourceProgress = 0.05 + 0.85 * completed / total; this.updateEntryScreen(); }
      });
      await audioReady;
      if (!loaded || !this.sceneAlive()) return;
      this.commitAppearance(); this.appearanceReady = true; this.resourceProgress = 0.9;
      this.gameAudio?.mixer.setActive(true);
    } catch (error) {
      this.initialLoadFailed = true;
      this.network.error = error instanceof Error ? error.message : "游戏资源加载失败";
    } finally {
      if (this.sceneAlive()) { this.initialLoading = false; if (this.appearanceReady) this.platformHost?.ready(); else if (this.initialLoadFailed) this.platformHost?.startupFailed(); this.networkChanged(); }
    }
  }
  private networkChanged():void {
    if (!this.sceneAlive()) return;
    // A real scope transition retires a press immediately, even if a later
    // callback restores the same ready state before the finger is released.
    if (this.pointer !== null && !this.pressScopeMatches()) this.pointer = null;
    const room=this.network.room;
    if ((room?.matchId || "") !== this.seenMatch) {
      this.seenMatch = room?.matchId || ""; this.shownResultMatch = "";
      this.shownPlayerResults.clear(); this.endedPlayerId = "";
      this.simulation = this.bindSimulation(new PlayerBoard());
      this.checkpoint = undefined;
      this.checkpointDueAt = 0;
      this.dropPreview.clear(); this.celebration = 0;
      this.clearToolIntent(); this.clearVisualEffects();
      this.spectatorBoard.clear();
      for (const id of this.fruitNodes.keys()) this.releaseFruitVisual(id);
    }
    this.simulation.setConnected(this.network.ready);
    const watch = this.network.watch;
    if (watch && !this.network.ready && !this.network.retainingWatch) this.spectatorBoard.requireBaseline();
    if ((watch?.subscriptionId || "") !== this.displayedSubscription) {
      this.displayedSubscription = watch?.subscriptionId || "";
      this.spectatorBoard.clear(); this.clearVisualEffects(); this.clearToolIntent(); this.cancelGameplayPointer();
      for (const id of this.fruitNodes.keys()) this.releaseFruitVisual(id);
    }
    if (watch?.clientBoard) this.spectatorBoard.acceptClient(watch.subscriptionId, watch.clientBoard);
    else if (watch) this.spectatorBoard.accept(watch.subscriptionId, watch.board);
    else this.spectatorBoard.clear();
    const local = this.network.clientSelf;
    if (local) {
      if (local.reset && this.simulation.client?.awaitingBaseline !== false) {
        this.checkpoint = undefined;
        this.checkpointDueAt = 0;
        this.dropPreview.clear();
      }
      this.simulation.acceptClient(local, this.network.pendingClientAction);
    }
    const self = this.network.self;
    if (self) {
      this.simulation.accept(self);
      // Prediction may adopt a fresh ordinary sample as a silent recovery
      // baseline. Its caught-up marker is sufficient even without a wire reset.
      if (this.dropPreview.held && this.simulation.isCaughtUp)
        this.dropPreview.restoreDisplayed(self.lastDropOperationId, self.lastDropTick, this.simulation.displayedTick);
    }
    // Observe ready loss immediately, including a same-socket sync/auth cycle
    // that might otherwise complete between two rendered frames.
    if (!this.currentToolScope()) { this.clearToolIntent(); this.cancelGameplayPointer(); }
    if (!this.appearanceReady || (this.modal === "loading" && !this.network.ready)) {
      if (this.modal !== "loading") this.openModal("loading");
    } else if (!room && this.modal !== "rules") {
      if (this.modal !== "lobby") this.openModal("lobby");
    } else if (room?.phase === "waiting" && this.modal !== "rules") {
      if (this.modal !== "waiting") this.openModal("waiting");
    } else if (room?.phase === "playing" && ["loading", "lobby", "waiting", "over"].indexOf(this.modal) !== -1) this.openModal("none");
    else if (this.network.config.platform && room?.phase === "finished" && !room.host && this.network.membershipLost && ["rules", "over"].indexOf(this.modal) === -1) {
      if (this.modal !== "waiting") this.openModal("waiting");
    }
    else if (room?.phase === "finished" && ["loading", "lobby"].indexOf(this.modal) !== -1) this.openModal("none");
    this.showFinishedResult(); this.showPlayerResult(); this.updateRoomModal(); this.updateScoreboard();
  }
  private get selfStatus(): string | undefined {
    return this.network?.clientSelf?.board.status ?? this.network?.self?.status;
  }

  private pumpCheckpoint(): void {
    const client = this.simulation.client, core = client?.core;
    if (!client || !core || this.network.busy || client.awaitingBaseline || !client.hasAppliedActions ||
      this.network.room?.phase !== "playing" || client.status !== "playing") return;
    const now = Date.now();
    if (!this.checkpoint) {
      if (core.phase !== "over" && (now < this.checkpointDueAt || client.stateSeq !== 0 && !client.ready)) return;
      this.checkpoint = { stateSeq: client.stateSeq + 1, includedActionSeq: client.appliedSeq, tick: core.ticks, state: core.save() };
      this.checkpointSentAt = 0;
    }
    if (now - this.checkpointSentAt >= 1000 && this.network.reportCheckpoint(client.matchId, this.checkpoint))
      this.checkpointSentAt = now;
  }

  private showFinishedResult(): void {
    const room = this.network?.room;
    if (!this.appearanceReady || !room || this.shownResultMatch === room.matchId || !this.resultReady) return;
    // A result may be closed once its final presentation is visible. Subsequent
    // room updates for this same match must not reopen the dismissed dialog.
    this.shownResultMatch = room.matchId;
    this.openModal("over");
    this.play("finish");
  }
  private get resultReady(): boolean {
    // Final public standings settle everyone even if a private prediction is
    // behind or its stream has already changed to a spectator subscription.
    return this.network?.room?.phase === "finished";
  }
  private showPlayerResult(): void {
    const room = this.network?.room;
    if (!this.appearanceReady || !room || room.phase !== "playing" || room.mode !== "multiplayer") return;
    const target = this.network.watch?.targetUserId || this.network.config.userId;
    const player = room.players.find(player => player.id === target);
    if (player?.status !== "finished" || !room.players.some(player => player.status === "playing" && !player.left) ||
      this.shownPlayerResults.has(target)) return;
    this.shownPlayerResults.add(target); this.endedPlayerId = target;
    this.openModal("player-over"); this.play("finish");
  }
  private updateRoomModal(): void {
    this.updateEntryScreen();
    if (this.modal === "over" && this.network.room) this.resultPanel?.update(this.network.room, this.network.config.userId, this.network.busy);
  }
  private updateScoreboard():void {
    const room = this.network.room, players = room?.players || [];
    const selectedId = this.network.watch?.targetUserId || this.network.config.userId;
    let changed = false;
    const content = this.scoreboard.getComponent(ScrollView)!.content!;
    const width = Math.max(350, players.length * 92);
    if (width !== this.scoreboardWidth) { content.getComponent(UITransform)!.setContentSize(width, 116); this.scoreboardWidth = width; changed = true; }
    this.scoreboardIds.clear();
    for (const player of players) this.scoreboardIds.add(player.id);
    for (const [id, entry] of this.scoreEntries) {
      if (!this.scoreboardIds.has(id)) { this.releaseScoreEntry(entry); this.scoreEntries.delete(id); changed = true; }
    }
    players.forEach((player, index) => {
      const mine = player.id === this.network.config.userId;
      const score = player.score;
      const name = player.name || player.id;
      let entry = this.scoreEntries.get(player.id);
      if (!entry) {
        const root = this.uiNode("PlayerView-" + player.id, content);
        root.getComponent(UITransform)!.setContentSize(88, 112);
        const ring = this.uiNode("Selection", root).addComponent(Graphics);
        const clip = this.uiNode("PortraitClip", root); clip.setPosition(0, 20);
        clip.getComponent(UITransform)!.setContentSize(48, 48);
        clip.addComponent(Mask).type = Mask.Type.GRAPHICS_ELLIPSE;
        // Mask owns the Graphics on its node. Visible artwork belongs below it,
        // as in the Gomoku portrait, so it cannot replace the native stencil.
        this.circle(this.uiNode("PortraitBackground", clip).addComponent(Graphics), 0, 0, 24, "D8CDB9");
        const portraitFallback = this.uiNode("DefaultPortrait", clip);
        const silhouette = portraitFallback.addComponent(Graphics);
        this.circle(silhouette, 0, 7, 8, "FFF9EB");
        silhouette.fillColor = this.color("FFF9EB"); silhouette.ellipse(0, -17, 18, 13); silhouette.fill();
        const avatar = this.uiNode("Portrait", clip).addComponent(Sprite);
        avatar.sizeMode = Sprite.SizeMode.CUSTOM; avatar.trim = false;
        avatar.node.getComponent(UITransform)!.setContentSize(48, 48);
        // One text renderer per score, independent of async tool-atlas binding
        // and the 17 sprite glyphs previously allocated for every participant.
        const number = this.label(root, "", 26, "B85B43", 86, 32);
        number.isBold = true; number.lineHeight = 30; number.enableWrapText = false;
        entry = { root, label: this.label(root, "", 17, mine ? GREEN : INK, 86, 22), number, ring, avatar,
          portraitFallback, text: "", name: "", score: NaN, mine, index: -1, selected: false, avatarUrl: "", portraitRevision: 0, x: NaN };
        entry.label.node.setPosition(0, -15); number.node.setPosition(0, -39);
        let watchGesture: { id: number | null; generation: number; match: string; x: number; y: number } | undefined;
        root.on(Node.EventType.TOUCH_START, (event: EventTouch) => {
          const point = event.getLocation();
          watchGesture = this.modal === "none" && this.inputAllowed(event) ? { id: event.getID(), generation: this.layoutGeneration,
            match: this.network.room?.matchId || "", x: point.x, y: point.y } : undefined;
        });
        root.on(Node.EventType.TOUCH_CANCEL, () => { watchGesture = undefined; });
        root.on(Node.EventType.TOUCH_END, (event: EventTouch) => {
          const gesture = watchGesture; watchGesture = undefined;
          const point = event.getLocation();
          if (gesture && gesture.id === event.getID() && gesture.generation === this.layoutGeneration &&
            gesture.match === this.network.room?.matchId && Math.hypot(point.x - gesture.x, point.y - gesture.y) <= 20 &&
            this.layout?.inputEnabled !== false && this.network.config.platform) {
            this.selectWatchPlayer(player.id);
          }
        });
        this.scoreEntries.set(player.id, entry);
        changed = true;
      }
      if (entry.name !== name) {
        const letters = Array.from(name), text = letters.length > 5 ? letters.slice(0, 4).join("") + "…" : name;
        if (entry.text !== text) { entry.label.string = text; entry.text = text; changed = true; }
        entry.name = name;
      }
      if (entry.mine !== mine) { entry.label.color = this.color(mine ? GREEN : INK); entry.mine = mine; changed = true; }
      if (entry.score !== score) { entry.number.string = String(score); entry.score = score; changed = true; }
      const x = width - players.length * 92 + 46 + index * 92;
      if (entry.x !== x) { entry.root.setPosition(x, 0); entry.x = x; changed = true; }
      const selected = selectedId === player.id;
      if (entry.index !== index || entry.selected !== selected) {
        entry.ring.clear(); entry.ring.lineWidth = selected ? 4 : 2;
        entry.ring.strokeColor = this.color(selected ? GREEN : "B9AB94");
        entry.ring.circle(0, 20, 28); entry.ring.stroke(); entry.selected = selected; entry.index = index;
        changed = true;
      }
      const avatarUrl = player.avatarUrl || "";
      if (entry.avatarUrl !== avatarUrl) { this.updatePortrait(entry, avatarUrl); changed = true; }
    });
    if (changed) getFrameProfile()?.count("scoreboard_refresh");
    this.updateScoreboardInput();
    this.scoreboardScore = this.simulation.score;
    this.scoreboardPhase = this.simulation.phase;
  }
  private updateScoreboardInput(): void {
    if (!this.scoreboard) return;
    const enabled = this.modal === "none" && this.layout?.inputEnabled !== false;
    // Cocos dispatches UI touches before global Input. Returning from a covered
    // avatar's callback still swallows the touch before entry/modal hit testing.
    // Keep the portraits drawn, but remove their subtree from UI input dispatch.
    // Explicitly include cards added after the parent was already paused: Cocos
    // otherwise skips that parent's recursive setEnabled traversal.
    if (this.scoreboardInputEnabled !== enabled) {
      this.scoreboardInputEnabled = enabled;
      this.scoreboard.getComponent(ScrollView)!.enabled = enabled;
      if (enabled) this.scoreboard.resumeSystemEvents(true); else this.scoreboard.pauseSystemEvents(true);
      for (const entry of this.scoreEntries.values()) entry.inputEnabled = enabled;
      return;
    }
    for (const entry of this.scoreEntries.values()) if (entry.inputEnabled !== enabled) {
      if (enabled) entry.root.resumeSystemEvents(true); else entry.root.pauseSystemEvents(true);
      entry.inputEnabled = enabled;
    }
  }
  private selectWatchPlayer(userId: string): void {
    // ScrollView.enabled does not disable touch listeners on its children.
    // A covered portrait must never close entry, menus or the result panel.
    if (this.modal !== "none" || !this.network.watchPlayer(userId)) return;
    this.clearVisualEffects(); this.cancelGameplayPointer(); this.openModal("none");
    this.play("button");
  }
  private updatePortrait(entry: ScoreEntry, url: string): void {
    if (entry.avatarUrl === url) return;
    entry.avatarUrl = url;
    const revision = ++entry.portraitRevision;
    entry.avatar.spriteFrame = null; entry.portrait?.release(); entry.portrait = undefined;
    entry.portraitFallback.active = true;
    if (!url) return;
    this.loadScorePortrait(entry, url, revision, 0);
  }
  private loadScorePortrait(entry: ScoreEntry, url: string, revision: number, attempt: number): void {
    void loadPortraitImage(url).then(lease => {
      if (!this.sceneAlive() || !entry.root.isValid || entry.portraitRevision !== revision) { lease.release(); return; }
      entry.portrait = lease; entry.avatar.spriteFrame = lease.value; entry.portraitFallback.active = false;
    }, () => {
      getFrameProfile()?.count("portrait_load_failed");
      if (attempt >= 2 || !this.sceneAlive() || !entry.root.isValid || entry.portraitRevision !== revision) return;
      // A transient image failure must not pin the same URL to its placeholder
      // for the rest of the match. Stop after three attempts per URL.
      this.scheduleOnce(() => {
        if (this.sceneAlive() && entry.root.isValid && entry.portraitRevision === revision)
          this.loadScorePortrait(entry, url, revision, attempt + 1);
      }, 2 * (attempt + 1));
    });
  }
  private releaseScoreEntry(entry: ScoreEntry): void {
    ++entry.portraitRevision;
    entry.avatar.spriteFrame = null; entry.portrait?.release(); entry.portrait = undefined;
    entry.root.destroy();
  }
  private reason(value:string):string {return ({spill:"水果掉到箱外了",overflow:"果箱已满",capacity:"达到容量上限",idle:"2 分钟未成功投放",disconnected:"断线超过 90 秒",left:"已离开"} as Record<string,string>)[value]||"分数已锁定";}
  private animateEvents(events: VisualPresentationEvent[]): void {
    const source = this.network?.watch ? this.spectatorBoard : this.simulation;
    for (const event of events) {
      if (event.type === "drop") {
        if (event.operationId && this.simulation.client && getFrameProfile())
          this.pendingDropDraws.set(event.id, event.operationId);
        this.dropPreview.displayed(event.operationId);
        if (this.network?.watch || this.simulation.shouldPlayDropSound(event.operationId)) this.play("drop");
      } else if (event.type === "merge") {
        this.play("merge");
        if (FRUITS[event.level] && Number.isSafeInteger(event.points) && event.points > 0) {
          const index = this.scoreFloats.spawn(event.x - WORLD.width / 2, fruitDisplayY(event.y), event.level, event.points);
          if (index >= 0) {
            const burst = this.bursts[index], text = `+${event.points}`;
            if (burst.text !== text) { burst.label.setText(text); burst.text = text; }
          }
        }
      } else if (event.type === "combo_prompt") {
        const text = comboText(event.effectType);
        if (text) {
          this.play(`praise_${event.effectType}`);
          comboPromptLayout(event.effectType, WORLD.width, this.comboLayout);
          this.comboTransform.setContentSize(this.comboLayout.width, this.comboLayout.height);
          this.comboLabel.spriteFrame = this.uiArt?.frame(text) || null; this.comboLife = COMBO_PROMPT_SECONDS;
          // A new word owns a fresh entrance, even when the prior tier was still
          // visible. Do not carry its larger size, scale or fade into this tier.
          this.comboFrame.scale = .72; this.comboFrame.rise = 0; this.comboFrame.opacity = 0;
          this.comboLabel.node.setScale(.72, .72, 1); this.comboLabel.node.setPosition(0, 20); this.comboOpacity.opacity = 0;
        }
      } else if (event.type === "shake") {
        // The confirmed core drives box motion; submitting the button never
        // starts a local tool simulation or deducts a local charge.
        if (this.simulation.isShaking || this.simulation.isRemoving) {
          this.cancelGameplayPointer(); this.cancelRemoveSelection();
        }
      } else if (event.type === "impact") {
        const fruit = this.fruitNodes.get(event.id);
        if (fruit) { fruit.impactAt = source.time; fruit.impactStrength = Math.min(1, event.strength);
          fruit.normalX = event.nx; fruit.normalY = event.ny; }
      } else if (event.type === "remove_start") {
        if (this.simulation.isShaking || this.simulation.isRemoving) {
          this.cancelGameplayPointer(); this.cancelRemoveSelection();
        }
      } else if (event.type === "remove_cancel") {
        this.pendingHammer = null;
        if (event.reason === "target_changed") this.toolHint = "目标已变化，请重新选择";
      } else if (event.type === "remove") {
        this.play("hammer");
        this.pendingHammer = { id: event.id, operationId: event.operationId ?? event.eventId, startedTick: source.displayedTick - 48,
          impactTick: source.displayedTick, x: event.x - WORLD.width / 2, y: fruitDisplayY(event.y), radius: FRUITS[event.level].radius };
      } else if (event.type === "watermelon") {
        this.celebration = 3; this.play("win");
      }
    }
  }
  private canSubmitDrop(): boolean {
    return this.dropBlockReason() === null;
  }
  private dropBlockReason(): string | null {
    if (!this.currentToolScope()) return "scope";
    if (this.deferredTools.current) return "tool_intent";
    if (this.removeSelection.active) return "tool_selection";
    if (this.network.busy) return "request_pending";
    if (this.presentationSyncPending) return "stream_recovery";
    if (!this.simulation.canDrop) return this.network.self?.canDrop ? "board_permission" : "authority";
    return null;
  }
  private canUseTools(): boolean {
    return !!this.currentToolScope() && !this.network.busy && !this.presentationSyncPending && this.simulation.toolReady;
  }
  private cancelRemoveSelection(): void {
    // A pressed selection must not become a drop when permission returns.
    // Leave an ordinary drop gesture alone when no selection was active.
    if (this.removeSelection.active || this.deferredTools.current?.kind === "remove") this.cancelGameplayPointer();
    if (this.deferredTools.current?.kind === "remove") this.deferredTools.clear();
    this.removeSelection.cancel(); this.targetId = null; this.toolHint = "";
  }
  private updatePowerupControls(): void {
    const state = this.powerupView;
    state.visible = !this.network?.watch && (!this.network?.config.platform || this.selfStatus === "playing") && this.modal === "none" && !!this.network?.room &&
      ["playing", "finished"].indexOf(this.network.room.phase) !== -1;
    state.shakeRemaining = this.simulation.shakeRemaining;
    state.removeRemaining = this.simulation.removeRemaining;
    state.enabled = this.canUseTools() && !this.removeSelection.active;
    const scope = this.currentToolScope();
    state.visualEnabled = this.modal === "none" && this.appearanceReady && !this.network?.watch &&
      !this.network.membershipLost && this.network.room?.phase === "playing" && this.selfStatus === "playing";
    state.deferAllowed = !!scope && (!this.network.busy || !!this.network.pendingDrop) && this.deferredTools.canQueue(scope, !this.network.busy);
    state.queued = this.deferredTools.current?.kind ?? null;
    state.selecting = this.removeSelection.active;
    state.busy = !!this.network?.busy;
    state.shaking = this.simulation.isShaking; state.removing = this.simulation.isRemoving;
    if (this.powerups.update(state)) getFrameProfile()?.count("powerup_ui_refresh");
  }
  private currentToolScope(): ToolIntentScope | null {
    const network = this.network, room = network?.room;
    if (this.modal !== "none" || !this.appearanceReady || !network?.ready || network.membershipLost ||
      room?.phase !== "playing" || this.selfStatus !== "playing" ||
      room.players?.some(player => player.id === network.config.userId && (player.left || player.status !== "playing")) || this.simulation.phase !== "playing" ||
      this.simulation.isShaking || this.simulation.isRemoving) return null;
    const scope = this.toolScopeRecord;
    scope.session = network; scope.connectionGeneration = network.connectionGeneration;
    scope.userId = network.config.userId; scope.roomId = room.id; scope.matchId = room.matchId;
    return scope;
  }
  private toolNow(): number { return typeof performance !== "undefined" ? performance.now() : Date.now(); }
  private noteToolDrop(command: Command): void {
    const scope = this.currentToolScope();
    if (scope && command.kind === "drop" && command.roomId === scope.roomId && command.matchId === scope.matchId)
      this.deferredTools.noteDrop(scope, command.operationId);
  }
  private resolveToolDrop(command: Command, outcome: "accepted" | "rejected"): void {
    const scope = this.currentToolScope();
    if (!scope || command.roomId !== scope.roomId || command.matchId !== scope.matchId) return;
    if (this.deferredTools.resolveDrop(scope, command.operationId, outcome)) {
      this.cancelRemoveSelection(); this.cancelGameplayPointer(); this.toolHint = "投放未成功，已取消道具预约";
    }
  }
  private clearToolIntent(): void {
    if (this.deferredTools.current) this.cancelGameplayPointer();
    this.deferredTools.clear(); this.cancelRemoveSelection();
  }
  private handleToolAction(action: PowerupAction): void {
    getFrameProfile()?.count("tool_action_" + action);
    this.play("button");
    if (action === "cancel") { this.clearToolIntent(); return; }
    const scope = this.currentToolScope();
    if (!scope || (action === "shake" ? this.simulation.shakeRemaining : this.simulation.removeRemaining) <= 0) {
      getFrameProfile()?.count("tool_action_unavailable"); return;
    }
    if (this.network.pendingDrop) this.noteToolDrop(this.network.pendingDrop);
    if (this.deferredTools.current || !this.canUseTools()) {
      if (this.network.busy && !this.network.pendingDrop) { getFrameProfile()?.count("tool_action_busy"); return; }
      const outcome = this.deferredTools.offer(action, scope, this.toolNow(), !this.network.busy);
      getFrameProfile()?.count("tool_intent_" + outcome);
      if (outcome === "unavailable") return;
      this.pointer = null; this.targetId = null;
      this.removeSelection.begin(outcome === "queued" && action === "remove");
      this.toolHint = outcome === "cancelled" ? "" : this.deferredTools.current?.afterDropOperationId ? action === "shake" ?
        "投放确认后摇晃 · 再点取消" : "先选水果，投放确认后敲除 · 再点锤子取消"
        : action === "shake" ? "同步完成后摇晃 · 再点取消" : "先选水果，同步完成后敲除 · 再点锤子取消";
      return;
    }
    this.deferredTools.finishProof();
    if (action === "shake") this.network.command("shake");
    else { this.removeSelection.begin(true); this.toolHint = ""; }
  }
  private pumpToolIntent(): void {
    const scope = this.currentToolScope(), status = this.deferredTools.reconcile(scope, this.toolNow());
    if (!scope || status === "invalid" || status === "expired") {
      this.cancelRemoveSelection();
      if (!scope || status !== "none") this.cancelGameplayPointer();
      if (status === "expired") this.toolHint = "等待较久，已取消道具预约，请重新使用";
      return;
    }
    const choice = this.deferredTools.current;
    if (!choice) {
      if (this.canUseTools()) this.deferredTools.finishProof();
      return;
    }
    if ((choice.kind === "shake" ? this.simulation.shakeRemaining : this.simulation.removeRemaining) <= 0) {
      this.clearToolIntent(); return;
    }
    const target = choice.target ? this.simulation.resolveRemovalTarget(choice.target) : null;
    if (choice.kind === "remove" && this.pointer === null) this.targetId = target?.visualId ?? null;
    // A drop dependency (when present) and prediction proof are independent
    // fences. In particular, busy=false is insufficient to submit a tool.
    if (!this.deferredTools.canFlush || !this.canUseTools() || this.pointer !== null || this.heldTouches.size > 0) return;
    if (choice.kind === "shake") {
      this.deferredTools.consume(); this.pointer = null; this.toolHint = "";
      this.network.command("shake"); return;
    }
    if (!choice.target || target?.status === "gone") {
      this.deferredTools.consume(); this.targetId = null; this.pointer = null;
      this.toolHint = choice.target ? "目标已变化，请重新选择" : "";
      // Becomes ordinary local selection; no deadline after the drop is proved.
      this.removeSelection.begin(true); return;
    }
    if (target?.status !== "valid" || target.visualId === null || target.confirmedId === null ||
      this.simulation.confirmedFruitId(target.visualId) !== target.confirmedId) return;
    const fruitId = target.confirmedId;
    this.deferredTools.consume(); this.cancelRemoveSelection(); this.pointer = null;
    this.network.command("remove_fruit", { fruitId });
  }
  private clearVisualEffects(): void {
    this.pendingDropDraws?.clear();
    this.gameAudio?.resetEffects();
    this.scoreFloats.clear(); this.comboLife = 0;
    if (this.comboLabel) this.comboLabel.spriteFrame = null;
    this.pendingHammer = null; this.targetId = null;
    if (this.hammerOpacity) this.hammerOpacity.opacity = 0;
    if (this.removalOutlineDrawn) { this.targetOutline?.clear(); this.removalOutlineDrawn = false; }
    if (this.removalSmokeDrawn) { this.hammerSmoke?.clear(); this.removalSmokeDrawn = false; }
    if (this.comboOpacity) this.comboOpacity.opacity = 0;
    for (const burst of this.bursts) burst.opacity.opacity = 0;
    if (this.effectsDrawn && this.effects) { this.effects.clear(); this.effectsDrawn = false; }
  }
  private newRound():void {
    if (this.network.config.platform && this.network.membershipLost) {
      if (this.network.room?.phase === "finished" && !this.network.room.host) this.network.command("join");
      else this.openModal("none");
    }
    else if (this.network.canLeaveLocally) this.network.command("leave");
    else if (this.appearanceReady && this.network.canNextRound) this.network.command("next_round");
  }
  private onHide():void {this.gameAudio?.mixer.setVisible(false);this.passiveProfile?.stop("background");this.cancelLayoutGesture();this.clearVisualEffects();}
  private onShow():void {this.pointer=null;this.clearToolIntent();this.clearVisualEffects();this.gameAudio?.mixer.setVisible(true);this.simulation.setConnected(false);this.network?.sync("foreground");}
  private camera(): Camera | null { return this.node.getComponent(Canvas)?.cameraComponent ?? null; }
  private local(event: EventTouch): Vec3 {
    const point = event.getLocation(), camera = this.camera();
    const world = camera ? camera.screenToWorld(new Vec3(point.x, point.y, 0)) : new Vec3(event.getUILocation().x, event.getUILocation().y);
    return this.contentRoot.getComponent(UITransform)!.convertToNodeSpaceAR(world);
  }
  private inputAllowed(event: EventTouch, localPoint?: Vec3): boolean {
    if (!this.layout) return true;
    const point = localPoint ?? this.local(event);
    return containsLayoutPoint(this.layout,
      (point.x + this.offsetX) * this.layout.scale + this.layout.viewSize.width / 2,
      this.layout.viewSize.height / 2 - (point.y + this.offsetY) * this.layout.scale);
  }
  private onTouchStart(event: EventTouch): void {
    const id = event.getID();
    if (id === null || this.pointer !== null) return;
    const profile = this.passiveProfile ? getFrameProfile() : null, started = profile?.now();
    try {
      // Bounds and gameplay must use the same camera conversion. Extra fingers
      // do not own this gesture and need no coordinate conversion at all.
      const point = this.local(event);
      if (this.inputAllowed(event, point)) { this.heldTouches.add(id); this.begin(point, id); }
    } finally { if (profile) profile.record("input", started!); }
  }
  private onTouchMove(event: EventTouch): void {
    const id = event.getID();
    if (id === null || this.pointer !== id || !this.heldTouches.has(id)) return;
    const profile = this.passiveProfile ? getFrameProfile() : null, started = profile?.now();
    try { this.move(this.local(event), id); }
    finally { if (profile) profile.record("input", started!); }
  }
  private onTouchEnd(event: EventTouch): void {
    const id = event.getID();
    if (id === null || !this.heldTouches.delete(id) || this.pointer !== id) return;
    const profile = this.passiveProfile ? getFrameProfile() : null, started = profile?.now();
    try { this.end(this.local(event), id); }
    finally { if (profile) profile.record("input", started!); }
  }
  private onTouchCancel(event: EventTouch): void { const id = event.getID(); if (id !== null) this.heldTouches.delete(id); if (this.pointer === id) this.pointer = null; }

  private cancelLayoutGesture(): void {
    this.layoutGeneration++;
    this.heldTouches.clear(); this.pointer = null;
    this.clearToolIntent();
  }
  private applyViewport(width = screen.windowSize.width, height = screen.windowSize.height): void {
    this.cancelLayoutGesture();
    if (this.layout || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const scale = Math.min(width / 720, height / 1280);
    this.resizeFullView(width / scale, height / scale);
  }
  private applyLayout(value: unknown): void {
    if (!isLayoutRequest(value) || this.layout && (value.surface < this.layout.surface ||
      value.surface === this.layout.surface && value.revision < this.layout.revision)) return;
    this.cancelLayoutGesture();
    const result = this.layout = resolveGameViewLayout(value, 720, 1280);
    this.offsetX = (result.contentRect.x + result.contentRect.width / 2 - result.viewSize.width / 2) / result.scale;
    this.offsetY = (result.viewSize.height / 2 - result.contentRect.y - result.contentRect.height / 2) / result.scale;
    this.contentRoot.setPosition(this.offsetX, this.offsetY);
    this.resizeFullView(result.viewSize.width / result.scale, result.viewSize.height / result.scale);
    if (this.layoutFrame) director.off(Director.EVENT_AFTER_DRAW, this.layoutFrame);
    this.layoutFrame = () => {
      this.layoutFrame = undefined;
      if (this.sceneAlive() && this.layout === result) this.platformHost?.layoutApplied({ ...result });
    };
    director.once(Director.EVENT_AFTER_DRAW, this.layoutFrame);
  }
  private resizeFullView(width: number, height: number): void {
    this.fullWidth = width; this.fullHeight = height;
    view.setDesignResolutionSize(width, height, ResolutionPolicy.EXACT_FIT);
    const camera = this.camera(); if (camera) camera.orthoHeight = height / 2;
    this.node.getComponent(UITransform)!.setContentSize(width, height);
    const cover = Math.max(width / 720, height / 1280);
    this.pageArt?.setScale(cover, cover, 1);
    this.entryScreen?.applyLayout(width, height, this.offsetX, this.offsetY);
    this.modalRoot?.setPosition(this.offsetX, this.offsetY);
    this.drawModalVeil();
    this.drawWatchingOverlay();
    this.drawSelectionShade();
    if (!this.inputBlocker) {
      this.inputBlocker = this.uiNode("LayoutInputBlocker", this.node);
      this.inputBlocker.addComponent(BlockInputEvents);
    }
    this.inputBlocker.getComponent(UITransform)!.setContentSize(width, height);
    this.inputBlocker.active = this.layout?.inputEnabled === false;
    this.inputBlocker.setSiblingIndex(this.node.children.length - 1);
    this.updateScoreboardInput();
  }
  private drawModalVeil(): void {
    if (!this.modalVeil) return;
    this.modalVeil.getComponent(UITransform)!.setContentSize(this.fullWidth, this.fullHeight);
    const ink = this.modalVeil.getComponent(Graphics)!; ink.clear();
    this.round(ink, -this.fullWidth / 2, -this.fullHeight / 2, this.fullWidth, this.fullHeight, 0, "453D35", 120);
  }

  private drawSelectionShade(): void {
    if (!this.selectionShade) return;
    this.selectionShade.getComponent(UITransform)!.setContentSize(this.fullWidth, this.fullHeight);
    const ink = this.selectionShade.getComponent(Graphics)!; ink.clear();
    this.round(ink, -this.fullWidth / 2, -this.fullHeight / 2, this.fullWidth, this.fullHeight, 0, "000000", 115);
    inverseBoardPoint(-this.offsetX, -this.offsetY, this.motion, this.pickPoint);
    this.selectionShade.setPosition(this.pickPoint.x, this.pickPoint.y); this.selectionShade.angle = -this.motion.angle;
  }

  private drawWatchingOverlay(): void {
    if (!this.watchingOverlay) return;
    this.watchingOverlay.getComponent(UITransform)!.setContentSize(this.fullWidth, this.fullHeight);
    const ink = this.watchingOverlay.getComponent(Graphics)!; ink.clear();
    this.round(ink, -this.fullWidth / 2, -this.fullHeight / 2, this.fullWidth, this.fullHeight, 0, "252A32", 92);
    this.watchingText.node.setPosition(this.offsetX, this.offsetY + FLOOR_Y + WORLD.rimY / 2);
  }

  private cancelGameplayPointer(): void {
    if (this.pointerIsGameplay) {
      if (this.pointer !== null) getFrameProfile()?.count("gameplay_gesture_cancelled");
      this.pointer = null;
    }
  }
  private pressScopeMatches(): boolean {
    const scope = this.pressScope, network = this.network, room = network?.room;
    return scope.session === network && scope.connectionGeneration === (network?.connectionGeneration ?? -1) &&
      scope.userId === (network?.config.userId ?? "") && scope.roomId === (room?.id ?? "") &&
      scope.matchId === (room?.matchId ?? "") && scope.modal === this.modal && scope.ready === !!network?.ready;
  }

  private begin(p: Vec3, id: number): void {
    if (this.pointer !== null) return;
    // Buttons activate on release within their original hit area.
    this.pointer = id;
    this.pressPoint = p;
    const network = this.network, scope = this.pressScope;
    scope.session = network; scope.connectionGeneration = network?.connectionGeneration ?? -1;
    scope.userId = network?.config.userId ?? ""; scope.roomId = network?.room?.id ?? "";
    scope.matchId = network?.room?.matchId ?? ""; scope.modal = this.modal; scope.ready = !!network?.ready;
    this.pointerIsTool = this.modal === "none" && this.powerups.action(p, p) !== null;
    if (this.pointerIsTool) getFrameProfile()?.count("tool_press");
    // Footer menu presses remain usable while gameplay is locked.
    this.pointerIsGameplay = this.modal === "none" && !this.hit(p, MORE_BUTTON.x, MORE_BUTTON.y, MORE_BUTTON.width, MORE_BUTTON.height) && (this.inBoard(p) ||
      (this.removeSelection.active && this.inFruitBoard(p)) ||
      this.pointerIsTool);
    if (this.removeSelection.active) this.targetId = this.targetAt(p);
    if (this.pointerIsGameplay && this.currentToolScope() && !this.removeSelection.active && this.inBoard(p)) this.aimX = p.x + WORLD.width / 2;
  }
  private pressPoint = new Vec3();
  private move(p: Vec3, id: number): void {
    if (this.pointer === id && this.removeSelection.active) this.targetId = this.targetAt(p);
    if (this.pointer === id && this.pointerIsGameplay && this.currentToolScope() && !this.removeSelection.active && this.inBoard(this.pressPoint)) this.aimX = p.x + WORLD.width / 2;
  }
  private end(p: Vec3, id: number): void {
    if (this.pointer !== id) return;
    this.pointer = null;
    if (!this.pressScopeMatches()) {
      if (this.pointerIsGameplay) getFrameProfile()?.count("drop_blocked_scope_changed");
      return;
    }
    const pressed = this.pressPoint;
    const inside = (x: number, y: number, w: number, h: number) => this.hit(p, x, y, w, h) && this.hit(pressed, x, y, w, h);
    if (["loading", "lobby", "waiting"].indexOf(this.modal) !== -1) {
      const action = this.entryScreen.action(pressed, p);
      if (action) this.play("button");
      if (action === "single" || action === "multiplayer") {
        if (this.network.config.platform) this.network.command("set_mode", { mode: action });
        else this.entryMode = action;
        this.updateEntryScreen();
      }
      else if (action === "retry") {
        this.network.sync("user_retry");
        if (!this.appearanceReady) void this.loadInitialAppearance();
      } else if (action === "join") {
        const code = this.entryScreen.roomInput.string.trim().toUpperCase();
        if (!/^[A-Z0-9]{6}$/.test(code)) { this.network.error = "请输入 6 位房号"; this.updateEntryScreen(); }
        else this.network.command("join", { code });
      } else if (action === "secondary" && !this.network.membershipLost &&
        this.network.room?.players.some(player => player.id === this.network.config.userId && !player.left)) this.network.command("leave");
      else if (action === "primary") {
        if (this.modal === "lobby") this.network.command("create", { mode: this.entryMode });
        else if (this.modal === "waiting") {
          const room = this.network.room!; const me = room.players.find(player => player.id === this.network.config.userId && !player.left);
          if (this.network.config.platform && !me) { this.network.command("join"); return; }
          if (!me) return;
          if (room.phase === "finished" && this.network.config.platform && room.host === me.id) this.network.command("next_round");
          else if (room.mode === "single" && this.network.config.platform && room.host === me.id) this.network.command("start");
          else if (me.ready && room.host === me.id) this.network.command("start");
          else this.network.command("ready", { ready: !me.ready });
        }
      }
      return;
    }
    if (this.modal !== "none") {
      if (this.modal === "player-over") {
        if (inside(0, -128, 436, 65)) {
          this.play("button"); this.openModal("none");
          const next = this.network.room?.players.find(player => player.status === "playing" && !player.left);
          if (next) this.selectWatchPlayer(next.id);
        }
        return;
      }
      if (this.modal === "over") {
        const host = this.network.room?.host === this.network.config.userId;
        const panel = resultPanelLayout(this.network.room?.players.length || 0, host);
        const action = panel.actions.find(action => inside(action.x, panel.buttonY, 260, 74));
        if (action && (action.id === "close" || !this.network.busy)) this.play("button");
        if (action?.id === "close") {
          this.openModal("waiting");
          if (host && this.network.config.platform && this.network.room?.phase === "finished" && !this.network.busy)
            this.network.command("next_round");
        }
        else if (action?.id === "next" && !this.network.busy) this.newRound();
        return;
      }
      if (this.modal === "pause") {
        const action = MENU_ACTIONS.find(action => inside(action.x, action.y, action.width, action.height));
        if (action?.id === "sound") {
          const enabled = !this.host.readSoundEnabled(); this.host.writeSoundEnabled(enabled);
          this.gameAudio?.mixer.setPreferences(this.host.readMusicEnabled(), enabled);
          this.play("button"); this.openModal("pause"); return;
        }
        if (action?.id === "music") {
          const enabled = !this.host.readMusicEnabled(); this.host.writeMusicEnabled(enabled);
          this.gameAudio?.mixer.setPreferences(enabled, this.host.readSoundEnabled());
          this.play("button"); this.openModal("pause"); return;
        }
        if (action?.id === "rules") { this.play("button"); this.openModal("rules"); return; }
      }
      if (inside(0, -128, 436, 65) && this.primaryEnabled) {
        this.play("button");
        this.openModal(this.modal === "pause" && this.resultReady ? "over" : this.network.room?.phase === "waiting" ? "waiting" : this.network.room ? "none" : "lobby");
      } else if (inside(0, -213, 436, 60)) {
        if (this.modal === "pause" && this.network.membershipLost) return;
        this.play("button");
        if (this.modal === "pause") this.network.command("leave");
        else this.openModal(this.network.room?.phase === "waiting" ? "waiting" : this.network.room ? "none" : "lobby");
      }
      return;
    }
    if (this.hit(pressed, MORE_BUTTON.x, MORE_BUTTON.y, MORE_BUTTON.width, MORE_BUTTON.height)) {
      if (this.hit(p, MORE_BUTTON.x, MORE_BUTTON.y, MORE_BUTTON.width, MORE_BUTTON.height)) { this.play("button"); this.openModal("pause"); }
      return;
    }
    else {
      const tool = this.powerups.action(pressed, p);
      if (tool) this.handleToolAction(tool);
      else if (this.removeSelection.active) {
        const queued = this.deferredTools.current?.kind === "remove" ? this.deferredTools.current : null;
        if (!this.currentToolScope()) { this.clearToolIntent(); return; }
        if (!queued && !this.canUseTools()) { this.toolHint = "水果正在同步，请稍后再选"; return; }
        if (this.inFruitBoard(pressed) && this.inFruitBoard(p) && Math.hypot(p.x - pressed.x, p.y - pressed.y) <= 30) {
          // The preview is not in simulation.fruits. A speculative visual id
          // must resolve to a positive, currently confirmed authority id.
          const local = inverseBoardPoint(p.x, p.y, this.motion, this.pickPoint);
          const fruits = this.simulation.fruits.map(fruit => ({ id: fruit.id, x: fruit.x - WORLD.width / 2,
            y: fruitDisplayY(fruit.y), radius: FRUITS[fruit.level].radius * (this.fruitNodes.get(fruit.id)?.scale || 1),
            scaleX: this.fruitNodes.get(fruit.id)?.squashX || 1, scaleY: this.fruitNodes.get(fruit.id)?.squashY || 1, angle: (this.fruitNodes.get(fruit.id)?.motionAngle || 0) * Math.PI / 180 }));
          const visualId = pickFruitVisualId(fruits, local.x, local.y);
          if (visualId !== null) {
            if (queued) {
              const target = this.simulation.captureRemovalTarget(visualId, queued.afterDropOperationId);
              if (target) {
                this.deferredTools.select(target); this.targetId = visualId;
                this.toolHint = "已选中，投放确认后敲除 · 再点锤子取消";
              } else this.toolHint = "这个水果尚未确认，请选择其他水果";
            } else {
              const fruitId = this.removeSelection.trustedId(visualId, id => this.simulation.confirmedFruitId(id));
              if (fruitId === null) this.toolHint = "水果正在同步，请稍后再选";
              else if (this.network.command("remove_fruit", { fruitId })) this.cancelRemoveSelection();
            }
          }
        }
      } else if(this.inBoard(pressed)&&this.inBoard(p)) {
        const profile = getFrameProfile(), blocked = this.dropBlockReason();
        profile?.count("drop_attempt");
        if (blocked) {
          profile?.count("drop_blocked_" + blocked);
          if (blocked === "request_pending") profile?.count("drop_wait_" + this.network.pendingDropStage);
          else if (blocked === "authority") {
            const cp = this.network.self?.checkpoint;
            profile?.count(cp && cp.nextDropTick > cp.ticks ? "drop_authority_cooldown" : "drop_authority_other");
          }
          return;
        }
        if (!this.simulation.client && !this.network.self?.canDrop) profile?.count("drop_cooldown_elapsed_without_sample");
        this.aimX=p.x+WORLD.width/2;
        profile?.noteDropInput();
        const sent = this.network.command("drop",{x:this.simulation.clampDropX(this.aimX)});
        profile?.count(sent ? "drop_command_created" : "drop_command_rejected");
      }
    }
  }

  private hit(p: Vec3, x: number, y: number, w: number, h: number): boolean { return Math.abs(p.x - x) <= w / 2 && Math.abs(p.y - y) <= h / 2; }
  private inBoard(p: Vec3): boolean { return Math.abs(p.x) < 305 && p.y > FLOOR_Y - 5 && p.y < fruitDisplayY(WORLD.spawnY) + 12; }
  private inFruitBoard(p: Vec3): boolean { return Math.abs(p.x) < 360 && p.y > FLOOR_Y - 25 && p.y < fruitDisplayY(WORLD.spawnY) + 55; }
  private play(name: AudioCue): void { this.gameAudio?.mixer.play(name); }

  private releaseFruitVisual(id: number): void {
    const fruit = this.fruitNodes.get(id); if (!fruit) return;
    // Art is a child of the pose/squash wrapper. Release the actual art key
    // immediately so destroyed fruit nodes never retain their artwork.
    this.fruitArt.delete(fruit.art); fruit.node.destroy(); this.fruitNodes.delete(id);
  }

  private makeFruit(level: number, radius: number): Node {
    const node = this.uiNode(`Fruit-${level}`, this.contentRoot);
    this.fruitArt.set(node, { level, radius });
    node.once(Node.EventType.NODE_DESTROYED, () => this.fruitArt.delete(node));
    this.drawFruit(node, level, radius);
    return node;
  }

  private drawFruit(node: Node, level: number, radius: number): void {
    const frame = this.appearance.assets.get(`fruit:${level}`);
    if (frame) {
      const size = radius * 2 * (1 + 3 / FRUITS[level].radius);
      const art = node.children.length === 1 ? node.children[0] : null;
      const sprite = art?.getComponent(Sprite);
      if (sprite) {
        sprite.spriteFrame = frame;
        art!.getComponent(UITransform)!.setContentSize(size, size);
      } else {
        this.clearArt(node); this.sprite(node, frame, size, size);
      }
      return;
    }
    this.clearArt(node);
    const g = this.uiNode("DefaultFruit", node).addComponent(Graphics);
    const f = FRUITS[level], r = radius;
    this.circle(g, 0, -2, r, f.rim);
    this.circle(g, 0, 1, r - 2, f.color);
    if (level === 10) {
      for (const x of [-0.58, -0.12, 0.36]) {
        g.strokeColor = this.color("448B62"); g.lineWidth = Math.max(3, r * 0.11);
        g.moveTo(x * r, -r * 0.78); g.bezierCurveTo((x - 0.2) * r, -r * 0.3, (x + 0.2) * r, r * 0.3, x * r, r * 0.8); g.stroke();
      }
    } else if (level === 2) {
      for (const [x, y] of [[-0.37, 0.3], [0.35, 0.35], [-0.39, -0.3], [0.36, -0.3], [0, 0]]) this.circle(g, x * r, y * r, r * 0.3, "B99AD8");
    } else if (level === 8 || level === 9) {
      g.strokeColor = this.color(level === 8 ? "D5AC4F" : "DCE6B9"); g.lineWidth = Math.max(1, r * 0.025);
      for (let offset = -1; offset <= 1; offset += 0.35) {
        const bound = Math.sqrt(Math.max(0, 0.85 - offset * offset));
        g.moveTo(-bound * r, offset * r); g.lineTo(bound * r, offset * r); g.stroke();
        g.moveTo(offset * r, -bound * r); g.lineTo(offset * r, bound * r); g.stroke();
      }
    } else if (level === 1) {
      for (const [x, y] of [[-0.5, 0.27], [0.5, 0.27], [0, 0.52], [-0.5, -0.35], [0.5, -0.35], [0, -0.57]]) this.circle(g, x * r, y * r, r * 0.055, "FFE1AD");
    } else if (level === 3 || level === 4) {
      for (let i = 0; i < 9; i++) this.circle(g, Math.cos(i * 2.4) * r * 0.72, Math.sin(i * 2.4) * r * 0.72, r * 0.035, "FFE3A4");
    } else if (level === 7) {
      g.strokeColor = this.color("E18B99"); g.lineWidth = r * 0.04;
      g.moveTo(0, -r * 0.75); g.bezierCurveTo(-r * 0.13, -r * 0.3, r * 0.1, r * 0.35, 0, r * 0.75); g.stroke();
    }
    g.fillColor = this.color("FFFFFF", 85); g.ellipse(-r * 0.35, r * 0.42, r * 0.18, r * 0.1); g.fill();
    // Every fruit has its own friendly face, built from vectors and safe offline.
    const eye = Math.max(1.5, r * 0.055);
    this.circle(g, -r * 0.23, -r * 0.03, eye, INK);
    this.circle(g, r * 0.23, -r * 0.03, eye, INK);
    this.circle(g, -r * 0.4, -r * 0.18, r * 0.09, "E76773", 100);
    this.circle(g, r * 0.4, -r * 0.18, r * 0.09, "E76773", 100);
    g.strokeColor = this.color(INK); g.lineWidth = Math.max(1.3, r * 0.035);
    g.moveTo(-r * 0.09, -r * 0.18); g.quadraticCurveTo(0, -r * 0.31, r * 0.09, -r * 0.18); g.stroke();
    if (level !== 2 && level !== 9) {
      g.strokeColor = this.color("64844E"); g.lineWidth = Math.max(2, r * 0.06);
      g.moveTo(0, r * 0.83); g.lineTo(r * 0.08, r * 0.96); g.stroke();
      g.fillColor = this.color("76A56B");
      g.ellipse(r * 0.21, r * 0.84, r * 0.2, r * 0.09); g.fill();
    }
  }

  private commitAppearance(): void {
    for (const [node, fruit] of this.fruitArt) {
      if (isValid(node, true)) this.drawFruit(node, fruit.level, fruit.radius);
      else this.fruitArt.delete(node);
    }
    this.drawSurface("background", this.pageArt);
    this.drawSurface("frame", this.frameArt);
  }
  private drawSurface(slot: "background" | "frame", root: Node): void {
    this.clearArt(root);
    const frame = this.appearance.assets.get(slot);
    if (frame) {
      const art = this.sprite(root, frame, slot === "background" ? 720 : 650, slot === "background" ? 1280 : 808);
      art.setPosition(0, slot === "background" ? 0 : -7);
      return;
    }
    const g = this.uiNode("DefaultSurface", root).addComponent(Graphics);
    if (slot === "background") {
      this.round(g, -370, -670, 740, 1340, 0, "FFF5DE");
      for (let x = -340; x <= 340; x += 38) for (let y = -620; y <= 620; y += 38) this.circle(g, x, y, 1.4, "EADDC0");
    } else {
      this.round(g, -309, -400, 618, 640, 18, "DAC49A");
      this.round(g, -309, -391, 618, 631, 15, "ECD7AD");
      this.round(g, -292, -380, 584, 620, 0, "FFFCF3");
      for (let x = -278; x < 292; x += 32) this.round(g, x, -376, 1, 611, 0, "F5EFDF");
      const label = this.label(root, "FRUIT  /  GARDEN", 18, "E5DCC8", 320, 35);
      label.node.setPosition(0, -350);
    }
  }
  private clearArt(root: Node): void {
    for (const node of [...root.children]) { node.active = false; node.removeFromParent(); node.destroy(); }
  }
  private sprite(parent: Node, frame: SpriteFrame, width: number, height: number): Node {
    const node = this.uiNode("AppearanceImage", parent);
    const sprite = node.addComponent(Sprite);
    sprite.sizeMode = Sprite.SizeMode.CUSTOM; sprite.trim = false; sprite.spriteFrame = frame;
    node.getComponent(UITransform)!.setContentSize(width, height);
    return node;
  }

  private uiNode(name: string, parent: Node): Node {
    const node = new Node(name); node.layer = Layers.Enum.UI_2D; node.setParent(parent);
    node.addComponent(UITransform).setContentSize(720, 1280); return node;
  }
  private graphics(name: string): Graphics { return this.uiNode(name, this.contentRoot).addComponent(Graphics); }
  private color(hex: string, alpha = 255): Color { const c = new Color(); Color.fromHEX(c, hex); c.a = alpha; return c; }
  private round(g: Graphics, x: number, y: number, w: number, h: number, r: number, hex: string, alpha = 255): void {
    g.fillColor = this.color(hex, alpha); g.roundRect(x, y, w, h, r); g.fill();
  }
  private circle(g: Graphics, x: number, y: number, r: number, hex: string, alpha = 255): void {
    g.fillColor = this.color(hex, alpha); g.circle(x, y, r); g.fill();
  }
  private line(g: Graphics, x: number, y: number, x2: number, y2: number, hex: string, width: number): void {
    g.strokeColor = this.color(hex); g.lineWidth = width; g.moveTo(x, y); g.lineTo(x2, y2); g.stroke();
  }
  private label(parent: Node, text: string, size: number, hex: string, width: number, height: number): Label {
    const node = this.uiNode("Text", parent); node.getComponent(UITransform)!.setContentSize(width, height);
    const label = node.addComponent(Label); label.string = text; label.fontSize = size; label.lineHeight = size * 1.5;
    label.color = this.color(hex); label.horizontalAlign = Label.HorizontalAlign.CENTER;
    label.verticalAlign = Label.VerticalAlign.CENTER; label.overflow = Label.Overflow.SHRINK;
    label.enableWrapText = true; label.fontFamily = "Arial"; return label;
  }
  private text(text: string, x: number, y: number, size: number, hex: string, width: number, height: number, bold = false): Label {
    const label = this.label(this.contentRoot, text, size, hex, width, height); label.node.setPosition(x, y); label.isBold = bold; return label;
  }
}
