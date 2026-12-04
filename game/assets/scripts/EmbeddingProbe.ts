import { PlatformBridge } from './PlatformBridge';
import { LobbyProbe } from './LobbyProbe';
import { callNativeHost } from './NativeHost';
import { ConnectionDiscovery } from './ConnectionDiscovery';
import { bindDynamicGame, gameSocketFactory } from './DynamicGameHost';
import { gameResources as resources } from './GameResources';
import { _decorator, Component, Color, Graphics, JsonAsset, Label, Node, Sprite, SpriteFrame,
    sys, UITransform, Canvas, view, input, Input, EventTouch,
    EventKeyboard, KeyCode, Vec3, game, Game, ResolutionPolicy, director, Director, profiler } from 'cc';
import { foulReason, operationMessage } from './GameplayNotice';
import { loadMatch, MatchExports } from './PracticeCore';
import { isNativeDemoMode } from './simulation/NativeDemo';
import { drawBall, drawTable, drawTableBackground } from './TableArt';
import { BREAK_PLACEMENT_LINE_Y, openingCuePlacement, clampOpeningCue } from './CuePlacement';
import { CuePlacementFeedback, OPENING_PLACEMENT_STYLE, openingPlacementVisuals } from './CuePlacementFeedback';
import { GameAudio } from './GameAudio';
import { GameSoundEvents } from './GameSoundEvents';
import { PocketDisplay, ballVisible, pocketClip } from './PocketDisplay';
import { tableArtworkSize, tableArtworkOffset } from './TableArtworkGeometry';
import { BallSurface } from './BallSurface';
import { PowerCueArt } from './PowerCueArt';
import { PlayerPortraits } from './PlayerPortraits';
import { HudBallArt } from './HudBallArt';
import { OnlineProgressPrompt, onlineHelp, resultText } from './OnlinePresentation';
import { LocalPotStreak } from './LocalPotStreak';
import { identity, numberPose } from './BallOrientation';
import { forbiddenFirstContact, nearestVisibleTarget, targetGuide } from './TargetGuide';
import { tableRailRatio, STANDARD_LAYOUT, LIVE_ROOM_LAYOUT, EMBEDDED_LAYOUT, expandedEmbeddedViewport,
    widthLockedViewport, compactHostLayout, ExpandedEmbeddedViewport, PlayableRegion, containsControl,
    PHYSICAL_TABLE, portraitPreviewHeight, worldToTable, tableToWorld, releasedShotPower, FINE_AIM_RADIANS_PER_UNIT, cueOffset } from './GameLayout';
import { NetworkSession, NetworkConfig, NetworkEvent, validateNetworkConfig } from './NetworkSession';
import { OperationLogInput, writeNativeOperationLog } from './OperationLog';
import { ShotPresentation, PredictionDefect } from './ShotPresentation';
import { AuthorityRoom, BallPose, writePoses } from './AuthorityState';
import { readyFlow, ReadyFlowState, ReadyPhase } from './ReadyFlow';
import { ReadyPresentation } from './ReadyPresentation';
import { ResultFlow } from './ResultFlow';
import { ResultPresentation } from './ResultPresentation';
type NetworkHost = typeof globalThis & { billiardsConnect?: (config: NetworkConfig) => void; billiardsUpdateToken?: (token: string) => void; billiardsDisconnect?: () => void; billiardsNetworkEvent?: (event: NetworkEvent) => void; billiardsNetworkCommand?: (command: number, payload: string) => void };
type GamePointer = { id: number; p: Vec3; source: 'mouse' | 'touch' };
const { ccclass } = _decorator;
const W = PHYSICAL_TABLE.width, H = PHYSICAL_TABLE.height, R = PHYSICAL_TABLE.radius;
/** Cocos presentation backed by Bundle-owned TypeScript calculation. */
@ccclass('EmbeddingProbe')
export class EmbeddingProbe extends Component {
    private cleaned = false;
    private core?: MatchExports;
    private resultFlow = new ResultFlow();
    private progressPrompt = new OnlineProgressPrompt();
    private potStreak = new LocalPotStreak();
    private resultScene?: ResultPresentation;
    private resultVisible = true;
    private audio: GameAudio = new GameAudio(() => this.soundEvents?.suspend());
    private soundEvents: GameSoundEvents = new GameSoundEvents(name => this.audio.playEffect(name));
    private soundShotBreaking?: boolean;
    private soundText!: Label;
    private state = new Float64Array(80);
    private ballPoses: BallPose[] = [];
    private tableRoot!: Node;
    private ink!: Graphics;
    private geometryInk?: Graphics;
    private cueInk!: Graphics;
    private backdrop!: Graphics;
    private tableArtSprite?: Sprite;
    private tableArtFrame?: SpriteFrame;
    private placementHand?: Sprite;
    private placementHandFrame?: SpriteFrame;
    // Dismiss once per placement opportunity, across revisions and reconnects.
    private placementHintDismissedFor = '';
    private placementFeedback?: CuePlacementFeedback;
    private placementFeedbackKey = '';
    private tableGeometry?: Float64Array;
    private backdropKey = '';
    private status!: Label;
    private statusInk!: Graphics;
    private help!: Label;
    private powerText!: Label;
    private powerValue!: Label;
    private resetText!: Label;
    private shootText!: Label;
    private webCanvas: HTMLCanvasElement | null = null;
    private loading = false;
    private numbers: Label[] = [];
    private angle = Math.PI / 2;
    private power = 0;
    private cueDrawPower = 0;
    private charging = false;
    private chargeSource = '';
    private sliderStartY = 0;
    private touchId: number | null = null;
    private pressedPointer: Pick<GamePointer, 'id' | 'source'> | null = null;
    private fineAimPointer: { id: number; lastY: number; actor: number; version: number } | null = null;
    private fineAimScroll = 0;
    private tableAimDrag: { startX: number; startY: number; lastX: number; lastY: number; dragging: boolean } | null = null;
    private autoAimKey = '';
    private inputMode: 'mouse' | 'touch' = sys.isNative ? 'touch' : 'mouse';
    private holdElapsed = 0;
    private holdAnchor = new Vec3();
    private gestureActor = -1;
    private gestureVersion = -1;
    private placementDragged = false;
    private previousTouchAction = '';
    private held = new Set<KeyCode>();
    private releasedBeforeReuse = new Set<KeyCode>();
    private accumulator = 0;
    private shots = 0;
    private scale = 1;
    private halfH = 1;
    private visualBallRadius = 1;
    private ballSurface?: BallSurface;
    private powerCue?: PowerCueArt;
    private rotations = Array.from({ length: 16 }, () => identity());
    // A single portrait coordinate system on desktop, mobile and native hosts.
    private readonly embeddedSDK = sys.isNative && (!!(globalThis as any).billiardsEmbeddedSDK ||
        sys.platform === 'OPENHARMONY' && !!(globalThis as any).cocosGameRuntime);
    private get nativeOnline(): boolean { return this.portraitPresentation && !!(this.network || this.networkConfig); }
    // Presentation is shared; native bridge availability is a separate capability.
    private get portraitPresentation(): boolean { return true; }
    private layout = this.embeddedSDK ? EMBEDDED_LAYOUT : LIVE_ROOM_LAYOUT;
    private readonly geometryOverlay = !sys.isNative && typeof location !== 'undefined' && typeof URLSearchParams !== 'undefined' && new URLSearchParams(location.search).get('geometry') === '1';
    private sdkViewport?: ExpandedEmbeddedViewport;
    private lastGeometryDiagnostic = "";
    private sdkViewportWidth = 0;
    private sdkViewportHeight = 0;
    private sdkViewportOwnedByHost = false;
    private sdkCompactHostPresentation = false;
    private get compactHostPresentation(): boolean {
        return !sys.isNative || sys.os === 'Android' || this.sdkCompactHostPresentation;
    }
    private nativeViewportHeight = 844;
    private sdkPlayable: PlayableRegion = { x: 0, y: 0, width: 0, height: 0 };
    private resizeSDKViewport(width: number, height: number, x = 0, y = 0,
                              playableWidth = width, playableHeight = height, force = false): void {
        if (!this.embeddedSDK || !force && width === this.sdkViewportWidth && height === this.sdkViewportHeight &&
            x === this.sdkPlayable.x && y === this.sdkPlayable.y &&
            playableWidth === this.sdkPlayable.width && playableHeight === this.sdkPlayable.height) return;
        const playable = { x, y, width: playableWidth, height: playableHeight };
        const roomViewport = this.compactHostPresentation && x === 0 && y === 0 &&
            Math.abs(playableWidth - width) < .01 && Math.abs(playableHeight - height) < .01 ?
            widthLockedViewport(width, height) : undefined;
        const viewport = this.compactHostPresentation ? undefined :
            expandedEmbeddedViewport(width, height, playable, this.tableGeometry?.[0] ?? 2);
        if (!viewport && !roomViewport) {
            this.sdkViewportWidth = this.sdkViewportHeight = 0; this.sdkViewport = undefined;
            this.discardPointer(); this.cancelInput(); return;
        }
        this.discardPointer(); this.cancelInput();
        this.sdkViewportWidth = width; this.sdkViewportHeight = height;
        this.sdkPlayable = playable;
        this.sdkViewport = viewport;
        this.layout = roomViewport ? compactHostLayout(this.tableGeometry?.[0] ?? 2) : viewport!.layout;
        if (roomViewport) this.nativeViewportHeight = roomViewport.height;
        this.scale = this.layout.tableWidth / this.clothWidth; this.halfH = this.clothHeight * this.scale / 2;
        this.backdropKey = '';
        this.gameplayRoot?.setPosition?.(viewport?.offsetX ?? 0, viewport?.offsetY ?? 0);
        this.readyScene?.root?.setPosition?.(viewport?.offsetX ?? 0, viewport?.offsetY ?? 0);
        this.resultScene?.root.setPosition(viewport?.offsetX ?? 0, viewport?.offsetY ?? 0);
        view.setDesignResolutionSize(roomViewport?.width ?? viewport!.renderWidth,
            roomViewport?.height ?? viewport!.renderHeight,
            roomViewport ? ResolutionPolicy.FIXED_WIDTH : ResolutionPolicy.SHOW_ALL);
        this.queueRedraw();
    }
    private resizeAndroidViewport = (): void => {
        if (this.embeddedSDK && sys.isNative && sys.platform === 'OPENHARMONY') {
            if (this.sdkViewportOwnedByHost) return;
            const frame = view.getFrameSize?.();
            const viewport = frame && widthLockedViewport(frame.width, frame.height);
            if (viewport) this.resizeSDKViewport(viewport.width, viewport.height);
            return;
        }
        if (!sys.isNative || sys.os !== 'Android') { this.queueRedraw(); return; }
        const frame = view.getFrameSize?.();
        const viewport = frame && widthLockedViewport(frame.width, frame.height);
        if (!viewport || Math.abs(viewport.height - this.nativeViewportHeight) < .01) return;
        this.discardPointer(); this.cancelInput();
        this.nativeViewportHeight = viewport.height;
        this.backdropKey = '';
        view.setDesignResolutionSize(viewport.width, viewport.height, ResolutionPolicy.FIXED_WIDTH);
        this.queueRedraw();
    };
    private get clothWidth(): number { return this.tableGeometry?.[1] ?? W; }
    private get clothHeight(): number { return this.tableGeometry?.[2] ?? H; }
    private get breakPlacementLine(): number {
        return this.tableGeometry?.[0] === 3 ? -this.clothHeight / 4 : BREAK_PLACEMENT_LINE_Y;
    }
    private get ballRadius(): number { return this.tableGeometry?.[3] ?? R; }
    private refreshGeometry(): void {
        if (!this.core) return;
        this.tableGeometry = new Float64Array(this.core.memory.buffer, this.core.practice_table_geometry(), 128).slice();
        this.backdropKey = '';
        if (this.embeddedSDK) this.resizeSDKViewport(this.sdkViewportWidth, this.sdkViewportHeight,
            this.sdkPlayable.x, this.sdkPlayable.y, this.sdkPlayable.width, this.sdkPlayable.height, true);
        else if (this.portraitPresentation) {
            this.layout = compactHostLayout(this.tableGeometry[0]);
        }
    }
    private resetLocalCore(): void {
        if (!this.core) return;
        const physics = this.core.predictor?.physicsHz === 240 ? 4 : 5;
        const table = physics === 4 ? 3 : 4;
        if (this.core.match_reset_config(physics, table) !== 1 || this.core.practice_physics_version() !== physics || this.core.practice_table_version() !== table) {
            this.unsupported = 'client'; this.cancelInput(); return;
        }
        this.refreshGeometry();
    }
    private get tableY(): number { return this.layout.tableY; }
    private panel: '' | 'menu' | 'spin' | 'help' | 'restart' | 'resign' | 'end_match' = '';
    private unsupported: '' | 'client' | 'room' = '';
    private unsupportedConfirm = false;
    private unsupportedNode!: Node;
    private unsupportedInk!: Graphics;
    private unsupportedTitle!: Label;
    private unsupportedBody!: Label;
    private unsupportedAction!: Label;
    private panelActor = -1;
    private panelVersion = -1;
    private cancelCharge = false;
    private uiInk!: Graphics;
    private menuText!: Label;
    private panelLabels: Label[] = [];
    private message = '正在加载物理核心…';
    private wasMoving = false;
    private meta = new Float64Array(20);
    private observedVersion = -1;
    private chargeActor = 0;
    private chargeVersion = 0;
    private placement = new Vec3(0, -.7, 0);
    private playerAvatars: Label[] = [];
    private playerDetails: Label[] = [];
    private playerClocks: Label[] = [];
    private groupNumbers: Label[] = [];
    private hudBalls?: HudBallArt;
    private pocketNumbers: Label[] = [];
    private pockets = new PocketDisplay();
    private pocketMatchId = '';
    private resignText!: Label;
    private replayText!: Label;
    private spinCaption!: Label;
    private spinValue!: Label;
    private spinReset!: Label;
    private topSpin = 0;
    private sideSpin = 0;
    private probe?: LobbyProbe;
    private platformBridge = new PlatformBridge({
        load: config => {
            this.sdkEpoch++; this.sdkCommands = []; this.sdkDraining = false;
            this.stopOperationSession('switch'); this.clearResults(); this.audio.resetForSession();
            this.network?.destroy(false); this.network = undefined;
            this.probe?.destroy(); this.probe = undefined;
            this.startOperationSession(config); this.connectHost(config);
            if (config.module === 'lobby-probe') this.probe = new LobbyProbe(this.node, () => this.network);
            director.resume();
        },
        ticket: token => this.updateHostToken(token),
        command: (kind, payload) => {
            if (!this.network || this.sdkCommands.length >= 64) throw new Error('command_queue_full');
            this.sdkCommands.push({ kind, payload }); this.drainSDKCommands();
        },
        sync: () => this.network?.synchronize(),
        destroy: () => {
			this.discovery.cancel();
            this.sdkEpoch++; this.sdkCommands = []; this.sdkDraining = false;
            this.stopOperationSession('destroy'); this.clearResults(); this.audio.endSession();
            this.network?.destroy(false); this.network = undefined; this.networkConfig = undefined;
            this.probe?.destroy(); this.probe = undefined;
        },
    });
    private network?: NetworkSession;
    private hostLeaves = new Map<string, Promise<{ requestId: string; acknowledged: boolean; code: string }>>();
    private requestHostLeave(requestId: unknown): void {
        if (typeof requestId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(requestId)) return;
        const network = this.network;
        let result = this.hostLeaves.get(requestId);
        if (!result) {
            if (this.hostLeaves.size >= 16) return;
            result = (async () => {
                if (!network || network.connection !== 'connected') throw new Error('not_ready');
                const code = await network.leave();
                return { requestId, acknowledged: true, code };
            })().catch(error => ({ requestId, acknowledged: false, code: error instanceof Error ? error.message : 'leave_failed' }));
            this.hostLeaves.set(requestId, result);
        }
        result.then(payload => {
            if (this.network === network && this.dynamicRelease) callNativeHost('left', '(Ljava/lang/String;)V', JSON.stringify(payload));
        });
    }
    private dynamicRelease?: () => void;
    private dynamicCustomViewport = false;
    private networkConfig?: NetworkConfig;
	private discovery = new ConnectionDiscovery<NetworkConfig>(config => {
		if (this.cleaned) return;
		this.networkConfig = config;
		if (this.core) this.connectNetwork();
	}, code => {
		if (this.cleaned) return;
		this.operationLog({ event: 'sdk_error', roomId: this.networkConfig?.roomId, result: 'error', reason: code });
		try { (globalThis as NetworkHost).billiardsNetworkEvent?.({ type: 'error', code }); } catch {}
	});
    private presentation?: ShotPresentation;
    private displayedRoom?: AuthorityRoom;
    private predictionDefect?: PredictionDefect;
    private networkGeometryReady = false;
    private portraits?: PlayerPortraits;
    private gameplayRoot!: Node;
    private readyScene!: ReadyPresentation;
    private showingReady = false;
    private operationSessionActive = false;
    private sceneReadyReached = false;
    private sceneReadyLogged = false;
    private operationLog(input: OperationLogInput): void { writeNativeOperationLog(input); }
    private startOperationSession(config?: NetworkConfig): void {
        if (!sys.isNative || this.operationSessionActive) return;
        this.operationSessionActive = true; this.sceneReadyLogged = false;
        this.operationLog({ event: 'session_start', roomId: config?.roomId, result: config ? 'online' : 'local' });
        this.logSceneReady();
    }
    private stopOperationSession(reason = 'host_stop'): void {
        if (!this.operationSessionActive) return;
        this.operationLog({ event: 'session_stop', roomId: this.networkConfig?.roomId,
            matchId: this.network?.room?.matchId, revision: this.network?.room?.revision,
            turnId: this.network?.room?.turnId, seat: this.network?.seat, result: reason });
        this.operationSessionActive = false; this.sceneReadyLogged = false;
    }
    private logSceneReady(): void {
        if (!this.operationSessionActive || !this.sceneReadyReached || this.sceneReadyLogged) return;
        this.sceneReadyLogged = true;
        this.operationLog({ event: 'scene_ready', roomId: this.networkConfig?.roomId, result: 'ready' });
    }
    private connectHost = (config: NetworkConfig): void => {
        this.sdkLocalTest = false;
        this.discovery.cancel();
        this.network?.destroy(false); this.network = undefined;
        this.networkConfig = undefined;
        try { validateNetworkConfig(config); }
        catch { try { (globalThis as NetworkHost).billiardsNetworkEvent?.({ type: 'error', code: 'invalid_network_config' }); } catch {} return; }
		this.discovery.load(config);
    };
    private updateHostToken = (token: string): void => { this.discovery.ticket(token); if (this.networkConfig && typeof token === 'string' && token.length > 0 && token.length <= 2048) this.networkConfig.token = token; this.network?.updateToken(token); };
    private disconnectHost = (): void => { this.discovery.cancel(); this.sdkLocalTest = false; this.clearPresentation(); this.clearResults(); this.stopOperationSession('disconnect'); this.network?.destroy(); this.network = undefined; this.networkConfig = undefined; this.reset(); };
    private networkCommand = (command: number, payload: string): void => {
        if (command === 0) this.updateHostToken(payload);
        else if (command === 1) this.network?.synchronize();
        else if (command === 2 && this.network && this.network.seat >= 0) this.act('leave');
        else if (command === 3) this.network?.queryResult(payload);
        else if (command === 4) { this.clearPresentation(); this.clearResults(); this.network?.destroy(); this.network = undefined; }
    };

    private sdkConfig: any = {};
    // Only an explicit Start(null) from the independent test Host permits an
    // embedded shared-device match. Missing/invalid online config never does.
    private sdkLocalTest = false;
    private sdkEpoch = 0;
    private sdkCommands: { kind: string; payload: any }[] = [];
    private sdkDraining = false;
    private sdkOriginalTick?: (dt: number) => void;
    private drainSDKCommands(): void {
        const network = this.network;
        if (!this.platformBridge.context || this.sdkDraining || !network || network.connection !== 'connected' || network.busy) return;
        const next = this.sdkCommands.shift(); if (!next) return;
        const epoch = this.sdkEpoch; this.sdkDraining = true;
        // Target readiness is idempotent. No synthetic player state is generated.
        const current = next.kind === 'ready' && network.seat >= 0 && network.room?.ready[network.seat] === next.payload.ready;
        void (current ? Promise.resolve() : next.kind === 'leave' ? network.leave().then(() => {}) : network.command(next.kind, next.payload)).catch(error => {
            if (epoch === this.sdkEpoch) this.sdkError(error.message);
        }).then(() => {
            if (epoch !== this.sdkEpoch) return;
            this.sdkDraining = false;
            if (current) this.drainSDKCommands(); else network.synchronize();
        });
    }
    private sdkPrimaryConfig(): any {
        const room = this.network?.room, seat = this.network?.seat ?? -1;
        const key = this.meta[0] === 4 ? 'game_settle_again_btn' : seat < 0 ? 'join_btn' : room?.ready.every(Boolean) && seat === 0 ? 'start_btn' : room?.ready[seat] ? 'cancel_ready_btn' : 'ready_btn';
        return this.embeddedSDK ? this.sdkConfig.ui?.[key] || {} : {};
    }
    private installSDKBridge(): void {
        const host = globalThis as any;
        let sdkVisible = true;
        const tick = director.tick.bind(director); this.sdkOriginalTick = tick;
        director.tick = (dt: number) => { if (sdkVisible) tick(dt); };
        host.billiardsSDKViewport = (width: number, height: number, x = 0, y = 0,
            playableWidth = width, playableHeight = height, compactHostPresentation = false) => {
            const changed = this.sdkCompactHostPresentation !== compactHostPresentation;
            this.sdkCompactHostPresentation = compactHostPresentation;
            this.sdkViewportOwnedByHost = true;
            this.resizeSDKViewport(width, height, x, y, playableWidth, playableHeight, changed);
        };
        host.billiardsSDKCancelInput = () => { this.discardPointer(); this.cancelInput(); };
        host.billiardsSDKVisibility = (visible: boolean) => {
            this.resultVisible = visible;
            this.progressPrompt.clearStreak();
            sdkVisible = visible; this.cancelInput(); this.audio.setVisible(visible); if (!visible) this.soundEvents?.suspend();
            // The native engine/JS service loop continues; pause only the Director's
            // simulation/render path. JS timers and websocket dispatch remain active.
            if (visible) { director.resume(); this.presentation?.resume(this.network?.room); this.network?.synchronize(); }
            else { this.presentation?.suspend(); director.pause(); }
        };
        host.billiardsSDKStop = () => {
            this.sdkLocalTest = false;
            this.clearPresentation(); this.clearResults(); this.resultVisible = false;
            this.sdkEpoch++; this.sdkCommands = []; this.sdkDraining = false;
            this.stopOperationSession('host_stop');
            this.cancelInput(); this.audio.endSession(); this.network?.destroy(false);
            this.network = undefined; this.networkConfig = undefined; this.panel = '';
            this.readyScene?.closeMenu();
            sdkVisible = false; director.pause();
        };
        host.billiardsSDKExit = () => {
            this.network?.destroy(true);
            host.billiardsSDKStop?.();
        };
        host.billiardsSDKStart = (config: NetworkConfig | null) => {
            this.sdkLocalTest = config === null;
            this.clearPresentation(); this.clearResults(); this.resultVisible = true;
            this.sdkEpoch++; this.sdkCommands = []; this.sdkDraining = false; this.sdkConfig = {};
            this.stopOperationSession('restart');
            this.network?.destroy(false); this.network = undefined; this.networkConfig = undefined;
            this.audio.resetForSession();
            this.cancelInput(); this.panel = ''; this.readyScene?.closeMenu();
            sdkVisible = true; director.resume();
            this.startOperationSession(config ?? undefined);
            if (config) this.connectHost(config);
            else this.reset(); // independent Host shared-device local match only
        };
        host.billiardsSDKAction = (kind: string, payload: any) => {
            if (kind === 'leave') this.resultFlow.cancelIntent();
            if (!this.platformBridge.context || !this.network) { this.sdkError('not_connected'); return; }
            if (this.sdkCommands.length >= 64) { this.sdkError('command_queue_full'); return; }
            this.sdkCommands.push({kind, payload}); this.drainSDKCommands();
        };
        host.billiardsSDKConfigure = (config: any) => { this.sdkConfig = config || {}; this.cancelInput(); this.queueRedraw(); };
    }
    private sdkError(code: string): void {
        this.operationLog({ event: 'sdk_error', roomId: this.networkConfig?.roomId,
            matchId: this.network?.room?.matchId, revision: this.network?.room?.revision,
            turnId: this.network?.room?.turnId, seat: this.network?.seat, result: 'error', reason: code });
        const data = this.platformBridge.event({type:'error', code});
        if (data) callNativeHost('networkChanged', '(Ljava/lang/String;)V', JSON.stringify(data));
    }

    onLoad(): void {
        if (sys.isNative && (globalThis as any).cocosGameRuntime) {
            this.dynamicRelease = bindDynamicGame(event => {
                if (event.type === 'pause') {
                    this.hide(); if (this.embeddedSDK) (globalThis as any).billiardsSDKVisibility?.(false);
                } else if (event.type === 'resume') {
                    this.show(); if (this.embeddedSDK) (globalThis as any).billiardsSDKVisibility?.(true);
                } else if (event.type === 'viewport' && this.embeddedSDK && !this.dynamicCustomViewport) {
                    (globalThis as any).billiardsSDKCancelInput?.();
                    // V2 fills the host container on iOS too; use the compact host layout.
                    // Explicit SDK playable regions retain their separate layout path below.
                    (globalThis as any).billiardsSDKViewport?.(event.width, event.height,
                        0, 0, event.width, event.height, sys.os === 'iOS');
                } else if (event.type === 'destroy') {
                    this.hide();
                    if (this.sdkOriginalTick) director.tick = this.sdkOriginalTick;
                    this.destroyGame();
                } else if (event.type === 'platform') {
                    const payload = event.payload ?? {};
                    if (event.event === 'platform') { if (!this.platformBridge.dispatch(payload)) this.sdkError('platform_bridge_rejected'); }
                    else if (event.event === 'credential' && typeof payload.token === 'string') this.updateHostToken(payload.token);
                    else if (event.event === 'leave') this.requestHostLeave(payload.requestId);
                    else if (event.event === 'exit') this.network?.destroy(true);
                    else if (event.event === 'sync') this.network?.synchronize();
                    else if (event.event === 'replay') this.exportReplay();
                    else if (event.event === 'local-ready' && this.core && !this.networkConfig && Number.isInteger(payload.actor) && typeof payload.ready === 'boolean') {
                        const actor = Number(payload.actor), result = this.core.match_ready(actor, payload.ready ? 1 : 0);
                        this.readMatch();
                        callNativeHost('localReadyResult', '(Ljava/lang/String;)V', JSON.stringify({ actor, result }));
                    }
                    else if (event.event === 'network-command' && Number.isInteger(payload.command) && Number(payload.command) >= 0 && Number(payload.command) <= 3 && typeof payload.payload === 'string') this.networkCommand(Number(payload.command), payload.payload);
                    else if (event.event === 'sdk' && this.embeddedSDK && typeof payload.method === 'string' && ['Viewport','CancelInput','Visibility','Stop','Start','Action','Configure','Token','Sync'].indexOf(payload.method) >= 0 && Array.isArray(payload.args)) {
                        if (payload.method === 'Viewport') this.dynamicCustomViewport = true;
                        (globalThis as any)['billiardsSDK' + payload.method]?.(...payload.args);
                    }
                }
            });
        }
        const host = globalThis as NetworkHost;
        (globalThis as any).gamePlatformV2 = { dispatch: this.platformBridge.dispatch };
        if (sys.isNative && (sys.os === 'Android' || (globalThis as any).cocosGameRuntime)) {
            const config = callNativeHost('networkConfiguration', '()Ljava/lang/String;') as string;
            // Invalid native configuration aborts scene loading, never silently starts a local game.
            if (config) {
                const payload = JSON.parse(config); validateNetworkConfig(payload);
                const context = {generation:payload.generation, environment:payload.environment, appId:payload.appId, mgId:payload.mgId,
                    roomId:payload.roomId, userId:payload.expectedUserId, sessionId:payload.sessionId};
                if (!this.platformBridge.dispatch({schema:2,type:'load',context,payload})) throw new Error('invalid_platform_bridge');
            }
        }
        if (sys.isNative && !this.embeddedSDK) this.startOperationSession(this.networkConfig);
        if (sys.isNative) (globalThis as unknown as { billiardsExportReplay?: () => void }).billiardsExportReplay = () => this.exportReplay();
        if (this.embeddedSDK) this.installSDKBridge();
        if (!sys.isNative) this.nativeViewportHeight = portraitPreviewHeight(typeof location === 'undefined' ? '' : location.search);
        if (sys.isNative && sys.os === 'Android') {
            const frame = view.getFrameSize?.();
            const viewport = frame && widthLockedViewport(frame.width, frame.height);
            this.nativeViewportHeight = viewport?.height ?? 844;
            view.setDesignResolutionSize(390, this.nativeViewportHeight, ResolutionPolicy.FIXED_WIDTH);
        } else view.setDesignResolutionSize(this.embeddedSDK ? 376 : 390, this.embeddedSDK ? 360 : this.nativeViewportHeight, ResolutionPolicy.SHOW_ALL);
        if (sys.isNative && sys.os === 'iOS' && !this.embeddedSDK) {
            // Keep the 390×844 artwork centered, inside the notch/home-indicator
            // safe area. Only enlarge the viewport; input remains in UI units.
            const safe = sys.getSafeAreaRect();
            const scale = Math.min(1, safe.width / 390, safe.height / 844);
            if (scale > 0 && scale < 1) view.setDesignResolutionSize(390 / scale, 844 / scale, ResolutionPolicy.SHOW_ALL);
        }
        this.gameplayRoot = new Node('GameplayScene'); this.node.addChild(this.gameplayRoot);
        const bg = new Node('TableArtwork'); this.gameplayRoot.addChild(bg);
        bg.addComponent(UITransform); this.backdrop = bg.addComponent(Graphics);
        const artwork = new Node('TableImage'); bg.addChild(artwork);
        artwork.addComponent(UITransform).setAnchorPoint(.5, .5);
        this.tableArtSprite = artwork.addComponent(Sprite);
        this.tableArtSprite.sizeMode = Sprite.SizeMode.CUSTOM;
        this.tableArtSprite.trim = false;
        artwork.active = false;
        this.loadTableArtwork();
        const board = new Node('Table'); this.gameplayRoot.addChild(board);
        board.addComponent(UITransform); this.tableRoot = board;
        const tableInk = new Node('TableInk'); board.addChild(tableInk);
        tableInk.addComponent(UITransform); this.ink = tableInk.addComponent(Graphics);
        const ballSurfaceLayer = new Node('BallSurfaceLayer'); board.addChild(ballSurfaceLayer);
        const ballNumberLayer = new Node('BallNumberLayer'); board.addChild(ballNumberLayer);
        const cueOverlay = new Node('CueOverlay'); board.addChild(cueOverlay);
        cueOverlay.addComponent(UITransform); this.cueInk = cueOverlay.addComponent(Graphics);
        const diagnostic = new Node('GeometryOverlay'); board.addChild(diagnostic);
        this.geometryInk = diagnostic.addComponent(Graphics); diagnostic.active = this.geometryOverlay;
        const hand = new Node('CuePlacementHand'); board.addChild(hand);
        hand.addComponent(UITransform).setContentSize(54, 54 * 56 / 77);
        this.placementHand = hand.addComponent(Sprite); this.placementHand.sizeMode = Sprite.SizeMode.CUSTOM;
        hand.active = false;
        if (resources?.load) resources.load('placement/cue-placement-drag/spriteFrame', SpriteFrame, (error, frame) => {
            if (this.cleaned || !this.isValid || !this.placementHand) return;
            if (error || !frame) { console.warn('[cue-placement] hand artwork unavailable'); return; }
            frame.addRef(); this.placementHandFrame = frame; this.placementHand.spriteFrame = frame;
            if (this.readyScene) this.queueRedraw();
        });
        this.ballSurface = new BallSurface(ballSurfaceLayer, message => {
            if (!this.cleaned && this.isValid) { console.error('[ball-surface] ' + message); this.inform(message + '，暂用基础球体'); }
        });
        this.soundText = this.label('Sound', 14);
        this.status = this.label('Status', 13);
        this.help = this.label('Help', 11);
        this.powerText = this.label('Power', 12); this.powerValue = this.label('PowerValue', 16);
        this.resetText = this.label('Reset', 20);
        this.shootText = this.label('Shoot', 17);
        this.resignText = this.label('Resign', 18); this.replayText = this.label('Replay', 18);
        this.spinCaption = this.label('SpinCaption', 15); this.spinValue = this.label('SpinValue', 14); this.spinReset = this.label('SpinReset', 15);
        this.playerAvatars = [this.label('PlayerAvatar1', 16), this.label('PlayerAvatar2', 16)];
        this.playerDetails = [this.label('PlayerDetail1', 11), this.label('PlayerDetail2', 11)];
        this.playerClocks = [this.label('PlayerClock1', 11), this.label('PlayerClock2', 11)];
        for (let i = 0; i < 14; i++) this.groupNumbers.push(this.label('GroupBall' + i, 7));
        for (let i = 0; i < 15; i++) this.pocketNumbers.push(this.label('PocketBall' + i, 6));
        this.portraits = new PlayerPortraits(this.gameplayRoot);
        for (let i = 0; i < 16; i++) {
            const label = this.label(`Ball${i}`, 12, ballNumberLayer);
            label.color = new Color(25, 27, 32); label.string = i ? `${i}` : '';
            this.numbers.push(label);
        }
        this.menuText = this.label('Menu', 23);
        const overlay = new Node('ControlsOverlay'); this.gameplayRoot.addChild(overlay);
        this.uiInk = overlay.addComponent(Graphics); overlay.setSiblingIndex(2);
        this.hudBalls = new HudBallArt(this.gameplayRoot, () => this.queueRedraw());
        this.powerCue = new PowerCueArt(overlay);
        for (let i = 0; i < 9; i++) this.panelLabels.push(this.label(`Panel${i}`, i === 0 ? 18 : 14));
        const statusNode = new Node('GameplayStatus'); this.gameplayRoot.addChild(statusNode);
        this.statusInk = statusNode.addComponent(Graphics);
        this.status.node.setSiblingIndex(9999);
        this.readyScene = new ReadyPresentation(this.node);
        this.resultScene = new ResultPresentation(this.node);
        this.unsupportedNode = new Node('UnsupportedVersionScene'); this.node.addChild(this.unsupportedNode);
        this.unsupportedInk = this.unsupportedNode.addComponent(Graphics);
        this.unsupportedTitle = this.label('UnsupportedTitle', 21, this.unsupportedNode);
        this.unsupportedBody = this.label('UnsupportedBody', 14, this.unsupportedNode);
        this.unsupportedAction = this.label('UnsupportedAction', 15, this.unsupportedNode);
        this.unsupportedNode.setSiblingIndex(9999); this.unsupportedNode.active = false;
        view.on('canvas-resize', this.resizeAndroidViewport, this);
        this.resizeAndroidViewport();
        this.node.on(Node.EventType.SIZE_CHANGED, this.queueRedraw, this);
        game.on(Game.EVENT_HIDE, this.hide, this);
        game.on(Game.EVENT_SHOW, this.show, this);
        {
            // Web Pointer Events are the only H5 pointer path. Cocos also emits
            // synthesized touches for a mouse; subscribing to both would fire twice.
            if (sys.isNative) {
                input.on(Input.EventType.TOUCH_START, this.pointerDown, this);
                input.on(Input.EventType.TOUCH_MOVE, this.pointerMove, this);
                input.on(Input.EventType.TOUCH_END, this.pointerUp, this);
                input.on(Input.EventType.TOUCH_CANCEL, this.pointerCancel, this);
            }
            input.on(Input.EventType.KEY_DOWN, this.keyDown, this);
            input.on(Input.EventType.KEY_UP, this.keyUp, this);
            if (!sys.isNative) {
                window.addEventListener('blur', this.blur);
                window.addEventListener('focus', this.show);
                this.webCanvas = document.getElementById('GameCanvas') as HTMLCanvasElement | null;
                if (this.webCanvas) {
                    this.webCanvas.tabIndex = 0;
                    this.webCanvas.setAttribute('aria-label', '桌球：开球前可拖动白球至横线近端区域，松手确认；点击或拖动球桌瞄准；下拉左侧力度条，松开出杆；右侧转轮精调；鼠标与触屏操作一致；自由球单击或拖动松手确认；Esc取消');
                    this.webCanvas.addEventListener('blur', this.blur);
                    this.webCanvas.addEventListener('focus', this.show);
                    this.previousTouchAction = this.webCanvas.style.touchAction;
                    this.webCanvas.style.touchAction = 'none';
                    this.webCanvas.addEventListener('pointerdown', this.webDown);
                    this.webCanvas.addEventListener('pointermove', this.webMove);
                    this.webCanvas.addEventListener('pointerup', this.webUp);
                    this.webCanvas.addEventListener('pointercancel', this.webCancel);
                    this.webCanvas.addEventListener('lostpointercapture', this.webCancel);
                }
            }
            this.loadCore();
        }
        this.audio.start();
        this.redraw();
    }
    private destroyGame(): void {
        this.node.destroy();
        // Surface removal can stop frames before Cocos drains onDestroy.
        // Release game-owned resources now; Native still confirms VM/Surface cleanup.
        this.cleanup();
    }
    onDestroy(): void { this.cleanup(); }
    private loadTableArtwork(): void {
        resources.load('table3/table3-art/spriteFrame', SpriteFrame, (error, frame) => {
            if (this.cleaned || !this.isValid || !this.tableArtSprite) return;
            if (error || !frame) { console.warn('[table-art] artwork unavailable'); return; }
            frame.addRef(); this.tableArtFrame = frame; this.tableArtSprite.spriteFrame = frame;
            this.backdropKey = '';
            if (this.readyScene) this.queueRedraw();
        });
    }
    private drawBackdrop(w: number, h: number, r: number, screenW: number, screenH: number,
        classic: boolean, backgroundY: number, backgroundX: number): void {
        const useImage = (this.tableGeometry?.[0] === 3 || this.tableGeometry?.[0] === 4) && !!this.tableArtFrame && !!this.tableArtSprite;
        if (this.tableArtSprite) {
            this.tableArtSprite.node.active = useImage;
            if (useImage) {
                // The raster has a 290x580 cloth and 36 reference units of rail
                // on every side. Its transparent canvas must remain untrimmed.
                const version = this.tableGeometry![0], size = tableArtworkSize(w, version);
                const offset = tableArtworkOffset(w, version);
                this.tableArtSprite.node.setPosition(offset.x, offset.y);
                this.tableArtSprite.node.getComponent(UITransform)!.setContentSize(size.width, size.height);
            }
        }
        const key = `${this.tableGeometry?.[0]}:${useImage}:${classic}:${r}:${w}:${h}:${screenW}:${screenH}:${backgroundX}:${backgroundY}`;
        if (key === this.backdropKey) return;
        if (useImage) drawTableBackground(this.backdrop, screenW, screenH, classic, backgroundY, backgroundX);
        else drawTable(this.backdrop, w, h, r, screenW, screenH, this.tableGeometry, classic, backgroundY, backgroundX);
        this.backdropKey = key;
    }
    private cleanup(): void {
        if (this.cleaned) return;
        this.cleaned = true; this.discovery.cancel();
        this.clearResults(); this.resultScene?.destroy(); this.resultScene = undefined;
        this.stopOperationSession('destroyed');
        if (this.tableArtSprite) this.tableArtSprite.spriteFrame = null;
        this.tableArtFrame?.decRef(); this.tableArtFrame = undefined; this.tableArtSprite = undefined;
        if (this.placementHand) this.placementHand.spriteFrame = null;
        this.placementHandFrame?.decRef(); this.placementHandFrame = undefined; this.placementHand = undefined;
        this.ballSurface?.destroy(); this.ballSurface = undefined;
        this.powerCue?.destroy(); this.powerCue = undefined;
        this.portraits?.destroy(); this.portraits = undefined;
        this.hudBalls?.destroy(); this.hudBalls = undefined;
        this.readyScene?.destroy();
        delete (globalThis as any).gamePlatformV2; this.probe?.destroy(); this.probe = undefined;
        this.presentation?.clear(); this.presentation = undefined;
        this.network?.destroy(!this.embeddedSDK); this.network = undefined; this.networkConfig = undefined;
        if (this.sdkOriginalTick) { director.tick = this.sdkOriginalTick; for (const key of ['Viewport','CancelInput','Visibility','Stop','Start','Action','Configure','Token','Sync']) delete (globalThis as any)['billiardsSDK' + key]; }
        const host = globalThis as NetworkHost;
        if (host.billiardsConnect === this.connectHost) delete host.billiardsConnect;
        if (host.billiardsUpdateToken === this.updateHostToken) delete host.billiardsUpdateToken;
        if (host.billiardsDisconnect === this.disconnectHost) delete host.billiardsDisconnect;
        if (host.billiardsNetworkCommand === this.networkCommand) delete host.billiardsNetworkCommand;
        if (sys.isNative) delete (globalThis as unknown as { billiardsExportReplay?: () => void }).billiardsExportReplay;
        view.off('canvas-resize', this.resizeAndroidViewport, this);
        this.node.off(Node.EventType.SIZE_CHANGED, this.queueRedraw, this);
        game.off(Game.EVENT_HIDE, this.hide, this);
        game.off(Game.EVENT_SHOW, this.show, this);
        this.audio.destroy();
        input.off(Input.EventType.TOUCH_START, this.pointerDown, this);
        input.off(Input.EventType.TOUCH_MOVE, this.pointerMove, this);
        input.off(Input.EventType.TOUCH_END, this.pointerUp, this);
        input.off(Input.EventType.TOUCH_CANCEL, this.pointerCancel, this);
        input.off(Input.EventType.KEY_DOWN, this.keyDown, this);
        input.off(Input.EventType.KEY_UP, this.keyUp, this);
        if (!sys.isNative) { window.removeEventListener('blur', this.blur); window.removeEventListener('focus', this.show); }
        this.webCanvas?.removeEventListener('blur', this.blur);
        this.webCanvas?.removeEventListener('focus', this.show);
        this.discardPointer();
        if (this.webCanvas) {
            this.webCanvas.removeEventListener('pointerdown', this.webDown);
            this.webCanvas.removeEventListener('pointermove', this.webMove);
            this.webCanvas.removeEventListener('pointerup', this.webUp);
            this.webCanvas.removeEventListener('pointercancel', this.webCancel);
            this.webCanvas.removeEventListener('lostpointercapture', this.webCancel);
            this.webCanvas.style.touchAction = this.previousTouchAction;
        }
        this.webCanvas = null;
        this.unschedule(this.redraw); this.cancelInput(); this.core = undefined;
        this.dynamicRelease?.(); this.dynamicRelease = undefined;
    }
    private hide = (): void => { this.resultVisible = false; this.soundEvents?.suspend(); this.progressPrompt.clearStreak(); this.discardPointer(); this.cancelInput(); this.audio.setVisible(false); this.core?.practice_clear_events(); this.presentation?.suspend(); };
    private show = (): void => { this.resultVisible = true; this.progressPrompt.clearStreak(); this.audio.setVisible(true); if (this.network && this.unsupported !== 'client') { this.presentation?.resume(this.network.room); this.network.synchronize(); } };
    private blur = (): void => this.hide();
    private loadCore(): void {
        if (this.cleaned || this.loading || this.core) return;
        this.loading = true; this.message = '正在加载物理核心…';
        const loadWasm = (): Promise<ArrayBuffer> => new Promise((resolve, reject) => {
            resources.load('billiards-core', JsonAsset, (error, asset) => {
                const payload = asset?.json as { base64?: string } | undefined;
                if (error || typeof payload?.base64 !== 'string') { reject(error ?? new Error('billiards_wasm_missing')); return; }
                try { resolve(Uint8Array.from(atob(payload.base64), byte => byte.charCodeAt(0)).buffer); }
                catch (failure) { reject(failure); }
            });
        });
        const nativeDemo = sys.isNative && (!this.networkConfig ||
            (this.networkConfig.environment === 'test' && this.networkConfig.module === 'billiards'));
        loadMatch(loadWasm, nativeDemo).then(core => {
            this.loading = false;
            if (this.cleaned || !this.isValid) return;
            this.core = core; this.resetLocalCore();
            if (!this.unsupported) { this.readState(); this.readMatch(); this.message = ''; }
            if (this.networkConfig) this.connectNetwork();
            profiler.hideStats(); this.redraw();
            // Only focus a standalone page with no focused host control.
            if (!sys.isNative && document.activeElement === document.body) this.webCanvas?.focus({ preventScroll: true });
            if (sys.isNative) director.once(Director.EVENT_AFTER_DRAW, () => {
                if (!this.cleaned && this.isValid) {
                    this.sceneReadyReached = true; this.logSceneReady();
                    callNativeHost('sceneReady', '()V');
                }
            });
        }).catch(error => {
            this.loading = false;
            if (!this.cleaned && this.isValid) { this.message = `加载失败：${error.message}\n点击“重新加载”重试`; console.error('[practice] load failed', error); }
        });
    }
    private cancelInput(preservePlacementFade = false): void {
        if (!preservePlacementFade || !this.placementFeedback?.fading) this.placementFeedback?.clear();
        this.network?.hideCue?.();
        this.charging = false; this.cancelCharge = false; this.chargeSource = ''; this.touchId = null; this.holdElapsed = 0;
        this.fineAimPointer = null;
        this.tableAimDrag = null;
        for (const key of this.held) this.releasedBeforeReuse.add(key);
        this.held.clear(); this.accumulator = 0;
    }
    private label(name: string, size: number, parent: Node = this.gameplayRoot): Label {
        const n = new Node(name); parent.addChild(n);
        const l = n.addComponent(Label); l.fontSize = size; l.lineHeight = size + 6;
        l.color = new Color(228, 239, 234); return l;
    }
    private readState(): void {
        if (this.core) {
            this.state.set(new Float64Array(this.core.memory.buffer, this.core.practice_state(), 80));
            this.ballPoses = this.core.fullPoses();
        }
    }
    private tablePoint(x: number, y: number): { x: number; y: number } { return worldToTable(x, y, this.scale); }
    private worldPoint(p: Vec3): { x: number; y: number } { return tableToWorld(p.x, p.y - this.tableY, this.scale); }
    private ready(): boolean { return !this.unsupported && !!this.core && this.meta[0] === 1 && !this.core.practice_fault() && (!this.network || this.networkGeometryReady && this.myTurn()); }
    private myTurn(allowPlacementFade = false): boolean {
        const room = this.network?.room;
        return !!this.network && !!room && !this.presentation?.busy && this.network.connection === 'connected' &&
            (!this.network.busy || allowPlacementFade) &&
            (room.phase === 'aim' || room.phase === 'placement') && room.matchId === (this.displayedRoom?.matchId ?? room.matchId) &&
            room.snapshot?.rules.turn === this.network.seat && this.network.seat === this.meta[1] && room.deadlineMs > this.network.serverNow();
    }
    private placing(): boolean { return !this.unsupported && this.meta[0] === 3 && (!this.network || this.networkGeometryReady && this.myTurn()); }
    private inform(text: string, kind: 'error' | 'connection' = 'error'): void {
        this.message = text;
        if (this.nativeOnline) this.progressPrompt?.notify(text, Date.now(), kind);
    }
    private act(kind: string, payload: Parameters<NetworkSession['command']>[1] = {}): void {
        if (kind === 'leave') this.resultFlow.cancelIntent();
        const session = this.network; if (!session) return;
        void session.command(kind, payload).catch(error => { if (!this.cleaned && this.isValid && this.network === session) this.inform(operationMessage(error.message)); });
    }
    private canEndMatch(): boolean {
        const r = this.network?.room;
        if (!r || this.network?.connection !== 'connected' || this.network.busy) return false;
        const captain = r.seats.findIndex((user, index) => !!user && !r.departed?.[index]);
        return captain >= 0 && r.seats[captain] === this.network.userId;
    }
    private connectNetwork(): void {
        if (!this.core || !this.networkConfig) return;
        this.clearResults();
        this.lastGeometryDiagnostic = '';
        this.panel = ''; this.pockets.reset(); this.rotations = this.rotations.map(() => identity()); this.pocketMatchId = ''; this.network?.destroy(); this.presentation?.clear(); this.presentation = undefined; this.displayedRoom = undefined; this.predictionDefect = undefined; this.cancelInput(); this.audio.stop(); this.resetLocalCore(); this.readState();
        this.meta.fill(0); this.meta[4] = -1; this.networkGeometryReady = false; this.power = 0;
        try { this.network = new NetworkSession({ ...this.networkConfig, mode: {
            protocol: 2, physics: this.core.practice_physics_version(), rules: 1, table: this.core.practice_table_version(), simulationId: this.core.simulationId(),
        } }, event => this.networkEvent(event), gameSocketFactory(this.embeddedSDK && sys.platform !== 'OPENHARMONY' ? (globalThis as any).billiardsSDKSocket : undefined),
        Date.now, event => this.operationLog(event)); }
        catch {
            this.operationLog({ event: 'sdk_error', roomId: this.networkConfig.roomId, result: 'error', reason: 'invalid_network_config' });
            this.inform('连接配置无效，请检查宿主设置'); (globalThis as NetworkHost).billiardsNetworkEvent?.({ type: 'error', code: 'invalid_network_config' });
        }
    }
    private networkEvent(event: NetworkEvent): void {
        if (this.cleaned || !this.isValid) return;
        if (this.nativeOnline && this.network && event.type === 'connection') {
            this.progressPrompt.syncContext(this.network.room, this.network.seat, event.state, Date.now());
        }
        if (event.type === 'shot-started') {
            this.audio.prepareShot(`${event.ticket.room.instanceId ?? ''}:${event.ticket.room.matchId}:${event.ticket.operationId}`,
                !!event.ticket.room.snapshot?.rules.breaking, undefined, event.ticket.shot.power);
            this.ensurePresentation().start(event.ticket); return;
        }
        if (event.type === 'shot-rejected') {
            this.audio.stop(false); this.ensurePresentation().rejected(event.operationId); this.pockets.reconcile(this.state, this.ballPoses); return;
        }
        if (event.type === 'state') {
            if (this.networkConfig?.module === 'lobby-probe') { this.emitNetworkHost(event); return; }
            this.ensurePresentation().receive(event.room); return;
        }
        if (event.type === 'result') {
            this.resultFlow.receiveResult(event.result, Date.now());
            if (!this.resultVisible && this.resultFlow.card) this.soundEvents?.presentResult(
                this.resultFlow.card.matchId, this.resultFlow.card.outcome, false);
        }
        if (this.unsupported || event.type === 'connection' && (event.state === 'left' || event.state === 'error')) { this.presentation?.clear(); this.clearResults(); }
        if (event.type === 'connection' && event.state === 'connected') this.drainSDKCommands();
        if (event.type === 'connection') {
            this.cancelInput();
            if (event.state !== 'connected') {
                this.soundEvents?.suspend();
                this.audio.stop(); this.progressPrompt.clearStreak();
                // Same-socket credential renewal also synchronizes the room. An
                // unchanged revision emits no state event to rebuild a baseline.
                if (event.state !== 'synchronizing') this.potStreak.reset();
            }
        }
        if (event.type === 'connection' && event.state === 'reconnecting') this.inform('连接中断，正在尝试恢复', 'connection');
        if (event.type === 'credential-required') this.inform('正在更新登录状态，请稍候', 'connection');
        if (event.type === 'connection' && event.state === 'connected') {
            // A real reconnect may return the cached room revision as well. It
            // is authoritative again here; rebuild an aim baseline after reset.
            if (this.nativeOnline && this.network?.room) this.potStreak.observeRoom(this.network.room,
                this.network.userId, this.network.seat);
            for (const text of ['连接中断，正在尝试恢复', '正在更新登录状态，请稍候']) {
                if (this.message === text) this.message = '';
            }
        }
        if (event.type === 'error' && (event.code === 'unsupported_game_version' || event.code === 'unsupported_server_protocol')) {
            this.unsupported = 'client'; this.unsupportedConfirm = false; this.panel = ''; this.cancelInput(); this.networkGeometryReady = false;
        } else if (event.type === 'error') this.inform(operationMessage(event.code));
        this.emitNetworkHost(event);
    }
    private clearPresentation(): void { this.presentation?.clear(); this.presentation = undefined; this.displayedRoom = undefined; }
    private ensurePresentation(): ShotPresentation {
        if (!this.presentation) this.presentation = new ShotPresentation({
            now: () => this.core?.monotonicNow?.() ?? 0,
            serverNow: () => this.network?.serverNow() ?? 0,
            predictor: () => this.core?.predictor,
            scale: () => this.scale || 1,
            // Camera.screen uses the actual render-window dimensions; no extra DPR multiplication.
            project: (x, y) => {
                const transform = this.tableRoot.getComponent(UITransform)!;
                const point = this.tablePoint(x, y);
                const world = transform.convertToWorldSpaceAR(new Vec3(point.x, point.y, 0));
                return this.node.getComponent(Canvas)!.cameraComponent!.worldToScreen(world);
            },
            viewport: () => {
                const camera = this.node.getComponent(Canvas)!.cameraComponent!;
                return { viewportWidth: camera.camera.width, viewportHeight: camera.camera.height };
            },
            start: () => { this.cancelInput(); this.meta[0] = 2; this.meta[1] = -1; this.networkGeometryReady = false; },
            present: room => this.presentAuthority(room),
            diagnostic: event => this.operationLog({ event: event.event, roomId: this.network?.room?.id,
                matchId: this.network?.room?.matchId, operationId: event.operationId, reason: event.reason,
                params: { presentationMs: event.seconds * 1000, errorM: event.errorM, errorPx: event.errorPx, ...event.metrics, frameGapMs: event.frameGapMs, latencyMs: event.latencyMs,
                    simulationId: this.core?.simulationId?.() } }),
            defect: event => { this.predictionDefect = event; },
            synchronize: () => this.network?.synchronize(),
        });
        return this.presentation;
    }
    private presentAuthority(room: AuthorityRoom): void {
        if (this.cleaned || !this.isValid) return;
        if (this.nativeOnline && this.network) {
            // A queued authority state reaches the screen here, before a new restoration error is raised.
            this.progressPrompt.syncContext(room, this.network.seat, this.network.connection, Date.now());
        }
        const streak = this.nativeOnline && this.network ? this.potStreak.observeRoom(room,
            this.network.userId, this.network.seat) : 0;
        this.displayedRoom = room; this.applyAuthority(room);
        if (!this.unsupported && this.network) this.resultFlow.observe(room, this.network.userId, this.network.seat, Date.now());
        if (!this.potStreak.count || this.unsupported || !this.networkGeometryReady || this.resultFlow.card) this.progressPrompt.clearStreak();
        if (streak >= 2 && !this.unsupported && this.networkGeometryReady && this.resultVisible && !this.panel && !this.resultFlow.card) {
            this.progressPrompt.notifyStreak(streak, Date.now());
        }
        if (this.network) {
            this.soundEvents?.observeRoom(room, this.network.userId, this.network.seat,
                this.soundAudible() && this.networkGeometryReady && !this.resultFlow.card);
            if (room.phase === 'playing' && room.trajectory) {
                this.audio.prepareShot(`${room.instanceId ?? ''}:${room.matchId}:${room.trajectory.operationId}`,
                    this.soundShotBreaking, room.trajectory.frames);
            } else if (room.snapshot) this.soundShotBreaking = room.snapshot.rules.breaking;
            // A background result is consumed silently, never announced on return.
            if (!this.resultVisible && this.resultFlow.card) this.soundEvents?.presentResult(
                this.resultFlow.card.matchId, this.resultFlow.card.outcome, false);
        }
        this.drainSDKCommands(); this.emitNetworkHost({ type: 'state', room });
    }
    private soundAudible(): boolean {
        return this.resultVisible && !this.unsupported && !this.panel && this.audio.audible();
    }
    private emitNetworkHost(event: NetworkEvent): void {
        try { (globalThis as NetworkHost).billiardsNetworkEvent?.(event); } catch { console.warn('[network] host event callback failed'); }
        if (sys.isNative && this.platformBridge.context) {
            // Host events contain room identity/roles but omit the large trajectory and credentials.
            const data = event.type === 'state' ? { type: 'state', room: {
                id: event.room.id, module: this.networkConfig?.module, matchId: event.room.matchId, revision: event.room.revision,
                phase: event.room.phase, seats: event.room.seats, ready: event.room.ready,
                profiles: event.room.profiles,
                participants: event.room.participants, departed: event.room.departed,
                versions: event.room.versions, result: event.room.result,
                turnId: event.room.turnId, operationId: event.room.trajectory?.operationId,
                playbackStartMs: event.room.playbackStartMs, playbackEndMs: event.room.playbackEndMs,
            } } : event;
            callNativeHost('networkChanged', '(Ljava/lang/String;)V', JSON.stringify(this.platformBridge.event(data)));
        }
        if (sys.isNative && event.type === 'state' && this.networkConfig?.module === 'billiards') callNativeHost('matchChanged', '(Ljava/lang/String;)V', JSON.stringify({
            mode: 'online', phase: this.meta[0], turn: this.meta[1], groups: [this.meta[2], this.meta[3]], winner: this.meta[4],
            foul: this.meta[5], outcome: this.meta[6], version: this.meta[8], result: event.room.result,
            roomId: event.room.id, instanceId: event.room.instanceId, userId: this.network?.userId, matchId: event.room.matchId,
        }));
    }
    private logAuthorityGeometry(room: AuthorityRoom, applied: boolean): void {
        if (!this.embeddedSDK || !this.core) return;
        const v = room.versions, geometry = this.tableGeometry;
        // Allowlisted diagnostic only: never serialize the room, profiles or credentials.
        const message = `[Billiards] - room geometry: roomId=${room.id} serverProtocol=${v.protocol} serverPhysics=${v.physics} serverRules=${v.rules} serverTable=${v.table}` +
            ` localPhysics=${this.core.practice_physics_version()} localTable=${this.core.practice_table_version()}` +
            ` renderedTable=${geometry?.[0] ?? 'unavailable'} ballRadius=${geometry?.[3] ?? 'unavailable'}` +
            ` ballDiameterClothRatio=${geometry && geometry[1] > 0 ? 2 * geometry[3] / geometry[1] : 'unavailable'} applied=${applied ? 1 : 0}`;
        if (message === this.lastGeometryDiagnostic) return;
        this.lastGeometryDiagnostic = message;
        console.info(message);
    }
    private applyAuthority(room: AuthorityRoom): void {
        if (!this.core) return;
        const mode = room.versions, nativeDemo = isNativeDemoMode(mode);
        if ((!nativeDemo && (mode.physics !== 5 || mode.table !== 4)) || mode.protocol !== 2 || mode.rules !== 1 ||
            mode.simulationId !== this.core.simulationId()) {
            this.unsupported = 'room'; this.unsupportedConfirm = false; this.panel = ''; this.cancelInput(); this.networkGeometryReady = false;
            this.audio.stop(); return;
        }
        if (this.core.practice_physics_version() !== mode.physics || this.core.practice_table_version() !== mode.table) {
            this.unsupported = 'client'; this.cancelInput(); this.networkGeometryReady = false; return;
        }
        this.unsupported = ''; this.unsupportedConfirm = false;
        const newMatch = room.matchId !== this.pocketMatchId;
        if (newMatch) {
            if (this.core.match_reset_config(mode.physics, mode.table) !== 1) {
                this.logAuthorityGeometry(room, false);
                this.networkGeometryReady = false; this.inform('不支持当前球桌版本，请更新完整 SDK'); return;
            }
            this.refreshGeometry(); this.readState();
        }
        if (newMatch) {
            this.pockets.reset(); this.rotations = this.rotations.map(() => identity()); this.pocketMatchId = room.matchId;
            this.audio.stop(false); this.observedVersion = -1;
            this.angle = Math.PI / 2; this.power = 0; this.wasMoving = false;
        }
        this.cancelInput(true); this.message = ''; this.networkGeometryReady = false;
        const phase = { waiting: 0, aim: 1, playing: 2, placement: 3, finished: 4 }[room.phase], rules = room.snapshot?.rules;
        this.meta.fill(0); this.meta[0] = phase; this.meta[1] = phase === 2 ? -1 : rules?.turn ?? 0;
        this.meta[2] = rules?.group0 ?? 0; this.meta[3] = rules?.group1 ?? 0; this.meta[4] = phase === 4 ? rules?.winner ?? -1 : -1;
        this.meta[5] = rules?.foul ?? 0; this.meta[6] = rules?.outcome ?? 0; this.meta[7] = rules?.breaking ? 1 : 0;
        this.meta[8] = room.revision; this.meta[10] = (room.ready[0] ? 1 : 0) | (room.ready[1] ? 2 : 0); this.shots = room.turnId;
        if (room.phase !== 'playing' && room.snapshot) {
            writePoses(room.snapshot.balls, this.state);
            this.ballPoses = room.snapshot.balls;
            this.networkGeometryReady = this.core.restorePoseSettled(room.snapshot.balls);
            if (!this.networkGeometryReady) this.inform('服务器球位无法恢复，请重新同步');
        } else if (room.phase === 'waiting') this.networkGeometryReady = true;
        this.placement = new Vec3(this.state[0], this.state[1], 0);
        this.topSpin = this.sideSpin = 0;
        this.logAuthorityGeometry(room, true);
    }
    private startLocal(): void {
        if (!this.core || this.meta[0] !== 0) return;
        if (this.network) {
            const r = this.network.room, seat = this.network.seat;
            if (r && seat < 0) { if (r.seats.some(user => !user)) this.act('join'); }
            else if (r) { if (r.ready.every(Boolean) && seat === 0) this.act('start'); else this.act('ready', { ready: !r.ready[seat] }); }
            return;
        }
        if (this.embeddedSDK && !this.sdkLocalTest) {
            this.inform('请先在宿主输入房间 ID');
            return;
        }
        // This page is explicitly a shared-device local match. Keep individual
        // seat readiness available, while offering one clear start action.
        for (let actor = 0; actor < 2; actor++) {
            const result = this.core.match_ready(actor, 1);
            if (result < 0) { this.message = '无法开始，请重新开始对局'; this.readMatch(); return; }
        }
        this.message = ''; this.readMatch();
    }
    private readyState(): ReadyFlowState {
        const room = this.readyRoom();
        if (this.embeddedSDK && !this.sdkLocalTest && !this.networkConfig && !this.network) {
            return { showReady: true, primary: null, primaryLabel: '请先输入房间 ID',
                primaryEnabled: false, secondary: null, secondaryLabel: '', secondaryEnabled: false,
                status: this.core ? '请在宿主输入已开通台球玩法的房间 ID' :
                    this.loading ? '正在加载游戏…' : '游戏加载失败，请重试' };
        }
        const online = !!(this.networkConfig || this.network);
        const localPhases: ReadyPhase[] = ['waiting', 'aim', 'playing', 'placement', 'finished'];
        return readyFlow({
            online, roomPhase: room?.phase ?? (online ? undefined : localPhases[this.meta[0]]),
            seat: room ? this.network?.seat ?? -1 : -1,
            seats: room?.seats ?? ['', ''], ready: room?.ready ?? [false, false],
            connected: this.network?.connection === 'connected', busy: !!this.network?.busy || !!this.presentation?.busy,
            coreReady: !!this.core && !this.core.practice_fault() && !this.unsupported,
            loading: this.loading,
            resultTransition: this.resultFlow.transition,
        });
    }
    private readyRoom(): AuthorityRoom | undefined {
        const connection = this.network?.connection;
        const room = this.displayedRoom ?? this.network?.room;
        return connection === 'left' || connection === 'error' ? undefined : this.presentation?.busy && room ? { ...room, phase: 'playing' } : room;
    }
    private readyPrimary(): void {
        const state = this.readyState();
        if (!state.showReady || !state.primaryEnabled) return;
        const config = this.sdkPrimaryConfig();
        if (config.hide) return;
        if (config.custom) { this.sdkError('CUSTOM_UI_SAMPLE_REQUIRED'); return; }
        this.audio.playEffect('button_confirm');
        switch (state.primary) {
            case 'queueReady': this.message = ''; this.resultFlow.chooseReady(true); this.pumpResults(); break;
            case 'cancelQueuedReady': this.message = ''; this.resultFlow.chooseReady(false); this.pumpResults(); break;
            case 'retryReturn': this.message = ''; this.resultFlow.retry(); this.pumpResults(); break;
            case 'localStart': this.startLocal(); break;
            case 'join': this.act('join'); break;
            case 'ready': this.act('ready', { ready: true }); break;
            case 'cancelReady': this.act('ready', { ready: false }); break;
            case 'start': this.act('start'); break;
        }
    }
    private clearResults(): void {
        this.soundEvents?.reset();
        this.soundShotBreaking = undefined;
        // Replace the flow to fence command promises and history callbacks from a destroyed session.
        this.resultFlow = new ResultFlow(); this.resultScene?.hide();
        this.progressPrompt?.reset();
        this.potStreak.reset();
    }
    private closeResult(prepare: boolean): void {
        if (prepare) {
            if (this.resultFlow.card?.outcome === 'spectator' || (this.network?.seat ?? -1) < 0 || this.sdkPrimaryConfig().hide) return;
            if (this.sdkPrimaryConfig().custom) { this.sdkError('CUSTOM_UI_SAMPLE_REQUIRED'); return; }
        }
        this.audio.playEffect('button_confirm');
        this.resultFlow.dismiss(prepare); this.cancelInput(); this.panel = ''; this.message = '';
        this.pumpResults(); this.queueRedraw();
    }
    private pumpResults(): void {
        const session = this.network, flow = this.resultFlow;
        if (!session || this.unsupported) return;
        const query = flow.takeQuery(session.connection === 'connected', Date.now());
        if (query) session.queryResult(query, () => {
            if (this.network === session && this.resultFlow === flow) flow.queryFailed(Date.now(), query);
        });
        const action = flow.nextAction(session.connection === 'connected', session.busy);
        if (!action) return;
        void session.command(action.kind, action.kind === 'ready' ? { ready: action.ready } : {}).then(() => {
            if (this.network === session && this.resultFlow === flow) session.synchronize();
        }).catch(error => {
            if (this.network === session && this.resultFlow === flow && flow.rejected(action)) this.inform(operationMessage(error.message));
        });
    }
    private readMatch(): void {
        if (!this.core) return;
        if (this.network) {
            this.meta[14] = Math.max(0, ((this.network.room?.deadlineMs ?? 0) - this.network.serverNow()) / 1000); return;
        }
        this.meta.set(new Float64Array(this.core.memory.buffer, this.core.match_meta(), 20));
        this.shots = this.meta[9];
        if (this.observedVersion === this.meta[8]) { this.soundEvents?.tick(this.meta[14], this.soundAudible()); return; }
        this.observedVersion = this.meta[8]; this.cancelInput(true); this.readState();
        this.soundEvents?.observeLocal(this.meta, this.state, this.soundAudible());
        this.placement = new Vec3(this.state[0], this.state[1], 0);
        if (sys.isNative) callNativeHost('matchChanged', '(Ljava/lang/String;)V', JSON.stringify({
            mode: 'local', phase: this.meta[0], turn: this.meta[1], groups: [this.meta[2], this.meta[3]],
            winner: this.meta[4], foul: this.meta[5], outcome: this.meta[6], version: this.meta[8], shots: this.meta[9],
        }));
    }
    private breakPlacementAvailable(): boolean { return this.ready() && openingCuePlacement(this.meta[0], this.meta[7], this.meta[5]); }
    private mayPlaceCue(): boolean { return this.placing() || this.breakPlacementAvailable(); }
    private openingPlacementFeedbackKey(): string {
        const room = this.network?.room;
        return room ? `${room.id}:${room.matchId}:${room.turnId}:${this.meta[1]}` : `local:${this.meta[1]}`;
    }
    private openingPlacementVisible(): boolean {
        if (this.cleaned || !this.resultVisible || this.unsupported || this.panel || this.charging ||
            this.resultFlow?.card || !this.acceptsPointerInput() || !this.core || this.core.practice_fault() ||
            !openingCuePlacement(this.meta[0], this.meta[7], this.meta[5])) return false;
        // A submitted place command may be pending during its visual fade. It
        // does not change ownership; shots and all real eligibility loss hide immediately.
        return !this.network || this.networkGeometryReady && this.myTurn(!!this.placementFeedback?.fading);
    }
    private drawOpeningPlacement(g: Graphics, w: number, h: number, r: number, hasGeometry: boolean): void {
        const feedback = this.placementFeedback;
        if (!hasGeometry || !this.openingPlacementVisible()) { feedback?.clear(); return; }
        if (feedback?.active && this.placementFeedbackKey !== this.openingPlacementFeedbackKey()) feedback.clear();
        const style = OPENING_PLACEMENT_STYLE;
        const lineY = this.tablePoint(0, this.breakPlacementLine).y;
        const area = openingPlacementVisuals(w, h, r, lineY);
        const opacity = feedback?.active ? feedback.opacity(this.core!.monotonicNow()) : 0;
        if (opacity > 0) {
            g.fillColor = new Color(...style.color, opacity * 255);
            g.roundRect(area.x, area.y, area.width, area.height, area.radius); g.fill();
        }
        g.fillColor = new Color(...style.color, style.lineOpacity * 255);
        g.rect(area.x, lineY - area.lineThickness / 2, area.width, area.lineThickness); g.fill();
    }
    private placementHintKey(): string {
        const room = this.network?.room;
        const opportunity = this.meta[0] === 3
            ? `free:${room?.turnId ?? `${this.meta[1]}:${Math.round(this.meta[18] + this.meta[14] * 200)}`}`
            : 'opening';
        return `${room ? `${room.id}:${room.matchId}` : 'local'}:${opportunity}`;
    }
    private dismissPlacementHint(): void {
        this.placementHintDismissedFor = this.placementHintKey();
        if (this.placementHand) this.placementHand.node.active = false;
    }
    private picksOpeningCue(p: Vec3): boolean {
        if (!this.breakPlacementAvailable()) return false;
        const x = (this.state[0]) * this.scale, y = (this.state[1]) * this.scale + this.tableY;
        return Math.hypot(p.x - x, p.y - y) <= Math.max(18, this.visualBallRadius + 8);
    }
    private place(p: Vec3): void {
        let point = { x: p.x / this.scale, y: (p.y - this.tableY) / this.scale };
        if (this.breakPlacementAvailable()) point = clampOpeningCue(point.x, point.y, this.ballRadius, this.clothWidth, this.clothHeight, this.breakPlacementLine);
        this.placement = new Vec3(point.x, point.y, 0);
    }
    private validPlacement(): boolean {
        if (!this.core) return false;
        if (!this.network) return !!this.core.match_can_place(this.placement.x, this.placement.y);
        return (!openingCuePlacement(this.meta[0], this.meta[7], this.meta[5]) || this.placement.y <= this.breakPlacementLine) &&
            this.core.canPlace(this.placement.x, this.placement.y);
    }
    private confirmPlace(): void {
        if (!this.core || !this.mayPlaceCue()) return;
        this.dismissPlacementHint();
        if (this.network) {
            if (!this.validPlacement()) { this.inform('此处不能放白球，请避开其他球、库边和袋口'); return; }
            this.act('place', { placement: { x: this.placement.x, y: this.placement.y } }); return;
        }
        const result = this.core.match_place(this.meta[1], this.meta[8], this.placement.x, this.placement.y);
        if (result === 1) { this.message = ''; this.readMatch(); }
        else this.inform('此处不能放白球，请避开其他球、库边和袋口');
    }
    private exportReplay(): void {
        if (!this.core) return;
        if (this.network) {
            const json = JSON.stringify({ schema: 1, mode: 'authoritative-checkpoint', room: this.network.room, predictionDefect: this.predictionDefect });
            if (sys.isNative) callNativeHost('replayExported', '(Ljava/lang/String;)V', json);
            else { const url = URL.createObjectURL(new Blob([json], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'billiards-checkpoint.json'; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
            this.message = '已导出当前权威局面'; return;
        }
        this.readState(); this.readMatch();
        const count = this.core.match_record_count();
        const operations = Array.from(new Float64Array(this.core.memory.buffer, this.core.match_records(), count * this.core.match_record_stride()));
        const json = JSON.stringify({ schema: 2, physics: this.core.practice_physics_version(), rules: 1, table: this.core.practice_table_version(), mode: 'local', tick: this.meta[18], operations,
            final: { meta: Array.from(this.meta), balls: Array.from(this.state), angular: Array.from(new Float64Array(this.core.memory.buffer, this.core.practice_angular(), 48)) } });
        if (sys.isNative) callNativeHost('replayExported', '(Ljava/lang/String;)V', json);
        else {
            const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
            const a = document.createElement('a'); a.href = url; a.download = `billiards-replay-${Date.now()}.json`; a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        this.message = sys.isNative ? '回放已交给宿主' : '已导出回放';
    }
    private local(event: EventTouch): Vec3 {
        const transform = this.node.getComponent(UITransform)!;
        let local: Vec3;
        const camera = this.node.getComponent(Canvas)?.cameraComponent;
        if (camera) {
            const p = event.getLocation();
            local = transform.convertToNodeSpaceAR(camera.screenToWorld(new Vec3(p.x, p.y, 0)));
        } else {
            const p = event.getUILocation();
            local = transform.convertToNodeSpaceAR(new Vec3(p.x, p.y, 0));
        }
        if (this.sdkViewport) {
            local.x -= this.sdkViewport.offsetX;
            local.y -= this.sdkViewport.offsetY;
        }
        return local;
    }
    private aim(p: Vec3): void {
        if (!this.ready() || this.panel) return;
        const x = p.x / this.scale - this.state[0];
        const y = (p.y - this.tableY) / this.scale - this.state[1];
        if (x * x + y * y > .0001) this.angle = Math.atan2(y, x);
    }
    private targetTap(p: Vec3): void {
        if (!this.ready()) return;
        const x = p.x / this.scale, y = (p.y - this.tableY) / this.scale;
        const own = this.meta[2 + this.meta[1]], first = own === 1 ? 1 : 9;
        const hasOwn = (own === 1 || own === 2) && Array.from({ length: 7 }, (_, i) => first + i).some(id => !!this.state[id * 5 + 4]);
        for (let id = 1; id < 16; id++) {
            const i = id * 5;
            if (id === 8 && (own !== 1 && own !== 2 || hasOwn)) continue;
            if (this.state[i + 4] && Math.hypot(x - this.state[i], y - this.state[i + 1]) <= this.ballRadius &&
                !forbiddenFirstContact(this.state, [0, 0, 0, id], this.meta[1], this.meta.subarray(2, 4))) {
                this.audio.playEffect('click_target_ball'); return;
            }
        }
    }
    private autoAim(): void {
        if (!this.portraitPresentation || !this.ready() || this.panel || !this.acceptsPointerInput()) return;
        const room = this.network?.room;
        if (this.network && (!room?.snapshot || room.phase !== 'aim')) return;
        // Room revisions also change for presence/sync; only a new shot state selects again.
        const key = room ? JSON.stringify([room.id, room.matchId, room.turnId, room.snapshot!.stateVersion, this.meta[1]])
            : `local:${this.meta[8]}:${this.meta[1]}`;
        if (key === this.autoAimKey) return;
        if (this.pressedPointer || this.fineAimPointer || this.charging) return;
        this.autoAimKey = key;
        const core = this.core!;
        const target = nearestVisibleTarget(this.state, this.meta[1], this.meta.subarray(2, 4), (dx, dy) =>
            new Float64Array(core.memory.buffer, core.practice_aim(dx, dy), 4)[3]);
        if (target !== undefined) this.angle = Math.atan2(this.state[target * 5 + 1] - this.state[1], this.state[target * 5] - this.state[0]);
    }
    private dragTableAim(p: Vec3): void {
        const drag = this.tableAimDrag;
        if (!drag) return;
        if (!drag.dragging && Math.hypot(p.x - drag.startX, p.y - drag.startY) <= 10) return;
        drag.dragging = true;
        const cx = (this.state[0]) * this.scale, cy = (this.state[1]) * this.scale + this.tableY;
        const ax = drag.lastX - cx, ay = drag.lastY - cy, bx = p.x - cx, by = p.y - cy;
        const vx = bx - ax, vy = by - ay, length2 = vx * vx + vy * vy;
        const t = length2 > 0 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / length2)) : 0;
        // Crossing or starting inside the cue dead zone rebases without a half-turn jump.
        if (Math.hypot(ax + t * vx, ay + t * vy) > 8) {
            this.angle += Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
            this.queueRedraw();
        }
        drag.lastX = p.x; drag.lastY = p.y;
    }
    private insideTable(p: Vec3): boolean { return Math.abs(p.x) < this.clothWidth * this.scale / 2 && Math.abs(p.y - this.tableY) < this.halfH; }
    private webPoint(e: PointerEvent): GamePointer {
        const rect = this.webCanvas!.getBoundingClientRect();
        const scale = Math.max(.0001, Math.min(rect.width / 390, rect.height / (this.embeddedSDK ? 374 : this.nativeViewportHeight)));
        return { id: e.pointerId, source: e.pointerType === 'mouse' ? 'mouse' : 'touch',
            p: new Vec3((e.clientX - rect.left - rect.width / 2) / scale, (rect.top + rect.height / 2 - e.clientY) / scale, 0) };
    }
    private webDown = (e: PointerEvent): void => {
        if (e.button !== 0) return;
        e.preventDefault(); this.webCanvas?.focus({ preventScroll: true });
        try { this.webCanvas?.setPointerCapture(e.pointerId); } catch { return; }
        this.receiveDown(this.webPoint(e));
    };
    private webMove = (e: PointerEvent): void => { this.moveAt(this.webPoint(e)); };
    private webUp = (e: PointerEvent): void => {
        if (e.button === 0) this.receiveUp(this.webPoint(e));
        if (this.webCanvas?.hasPointerCapture(e.pointerId)) this.webCanvas.releasePointerCapture(e.pointerId);
    };
    private webCancel = (e: PointerEvent): void => {
        if (this.fineAimPointer?.id === e.pointerId) { this.fineAimPointer = null; return; }
        if (this.pressedPointer?.id !== e.pointerId) return;
        this.discardPointer(); this.cancelInput();
    };
    private discardPointer(): void {
        const pointer = this.pressedPointer; this.pressedPointer = null;
        if (pointer && this.webCanvas?.hasPointerCapture(pointer.id)) this.webCanvas.releasePointerCapture(pointer.id);
    }
    private pointerDown(e: EventTouch): void { this.receiveDown({ id: e.getID() ?? 0, p: this.local(e), source: 'touch' }); }
    private pointerMove(e: EventTouch): void { this.moveAt({ id: e.getID() ?? 0, p: this.local(e), source: 'touch' }); }
    private pointerUp(e: EventTouch): void { this.receiveUp({ id: e.getID() ?? 0, p: this.local(e), source: 'touch' }); }
    private pointerCancel(e: EventTouch): void {
        if (this.fineAimPointer?.id === e.getID()) { this.fineAimPointer = null; return; }
        if (this.pressedPointer?.id !== e.getID()) return;
        this.discardPointer(); this.cancelInput();
    }
    private fineAimAvailable(): boolean {
        return this.portraitPresentation && this.layout.dragPower && this.acceptsPointerInput() &&
            !this.resultFlow.card && !this.readyScene?.root?.active && !this.panel && this.ready();
    }
    private insideFineAim(p: Vec3): boolean {
        const l = this.layout;
        return containsControl(p.x, p.y, l.fineAimX, l.fineAimY, l.fineAimTouchWidth, l.fineAimHeight);
    }
    private receiveDown(e: GamePointer): void {
        this.autoAim();
        if (this.fineAimAvailable() && this.insideFineAim(e.p) && !this.fineAimPointer &&
            (!this.pressedPointer || this.chargeSource === 'slider' && this.pressedPointer.id === this.touchId &&
                this.pressedPointer.id !== e.id)) {
            this.fineAimPointer = { id: e.id, lastY: e.p.y, actor: this.meta[1], version: this.meta[8] };
            this.inputMode = 'touch'; this.audio.gesture(); return;
        }
        if (this.pressedPointer) return;
        if (this.fineAimPointer && !(e.source === 'touch' && e.id !== this.fineAimPointer.id &&
            this.layout.dragPower && this.ready() &&
            containsControl(e.p.x, e.p.y, this.layout.cueX, this.layout.cueY, 38, this.layout.cueHeight))) return;
        this.pressedPointer = { id: e.id, source: e.source }; this.inputMode = e.source;
        this.downAt(e);
    }
    private receiveUp(e: GamePointer): void {
        if (this.fineAimPointer?.id === e.id) { this.fineAimPointer = null; return; }
        if (this.pressedPointer?.id !== e.id || this.pressedPointer.source !== e.source) return;
        this.upAt(e); this.discardPointer();
    }
    private currentGesture(): boolean { return this.gestureActor === this.meta[1] && this.gestureVersion === this.meta[8]; }
    /** Returns only the portion of this frame after the long-press threshold. */
    private advanceTableHold(dt: number): number {
        if (this.chargeSource !== 'table-pending') return dt;
        if (this.layout.dragPower) return 0;
        if (!this.ready() || !this.currentGesture() || this.touchId === null) { this.cancelInput(); return 0; }
        const before = this.holdElapsed; this.holdElapsed += dt;
        if (this.holdElapsed + 1e-9 < .35) return 0;
        this.chargeSource = 'table'; this.beginCharge('table');
        return Math.max(0, dt - Math.max(0, .35 - before));
    }
    private setSpin(top: number, side: number): void {
        const norm = Math.max(1, Math.hypot(top, side)); this.topSpin = top / norm; this.sideSpin = side / norm;
    }
    private panelPoint(p: Vec3): Vec3 { return new Vec3(p.x / this.layout.panelScale, (p.y - this.layout.panelY) / this.layout.panelScale, 0); }
    private spinPoint(p: Vec3): void { this.setSpin((p.y - 20) / 65, p.x / 65); }
    private openPanel(panel: typeof this.panel): void {
        this.cancelInput(); this.panel = panel; this.panelActor = this.meta[1]; this.panelVersion = this.meta[8];
    }
    private panelDown(p: Vec3, id: number | null): void {
        if (Math.abs(p.x) > 166 || Math.abs(p.y) > 220 || (p.x > 121 && p.y > 168)) { this.audio.playEffect('button'); this.panel = ''; return; }
        if (this.panel === 'menu') {
            if (Math.abs(p.x) > 144) return;
            if (Math.abs(p.y - 132) < 22) { this.audio.toggle(); this.audio.playEffect('button'); return; }
            if (Math.abs(p.y - 84) < 22) { this.audio.toggleBackground(); this.audio.playEffect('button'); return; }
            if (Math.abs(p.y - 36) < 22) { this.audio.playEffect('button'); this.openPanel('help'); return; }
            if (Math.abs(p.y + 12) < 22) { this.audio.playEffect('button_confirm'); this.exportReplay(); this.panel = ''; return; }
            if (Math.abs(p.y + 60) < 22) { this.audio.playEffect('button'); if (this.network) { this.reset(); this.panel = ''; } else this.openPanel('restart'); return; }
            if (Math.abs(p.y + 108) < 22) {
                if (this.network && this.network.seat < 0) return;
                if (this.network && (this.meta[0] === 0 || this.meta[0] === 4)) { this.audio.playEffect('button_confirm'); this.act('leave'); this.panel = ''; }
                else if (this.meta[0] > 0 && this.meta[0] < 4) { this.audio.playEffect('button'); this.openPanel('resign'); }
                return;
            }
            if (Math.abs(p.y + 156) < 22 && this.canEndMatch()) { this.audio.playEffect('button'); this.openPanel('end_match'); return; }
        } else if (this.panel === 'spin') {
            if (Math.hypot(p.x, p.y - 20) <= 82 && (this.ready() || this.meta[0] === 0)) { this.touchId = id; this.chargeSource = 'spin'; this.spinPoint(p); return; }
            if (Math.abs(p.y + 116) < 24) { this.audio.playEffect('button'); this.setSpin(0, 0); return; }
            if (Math.abs(p.y + 172) < 24) { this.audio.playEffect('button_confirm'); this.panel = ''; }
        } else if (this.panel === 'restart' || this.panel === 'resign' || this.panel === 'end_match') {
            if (Math.abs(p.y + 122) < 25) { this.audio.playEffect('button'); this.panel = ''; return; }
            if (Math.abs(p.y + 66) < 25) {
                const action = this.panel; this.panel = '';
                if (action === 'restart') { this.audio.playEffect('button_confirm'); this.reset(); return; }
                if (action === 'end_match') {
                    if (this.canEndMatch()) { this.audio.playEffect('button_confirm'); this.act('end_match'); }
                    return;
                }
                // A modal must never resign a different player after a timeout/sync.
                if (this.panelVersion !== this.meta[8] || this.panelActor !== this.meta[1]) { this.inform('回合已更新，请重新确认认输'); return; }
                this.audio.playEffect('button_confirm');
                if (this.network) this.act('resign');
                else if (this.core && this.meta[0] > 0 && this.meta[0] < 4) { this.core.match_resign(this.meta[1], this.meta[8]); this.readMatch(); }
            }
        }
    }
    private acceptsPointerInput(): boolean {
        return !this.embeddedSDK || this.sdkViewportWidth > 0 && this.sdkViewportHeight > 0;
    }
    private downAt(e: GamePointer): void {
        if (this.probe) return;
        if (!this.acceptsPointerInput()) return;
        if (this.unsupported) {
            if (this.unsupported === 'room' && this.canEndMatch() && Math.abs(e.p.x) < 148 && Math.abs(e.p.y + 100) < 32) {
                if (this.unsupportedConfirm) { this.unsupportedConfirm = false; this.act('end_match'); }
                else this.unsupportedConfirm = true;
            } else this.unsupportedConfirm = false;
            return;
        }
        this.webCanvas?.focus({ preventScroll: true });
        const p = e.p; this.audio.gesture();
        if (this.resultFlow.card) {
            const hit = this.resultScene?.hit(p.x, p.y);
            if (hit) this.closeResult(hit === 'ready');
            return;
        }
        if (this.readyScene.root.active) {
            const hit = this.readyScene.hit(p.x, p.y);
            if (hit === 'primary') this.readyPrimary();
            else if (hit === 'secondary' && this.readyState().secondaryEnabled) { this.audio.playEffect('button_confirm'); this.act('leave'); }
            else if (hit === 'sound') { this.audio.toggle(); this.audio.playEffect('button'); }
            else if (hit === 'background') { this.audio.toggleBackground(); this.audio.playEffect('button'); }
            else if (hit === 'sync') { this.audio.playEffect('button'); if (this.network) this.network.synchronize(); else if (!this.core) this.loadCore(); }
            else if (hit === 'menu' || hit === 'close') this.audio.playEffect('button');
            if (hit) this.queueRedraw();
            return;
        }
        if (this.touchId !== null || this.charging) return;
        if (this.panel) { this.panelDown(this.panelPoint(p), e.id); return; }
        const l = this.layout;
        if (containsControl(p.x, p.y, l.menuX, l.menuY, l.menuTouchSize, l.menuTouchSize)) { this.audio.playEffect('button'); this.openPanel('menu'); return; }
        if (containsControl(p.x, p.y, l.spinTouchX, l.spinTouchY, l.spinTouchWidth, l.spinTouchHeight) && (this.ready() || this.meta[0] === 0)) { this.audio.playEffect('button'); this.openPanel('spin'); return; }
        if (l.dragPower && this.ready() && containsControl(p.x, p.y, l.cueX, l.cueY, 38, l.cueHeight)) {
            this.touchId = e.id; this.sliderStartY = p.y; this.power = 0; this.beginCharge('slider'); return;
        }
        if (this.primaryVisible() && containsControl(p.x, p.y, l.buttonX, l.buttonY, l.buttonWidth, l.buttonHeight)) {
            if (this.sdkPrimaryConfig().custom) { this.sdkError('CUSTOM_UI_SAMPLE_REQUIRED'); return; }
            if (!this.core) this.loadCore();
            else if (this.meta[0] === 0) this.startLocal();
            else if (this.placing()) this.confirmPlace();
            else if (this.ready()) { this.touchId = e.id; this.beginCharge('button'); }
            else if (this.meta[0] === 4) { if (this.network) { if (this.canRematch()) this.act('rematch'); else if (this.network.room?.seats.every(user => !user)) this.act('join'); } else this.openPanel('restart'); }
            return;
        }
        if (!this.embeddedSDK && this.core && this.meta[0] === 0 && Math.hypot(Math.abs(p.x) - l.playerX, p.y - l.playerY) < 30) {
            const actor = p.x < 0 ? 0 : 1;
            if (this.network) { if (this.network.seat === actor) this.act('ready', { ready: !this.network.room?.ready[actor] }); }
            else { this.core.match_ready(actor, (this.meta[10] & (1 << actor)) ? 0 : 1); this.readMatch(); }
            return;
        }
        if (!this.insideTable(p)) return;
        const openingCue = this.picksOpeningCue(p);
        if (this.placing() || openingCue) {
            this.dismissPlacementHint();
            if (openingCue) {
                this.placementFeedback ??= new CuePlacementFeedback();
                this.placementFeedback.grab(this.core!.monotonicNow());
                this.placementFeedbackKey = this.openingPlacementFeedbackKey();
            }
            this.touchId = e.id; this.chargeSource = 'placement'; this.place(p);
            this.gestureActor = this.meta[1]; this.gestureVersion = this.meta[8]; this.holdAnchor = new Vec3(p.x, p.y, 0); this.placementDragged = false; return;
        }
        if (!this.ready()) return;
        this.touchId = e.id; this.chargeSource = 'table-pending';
        if (this.portraitPresentation) {
            this.tableAimDrag = { startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, dragging: false };
        } else this.aim(p);
        this.holdAnchor = new Vec3(p.x, p.y, 0); this.holdElapsed = 0;
        this.gestureActor = this.meta[1]; this.gestureVersion = this.meta[8];
    }
    private moveAt(e: GamePointer): void {
        if (!this.acceptsPointerInput() || this.resultFlow.card) return;
        const p = e.p;
        const fine = this.fineAimPointer;
        if (fine?.id === e.id) {
            if (!this.fineAimAvailable() || fine.actor !== this.meta[1] || fine.version !== this.meta[8]) {
                this.fineAimPointer = null; return;
            }
            const delta = p.y - fine.lastY; fine.lastY = p.y;
            if (Number.isFinite(delta) && delta !== 0) {
                // Same normalized control motion on each host's design viewport.
                this.angle += delta * FINE_AIM_RADIANS_PER_UNIT;
                this.fineAimScroll = (this.fineAimScroll + delta % 6 + 6) % 6;
                this.audio.aimWheel(delta);
                this.queueRedraw();
            }
            return;
        }
        if (!this.pressedPointer) {
            if (!this.portraitPresentation && e.source === 'mouse' && !this.panel && this.insideTable(p)) {
                this.inputMode = 'mouse';
                if (this.placing()) { this.dismissPlacementHint(); this.place(p); } else this.aim(p);
            }
            return;
        }
        if (this.pressedPointer.id !== e.id || this.pressedPointer.source !== e.source || e.id !== this.touchId) return;
        if (this.chargeSource === 'spin') this.spinPoint(this.panelPoint(p));
        else if (this.chargeSource === 'placement' && this.mayPlaceCue() && this.currentGesture()) {
            this.place(p); if (Math.hypot(p.x - this.holdAnchor.x, p.y - this.holdAnchor.y) > 8) this.placementDragged = true;
        } else if (this.chargeSource === 'table-pending' || this.chargeSource === 'table') {
            // The iOS SDK keeps the touch that began on the cloth, including
            // moves beyond the table or local viewport. Native aiming never
            // auto-charges; system cancellation still ends ownership.
            if ((!this.embeddedSDK && !this.insideTable(p)) || !this.currentGesture() || !this.ready()) {
                this.cancelInput(); return;
            }
            if (this.portraitPresentation) this.dragTableAim(p);
            else this.aim(p);
            if (!this.charging) {
                if (Math.hypot(p.x - this.holdAnchor.x, p.y - this.holdAnchor.y) > 8) {
                    this.holdAnchor = new Vec3(p.x, p.y, 0); this.holdElapsed = 0;
                }
            }
        } else if (this.chargeSource === 'slider') {
            this.dragSlider(p);
        } else if (this.chargeSource === 'button') {
            this.cancelCharge = this.outsideChargeButton(p);
        }
    }
    private primaryVisible(): boolean {
        if (this.sdkPrimaryConfig().hide) return false;
        // Online gameplay uses drag/release for free-ball placement. The ready
        // and result scenes own their actions; local native and H5 keep theirs.
        if (this.nativeOnline && this.core) return false;
        // The embedded action panel is only for waiting/settlement. Free-ball
        // placement keeps its existing drag-and-release confirmation path.
        if (this.embeddedSDK) return !this.core || this.meta[0] === 0 || this.meta[0] === 4;
        return !this.layout.dragPower || !this.core || [0, 3, 4].indexOf(this.meta[0]) >= 0;
    }
    private canRematch(): boolean {
        const n = this.network, r = n?.room;
        return !!n && !!r && n.connection === 'connected' && !n.busy && r.phase === 'finished' && n.seat >= 0 && n.seat === r.seats.findIndex((user, i) => !!user && !r.departed?.[i]);
    }
    private outsideSlider(p: Vec3): boolean {
        const l = this.layout;
        // Capture a full pull from wherever the finger grabbed the cue. The
        // bottom of the artwork is not a cancellation boundary for that drag.
        // Over-pulling saturates at full power on every platform. Keep the
        // deliberate sideways/upward cancel gesture, without a lower boundary.
        return Math.abs(p.x - l.cueX) > 32 || p.y > this.sliderStartY + 24;
    }
    private dragSlider(p: Vec3): void {
        this.cancelCharge = this.outsideSlider(p);
        if (!this.cancelCharge) this.power = Math.max(0, Math.min(1, (this.sliderStartY - p.y) / this.layout.cueTravel));
    }
    private outsideChargeButton(p: Vec3): boolean {
        // MOVE and UP share the original cancel region in relocated button coordinates.
        const l = this.layout;
        const x = (p.x - l.buttonX) * 282 / l.buttonWidth - 38;
        const y = (p.y - l.buttonY) * 60 / l.buttonHeight - 362;
        return y > -309 || y < -413 || x < -189 || x > 110;
    }
    private upAt(e: GamePointer): void {
        if (!this.acceptsPointerInput()) return;
        if (e.id !== this.touchId) return;
        const p = e.p, source = this.chargeSource, drag = this.tableAimDrag;
        this.touchId = null; this.tableAimDrag = null;
        if (source === 'slider') {
            this.dragSlider(p);
            if (this.cancelCharge) this.cancelInput(); else this.shoot();
        } else if (source === 'button') {
            if (this.cancelCharge || this.outsideChargeButton(p)) this.cancelInput();
            else this.shoot();
        } else if (source === 'table') {
            if (this.insideTable(p) && this.currentGesture() && this.ready()) this.shoot();
            else this.cancelInput();
        } else if (source === 'placement') {
            const opening = this.breakPlacementAvailable();
            this.chargeSource = '';
            if (this.currentGesture() && this.mayPlaceCue() && (opening || this.insideTable(p))) {
                if (opening) this.placementFeedback?.release(this.core!.monotonicNow());
                this.place(p);
                if (opening || e.source === 'touch' || !this.placementDragged && Math.hypot(p.x - this.holdAnchor.x, p.y - this.holdAnchor.y) <= 8) this.confirmPlace();
            } else this.placementFeedback?.clear();
        } else {
            this.chargeSource = ''; this.holdElapsed = 0;
            // Only a completed tap may snap the aim. A drag (even one returning
            // to its start), cancellation or stale turn must retain its result.
            if (source === 'table-pending' && this.portraitPresentation &&
                drag && !drag.dragging && Math.hypot(p.x - drag.startX, p.y - drag.startY) <= 10 &&
                this.insideTable(p) && this.currentGesture() && this.ready() &&
                !this.panel && !this.resultFlow.card && !this.readyScene.root.active && !this.unsupported) {
                this.aim(p); this.targetTap(p); this.queueRedraw();
            }
            if (!this.portraitPresentation && source === 'table-pending' && e.source === 'mouse' && this.currentGesture() && this.ready() &&
                Math.hypot(p.x - this.holdAnchor.x, p.y - this.holdAnchor.y) <= 8 && this.insideTable(p) && !this.panel) this.targetTap(p);
        }
    }
    private beginCharge(source: string): void {
        if (!this.ready() || this.panel || this.charging || (this.chargeSource && this.chargeSource !== source)) return;
        this.placementFeedback?.clear();
        this.message = '';
        this.charging = true; this.chargeSource = source; this.chargeActor = this.meta[1]; this.chargeVersion = this.meta[8];
    }
    private shoot(): void {
        if (!this.charging) return;
        this.fineAimPointer = null;
        this.charging = false; this.chargeSource = '';
        if (!this.core) return;
        const shotPower = releasedShotPower(this.power);
        this.cueDrawPower = 0;
        if (shotPower === 0) { this.power = 0; return; }
        if (this.network) {
            if (!this.ready() || this.chargeVersion !== this.meta[8]) return;
            this.audio.playEffect('button_confirm');
            const session = this.network;
            // The command owns the submitted value, including uncertain retries.
            // Only its successful ACK clears the control; syncs never do.
            void session.command('shot', { shot: { dx: Math.cos(this.angle), dy: Math.sin(this.angle), power: shotPower, top: this.topSpin, side: this.sideSpin } }).then(() => {
                if (!this.cleaned && this.isValid && this.network === session) this.power = 0;
            }).catch(error => {
                if (!this.cleaned && this.isValid && this.network === session) this.inform(operationMessage(error.message));
            });
            return;
        }
        const result = this.core.match_shoot_spin(this.chargeActor, this.chargeVersion, Math.cos(this.angle), Math.sin(this.angle), shotPower, this.topSpin, this.sideSpin);
        if (result !== 1) { this.inform(result === -6 ? '记录已满，请导出回放并重新开始' : '出杆未被接受，请等待当前回合'); return; }
        this.audio.playEffect('button_confirm');
        this.power = 0; this.message = ''; this.setSpin(0, 0); this.readMatch();
        console.info(`[practice] shot ${this.shots}, power=${shotPower.toFixed(2)}`);
    }

    private keyDown(e: EventKeyboard): void {
        if (this.probe) return;
        if (this.unsupported) { if (e.keyCode === KeyCode.ESCAPE) this.unsupportedConfirm = false; return; }
        this.audio.gesture();
        if (this.resultFlow.card) {
            if (!this.releasedBeforeReuse.has(e.keyCode)) {
                this.releasedBeforeReuse.add(e.keyCode);
                if (e.keyCode === KeyCode.ESCAPE) this.closeResult(false);
                else if (e.keyCode === KeyCode.ENTER || e.keyCode === KeyCode.SPACE) this.closeResult(true);
            }
            return;
        }
        if (this.readyScene.root.active) {
            if (this.releasedBeforeReuse.has(e.keyCode)) return;
            if (e.keyCode === KeyCode.ESCAPE) { this.readyScene.closeMenu(); this.queueRedraw(); return; }
            if (e.keyCode === KeyCode.KEY_R) {
                if (this.network) this.network.synchronize(); else if (this.core) this.reset(); else this.loadCore();
                return;
            }
            if ((e.keyCode === KeyCode.ENTER || e.keyCode === KeyCode.SPACE) && !this.held.has(e.keyCode)) {
                this.held.add(e.keyCode); this.readyPrimary();
            }
            return;
        }
        if (e.keyCode === KeyCode.ESCAPE) { this.cancelInput(); this.panel = ''; return; }
        if (this.panel || this.releasedBeforeReuse.has(e.keyCode)) return;
        if (e.keyCode === KeyCode.KEY_R) { if (!this.core) this.loadCore(); else if (this.network) this.reset(); else this.openPanel('restart'); return; }
        if (this.held.has(e.keyCode)) return;
        if (this.core && this.meta[0] === 0 && (e.keyCode === KeyCode.ENTER || e.keyCode === KeyCode.SPACE)) {
            this.held.add(e.keyCode); this.startLocal(); return; // Starting never also fires a shot on release.
        }
        this.held.add(e.keyCode);
        if (this.core && !this.charging && (this.ready() || this.meta[0] === 0)) {
            if (e.keyCode === KeyCode.KEY_W) this.setSpin(this.topSpin + .1, this.sideSpin);
            if (e.keyCode === KeyCode.KEY_S) this.setSpin(this.topSpin - .1, this.sideSpin);
            if (e.keyCode === KeyCode.KEY_A) this.setSpin(this.topSpin, this.sideSpin - .1);
            if (e.keyCode === KeyCode.KEY_D) this.setSpin(this.topSpin, this.sideSpin + .1);
            if (e.keyCode === KeyCode.KEY_C) this.setSpin(0, 0);
        }
        if (this.ready()) {
            if (e.keyCode === KeyCode.ARROW_LEFT) this.angle += .025;
            if (e.keyCode === KeyCode.ARROW_RIGHT) this.angle -= .025;
            if (e.keyCode === KeyCode.ARROW_UP) this.power = Math.min(1, this.power + .025);
            if (e.keyCode === KeyCode.ARROW_DOWN) this.power = Math.max(0, this.power - .025);
        }
        if (this.placing()) {
            if ([KeyCode.ARROW_LEFT, KeyCode.ARROW_RIGHT, KeyCode.ARROW_UP, KeyCode.ARROW_DOWN].includes(e.keyCode)) this.dismissPlacementHint();
            if (e.keyCode === KeyCode.ARROW_LEFT) this.placement.x -= .02;
            if (e.keyCode === KeyCode.ARROW_RIGHT) this.placement.x += .02;
            if (e.keyCode === KeyCode.ARROW_UP) this.placement.y += .02;
            if (e.keyCode === KeyCode.ARROW_DOWN) this.placement.y -= .02;
        }
        if (e.keyCode === KeyCode.SPACE && this.meta[0] !== 3) this.beginCharge('keyboard');
    }
    private keyUp(e: EventKeyboard): void {
        if (this.probe) return;
        if (this.resultFlow.card) { this.held.delete(e.keyCode); this.releasedBeforeReuse.delete(e.keyCode); return; }
        if (this.releasedBeforeReuse.delete(e.keyCode)) { this.held.delete(e.keyCode); return; }
        const wasHeld = this.held.has(e.keyCode);
        this.held.delete(e.keyCode);
        if (!this.panel && wasHeld && e.keyCode === KeyCode.SPACE && this.meta[0] === 3) { this.confirmPlace(); return; }
        if (e.keyCode === KeyCode.SPACE && this.chargeSource === 'keyboard') this.shoot();
    }
    private reset(): void {
        if (!this.core) return;
        if (this.network) { this.cancelInput(); this.network.synchronize(); return; }
        this.soundEvents?.reset();
        this.placementHintDismissedFor = '';
        this.autoAimKey = '';
        this.panel = ''; this.pockets.reset(); this.rotations = this.rotations.map(() => identity()); this.audio.stop(); this.cancelInput(); this.resetLocalCore(); this.observedVersion = -1; this.readState(); this.readMatch();
        this.shots = 0; this.angle = Math.PI / 2; this.power = 0; this.setSpin(0, 0);
        this.message = ''; this.wasMoving = false;
        console.info('[practice] reset');
    }
    update(dt: number): void {
        if (this.probe) { this.redraw(); return; }
        if (this.unsupported) { this.redraw(); return; }
        const delta = Math.min(dt, .1);
        const chargeDelta = this.advanceTableHold(delta);
        if (this.ready() && !this.panel) {
            const rotation = (this.held.has(KeyCode.ARROW_LEFT) ? 1 : 0) - (this.held.has(KeyCode.ARROW_RIGHT) ? 1 : 0);
            this.angle += rotation * delta * 1.1;
            const power = (this.held.has(KeyCode.ARROW_UP) ? 1 : 0) - (this.held.has(KeyCode.ARROW_DOWN) ? 1 : 0);
            this.power = Math.max(0, Math.min(1, this.power + power * delta * .5 + (this.charging && this.chargeSource !== 'slider' && !this.cancelCharge ? chargeDelta * .35 : 0)));
        }
        if (this.network && this.meta[0] === 2) {
            const frames = this.presentation?.tick(this.state) ?? [];
            if (this.presentation) this.ballPoses = this.presentation.poses;
            this.audio.authority(frames);
        } else if (!this.network && this.core && this.meta[0] >= 1 && this.meta[0] <= 3) {
            this.accumulator += delta;
            const step = this.core.practice_step_seconds();
            while (this.accumulator >= step) { this.core.match_step(); this.accumulator -= step; }
            this.readState();
        } else this.accumulator = 0;
        this.readMatch();
        this.autoAim();
        const moving = this.meta[0] === 2;
        const cueTarget = this.charging && !this.cancelCharge && this.ready() ? this.power : 0;
        this.cueDrawPower = cueTarget;
        if (this.portraitPresentation && this.network) {
            const visible = this.resultVisible && this.acceptsPointerInput() && this.ready() && !this.panel && this.chargeSource !== 'placement';
            const pullback = cueOffset(this.ballRadius * this.scale, this.cueDrawPower).pullback;
            this.network.publishCue?.(Math.cos(this.angle),Math.sin(this.angle),pullback/this.layout.tableWidth,visible);
        }
        for (const pose of this.ballPoses) this.rotations[pose.id] = pose.rot;
        if (this.wasMoving && !moving) { this.message = ''; console.info('[practice] settled'); }
        this.wasMoving = moving;
        if (this.core) {
            this.pockets.reconcile(this.state, this.ballPoses);
            this.audio.consume(this.core, !!this.meta[7], !!this.network);
        }
        if (this.network) this.soundEvents?.tick(this.meta[14], this.soundAudible() && this.networkGeometryReady && !this.resultFlow.card);
        if (this.core?.practice_fault()) this.message = '计算异常，请按 R 重新摆球';
        this.redraw();
    }
    private queueRedraw(): void { this.unschedule(this.redraw); this.scheduleOnce(this.redraw, 0); }
    private drawGeometryOverlay(g: Graphics, scale: number): void {
        const geometry = this.tableGeometry!;
        g.lineWidth = 1; g.strokeColor = new Color(255, 90, 210, 230);
        for (let i = 0; i < geometry[4]; i++) {
            const j = 8 + i * 4;
            g.moveTo(geometry[j] * scale, geometry[j + 1] * scale);
            g.lineTo(geometry[j + 2] * scale, geometry[j + 3] * scale);
        }
        g.stroke(); g.strokeColor = new Color(255, 230, 70, 240);
        for (let i = 0; i < geometry[5]; i++) {
            const j = 8 + geometry[4] * 4 + i * 8;
            g.circle(geometry[j] * scale, geometry[j + 1] * scale, geometry[j + 2] * scale);
        }
        g.stroke(); g.strokeColor = new Color(120, 255, 170, 220);
        for (const pose of this.ballPoses) if (pose.state <= 2) g.circle(pose.x * scale, pose.y * scale, this.ballRadius * scale);
        g.stroke();
    }
    private drawFineAimWheel(ui: Graphics): void {
        const l = this.layout;
        if (!this.portraitPresentation || !l.dragPower || this.panel) return;
        const x = l.fineAimX, y = l.fineAimY, w = l.fineAimWidth, h = l.fineAimHeight;
        const opacity = this.fineAimAvailable() ? 1 : .48;
        const color = (r: number, g: number, b: number, a = 255): Color => new Color(r, g, b, a * opacity);
        const plate = (width: number, height: number, radius: number, fill: Color): void => {
            ui.fillColor = fill; ui.roundRect(x - width / 2, y - height / 2, width, height, radius); ui.fill();
        };
        // A recessed vertical toothed roller like the reference, not a rotary dial.
        plate(w + 2, h + 4, 6, color(7, 13, 18, 235));
        plate(w, h + 2, 5, color(66, 76, 83));
        plate(w - 4, h - 3, 4, color(18, 27, 33));
        plate(w - 11, h - 12, 3, color(50, 61, 66));
        plate(w - 17, h - 14, 2, color(30, 40, 45));
        ui.fillColor = color(103, 118, 124, 115);
        ui.rect(x - w / 2 + 3, y - h / 2 + 8, 1.3, h - 16); ui.fill();
        ui.fillColor = color(4, 10, 14, 140);
        ui.rect(x + w / 2 - 4.3, y - h / 2 + 8, 1.3, h - 16); ui.fill();
        const travel = h - 16, bottom = y - travel / 2;
        for (let ribY = bottom - 6 + this.fineAimScroll; ribY <= bottom + travel; ribY += 6) {
            if (ribY < bottom + 3 || ribY > bottom + travel - 3) continue;
            ui.fillColor = color(9, 17, 21, 205);
            ui.roundRect(x - 8, ribY - 2.1, 16, 4.2, 1); ui.fill();
            ui.fillColor = color(169, 181, 181, 210);
            ui.roundRect(x - 7, ribY - 1.1, 14, 2.2, .8); ui.fill();
            ui.fillColor = color(228, 233, 226, 95);
            ui.rect(x - 6, ribY + .3, 12, .6); ui.fill();
        }
        ui.fillColor = color(6, 12, 16, 215);
        ui.roundRect(x - 9, y + h / 2 - 7, 18, 3, 1); ui.fill();
        ui.roundRect(x - 9, y - h / 2 + 4, 18, 3, 1); ui.fill();
    }
    private redraw(): void {
        if (this.probe) { this.readyScene.root.active = false; this.gameplayRoot.active = false; this.unsupportedNode.active = false; this.resultScene?.hide(); this.probe.render(); return; }
        if (this.resultFlow.card && this.resultVisible && this.acceptsPointerInput()) {
            this.soundEvents?.presentResult(this.resultFlow.card.matchId, this.resultFlow.card.outcome, this.soundAudible());
            this.cancelInput(); this.panel = ''; this.resultFlow.present(Date.now());
        }
        this.pumpResults();
        const result = this.resultFlow.card, design = view.getDesignResolutionSize?.();
        if (result && !this.unsupported) this.resultScene?.render(result, this.resultFlow.seconds(Date.now()),
            this.sdkViewport?.width ?? design?.width ?? 390, this.sdkViewport?.height ?? design?.height ?? 844,
            result.outcome !== 'spectator' && (this.network?.seat ?? -1) >= 0 && !this.sdkPrimaryConfig().hide);
        else this.resultScene?.hide();
        const waiting = this.readyState();
        const showReady = waiting.showReady && !this.unsupported;
        if (showReady !== this.showingReady) {
            this.cancelInput(); this.panel = ''; this.readyScene.closeMenu(); this.showingReady = showReady;
            // Disabling a Graphics subtree releases its render data in Creator.
            // Force the static table art to be rebuilt after a rematch starts.
            this.backdropKey = '';
            this.powerCue?.invalidate();
            this.readyScene.invalidate();
        }
        this.readyScene.root.active = showReady;
        this.gameplayRoot.active = !waiting.showReady && !this.unsupported;
        if (showReady) {
            this.unsupportedNode.active = false;
            const design = view.getDesignResolutionSize?.();
            this.readyScene.setViewport(this.sdkViewport?.width ?? design?.width ?? 390,
                this.sdkViewport?.height ?? design?.height ?? 844);
            const room = this.readyRoom(), online = this.embeddedSDK || !!(this.network || this.networkConfig);
            const connection = this.network?.connection;
            const status = connection === 'left' ? '已退出房间' : connection === 'error' ? '连接失败，请退出重进'
                : connection === 'credential-required' ? '登录状态已过期，请稍候' : this.resultFlow.noticeText(Date.now()) || this.message || waiting.status;
            const ready: [boolean, boolean] = room?.phase === 'finished' ? [false, false] : room?.ready ?? [!!(this.meta[10] & 1), !!(this.meta[10] & 2)];
            this.readyScene.render({ online, compactHost: this.compactHostPresentation,
                seats: room?.seats ?? (online ? ['', ''] : ['player0', 'player1']),
                ready, profiles: room?.profiles, seat: this.network?.seat ?? -1,
                status,
                primaryLabel: waiting.primaryLabel || (online ? '等待连接' : '开始对局'),
                primaryEnabled: waiting.primaryEnabled,
                primaryVisible: !this.sdkPrimaryConfig().hide,
                secondaryLabel: waiting.secondaryLabel, secondaryEnabled: waiting.secondaryEnabled,
                soundStatus: this.audio.status(), backgroundStatus: this.audio.backgroundStatus() });
            return;
        }
        const l = this.layout;
        this.scale = l.tableWidth / this.clothWidth;
        const s = this.scale, w = this.clothWidth * s, h = this.clothHeight * s, r = this.ballRadius * s, ballR = r;
        this.halfH = h / 2; this.visualBallRadius = ballR;
        // Room values are objects or absent. Avoid nested nullish/negation:
        // the pinned Creator Release export rewrites that combination incorrectly.
        const hasGeometry = !this.unsupported && (!this.networkConfig || !!this.displayedRoom || !!this.network?.room);
        this.tableRoot.active = hasGeometry; this.backdrop.node.active = hasGeometry;
        const g = this.ink, cue = this.cueInk; g.clear(); cue.clear();
        this.tableRoot.setPosition(0, this.tableY); this.backdrop.node.setPosition(0, this.tableY);
        // An empty native Graphics model is skipped by Batcher2d. During that
        // interval Sprite children can consume the parent's transform dirtiness
        // after a viewport change, leaving the model's GPU matrix at its previous
        // origin. Refresh it before cue/aim/free-ball graphics become visible.
        if (this.embeddedSDK) {
            this.ink.model?.updateWorldBound();
            this.cueInk.model?.updateWorldBound();
        }
        const screenW = this.sdkViewport?.renderWidth ?? 390;
        const screenH = this.sdkViewport?.renderHeight ?? (l.dragPower ? this.nativeViewportHeight : 900);
        const backgroundX = -(this.sdkViewport?.offsetX ?? 0);
        const backgroundY = -this.tableY - (this.sdkViewport?.offsetY ?? 0);
        this.drawBackdrop(w, h, r, screenW, screenH, l.dragPower, backgroundY, backgroundX);
        const movingCue = this.chargeSource === 'placement' && this.breakPlacementAvailable();
        if (this.placementHand) {
            const hand = this.placementHand.node;
            hand.active = !!this.placementHandFrame && hasGeometry && !this.panel && this.mayPlaceCue() && !this.charging
                && this.placementHintDismissedFor !== this.placementHintKey();
            if (hand.active) {
                const point = this.meta[0] === 3 ? this.placement : { x: this.state[0], y: this.state[1] };
                const x = (point.x) * s, y = (point.y) * s;
                const direction = x + 54 > w / 2 - r ? -1 : 1;
                hand.setScale(direction, 1, 1);
                hand.setPosition(x + direction * (r + 22), y + 6);
            }
        }
        this.drawOpeningPlacement(g, w, h, r, hasGeometry);
        const localCue = !movingCue && (this.ready() || (!this.network && this.meta[0] === 0));
        const displayed = this.displayedRoom ?? this.network?.room;
        const latest = this.network?.room;
        // The transport may already hold the next turn while the previous shot
        // is still on screen. Never draw that future turn's cue over old balls.
        const cueTurnDisplayed = displayed?.phase === 'aim' && latest?.phase === 'aim' && !this.presentation?.busy &&
            displayed.matchId === latest.matchId && displayed.revision === latest.revision && displayed.turnId === latest.turnId;
        const remoteCue = !movingCue && this.portraitPresentation && this.meta[0] === 1 && hasGeometry && !localCue && cueTurnDisplayed ? this.network?.cuePose : undefined;
        if (this.core && !this.panel && (localCue || remoteCue)) {
            const dx = remoteCue?.dx ?? Math.cos(this.angle), dy = remoteCue?.dy ?? Math.sin(this.angle);
            const cx = (this.state[0]) * s, cy = (this.state[1]) * s;
            if (localCue) {
                const result = new Float64Array(this.core.memory.buffer, this.core.practice_aim(dx, dy), 4);
                g.strokeColor = this.portraitPresentation ? new Color(255, 255, 255, 240) : new Color(213, 239, 238, 180);
                const aimRingWidth = this.portraitPresentation ? 2 * r * .12 : 1;
                g.lineWidth = aimRingWidth;
                const length = result[2] * s;
                if (!this.sdkConfig.ui?.auxiliary?.hide) {
                    const hitX = (result[0]) * s, hitY = (result[1]) * s;
                    const forbidden = this.ready() && forbiddenFirstContact(this.state, result, this.meta[1], this.meta.subarray(2, 4));
                    if (this.portraitPresentation) {
                        if (length > r) { g.moveTo(cx + dx * r, cy + dy * r); g.lineTo(cx + dx * length, cy + dy * length); }
                    } else for (let t = r; t < length; t += 9) { g.moveTo(cx + dx * t, cy + dy * t); g.lineTo(cx + dx * Math.min(length, t + 4), cy + dy * Math.min(length, t + 4)); }
                    g.stroke();
                    if (forbidden) {
                        // Reuse the normal white impact ring's exact geometry. Only
                        // color and the prohibition slash distinguish this marker.
                        const slash = r * .69;
                        g.strokeColor = new Color().fromHEX('#EA4354'); g.lineWidth = aimRingWidth;
                        g.circle(hitX, hitY, r); g.stroke();
                        g.moveTo(hitX - slash, hitY + slash); g.lineTo(hitX + slash, hitY - slash); g.stroke();
                    } else {
                        g.circle(hitX, hitY, r); g.stroke();
                        const guide = this.portraitPresentation && this.ready() && this.tableGeometry ? targetGuide(this.state, result, this.tableGeometry) : undefined;
                        if (guide) { g.moveTo((guide.x1) * s, (guide.y1) * s); g.lineTo((guide.x2) * s, (guide.y2) * s); g.stroke(); }
                    }
                }
            }
            // Preserve a full 55% table-length cue model; clip at the HUD boundary.
            const pullback = remoteCue ? remoteCue.pullback * w : cueOffset(ballR, this.cueDrawPower).pullback;
            const tip = cueOffset(ballR, 0).base + pullback, end = tip + h * .55;
            let limit = end;
            const clampRay = (v: number, d: number, lo: number, hi: number): void => {
                if (d > .000001) limit = Math.min(limit, (v - lo) / d);
                else if (d < -.000001) limit = Math.min(limit, (v - hi) / d);
            };
            if (this.sdkViewport) {
                // The playable region fixes the table layout; the larger Metal
                // surface is the actual cue drawing boundary in table coordinates.
                clampRay(cx, dx, -screenW / 2 - this.sdkViewport.offsetX + 3,
                    screenW / 2 - this.sdkViewport.offsetX - 3);
                clampRay(cy, dy, -screenH / 2 - this.sdkViewport.offsetY - this.tableY + 3,
                    screenH / 2 - this.sdkViewport.offsetY - this.tableY - 3);
            } else if (l.dragPower) {
                clampRay(cx, dx, -screenW / 2 + 3, screenW / 2 - 3);
                clampRay(cy, dy, -screenH / 2 - this.tableY + 3, screenH / 2 - this.tableY - 3);
            } else {
                const cueScale = l.tableWidth / STANDARD_LAYOUT.tableWidth;
                clampRay(cx, dx, -182 * cueScale, 182 * cueScale); clampRay(cy, dy, -268 * cueScale, 258 * cueScale);
            }
            const segment = (a: number, b: number, width: number, hex: string): void => {
                b = Math.min(b, limit); if (b <= a) return;
                cue.strokeColor = new Color().fromHEX(hex); cue.lineWidth = width;
                cue.moveTo(cx - dx * a, cy - dy * a); cue.lineTo(cx - dx * b, cy - dy * b); cue.stroke();
            };
            segment(tip, end, 5, '#A97948'); segment(tip, end, 3.4, '#ECD0A0');
            segment(tip + 3, end - 68, 1.1, '#FFF0CF'); segment(end - 65, end, 6, '#283646');
            segment(end - 69, end - 65, 5, '#C8C6AC'); segment(tip, tip + 3, 3, '#89D8E7');
        }
        for (let i = 0; i < 16; i++) {
            const n = this.numbers[i]; n.node.active = !this.panel && hasGeometry && !!this.ballPoses[i] && ballVisible(this.ballPoses[i]) && !(i === 0 && (this.meta[0] === 3 || movingCue));
            const visible = n.node.active;
            if (!visible) { this.ballSurface?.draw(i, 0, 0, ballR, this.rotations[i], false); continue; }
            const x = (this.state[i * 5]) * s, y = (this.state[i * 5 + 1]) * s;
            if (this.ballSurface?.ready) {
                this.ballSurface.draw(i, x, y, ballR, this.rotations[i], true, 1, this.tableGeometry ? pocketClip(this.ballPoses[i], this.tableGeometry, s) : undefined);
                const pose = numberPose(this.rotations[i]);
                n.node.active = i > 0 && pose.facing > .42;
                n.fontSize = ballR * (i >= 10 ? .74 : .92); n.lineHeight = ballR * 1.1;
                n.isBold = true; n.overflow = Label.Overflow.SHRINK;
                n.node.getComponent(UITransform)!.setContentSize(ballR * 1.08, ballR * 1.1);
                this.ballSurface.placeNumber(i, n.node, x + pose.x * ballR, y + pose.y * ballR);
                n.node.setScale(1, pose.facing, 1); n.node.angle = pose.angle;
                continue;
            }
            drawBall(g, x, y, ballR, i, 255, l.readableBallNumbers ? .72 : .43);
            // A larger high-contrast number disc keeps 10–15 inside their ball.
            // Only artwork grows; the shared core still owns collision geometry.
            n.fontSize = l.readableBallNumbers ? ballR * (i >= 10 ? 1.12 : 1.4) : Math.max(6.2, ballR * .88);
            n.lineHeight = l.readableBallNumbers ? n.fontSize + 1 : ballR * 1.1;
            n.isBold = l.readableBallNumbers;
            if (l.readableBallNumbers) {
                n.overflow = Label.Overflow.SHRINK;
                n.node.getComponent(UITransform)!.setContentSize(ballR * 1.6, ballR * 2);
            }
            n.node.setPosition(x, y);
        }
        if (this.core && (this.meta[0] === 3 || movingCue)) {
            const x = (this.placement.x) * s, y = (this.placement.y) * s;
            const valid = this.validPlacement();
            if (this.ballSurface?.ready) this.ballSurface.draw(0, x, y, ballR, this.rotations[0], !this.panel, .85);
            else drawBall(g, x, y, ballR, 0, 190);
            g.strokeColor = valid ? new Color(157, 239, 200) : new Color(248, 122, 110);
            g.lineWidth = 1.5; g.circle(x, y, ballR + 8); g.stroke();
        }
        if (this.geometryInk) {
            this.geometryInk.clear();
            this.geometryInk.node.active = this.geometryOverlay && !!this.tableGeometry && !this.panel;
            if (this.geometryInk.node.active) this.drawGeometryOverlay(this.geometryInk, s);
        }
        const ui = this.uiInk; ui.clear();
        const panelScale = this.panel ? l.panelScale : 1, panelY = this.panel ? l.panelY : 0;
        ui.node.setScale(panelScale, panelScale, 1); ui.node.setPosition(0, panelY);
        const box = (x: number, y: number, width: number, height: number, fill: string, radius = 10): void => {
            ui.fillColor = new Color().fromHEX(fill); ui.roundRect(x - width / 2, y - height / 2, width, height, radius); ui.fill();
        };
        const set = (label: Label, value: string, x: number, y: number, width = 360, height = 46, font = label.fontSize, color = '#E7EFF6'): void => {
            label.string = value; label.fontSize = font; label.lineHeight = font + 5; label.color = new Color().fromHEX(color);
            label.overflow = Label.Overflow.SHRINK; label.enableWrapText = true;
            label.node.getComponent(UITransform)!.setContentSize(width, height);
            const isPanel = this.panelLabels.indexOf(label) >= 0;
            const scale = isPanel ? panelScale : 1;
            label.node.setScale(scale, scale, 1); label.node.setPosition(x * scale, y * scale + (isPanel ? panelY : 0));
        };
        // Overlay graphics only draws controls, never an invisible input-blocking node.
        const actorName = (actor: number): string => {
            const seat = (this.displayedRoom ?? this.network?.room)?.seats[actor];
            if (!this.network) return `玩家 ${actor + 1}`;
            if (!seat) return '等待入座';
            const name = (this.displayedRoom ?? this.network.room)?.profiles?.[actor]?.nickname || seat;
            return actor === this.network.seat ? `你 · ${name}` : name;
        };
        for (let actor = 0; actor < 2; actor++) {
            const x = actor ? l.playerX : -l.playerX, active = this.meta[0] > 0 && this.meta[0] < 4 && this.meta[1] === actor;
            const compact = l.playerScale < 1;
            const ringRadius = compact ? 20 : 25 * l.playerScale;
            const portraitDiameter = compact ? 35 : 38 * l.playerScale;
            ui.fillColor = new Color().fromHEX('#172432'); ui.circle(x, l.playerY, ringRadius); ui.fill();
            ui.strokeColor = new Color(110, 137, 151, 180); ui.lineWidth = compact ? 2.6 : 2;
            ui.circle(x, l.playerY, ringRadius - 1.5); ui.stroke();
            if (active) {
                const remaining = Math.max(0, Math.min(1, this.meta[14] / 30));
                ui.strokeColor = new Color().fromHEX(remaining < .2 ? '#F2C866' : '#78DBA6');
                ui.lineWidth = compact ? 3.2 : 3;
                ui.arc(x, l.playerY, ringRadius - 1.5, Math.PI / 2, Math.PI / 2 + Math.PI * 2 * remaining, false); ui.stroke();
            }
            const group = this.meta[actor + 2];
            let remaining = 0;
            for (let j = 0; j < 7; j++) { const id = (group === 2 ? 9 : 1) + j; if (this.state[id * 5 + 4]) remaining++; }
            const occupied = !this.network || !!(this.displayedRoom ?? this.network.room)?.seats[actor];
            const detail = !occupied ? '空座位' : (this.displayedRoom ?? this.network?.room)?.departed?.[actor] ? '已离开' : this.meta[0] === 0 ? this.meta[10] & (1 << actor) ? '已准备' : !this.network || this.network.seat === actor ? '点击准备' : '等待准备' : group ? `${group === 1 ? '全色' : '花色'} ${remaining}` : '开放球桌';
            set(this.playerAvatars[actor], `${actor + 1}`, x, l.playerY + 1, portraitDiameter, portraitDiameter,
                compact ? 18 : 16 * l.playerScale, active ? '#D9FFF0' : '#D3DEE8');
            const portrait = this.portraits?.show(actor, (this.displayedRoom ?? this.network?.room)?.profiles?.[actor]?.avatarUrl || '', x, l.playerY,
                portraitDiameter, !this.panel);
            if (portrait) this.playerAvatars[actor].string = '';
            if (compact) {
                const name = Array.from(actorName(actor));
                set(this.playerDetails[actor], name.length > 6 ? `${name.slice(0, 5).join('')}…` : name.join(''),
                    x, l.playerY - 30, 45, 17, 10.5, active ? '#E0FFF0' : '#D5DFE8');
            } else {
                box(x, l.playerY - 38 * l.playerScale, 59 * l.playerScale, 38 * l.playerScale, active ? '#17362F' : '#172432', 9);
                set(this.playerDetails[actor], `${actorName(actor)}\n${detail}`, x, l.playerY - 37 * l.playerScale,
                    55 * l.playerScale, 35 * l.playerScale, 10.5 * Math.sqrt(l.playerScale), active ? '#D2F8E5' : '#B8C8D6');
            }
            this.playerClocks[actor].string = '';
            this.playerClocks[actor].node.active = false;
            for (let slot = 0; slot < 7; slot++) {
                const label = this.groupNumbers[actor * 7 + slot];
                const visible = !this.panel && compact;
                label.node.active = visible;
                if (!visible) { this.hudBalls?.setSlot(actor * 7 + slot, 0, x, 0, 20, false, false); continue; }
                const id = group === 1 ? slot + 1 : group === 2 ? slot + 9 : 0;
                const present = id > 0 && !!this.state[id * 5 + 4], y = this.sdkViewport ? this.sdkViewport.groupY - slot * this.sdkViewport.groupStep : l.playerY - 62 - slot * 24;
                const drawn = this.hudBalls?.setSlot(actor * 7 + slot, id, x, y, 20, visible, present) ?? false;
                if (!drawn) {
                    ui.fillColor = new Color(9, 17, 24, 210); ui.circle(x, y, 10); ui.fill();
                    ui.strokeColor = new Color(133, 154, 163, 100); ui.lineWidth = .7; ui.circle(x, y, 10); ui.stroke();
                }
                set(label, present ? String(id) : '', x, y, 15, 16, 8.5, '#DCE7E9');
                label.node.active = !drawn;
            }
        }
        const trayY = this.sdkViewport?.trayY ?? (this.tableY - this.halfH - w * tableRailRatio(this.tableGeometry?.[0] ?? 2) - 16);
        const trayWidth = this.sdkViewport?.trayWidth ?? w * (1 + 2 * tableRailRatio(this.tableGeometry?.[0] ?? 2)) - 12;
        const trayScale = Math.min(1, (trayWidth - 8) / 238);
        const pocketDiameter = 14 * trayScale, pocketStep = 16 * trayScale;
        if (l.playerScale < 1 && !this.panel) {
            box(0, trayY, trayWidth + 6, 20, '#66716F', 9);
            box(0, trayY, trayWidth + 3, 17, '#1A2022', 8);
            box(0, trayY, trayWidth, 13, '#090E12', 6);
        }
        for (let slot = 0; slot < this.pocketNumbers.length; slot++) {
            const label = this.pocketNumbers[slot], id = this.pockets.balls[slot];
            const visible = l.playerScale < 1 && !this.panel && id !== undefined;
            const x = trayWidth / 2 - 4 - pocketDiameter / 2 - slot * pocketStep;
            const drawn = this.hudBalls?.setSlot(HudBallArt.SIDE_SLOTS + slot, id ?? 0, x, trayY,
                pocketDiameter, visible, visible) ?? false;
            label.node.active = visible && !drawn;
            if (!label.node.active) continue;
            ui.fillColor = new Color(9, 17, 24, 230); ui.circle(x, trayY, pocketDiameter / 2); ui.fill();
            set(label, String(id), x, trayY, 11 * trayScale, 13 * trayScale, 7 * trayScale, '#DCE7E9');
        }
        ui.fillColor = new Color().fromHEX('#1A2939'); ui.circle(l.menuX, l.menuY, 17); ui.fill();
        ui.strokeColor = new Color(130, 148, 160, 180); ui.lineWidth = 1; ui.circle(l.menuX, l.menuY, 17); ui.stroke();
        ui.fillColor = new Color().fromHEX('#D8E1E6');
        for (const offset of [-5.5, 0, 5.5]) { ui.roundRect(l.menuX - 7.5, l.menuY + offset - 1.1, 15, 2.2, 1.1); ui.fill(); }
        this.menuText.string = '';
        const phase = this.meta[0], actor = actorName(this.meta[1]);
        const nativeOnline = this.nativeOnline;
        const progress = nativeOnline ? this.progressPrompt.observe((this.displayedRoom ?? this.network?.room),
            this.network?.seat ?? -1, this.network?.connection ?? 'connecting', Date.now()) : '';
        let status = !this.core ? this.message : phase === 0 ? '准备好后，开始对局' : phase === 2 ? '球在运动 · 请等待停稳' : phase === 3 ? `${foulReason(this.meta[5])}\n${actor}获得自由球` : phase === 4 ? `${actorName(this.meta[4])}获胜\n${this.meta[6] === 6 ? '对手认输' : this.meta[6] === 5 ? '黑八违规' : '合法打进黑八'}` : `${actor}出杆 · ${this.meta[7] ? '开球' : '瞄准后蓄力'}`;
        const resultRoom = this.displayedRoom ?? this.network?.room;
        if (phase === 4 && resultRoom && this.network) status = resultText(resultRoom, this.network.userId);
        if (this.network && this.network.connection !== 'connected') {
            const labels: Record<string, string> = { connecting: '正在连接', authenticating: '正在验证身份', synchronizing: '正在同步对局', reconnecting: '连接中断 · 正在恢复', 'credential-required': '正在更新登录状态', left: '已离开对局', error: '连接异常 · 请重新进入' };
            status = labels[this.network.connection] || '等待连接';
        }
        if (this.core && this.message) status = this.message;
        const essentialStatus = !this.core || phase === 3 || phase === 4 || !!this.message || !!this.network && this.network.connection !== 'connected';
        if (nativeOnline) {
            set(this.status, progress, 0, this.tableY, Math.min(this.sdkViewport?.statusWidth ?? l.tableWidth - 12, l.tableWidth - 12),
                this.sdkViewport ? 26 : 34, this.sdkViewport ? 15 : 18, '#FFD45C');
            this.status.isBold = true;
        } else {
            set(this.status, status, 0, l.statusY, this.sdkViewport ? this.sdkViewport.statusWidth - 12 : l.dragPower ? 206 : 254, this.sdkViewport ? 24 : l.dragPower ? 28 : 40, l.dragPower ? 10 : 12, '#C5D5E1');
            this.status.isBold = false;
        }
        if (l.dragPower) {
            set(this.powerText, '', l.cueX, l.cueY, 40, 20, 8);
            set(this.powerValue, this.ready() && this.cancelCharge ? '取消' : '', l.cueX, l.cueY - l.cueHeight / 2 - 10, 40, 20, 9);
            this.powerCue?.draw(l.cueX, l.cueY, l.cueHeight, this.cueDrawPower, this.ready() && !this.panel, this.cancelCharge);
        } else {
        set(this.powerText, '击球力度', l.powerX, l.powerY, 72 * l.playerScale, 28, 12 * Math.sqrt(l.playerScale), '#ACBECD');
        set(this.powerValue, `${Math.floor(this.power * 100)}%`, l.powerValueX, l.powerValueY, 52, 28, 16);
        box(l.powerBarX, l.powerBarY, l.powerBarWidth, 7, '#2A3C4B', 3);
        if (this.power > 0) { const width = l.powerBarWidth * this.power; box(l.powerBarX - l.powerBarWidth / 2 + width / 2, l.powerBarY, width, 7, '#B5EFCF', Math.min(3, width / 2)); }
        }
        const available = !this.network || this.network.connection === 'connected' && !this.network.busy;
        const actionable = this.core && available && (phase === 0 && (!this.network || this.network.seat >= 0 || (this.displayedRoom ?? this.network.room)?.seats.some(user => !user)) || this.ready() || this.placing() || phase === 4 && (!this.network || this.canRematch() || (this.displayedRoom ?? this.network.room)?.seats.every(user => !user)));
        if (this.primaryVisible()) box(l.buttonX, l.buttonY, l.buttonWidth, l.buttonHeight, this.cancelCharge ? '#C58A7B' : actionable ? '#B5EFCF' : '#263B45', 14);
        let button = !this.core ? this.loading ? '正在加载…' : '重新加载' : phase === 0 ? '开始对局' : phase === 3 ? this.placing() ? '确认白球位置' : '等待对手放球' : this.ready() ? this.charging ? this.cancelCharge ? '松开取消' : '蓄力中，松开出杆' : '按住蓄力' : phase === 4 ? this.network ? '本局结束' : '再来一局' : '等待停稳';
        if (this.network) button = this.network.busy ? '等待服务器确认' : this.network.connection !== 'connected' ? '等待连接' : phase === 0 ? this.network.seat < 0 ? (this.displayedRoom ?? this.network.room)?.seats.some(user => !user) ? '加入游戏' : '座位已满 · 观战中' : (this.displayedRoom ?? this.network.room)?.ready.every(Boolean) && this.network.seat === 0 ? '开始对局' : (this.displayedRoom ?? this.network.room)?.ready[this.network.seat] ? '取消准备' : '准备' : this.network.seat < 0 ? '观战中' : phase === 1 && !this.ready() ? '等待对手出杆' : button;
        if (this.network?.connection === 'connected' && phase === 4 && !this.network.busy) button = this.canRematch() ? '再来一局' : (this.displayedRoom ?? this.network.room)?.seats.every(user => !user) ? '加入新一局' : '等待队长重开';
        set(this.shootText, button, l.buttonX, l.buttonY + (this.sdkViewport ? 5 : 9), l.buttonWidth - 7, this.sdkViewport ? 14 : 27, l.buttonFont, actionable ? '#15392D' : '#A8BCC8');
        const help = this.network ? onlineHelp((this.displayedRoom ?? this.network.room), this.network.seat, this.network.connection, this.network.busy, this.portraitPresentation || this.inputMode === 'touch', l.dragPower) : phase === 0 ? sys.isNative ? '点击开始本地对局' : '点击开始 · 回车 / 空格也可开始' : phase === 3 ? this.inputMode === 'mouse' ? '移动白球 · 左键单击确认' : '拖动白球 · 松手确认位置' : phase === 4 ? '打开菜单可导出回放' : this.breakPlacementAvailable() ? '开球前可拖动白球 · 松手确认 · 限横线近端区域' : this.ready() ? '点击／拖动瞄准 · 下拉左侧力度条出杆' : '回合继续计时';
        set(this.help, this.charging ? this.cancelCharge ? '移回继续蓄力' : l.dragPower ? '上下拖动调力 · 松手出杆' : this.chargeSource === 'table' ? '拖动继续瞄准 · 移出球桌取消' : '方向键可转向 · 上滑取消' : help, l.buttonX, l.buttonY - (this.sdkViewport ? 7 : l.buttonHeight === 60 ? 14 : 9), l.buttonWidth - 7, this.sdkViewport ? 12 : 22, l.helpFont, actionable ? '#426456' : '#9BACBA');
        ui.fillColor = new Color().fromHEX('#1A2937'); ui.circle(l.spinX, l.spinY, 19); ui.fill();
        ui.fillColor = new Color(225, 231, 228); ui.circle(l.spinX, l.spinY, l.spinRadius); ui.fill();
        ui.fillColor = new Color(255, 255, 255, 110); ui.ellipse(l.spinX - 3, l.spinY + 4, 4, 2); ui.fill();
        ui.fillColor = new Color(205, 113, 95); ui.circle(l.spinX + this.sideSpin * l.spinRadius * .7,
            l.spinY + this.topSpin * l.spinRadius * .7, 3); ui.fill();
        this.drawFineAimWheel(ui);
        this.spinCaption.string = ''; this.spinValue.string = '';
        for (const label of [this.soundText, this.resetText, this.resignText, this.replayText, this.spinReset]) label.string = '';
        for (const label of this.panelLabels) label.string = '';
        if (this.panel) {
            ui.fillColor = new Color(4, 9, 17, 215);
            ui.rect((-screenW / 2 - (this.sdkViewport?.offsetX ?? 0)) / panelScale,
                (-screenH / 2 - (this.sdkViewport?.offsetY ?? 0) - panelY) / panelScale,
                screenW / panelScale, screenH / panelScale); ui.fill();
            box(0, 0, 332, 440, '#182839', 18);
            const titles = { menu: '对局菜单', spin: '调整杆法', help: '操作说明', restart: '重新开始对局？', resign: '确认认输？', end_match: '结束本局？' };
            set(this.panelLabels[0], titles[this.panel], 0, 188, 245, 35, 18); set(this.panelLabels[8], '×', 141, 188, 44, 44, 24);
            if (this.panel === 'menu') {
                const rows = [this.audio.status(), this.audio.backgroundStatus(), '操作说明', this.network ? '导出对局快照' : '导出回放', this.network ? '重新同步' : '重新开始', this.network ? this.network.seat < 0 ? '' : phase === 0 || phase === 4 ? '离开座位' : '认输' : phase > 0 && phase < 4 ? '认输' : '', this.canEndMatch() ? '结束本局' : ''];
                rows.forEach((name, i) => { if (!name) return; box(0, 132 - i * 48, 288, 44, '#24394B', 9); set(this.panelLabels[i + 1], name, 0, 132 - i * 48, 280, 40, 14); });
            } else if (this.panel === 'spin') {
                set(this.panelLabels[1], '拖动触点调整高低杆与侧旋', 0, 135, 292, 36, 13, '#A9C1D2');
                ui.fillColor = new Color(233, 237, 231); ui.circle(0, 20, 80); ui.fill(); ui.strokeColor = new Color(162, 178, 182); ui.lineWidth = 1;
                ui.moveTo(-65, 20); ui.lineTo(65, 20); ui.moveTo(0, -45); ui.lineTo(0, 85); ui.stroke();
                ui.fillColor = new Color(205, 113, 95); ui.circle(this.sideSpin * 65, 20 + this.topSpin * 65, 7); ui.fill();
                set(this.panelLabels[2], `${this.topSpin >= 0 ? '高杆' : '低杆'} ${Math.round(Math.abs(this.topSpin) * 100)}% · ${this.sideSpin >= 0 ? '右旋' : '左旋'} ${Math.round(Math.abs(this.sideSpin) * 100)}%`, 0, -80, 280, 32, 13);
                box(0, -116, 288, 44, '#283F50'); set(this.panelLabels[3], '恢复中杆', 0, -116, 280, 40, 14);
                box(0, -172, 288, 44, '#B5EFCF'); set(this.panelLabels[4], '完成', 0, -172, 280, 40, 14, '#16392D');
            } else if (this.panel === 'help') {
                set(this.panelLabels[1], l.dragPower ? '轻点球桌：松手后瞄准\n拖动球桌：调整方向\n左侧球杆向下拖动：调整力度\n松手：以当前方向出杆\n拖回起点：归零\n横向移出球杆区域：取消\n开球摆球：拖白球至横线近端\n自由球：拖动白球后松手确认\n杆法：点击右侧白球调整' : '鼠标移动 / 手指拖动：瞄准\n球桌内停住长按 350ms：蓄力\n蓄力中仍可拖动或按 ← → 转向\n松开时以球杆最后方向出杆\n按钮 / 空格：立即蓄力，松开出杆\n移出球桌 / Esc：取消球桌蓄力\n↑ ↓：力度微调   W S / A D：杆法\n自由球：鼠标单击 / 触屏松手确认\n开球摆球：拖白球至横线近端', 0, 12, 298, 310, 14, '#C6D8E6');
            } else {
                set(this.panelLabels[1], this.panel === 'restart' ? '当前对局进度将被清空。\n确定要重新开始吗？' : this.panel === 'end_match' ? '本局将结束，双方重新准备。\n房间玩法仍保持开启。' : '认输后本局立即结束。\n确定要认输吗？', 0, 61, 294, 90, 15);
                box(0, -66, 288, 46, '#B5EFCF'); set(this.panelLabels[2], this.panel === 'restart' ? '确认重新开始' : this.panel === 'end_match' ? '确认结束本局' : '确认认输', 0, -66, 280, 44, 15, '#183B2F');
                box(0, -122, 288, 46, '#293F51'); set(this.panelLabels[3], '继续对局', 0, -122, 280, 44, 15);
            }
        }
        for (const label of [this.menuText, this.powerText, this.powerValue, this.shootText, this.help, this.spinCaption, this.spinValue, ...this.playerAvatars, ...this.playerDetails]) label.node.active = !this.panel;
        this.shootText.node.active = !this.panel && this.primaryVisible();
        this.help.node.active = !nativeOnline && this.shootText.node.active;
        this.statusInk.clear();
        this.status.node.active = !this.panel && (!nativeOnline || !this.resultFlow.card) &&
            (nativeOnline ? !!progress : essentialStatus);
        if (this.status.node.active) {
            // Draw the status above table numbers, never below them in the control layer.
            const width = nativeOnline ? Math.min(this.sdkViewport?.statusWidth ?? l.tableWidth - 4, l.tableWidth - 4)
                : this.sdkViewport?.statusWidth ?? (l.dragPower ? 220 : 270);
            const height = nativeOnline ? this.sdkViewport ? 30 : 38 : this.sdkViewport ? 24 : l.dragPower ? 32 : 44;
            this.statusInk.fillColor = nativeOnline ? new Color(19, 30, 40, 175) : new Color(21, 38, 54, 245);
            this.statusInk.roundRect(-width / 2, (nativeOnline ? this.tableY : l.statusY) - height / 2,
                width, height, nativeOnline ? 6 : 8); this.statusInk.fill();
        }
        this.unsupportedNode.active = !!this.unsupported;
        if (this.unsupported) {
            const width = this.sdkViewport?.width ?? 390, height = this.sdkViewport?.height ?? 844;
            const g = this.unsupportedInk; g.clear(); g.fillColor = new Color(8, 17, 28, 255);
            g.rect(-width / 2, -height / 2, width, height); g.fill();
            g.fillColor = new Color(29, 48, 64, 255); g.roundRect(-Math.min(350, width - 24) / 2, -120, Math.min(350, width - 24), 240, 16); g.fill();
            set(this.unsupportedTitle, '当前游戏版本不受支持', 0, 79, width - 50, 38, 21, '#F1F5F8');
            set(this.unsupportedBody, this.unsupported === 'client' ? '请升级游戏后重试。\n房间仍可正常使用。' : this.canEndMatch() ? '当前房间的旧局无法继续。\n结束旧局后，双方可重新准备。' : '当前房间的旧局无法继续。\n请等待游戏队长结束旧局，或结束房间玩法后重开。', 0, 17, width - 60, 92, 14, '#C5D5E1');
            const canEnd = this.unsupported === 'room' && this.canEndMatch();
            if (canEnd) {
                g.fillColor = new Color(181, 239, 207, 255); g.roundRect(-140, -125, 280, 50, 10); g.fill();
            }
            set(this.unsupportedAction, canEnd ? this.unsupportedConfirm ? '确认结束旧局' : '结束旧局并重新准备' : '', 0, -100, 280, 48, 15, '#173B2E');
        }
    }
}
