import { _decorator, assetManager, AssetManager, AudioClip, Camera, Canvas, Color, Component,
    EventTouch, Graphics, ImageAsset, JsonAsset, Label, Layers, Mask, Node, ResolutionPolicy, ScrollView, Sprite, SpriteFrame, Texture2D,
    tween, Tween, UIOpacity, UITransform, Vec3, view, screen, sys, game, Game, profiler, director, Director, isValid } from 'cc';
import { beginBoardPress, endBoardPress, BoardPress, BoardTap, shouldCancelAutoplay, Point, Result, Room, Seat, Settlement } from './State';
import { Session, SessionEvent } from './Session';
import { PlatformBridge } from './PlatformBridge';
import { WebSoundBank } from './Audio';
import { CocosSoundBank } from './CocosAudio';
import { UI, FX, EffectAudioGate, TurnCueGate, turnBannerMotion, boardTapCue, mvpMotion, avatarInitial, countdownVisual, resultBaseReward, resultReason, resultTimeline, roomEventSounds, resultSoundId, isDrawResult, canEndGame } from './Presentation';
import { DIALOG, DialogSpec, HELP_TEXT, RANK_TEXT, START_BLOCKED_TEXT, SEATS_FULL_TEXT, startBlocked, dialogTextLayout } from './Dialogs';
import { LobbyTitle } from './LobbyTitle';
import { GrowthBadge } from './GrowthBadge';
import { TitleAnimationResource, validateTitleAnimation } from './TitleMotion';
import { bindHost, hostEvent, initialSoundEnabled, launchConfig, ready, startupFailed, usesCocosAudio } from './Host';

const { ccclass } = _decorator;
const white = new Color(242, 240, 225), gold = new Color(245, 204, 112), muted = new Color(138, 165, 180);
type Images = Record<string, { path: string; width: number; height: number }>;
@ccclass('Gomoku')
export class Gomoku extends Component {
    private root!: Node;
    private containerBackground?: Node;
    private content!: Node;
    private board!: Node;
    private overlay!: Node;
    private status!: Label;
    private growth?: GrowthBadge;
    private session?: Session;
    private platformPlayers = new Set<string>();
    private platformBridge = new PlatformBridge({
        load: config => { this.session?.destroy(); this.hostLeaves.clear(); this.session = new Session(config, event => this.onSession(event)); this.session.start(); this.render(); },
        ticket: token => this.session?.updateToken(token),
        command: (kind, payload) => { const session = this.session; session?.command(kind, payload).catch(error => { if (!this.cleaned && session === this.session) { this.notice = this.errorText(error.message); this.render(); } }); },
        sync: () => this.session?.synchronize(),
        destroy: () => { this.session?.destroy(); this.session = undefined; },
    });
    private frames = new Map<string, SpriteFrame>();
    private webAudio?: WebSoundBank;
    private cocosAudio?: CocosSoundBank;
    private camera!: Camera;
    private finishHost?: () => void;
    private hidden = false;
    private sound = true;
    private hostAudio = true;
    private menu = false;
    private cleaned = false;
    private hostLeaves = new Map<string, Promise<{ requestId: string; acknowledged: boolean; code: string }>>();
    private requestHostLeave(requestId: unknown): void {
        if (typeof requestId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(requestId)) return;
        const session = this.session;
        let result = this.hostLeaves.get(requestId);
        if (!result) {
            if (this.hostLeaves.size >= 16) return;
            result = (async () => {
                if (!session?.connected) throw new Error('not_ready');
                const code = await session.leave();
                return { requestId, acknowledged: true, code };
            })().catch(error => ({ requestId, acknowledged: false, code: error instanceof Error ? error.message : 'leave_failed' }));
            this.hostLeaves.set(requestId, result);
        }
        result.then(payload => { if (!this.cleaned && this.session === session) hostEvent('left', payload); });
    }
    private renderedReady = (): void => { if (!this.cleaned && this.isValid) ready(); };
    private busy = false;
    private pendingTap?: { session: Session; intent: BoardTap };
    private tapRunning = false;
    private result?: Result;
    private resultStage = '';
    private resultClosed = new Set<string>();
    private resultPresented = new Set<string>();
    private resultEntryPlayed = new Set<string>();
    private settlement?: Settlement;
    private shownSettlements = new Set<string>();
    private size = 630;
    private height = 1280;
    private resultAge = 0;
    private settlementTimer = 0;
    private warned = new Set<string>();
    private press?: { id: number; x: number; y: number; cancelled: boolean; session?: Session; boardPress?: BoardPress };
    private notice = '';
    private portraitFrames = new Map<string, SpriteFrame>();
    private loadingPortraits = new Set<string>();
    private portraitTargets = new Map<string, Set<Node>>();
    private countdownKey = '';
    private resultDelay = 0;
    private membership = '';
    private readyClickEcho?: { matchId: string; membershipId: string; revision: number };
    private lastSettlements: Settlement[] = [];
    private autoplayPress = false;
    private timers: { seat: number; text: Label; arc: Graphics; cover: Graphics }[] = [];
    private resultCountdown?: Label;
    private opening?: Node;
    private openingKey = '';
    private resultPaintKey = '';
    private resultWallStarted = 0;
    private publishedPresentation = '';
    private turnCueGate = new TurnCueGate();
    private effectAudioGate = new EffectAudioGate();
    private turnCue?: Node;
    private turnCueStarted = 0;
    private turnCueKey = '';
    private openingTick?: (age: number) => void;
    private mvpTick?: (age: number) => void;
    private autoplayVisualStarted = 0;
    private autoplayVisualActive = false;
    private lobbyTitleNode?: Node;
    private lobbyTitle?: LobbyTitle;
    private titleAnimation!: TitleAnimationResource;

    async onLoad(): Promise<void> {
        this.node.once(Node.EventType.NODE_DESTROYED, this.cleanup, this);
        // Fit the game viewport inside the host's available surface.
        view.setDesignResolutionSize(UI.width, UI.height, ResolutionPolicy.SHOW_ALL);
        profiler.hideStats(); this.height = UI.height; this.size = UI.board;
        this.root = this.node; this.root.layer = Layers.Enum.UI_2D;
        this.root.addComponent(UITransform).setContentSize(720, this.height);
        this.root.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            const seat = this.session?.seat() ?? -1;
            if (shouldCancelAutoplay(this.session?.state.room, seat)) {
                this.autoplayPress = true; this.action('cancel_autoplay'); e.propagationStopped = true;
            }
        }, this, true);
        this.root.on(Node.EventType.TOUCH_END, (e: EventTouch) => { if (this.autoplayPress) { this.autoplayPress = false; e.propagationStopped = true; } }, this, true);
        this.root.on(Node.EventType.TOUCH_CANCEL, () => { this.autoplayPress = false; this.press = undefined; }, this, true);
        const canvas = this.root.addComponent(Canvas);
        const cameraNode = this.nodeAt('Camera', this.root); cameraNode.setPosition(0, 0, 1000);
        const camera = this.camera = cameraNode.addComponent(Camera); camera.projection = Camera.ProjectionType.ORTHO;
        camera.near = 1; camera.far = 2000; camera.visibility = Layers.Enum.UI_2D;
        camera.clearFlags = Camera.ClearFlag.SOLID_COLOR; camera.clearColor = new Color(10, 24, 38); canvas.cameraComponent = camera;
        if (usesCocosAudio()) { this.cocosAudio = new CocosSoundBank(this.root); this.hostAudio = initialSoundEnabled(); this.syncSoundGate(); }
        if (!sys.isNative) {
            const web = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
            const Audio = web.AudioContext ?? web.webkitAudioContext;
            if (Audio) this.webAudio = new WebSoundBank(new Audio(), undefined, snapshot => hostEvent('sound-state', snapshot));
            // Resume only our own context in a genuine user gesture; effects
            // never wait for a gesture/decoded buffer and replay unexpectedly.
            this.root.on(Node.EventType.TOUCH_START, () => this.webAudio?.unlock(), this, true);
        }
        this.content = this.nodeAt('Content', this.root); this.overlay = this.nodeAt('Overlay', this.root);
        this.content.addComponent(UITransform).setContentSize(UI.width, UI.height);
        this.content.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        this.overlay.addComponent(UITransform).setContentSize(UI.width, UI.height);
        this.overlay.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        this.status = this.label(this.root, '正在加载五子棋…', 0, -408, 17, 670);
        this.overlay.setSiblingIndex(this.root.children.length - 1);
        this.board = this.nodeAt('Board', this.content); this.board.addComponent(UITransform).setContentSize(this.size, this.size);
        this.board.setPosition(0, UI.boardY);
        this.board.on(Node.EventType.TOUCH_START, this.touchStart, this);
        this.board.on(Node.EventType.TOUCH_MOVE, this.touchMove, this);
        this.board.on(Node.EventType.TOUCH_END, this.touchEnd, this);
        this.board.on(Node.EventType.TOUCH_CANCEL, () => { this.press = undefined; }, this);
        game.on(Game.EVENT_HIDE, this.hide, this); game.on(Game.EVENT_SHOW, this.show, this);
        try {
            await this.loadAssets();
            if (this.cleaned || !this.isValid) return;
            this.containerBackground = this.image(this.root, 'UI037:phone-grid-background', 0, 0,
                UI.containerBackground.width, UI.containerBackground.height);
            this.containerBackground.setSiblingIndex(0);
            view.on('canvas-resize', this.fitContainerLayers, this);
            this.fitContainerLayers();
            const growth = this.nodeAt('GrowthBadge', this.root, UI.growthBadge.x, UI.growthBadge.y);
            this.growth = growth.addComponent(GrowthBadge);
            this.growth.initialize(this.frames,
                () => { this.playSound(1); this.showDialog({ title: '段位介绍', text: RANK_TEXT, icon: 'question', explanation: true }); },
                () => { this.playSound(1); this.showGrowth(); });
            this.overlay.setSiblingIndex(this.root.children.length - 1);
            this.finishHost = bindHost(event => {
                if (event.type === 'destroy') this.destroyGame();
                if (event.type === 'pause') this.hide();
                if (event.type === 'resume') this.show();
                if (event.type === 'setAudio') { this.hostAudio = event.enabled !== false; this.syncSoundGate(); }
                if (event.type === 'viewport' && event.height && event.width) this.resize();
                if (event.type === 'platform') {
                    if (event.event === 'platform') this.platformBridge.dispatch(event.payload);
                    if (event.event === 'set-audio') {
                        if (typeof event.payload?.enabled === 'boolean') this.hostAudio = event.payload.enabled;
                        if (typeof event.payload?.volume === 'number') this.cocosAudio?.setVolume(event.payload.volume);
                        this.syncSoundGate();
                    }
                    if (event.event === 'leave') this.requestHostLeave(event.payload?.requestId);
                    if (event.event === 'exit') this.requestExit();
                }
            });
            const config = launchConfig();
            if (config?.module === 'gomoku') { this.session = new Session(config, event => this.onSession(event)); this.session.start(); }
            this.render(); director.once(Director.EVENT_AFTER_DRAW, this.renderedReady);
        } catch (error) { if (!this.cleaned && this.isValid) { this.status.string = String(error); startupFailed(); } }
    }
    private resize(): void {
        this.press = undefined;
        this.height = UI.height; this.size = UI.board;
        view.setDesignResolutionSize(720, this.height, ResolutionPolicy.SHOW_ALL);
        this.root.getComponent(UITransform)!.setContentSize(720, this.height);
        this.fitContainerLayers();
        // Canvas already fits its camera to the physical window and SHOW_ALL
        // scale. A fixed half-height here crops the sides of tall host views.
        this.status.node.setPosition(0, -408); this.growth?.node.setPosition(UI.growthBadge.x, UI.growthBadge.y);
        this.render();
    }
    private containerSize(): { width: number; height: number } {
        // SHOW_ALL keeps Content at 720×850. The physical drawable includes
        // the letterbox margins, which visibleSize does not report here.
        const size = screen?.windowSize, scaleX = view?.getScaleX?.(), scaleY = view?.getScaleY?.();
        return size && size.width > 0 && size.height > 0 && scaleX && scaleX > 0 && scaleY && scaleY > 0
            ? { width: size.width / scaleX, height: size.height / scaleY }
            : { width: UI.width, height: UI.height };
    }
    private fitFullPanel(panel: Node, width: number, height: number): void {
        panel.getComponent(UITransform)?.setContentSize(width, height);
        const ink = panel.getComponent(Graphics);
        if (ink) {
            const color = ink.fillColor;
            ink.clear(); ink.fillColor = color;
            ink.rect(-width / 2, -height / 2, width, height); ink.fill();
        }
    }
    private fitContainerLayers(): void {
        const { width, height } = this.containerSize();
        if (this.containerBackground?.isValid) {
            const cover = Math.max(width / UI.containerBackground.width, height / UI.containerBackground.height);
            this.containerBackground.getComponent(UITransform)!.setContentSize(
                UI.containerBackground.width * cover, UI.containerBackground.height * cover);
        }
        if (!this.overlay) return;
        this.overlay.getComponent(UITransform)?.setContentSize(width, height);
        for (const name of ['Confirmation', 'Result', 'Autoplay']) {
            const panel = this.overlay.getChildByName(name);
            if (panel) this.fitFullPanel(panel, width, height);
        }
        const opening = this.overlay.getChildByName('Opening');
        if (opening) {
            opening.getComponent(UITransform)?.setContentSize(width, height);
            const backdrop = opening.getChildByName('UI028:intro-background');
            if (backdrop) {
                const cover = Math.max(width / UI.width, height / UI.backgroundHeight);
                backdrop.getComponent(UITransform)!.setContentSize(UI.width * cover, UI.backgroundHeight * cover);
                backdrop.setPosition(0, 0);
            }
        }
    }
    private fullDimPanel(name: string, color: Color): Node {
        const panel = this.nodeAt(name, this.overlay);
        panel.addComponent(UITransform);
        const ink = panel.addComponent(Graphics); ink.fillColor = color;
        const { width, height } = this.containerSize();
        this.fitFullPanel(panel, width, height);
        return panel;
    }
    private nodeAt(name: string, parent: Node, x = 0, y = 0): Node { const n = new Node(name); n.layer = Layers.Enum.UI_2D; n.setParent(parent); n.setPosition(x, y); return n; }
    private label(parent: Node, text: string, x: number, y: number, font = 22, width = 300): Label {
        const n = this.nodeAt('Text', parent, x, y); n.addComponent(UITransform).setContentSize(width, font * 2.2);
        const l = n.addComponent(Label); l.string = text; l.fontSize = font; l.lineHeight = font * 1.25;
        l.color = white; l.horizontalAlign = Label.HorizontalAlign.CENTER; l.overflow = Label.Overflow.SHRINK; return l;
    }
    private image(parent: Node, key: string, x: number, y: number, w: number, h = w): Node {
        const n = this.nodeAt(key, parent, x, y); n.addComponent(UITransform).setContentSize(w, h);
        const sprite = n.addComponent(Sprite); sprite.sizeMode = Sprite.SizeMode.CUSTOM; sprite.spriteFrame = this.frames.get(key) ?? null; return n;
    }
    private button(parent: Node, text: string, x: number, y: number, action: () => void, enabled = true, width = 210, tone = 'green', clickSound = false): Node {
        const n = this.image(parent, `UI030:button-${tone}-${enabled ? 'normal' : 'disabled'}`, x, y, width, width / 3);
        const sprite = n.getComponent(Sprite)!;
        const l = this.label(n, text, 0, 0, 27, width - 24); l.color = enabled ? new Color(20, 51, 49) : muted;
        l.isBold = true;
        let press: { id: number | null; x: number; y: number; cancelled: boolean } | undefined;
        n.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            if (press) { press.cancelled = true; return; }
            const p = e.getUILocation(); press = { id: e.getID(), x: p.x, y: p.y, cancelled: false };
            if (enabled) sprite.spriteFrame = this.frames.get(`UI030:button-${tone}-pressed`)!;
        });
        n.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
            const p = e.getUILocation(); if (press && (e.getID() !== press.id || Math.hypot(p.x - press.x, p.y - press.y) > 12)) press.cancelled = true;
        });
        n.on(Node.EventType.TOUCH_CANCEL, () => { press = undefined; if (enabled) sprite.spriteFrame = this.frames.get(`UI030:button-${tone}-normal`)!; });
        n.on(Node.EventType.TOUCH_END, (e: EventTouch) => {
            if (enabled) sprite.spriteFrame = this.frames.get(`UI030:button-${tone}-normal`)!;
            const tapped = press && !press.cancelled && press.id === e.getID(); press = undefined;
            if (tapped && enabled && !this.busy) this.cancelAutoplayTap(() => { if (clickSound) this.playSound(1); action(); });
        }); return n;
    }
    private async loadAssets(): Promise<void> {
        const bundle = (globalThis as any).hjGameBundle as AssetManager.Bundle | undefined ?? assetManager.getBundle('gomoku');
        if (!bundle) throw Error('五子棋资源 Bundle 不可用');
        const index: any = await new Promise((resolve, reject) => bundle.load('resources/asset-provenance', (e, a) => e ? reject(e) : resolve((a as any).json)));
        if (this.cleaned) return;
        const title = await new Promise<JsonAsset>((resolve,reject)=>bundle.load('resources/animations/lobby-title',JsonAsset,(e,a)=>e?reject(e):resolve(a)));
        if (this.cleaned) return;
        this.titleAnimation = validateTitleAnimation(title.json);
        const imageItems: Images = {};
        for (const item of index.files) if (item.path.startsWith('images/')) imageItems[item.key] = item;
        await Promise.all(Object.entries(imageItems).map(async ([key, item]) => {
            const frame = await new Promise<SpriteFrame>((resolve, reject) => bundle.load(`resources/${item.path}/spriteFrame`, SpriteFrame, (e, f) => e ? reject(e) : resolve(f)));
            if (!this.cleaned) this.frames.set(key, frame);
        }));
        if (!sys.isNative || usesCocosAudio()) await Promise.all(Array.from({ length: 10 }, async (_, i) => {
            const clip = await new Promise<AudioClip>((resolve, reject) => bundle.load(`resources/sound/SFX${String(i + 1).padStart(3, '0')}`, AudioClip, (e, a) => e ? reject(e) : resolve(a)));
            if (!this.cleaned) {
                if (this.cocosAudio) this.cocosAudio.load(i + 1, clip);
                else await this.webAudio?.load(i + 1, clip.nativeUrl);
            }
        }));
    }
    private publishPlatformState(room: Room): void {
        if (!this.platformBridge.context) return;
        const playing = room.phase === 'starting' || room.phase === 'turn';
        hostEvent('game-state', { state: 'mg_common_game_state', value: { gameState: playing ? 2 : 0 } });
        const current = new Set(room.seats.flatMap(seat => seat ? [seat.userId] : []));
        for (const uid of new Set([...this.platformPlayers, ...current])) {
            const index = room.seats.findIndex(seat => seat?.userId === uid), inside = index >= 0;
            const emit = (state: string, value: Record<string, unknown>) => hostEvent('player-state', { uid, state, value });
            emit('mg_common_player_in', { isIn: inside, seatIndex: index, teamId: 1, reason: -1 });
            emit('mg_common_player_ready', { isReady: inside && room.seats[index]?.ready === true });
            emit('mg_common_player_playing', { isPlaying: inside && playing, gameRoundId: room.matchId });
        }
        this.platformPlayers = current;
    }
    private onSession(event: SessionEvent): void {
        const data: Record<string, unknown> | undefined = event.type === 'connection' ? { type: 'connection', state: event.value }
            : event.type === 'state' && this.session?.state.room ? { type: 'state', room: { ...this.session.state.room, id: this.session.state.room.roomId } }
            : event.type === 'credential-required' ? { type: 'credential-required' } : undefined;
        if (data) { const message = this.platformBridge.event(data); if (message) hostEvent('network', message); }
        if (event.type === 'error' && ['game_closed','upgrade_required','maintenance'].includes(String(event.value))) {
            const message = this.platformBridge.event({ type: 'error', code: event.value }); if (message) hostEvent('network', message);
        }
        if (this.cleaned) return;
        if (event.type === 'connection') this.notice = event.value === 'connecting' ? '连接中…' : '连接中断，正在恢复…';
        if (event.type === 'credential-required') { this.notice = '登录凭证待更新'; hostEvent('credential-required'); }
        if (event.type === 'error') { this.notice = this.errorText(String(event.value)); hostEvent('sdk-error', { code: String(event.value) }); }
        if (event.type === 'state') {
            this.notice = ''; const room = this.session!.state.room!; this.publishPlatformState(room); const data = event.value as { events: Room['events']; initial: boolean };
            for (const e of data.events) {
                if (this.session!.serverNow() - e.atMs > 2000) continue;
                this.playRoomEvent(e,room);
                if (e.kind === 'kicked' && e.membershipId === this.membership) this.notice = '已被队长移出游戏';
            }
            this.membership = room.seats[this.session!.seat()]?.membershipId ?? '';
            const cue = this.turnCueGate.accept(room, data.initial, this.session!.serverNow());
            if (this.turnCueKey !== `${room.matchId}.${room.turn?.turnId}`) this.clearTurnCue();
            if (cue && !this.hidden) this.showTurnCue();
            if (room.phase !== 'turn') this.clearTurnCue();
            if (this.result && room.matchId !== this.result.matchId) { this.resultClosed.add(this.result.matchId); this.result = undefined; this.resultStage = ''; }
            if (this.session!.userId) this.sound = sys.localStorage.getItem(`gomoku.sound.${this.session!.userId}`) !== 'false';
            this.syncSoundGate();
            if (room.result?.status === 'completed' && !this.resultPresented.has(room.result.matchId)) {
                this.resultPresented.add(room.result.matchId); this.result = room.result; this.resultAge = 0; this.resultWallStarted = Date.now(); this.settlement = undefined;
                // Reconnection restores results without replaying old victory or reward effects.
                this.resultStage = data.initial ? 'result' : room.result.reason === 'five_in_row' ? 'line' : 'result';
                if (data.initial) this.resultEntryPlayed.add(room.result.matchId);
                this.resultDelay = !data.initial && room.result.reason === 'five_in_row' ? FX.resultAt : 0;
                if (!data.initial) { if (this.resultStage === 'line') this.playSound(5); else this.playResultSound(room.result); }
                if (room.result.participants.some(p => p.userId === this.session!.userId)) this.session!.querySettlement(room.result.matchId);
            }
            hostEvent('match', { roomId: room.roomId, instanceId: room.instanceId, userId: this.session!.userId, matchId: room.matchId, revision: room.revision, phase: room.phase, seat: this.session!.seat(), turnSeat: room.turn?.seat, moveCount: room.moveCount });
        }
        if (event.type === 'settlement') {
            const s = event.value as Settlement;
            if (s.matchId === this.result?.matchId) this.settlement = s;
            if (s.status === 'settled' && s.settlementId && !this.shownSettlements.has(s.settlementId)) {
                this.shownSettlements.add(s.settlementId); this.session?.queryGrowth(); hostEvent('settlement', { matchId: s.matchId, settlementId: s.settlementId, grantedReward: s.grantedReward });
                this.lastSettlements = [...this.lastSettlements.filter(old => old.matchId !== s.matchId), s].slice(-50);
            }
        }
        if (event.type === 'settlements') for (const id of event.value as string[]) this.session?.querySettlement(id);
        this.render();
    }
    private errorText(code: string): string { return ({ not_ready: '正在同步，请稍候', opponent_turn: '对方回合', stale_state: '对局已更新，请重试', target_changed: '对方棋位已变化', forbidden: '当前无操作权限', invalid_phase: '当前阶段不能操作', game_closed: '玩法已结束', room_full: '棋位已满', operation_expired: '上一局操作已过期' } as Record<string, string>)[code] ?? '连接异常，可重新同步'; }
    private playRoomEvent(event: Room['events'][number], room: Room): void {
        const echo = this.readyClickEcho;
        if (echo && event.kind === 'ready' && room.matchId === echo.matchId && event.id > echo.revision &&
            room.seats[event.seat]?.userId === this.session?.userId && room.seats[event.seat]?.membershipId === echo.membershipId && room.seats[event.seat]?.ready) {
            this.readyClickEcho = undefined; return; // The local rematch tap already sounded; peers still hear the ready event.
        }
        for (const id of roomEventSounds(event.kind,event.seat,room,this.session!.serverNow())) this.playSound(id);
    }
    private readyAgain(): void {
        const room = this.session?.state.room, seat = this.session?.seat() ?? -1;
        if (!room || seat < 0 || this.busy) return;
        this.readyClickEcho = { matchId: room.matchId, membershipId: room.seats[seat]!.membershipId, revision: room.revision };
        this.playSound(1);
        this.resultClosed.add(room.matchId); this.action('ready', { ready: true });
    }
    private action(kind: string, fields: Record<string, unknown> = {}): void {
        if (!this.session || this.busy) return; this.busy = true;
        void this.session.command(kind, fields).catch(e => {
            this.notice = this.errorText(e.message);
            if (kind === 'start') this.showNotice(startBlocked(this.session?.state.room) && this.session?.state.room?.phase === 'waiting' ? START_BLOCKED_TEXT : this.notice);
            if (kind === 'end_game') this.showNotice(this.notice);
            if (kind === 'join' && (e.message === 'room_full' || e.message === 'stale_state' && this.session?.state.room?.seats.every(s => !!s))) this.showNotice(SEATS_FULL_TEXT);
        }).finally(() => { if (kind === 'ready') this.readyClickEcho = undefined; this.busy = false; this.render(); });
    }
    private tryStart(): void {
        if (startBlocked(this.session?.state.room)) this.showNotice(START_BLOCKED_TEXT);
        else this.action('start'); // Server still validates ready/membership and serializes races.
    }
    private tryEndGame(): void {
        const room = this.session?.state.room, seat = this.session?.seat() ?? -1;
        if (!canEndGame(room, seat) || this.busy) return;
        const matchId = room!.matchId, membershipId = room!.seats[seat]!.membershipId;
        this.confirm('是否结束本局游戏？', () => {
            const current = this.session?.state.room, self = this.session?.seat() ?? -1;
            // A confirmation opened in the old match must never end a rematch
            // or a different membership. A normal turn change is allowed.
            if (!canEndGame(current, self) || current!.matchId !== matchId || current!.seats[self]!.membershipId !== membershipId) {
                this.showNotice('对局已更新，请重试'); return;
            }
            this.action('end_game');
        });
    }
    private cancelAutoplayTap(next: () => void): void {
        const seat = this.session?.seat() ?? -1;
        if (shouldCancelAutoplay(this.session?.state.room, seat)) this.action('cancel_autoplay'); else next();
    }
    private boardTouchPosition(e: EventTouch): Vec3 {
        // Use the same centered-camera transform for press and release.
        const screen = e.getLocation();
        const world = this.camera.screenToWorld(new Vec3(screen.x, screen.y, 0));
        return this.board.getComponent(UITransform)!.convertToNodeSpaceAR(world);
    }
    private touchStart(e: EventTouch): void {
        if (this.press) { this.press.cancelled = true; return; }
        const id = e.getID(); if (id === null) return;
        const p = e.getUILocation(), board = this.boardTouchPosition(e), session = this.session;
        this.press = { id, x: p.x, y: p.y, cancelled: false, session,
            boardPress: session?.connected ? beginBoardPress(session.state.room, session.seat(), board.x, board.y, this.size) : undefined };
    }
    private touchMove(e: EventTouch): void { if (!this.press || e.getID() !== this.press.id) return; const p = e.getUILocation(); if (Math.hypot(p.x - this.press.x, p.y - this.press.y) > 12) this.press.cancelled = true; }
    private touchEnd(e: EventTouch): void {
        const press = this.press; this.press = undefined; if (!press || press.cancelled || press.id !== e.getID()) return;
        const released = e.getUILocation(); if (Math.hypot(released.x - press.x, released.y - press.y) > 12) return;
        this.cancelAutoplayTap(() => {
            const r = this.session?.state.room, seat = this.session?.seat() ?? -1;
            if (r?.phase !== 'turn') return;
            if (boardTapCue(r, seat)) { this.showTurnCue('opponent-operating'); return; }
            if (seat !== r.turn?.seat) return;
            if (press.session !== this.session || !press.boardPress) return;
            const p = this.boardTouchPosition(e), intent = endBoardPress(press.boardPress, p.x, p.y, this.size);
            if (!intent || r.board[intent.row * 15 + intent.column]) return;
            this.pendingTap = { session: this.session!, intent }; void this.drainTaps();
        });
    }
    private discardPendingTap(session: Session): void {
        // A failed old session must not discard input already queued for its replacement.
        if (this.pendingTap?.session === session) this.pendingTap = undefined;
    }
    private async drainTaps(): Promise<void> {
        if (this.tapRunning || !this.session) return; this.tapRunning = true;
        while (this.pendingTap) {
            const { session, intent } = this.pendingTap; this.pendingTap = undefined;
            if (session !== this.session || this.hidden || this.cleaned) continue;
            try { await session.tap(intent); } catch (e) {
                if (session !== this.session || this.cleaned) continue;
                this.notice = this.errorText((e as Error).message);
                this.discardPendingTap(session);
            }
        }
        this.tapRunning = false; if (!this.cleaned) this.renderStatus();
    }
    private position(p: Point): Vec3 { return new Vec3(-this.size / 2 + this.size * (36 + p.column * 1131 / 14) / 1204, this.size / 2 - this.size * (37 + p.row * 1131 / 14) / 1204); }
    private render(): void {
        if (!this.board || !this.session) return;
        const r = this.session.state.room; if (!r) { this.renderStatus(); return; }
        // Board node owns input handlers; replace only its visual children.
        const oldAutoplay = this.overlay.getChildByName('Autoplay');
        oldAutoplay?.removeFromParent(); oldAutoplay?.destroy();
        this.clear(this.board); this.content.children.filter(n => n !== this.board && n !== this.lobbyTitleNode).forEach(n => { n.removeFromParent(); n.destroy(); });
        this.timers = [];
        const presenting = !!this.result && !this.resultClosed.has(this.result.matchId);
        const playing = r.phase === 'turn' || r.phase === 'starting' || presenting;
        this.board.active = playing;
        if (this.growth) this.growth.node.active = !playing;
        if (this.lobbyTitleNode) this.lobbyTitleNode.active = !playing;
        if (!playing) this.renderLobby(r);
        else {
        this.image(this.content, 'UI015:rule-caption', UI.caption.x, UI.caption.y, UI.caption.width, UI.caption.height);
        this.image(this.board, 'UI001:board-complete', 0, 0, this.size);
        for (let i = 0; i < 225; i++) if (r.board[i]) {
            const p = this.position({ row: Math.floor(i / 15), column: i % 15 });
            this.image(this.board, r.board[i] === 1 ? 'UI004:stone-black' : 'UI005:stone-white', p.x, p.y, this.size * 80 / 1204);
        }
        if (r.selection) { const p = this.position(r.selection); this.image(this.board, 'UI006:selection', p.x, p.y, this.size * 88 / 1204); }
        else if (r.lastMove) { const p = this.position(r.lastMove); this.image(this.board, r.lastMove.seat === 1 ? 'UI007:last-on-black' : 'UI007:last-on-white', p.x, p.y, this.size * 64 / 1204); }
        this.renderHud(r);
        }
        // Keep the touch target and the sprite size independent.
        const settings = this.nodeAt('SettingsHit', this.content, UI.settings.x, UI.settings.y);
        settings.addComponent(UITransform).setContentSize(UI.settings.touch, UI.settings.touch);
        const settingsInk = settings.addComponent(Graphics); settingsInk.fillColor = new Color(8, 17, 24, 180); settingsInk.circle(0, 0, UI.settings.backdrop / 2); settingsInk.fill();
        this.image(settings, 'UI016:settings-reference', 0, 0, UI.settings.icon);
        settings.on(Node.EventType.TOUCH_END, () => this.cancelAutoplayTap(() => { this.playSound(1); this.menu = !this.menu; this.render(); }));
        if (this.menu) {
            this.settingShortcut('？', 340, '玩法帮助', () => this.showDialog({ title: '帮助', text: HELP_TEXT, icon: 'question', explanation: true }));
            this.settingShortcut('♪', 284, this.sound ? '关闭音效' : '打开音效', () => this.toggleSound());
            if (canEndGame(r, this.session.seat())) this.settingShortcut('', 228, '结束本局', () => this.tryEndGame());
        }
        this.renderOpening(r); this.renderStatus(); this.renderResult();
    }
    private settingShortcut(text: string, y: number, name: string, action: () => void): void {
        const node = this.nodeAt(name, this.content, UI.settings.x, y);
        node.addComponent(UITransform).setContentSize(54,54);
        const g = node.addComponent(Graphics); g.fillColor = new Color(8,17,24,210); g.circle(0,0,23); g.fill();
        if (name === '玩法帮助') this.image(node, 'UI034:question-reference', 0, 0, 27, 34);
        else if (name === '结束本局') {
            // Code-native power glyph: round white strokes on the same dark
            // circular shortcut backing. No stock-image background/watermark.
            g.strokeColor = white; g.lineWidth = 4;
            for (let i = 0; i <= 48; i++) {
                const angle = (Math.PI * .73) + i / 48 * Math.PI * 1.54;
                const x = Math.cos(angle) * 12, y = Math.sin(angle) * 12;
                if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
            }
            g.stroke(); g.moveTo(0, 2); g.lineTo(0, 16); g.stroke();
            g.fillColor = white;
            for (const [x,y] of [[Math.cos(Math.PI*.73)*12,Math.sin(Math.PI*.73)*12],[Math.cos(Math.PI*2.27)*12,Math.sin(Math.PI*2.27)*12],[0,2],[0,16]]) { g.circle(x,y,2); g.fill(); }
            this.label(node, '结束本局', -85, 0, 16, 120);
        }
        else { const l = this.label(node,text,0,0,text.length>1?17:31,48); l.isBold = true; l.verticalAlign = Label.VerticalAlign.CENTER; }
        if (name === '打开音效') { g.strokeColor = white; g.lineWidth = 2; g.moveTo(-12,14); g.lineTo(12,-14); g.stroke(); }
        if (name==='打开音效' || name==='关闭音效') this.label(node,name==='打开音效'?'音效已屏蔽':'音效已开启',-85,0,16,120);
        node.on(Node.EventType.TOUCH_END, () => this.cancelAutoplayTap(() => { if (name === '玩法帮助' || name === '结束本局') this.playSound(1); action(); }));
    }
    private opacity(node: Node, value: number): void {
        if (node.isValid) (node.getComponent(UIOpacity) ?? node.addComponent(UIOpacity)).opacity = Math.round(Math.max(0,Math.min(1,value))*255);
    }
    private clearTurnCue(): void { this.turnCue?.removeFromParent(); this.turnCue?.destroy(); this.turnCue = undefined; this.turnCueKey = ''; }
    private showTurnCue(kind: 'turn' | 'opponent-operating' = 'turn'): void {
        const r = this.session?.state.room, self = this.session?.seat() ?? -1;
        if (!r?.turn || r.phase !== 'turn' || self < 0 || this.hidden || shouldCancelAutoplay(r,self)) return;
        if (kind === 'opponent-operating' && !boardTapCue(r, self)) return;
        this.clearTurnCue(); this.turnCueStarted = Date.now();
        this.turnCueKey = `${r.matchId}.${r.turn.turnId}`;
        const clip = this.turnCue = this.nodeAt('TurnCue',this.overlay,0,UI.turnBanner.y);
        clip.addComponent(UITransform).setContentSize(UI.turnBanner.width,UI.turnBanner.height);
        clip.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        const key = kind === 'opponent-operating' ? 'UI036:opponent-operating' : self === r.turn.seat ? 'UI008:turn-local' : 'UI008:turn-opponent';
        this.image(clip, key, -720, 0, UI.turnBanner.width, UI.turnBanner.height);
        clip.setSiblingIndex(0); // Decorative only: no touch handlers or input lock.
        hostEvent('turn-cue', { matchId:r.matchId, turnId:r.turn.turnId, local:self===r.turn.seat, kind });
    }
    private canRequestLobbyJoin(room = this.session?.state.room): boolean {
        return !!this.session?.connected && room?.phase === 'waiting' && this.session.seat() < 0;
    }
    private canJoinLobby(room = this.session?.state.room): boolean {
        return this.canRequestLobbyJoin(room) && !!room?.seats.some(s => !s);
    }
    private joinLobby(): void {
        if (!this.canRequestLobbyJoin() || this.busy) return;
        if (this.session!.state.room!.seats.every(s => !!s)) this.showNotice(SEATS_FULL_TEXT);
        else this.action('join'); // The server still assigns the seat/color, just like the bottom button.
    }
    private bindLobbyJoin(node: Node): void {
        let press: { id: number; x: number; y: number; cancelled: boolean } | undefined;
        node.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            if (press) { press.cancelled = true; return; }
            const id = e.getID(); if (id === null) return;
            const p = e.getUILocation(); press = { id, x: p.x, y: p.y, cancelled: false };
        });
        node.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
            if (!press) return; const p = e.getUILocation();
            if (e.getID() !== press.id || Math.hypot(p.x - press.x, p.y - press.y) > 12) press.cancelled = true;
        });
        node.on(Node.EventType.TOUCH_CANCEL, () => { press = undefined; });
        node.on(Node.EventType.TOUCH_END, (e: EventTouch) => {
            const tap = press; press = undefined; const p = e.getUILocation();
            if (tap && !tap.cancelled && tap.id === e.getID() && Math.hypot(p.x - tap.x, p.y - tap.y) <= 12) this.joinLobby();
        });
    }
    private renderLobby(r: Room): void {
        this.publishPresentation('lobby');
        const self = this.session!.seat();
        if (!this.lobbyTitleNode) {
            this.lobbyTitleNode = this.nodeAt('AnimatedLobbyTitle',this.content,UI.title.x,UI.title.y);
            this.lobbyTitle = this.lobbyTitleNode.addComponent(LobbyTitle);
            this.lobbyTitle.initialize(this.titleAnimation,this.frames);
        }
        this.lobbyTitleNode.active = true;
        this.lobbyTitle!.enabled = !this.hidden;
        this.lobbyTitleNode.setSiblingIndex(2);
        this.image(this.content, 'UI008:vs-lobby', 0, UI.lobbyAvatarY, 340, 136);
        for (const seat of [0, 1]) {
            const s = r.seats[seat], x = seat === 0 ? -UI.lobbyAvatarX : UI.lobbyAvatarX;
            const avatar = this.avatar(this.content, s?.profile, s?.userId, x, UI.lobbyAvatarY, UI.lobbyAvatarSize, seat === 0 ? 1 : 0);
            if (!s && this.canJoinLobby(r)) this.bindLobbyJoin(avatar);
            if (s?.captain) this.image(avatar, 'LB013:captain-flag', -48, 46, 32);
            if (s?.ready) this.image(avatar, 'LB014:ready-check', 0, -51, 48);
            this.label(this.content, s?.profile?.nickname || s?.userId || '等待加入', x, UI.lobbyNameY, 21, 210);
            if (s && self >= 0 && r.seats[self]?.captain && seat !== self) {
                const kick = this.image(avatar, 'LB001:kick-x-normal', 48, 46, 30);
                kick.getComponent(UITransform)!.setContentSize(44, 44);
                const target = { targetUserId: s.userId, targetMembershipId: s.membershipId };
                kick.on(Node.EventType.TOUCH_END, () => this.confirm(`确定将 ${s.profile?.nickname || s.userId} 踢出比赛吗？`, () => this.action('kick', target)));
            }
        }
        this.label(this.content, self < 0 ? '加入棋位，与好友对弈' : r.seats.every(s => !!s?.ready) ? '双方已准备，等待队长开始' : '等待双方准备 · 黑方先手', 0, UI.lobbyHintY, 21, 640).color = muted;
        if (r.phase === 'closed') { this.label(this.content, '玩法已关闭', 0, UI.lobbyButtonY, 30, 500); return; }
        if (self < 0) this.button(this.content, '加入游戏', 0, UI.lobbyButtonY, () => this.joinLobby(), this.canRequestLobbyJoin(r), 250, 'blue');
        else {
            this.button(this.content, '退出', -142, UI.lobbyButtonY, () => this.requestExit(), true, 210);
            if (!r.seats[self]?.ready) this.button(this.content, '准备', 142, UI.lobbyButtonY, () => this.action('ready', { ready: true }), true, 210, 'blue');
            else if (r.seats[self]?.captain) this.button(this.content, '开始', 142, UI.lobbyButtonY, () => this.tryStart(), true, 210, 'gold');
            else this.button(this.content, '取消准备', 142, UI.lobbyButtonY, () => this.action('ready', { ready: false }), true, 210, 'blue');
        }
    }
    private requestExit(): void {
        const active = this.session?.state.room?.phase === 'turn' || this.session?.state.room?.phase === 'starting';
        this.confirm(active ? '退出本局将按普通失败结算，确认退出？' : '确认退出游戏棋位？', () => { void this.exit(); });
    }
    private renderHud(r: Room): void {
        if (r.phase === 'turn') this.publishPresentation('turn');
        // The HUD shares the lobby's narrow VS mark between its nameplates.
        this.image(this.content, 'UI008:vs-lobby', 0, UI.hudY, UI.hudVs.width, UI.hudVs.height);
        for (const seat of [1, 0]) {
            const red = seat === 1, x = red ? -210 : 210;
            const s = r.seats[seat], profile = r.phase === 'waiting' && r.result ? r.result.participants[seat] : s;
            this.image(this.content, red ? 'UI009:hud-red' : 'UI009:hud-blue', x, UI.hudY, 300, 94);
            const avatarX = red ? -165 : 165;
            this.avatar(this.content, profile?.profile, profile?.userId, avatarX, UI.hudY, 72, seat);
            this.label(this.content, profile?.profile?.nickname || profile?.userId || '棋手', red ? -278 : 278, UI.hudY, 18, 120);
            this.image(this.content, red ? 'UI011:side-black' : 'UI011:side-white', red ? -100 : 100, UI.hudY, 36);
            if (r.phase === 'turn' && r.turn?.seat === seat) {
                const timer = this.nodeAt('TurnTimer', this.content, avatarX, UI.hudY);
                timer.addComponent(UITransform).setContentSize(72, 72);
                // The translucent remaining-time sector reveals the portrait clockwise.
                const cover = this.nodeAt('RemainingCover', timer).addComponent(Graphics);
                const rim = this.nodeAt('WhiteRim', timer).addComponent(Graphics);
                rim.strokeColor = new Color(242,247,244); rim.lineWidth = 2; rim.circle(0,0,35); rim.stroke();
                const arc = this.nodeAt('Progress', timer).addComponent(Graphics);
                const text = this.label(timer, '', 0, 0, 30, 72); text.color = new Color(140,255,29); text.isBold = true;
                text.verticalAlign = Label.VerticalAlign.CENTER;
                text.enableOutline = true; text.outlineColor = new Color(35,99,30); text.outlineWidth = 1;
                this.timers.push({ seat, text, arc, cover });
            }
            if (r.phase === 'turn' && s?.autoplay.enabled) this.image(this.content, 'UI017:robot', avatarX, UI.hudY, 64);
        }
        const self = this.session!.seat();
        if (shouldCancelAutoplay(r, self)) {
            if (!this.autoplayVisualActive) this.autoplayVisualStarted = Date.now();
            this.autoplayVisualActive = true;
            const mask = this.fullDimPanel('Autoplay', new Color(0, 0, 0, 125));
            mask.setSiblingIndex(0); // Keep confirmations and results above the autoplay veil.
            const robot = this.image(mask, 'UI017:robot', 0, 60, 230);
            // Existing FX005 proposes a .30 s entry; preserve its progress when
            // a selection/presence state refresh repaints the static HUD.
            const age = Math.max(0,(Date.now()-this.autoplayVisualStarted)/1000);
            if (age<.3) { const scale=.7+.3*age/.3;robot.setScale(scale,scale,1);tween(robot).to(.3-age,{scale:Vec3.ONE},{easing:'backOut'}).start(); }
            this.label(mask, '托管中 · 点击游戏区域取消', 0, -82, 23, 620);
            mask.on(Node.EventType.TOUCH_END, () => {}); // Root capture consumes this tap; never also select a point.
        } else this.autoplayVisualActive = false;
    }
    private avatar(parent: Node, profile: Seat['profile'], userId: string | undefined, x: number, y: number, size: number, side: number): Node {
        const n = this.nodeAt('Avatar', parent, x, y); n.addComponent(UITransform).setContentSize(size, size);
        const halo = this.nodeAt('AvatarGlow', n).addComponent(Graphics);
        for (let i = 6; i >= 1; i--) {
            halo.strokeColor = side === 1 ? new Color(255, 128, 124, 13 + (6 - i) * 4) : new Color(130, 213, 255, 13 + (6 - i) * 4);
            halo.lineWidth = 3; halo.circle(0, 0, size / 2 + i * size * .018); halo.stroke();
        }
        const clip = this.nodeAt('PortraitClip', n); clip.addComponent(UITransform).setContentSize(size * .84, size * .84);
        clip.addComponent(Mask).type = Mask.Type.GRAPHICS_ELLIPSE;
        const fill = this.nodeAt('AvatarBackground', clip).addComponent(Graphics);
        fill.fillColor = new Color(17, 73, 67); fill.circle(0, 0, size * .42); fill.fill();
        this.label(clip, userId ? avatarInitial(profile?.nickname || userId) : '＋', 0, 0, size * .42, size * .8);
        if (profile?.avatarUrl) this.portrait(clip, profile.avatarUrl, 0, 0, size * .84);
        const ring = this.image(n, 'UI010:avatar-ring', 0, 0, size * 1.03);
        if (side === 1) ring.getComponent(Sprite)!.color = new Color(255, 167, 157);
        return n;
    }
    private renderOpening(r: Room): void {
        if (r.phase !== 'starting') { this.opening?.removeFromParent(); this.opening?.destroy(); this.opening = undefined; this.openingTick = undefined; return; }
        if (this.openingKey === r.matchId && this.opening) return;
        this.publishPresentation('opening');
        this.opening?.destroy(); this.openingKey = r.matchId;
        const n = this.opening = this.nodeAt('Opening', this.overlay);
        n.addComponent(UITransform).setContentSize(UI.width, UI.height); n.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        const backdrop = this.image(n, 'UI028:intro-background', 0, 0, UI.width, UI.backgroundHeight);
        this.fitContainerLayers();
        const streaks = this.nodeAt('DiagonalStreaks', n).addComponent(Graphics);
        streaks.lineWidth = 2; streaks.strokeColor = new Color(230,110,22,35);
        for (let i=0;i<4;i++) { streaks.moveTo(-360+i*150,-425); streaks.lineTo(360,100-i*130); streaks.stroke(); }
        n.on(Node.EventType.TOUCH_END, (e: EventTouch) => e.propagationStopped = true);
        const portraits: Node[] = [];
        for (const seat of [0, 1]) {
            // Mirror both live portraits around the container center.
            const direction = seat === 0 ? -1 : 1;
            const s = r.seats[seat], x = direction * UI.opening.avatarX, y = -direction * UI.opening.avatarY;
            const portrait = this.avatar(n, s?.profile, s?.userId, x, y, UI.opening.avatarSize, seat);
            portraits.push(portrait);
        }
        const burst = this.nodeAt('VsBurst', n, 0, 0);
        const glow = this.nodeAt('OrangeGlow', burst).addComponent(Graphics);
        for (let radius=260;radius>=20;radius-=12) { glow.fillColor = new Color(255,Math.round(90+(260-radius)*.6),22,Math.round(10+(260-radius)*.13)); glow.circle(0,0,radius); glow.fill(); }
        glow.fillColor = new Color(255,215,58,190);glow.circle(0,0,115);glow.fill();
        glow.fillColor = new Color(255,255,210,245);glow.circle(0,0,65);glow.fill();
        const ring = this.nodeAt('Shockwave', burst).addComponent(Graphics); ring.strokeColor = new Color(255,220,84,210); ring.lineWidth = 3; ring.circle(0,0,210); ring.stroke();
        const core = this.nodeAt('Core',burst).addComponent(Graphics);
        for (let i=0;i<12;i++) { const a=i*Math.PI/6; core.fillColor = new Color(255,245,176,100); core.moveTo(0,0); core.lineTo(Math.cos(a)*190,Math.sin(a)*190); core.lineTo(Math.cos(a+.055)*65,Math.sin(a+.055)*65); core.close(); core.fill(); }
        const sparks: Node[] = [];
        for (let i=0;i<22;i++) { const a=i*2.399; const radius=60+(i*37%190); const p=this.image(burst,'UI031:sparkle',Math.cos(a)*radius,Math.sin(a)*radius,5+i%4*3); p.getComponent(Sprite)!.color=new Color(255,218,86); sparks.push(p); }
        // Delivered VS artwork remains the glyph source; tint and a red depth
        // layer produce the warm intro treatment, separate from the white HUD.
        const depth = this.image(burst, 'UI008:vs', 3, -5, 240, 96); depth.getComponent(Sprite)!.grayscale = true; depth.getComponent(Sprite)!.color = new Color(166,26,8);
        const vs = this.image(burst, 'UI008:vs', 0, 0, 240, 96); vs.getComponent(Sprite)!.grayscale = true; vs.getComponent(Sprite)!.color = new Color(255,218,52);
        this.openingTick = age => {
            const p = Math.max(0,Math.min(1,age/FX.openingDuration));
            this.opacity(backdrop,Math.min(1,p/.12));
            portraits.forEach((node,i) => {
                const enter=Math.min(1,p/.24), direction=i===0?-1:1;
                node.setPosition(direction*(UI.opening.avatarX+180*(1-enter)**3),-direction*UI.opening.avatarY);
                node.setScale(.85+.15*enter,.85+.15*enter,1);
            });
            const u=Math.max(0,(p-.17)/.55), alpha=p<.17?0:p<.32?(p-.17)/.15:Math.max(0,(.73-p)/.22);
            const scale=.25+Math.min(1,u)*1.15; burst.setScale(scale,scale,1); this.opacity(burst,alpha);
            ring.node.angle=p*80;
            sparks.forEach((s,i)=>{s.angle=p*(100+i*7);this.opacity(s,.45+.55*Math.sin(p*15+i)**2);});
        };
        this.openingTick(Math.max(0,FX.openingDuration-(r.openingEndsAtMs-this.session!.serverNow())/1000));
        // The authoritative openingEndsAtMs drives the transition, never this animation.
    }
    private portrait(parent: Node, url: string, x: number, y: number, size = 62): void {
        const frame = this.portraitFrames.get(url);
        if (frame) { const n = this.nodeAt('Portrait', parent, x, y); n.addComponent(UITransform).setContentSize(size, size); const s = n.addComponent(Sprite); s.sizeMode = Sprite.SizeMode.CUSTOM; s.spriteFrame = frame; return; }
        const targets = this.portraitTargets.get(url) ?? new Set<Node>(); targets.add(parent); this.portraitTargets.set(url, targets);
        if (this.loadingPortraits.has(url) || !url.startsWith('https://')) return;
        this.loadingPortraits.add(url);
        assetManager.loadRemote<ImageAsset>(url, { ext: '.png' }, (error, image) => {
            this.loadingPortraits.delete(url);
            if (this.cleaned || !this.isValid || error || !image) { this.portraitTargets.delete(url); return; }
            const texture = new Texture2D(); texture.image = image; const spriteFrame = new SpriteFrame(); spriteFrame.texture = texture;
            this.portraitFrames.set(url, spriteFrame);
            // Updating the image must not rebuild an MVP/intro animation or reset
            // its timer when a remote avatar arrives late.
            for (const target of this.portraitTargets.get(url) ?? []) if (target.isValid) {
                const ui = target.getComponent(UITransform)!; this.portrait(target, url, x, y, ui.width);
            }
            this.portraitTargets.delete(url);
        });
    }
    private renderStatus(): void {
        const r = this.session?.state.room;
        this.status.string = this.notice || (!this.session?.connected ? '正在同步对局…' : r?.phase === 'starting' ? '对阵准备 · 黑方先手' : r?.phase === 'turn' ?
            `${this.session.seat() === r.turn?.seat ? '我方回合' : '对方回合'} · ${r.turn?.mode === 'autoplay' ? '托管' : '手动'} ${Math.max(0, Math.ceil((r.turn!.deadlineAtMs - this.session.serverNow()) / 1000))}s` : '等待双方准备，由队长开始');
        // Turn and lobby state have their own visuals. Reserve this line for notices.
        this.status.node.active = !!this.notice || !this.session?.connected;
        this.growth?.setGrowth(this.session?.state.growth);
        for (const timer of this.timers) {
            if (!r?.turn || r.turn.seat !== timer.seat) continue;
            const visual = countdownVisual(r.turn.startedAtMs, r.turn.deadlineAtMs, this.session!.serverNow());
            timer.text.string = `${visual.seconds}s`;
            timer.cover.clear(); timer.cover.fillColor = new Color(9, 51, 43, 180);
            if (visual.remaining >= 1) { timer.cover.circle(0,0,30.2); timer.cover.fill(); }
            else if (visual.remaining > 0) {
                timer.cover.moveTo(0,0);
                // Graphics.arc starts a new subpath in Creator 3.8.8. Sample
                // this fan explicitly so it reaches the center, not a chord.
                for (let i=0;i<=64;i++) {
                    const angle = visual.boundary - visual.remaining*Math.PI*2*i/64;
                    timer.cover.lineTo(Math.cos(angle)*30.2,Math.sin(angle)*30.2);
                }
                timer.cover.close(); timer.cover.fill();
            }
            timer.arc.clear(); timer.arc.strokeColor = new Color(109,255,202); timer.arc.lineWidth = 5;
            if (visual.elapsed > 0 && visual.elapsed < 1) { timer.arc.arc(0,0,38,Math.PI/2,visual.boundary,false); timer.arc.stroke(); }
            else if (visual.elapsed >= 1) { timer.arc.circle(0,0,38); timer.arc.stroke(); }
        }
    }
    private clear(parent: Node): void { for (const child of [...parent.children]) { Tween.stopAllByTarget(child); child.removeFromParent(); child.destroy(); } }
    private showGrowth(): void {
        const g = this.session?.state.growth; if (!g) { this.session?.queryGrowth(); return; }
        this.clear(this.overlay);
        const panel = this.fullDimPanel('Confirmation', new Color(3, 10, 25, 245));
        panel.on(Node.EventType.TOUCH_END,(e:EventTouch)=>e.propagationStopped=true);
        this.image(panel,'PG007:profile-panel',0,70,660,780);
        this.image(panel,'PG001:rank-emblem',0,245,220);
        this.label(panel,`${g.rank}\n${g.level}级`,0,245,28,160).node.getComponent(UITransform)!.setContentSize(160,90);
        for(let i=0;i<3;i++) this.image(panel,i<g.stars?'PG002:star-filled':'PG003:star-empty',(i-1)*65,100,58);
        this.image(panel,'PG005:star-progress-track',0,40,460,36);
        if(!g.maxRank && g.starProgress>0) { const width=460*g.starProgress/g.starRequired; this.image(panel,'PG006:star-progress-fill',-230+width/2,40,width,36); }
        this.label(panel,g.maxRank?'九段一级三星 · 总杯继续累计':`下一星 ${g.starProgress}/${g.starRequired}`,0,-10,23,580);
        this.label(panel,`总奖杯 ${g.lifetimeTrophies} · 今日 ${g.todayEarned}/${g.dailyLimit}\n北京时间 ${g.businessDate} · 每日奖励上限120`,0,-85,21,600);
        const displayed = this.lastSettlements.slice(-3);
        this.label(panel,displayed.map(s=>`已到账 +${s.grantedReward}（基础${s.baseReward}${s.limitedReward?'，限额部分到账':''}）`).join('\n') || '暂无待展示结算',0,-195,21,600).node.getComponent(UITransform)!.setContentSize(600,110);
        for(const s of displayed) this.session?.settlementSeen(s.matchId);
        this.button(panel,'关闭',0,-340,()=>{ panel.removeFromParent(); panel.destroy(); this.renderResult(); },true,210,'green',true);
    }
    private confirm(text: string, action: () => void, yes = '确定'): void {
        this.showDialog({ title: '提示', text, icon: 'notice', confirm: action, yes, cancel: true });
    }
    private showNotice(text: string): void { this.showDialog({ title: '提示', text, icon: 'notice' }); }
    private showDialog(spec: DialogSpec): void {
        this.clear(this.overlay); const panel = this.fullDimPanel('Confirmation', new Color(0, 0, 0, 120));
        panel.on(Node.EventType.TOUCH_END, (e: EventTouch) => e.propagationStopped = true);
        this.image(panel, 'UI033:dialog-panel-reference', DIALOG.x, DIALOG.y, DIALOG.width, DIALOG.height);
        const iconKey = spec.icon === 'question' ? 'UI034:question-reference' : 'UI035:notice-reference';
        const iconWidth = spec.icon === 'question' ? 48 : 66, iconHeight = 66;
        const shadow = this.image(panel, iconKey, DIALOG.iconX+3, DIALOG.iconY-3, iconWidth, iconHeight);
        shadow.getComponent(Sprite)!.color = new Color(106,49,60);
        const icon = this.image(panel, iconKey, DIALOG.iconX, DIALOG.iconY, iconWidth, iconHeight);
        icon.getComponent(Sprite)!.color = new Color(211,99,105);
        const title = this.label(panel, spec.title, DIALOG.titleX, DIALOG.titleY, 34, DIALOG.titleWidth);
        title.horizontalAlign = Label.HorizontalAlign.LEFT; title.verticalAlign = Label.VerticalAlign.CENTER;
        this.dialogBody(panel, spec);
        const close = () => { panel.removeFromParent(); panel.destroy(); this.renderResult(); };
        if (spec.cancel) this.button(panel, '取消', -DIALOG.buttonOffset, DIALOG.buttonY, close, true, DIALOG.buttonWidth, 'gold', true);
        this.button(panel, spec.yes ?? '确定', spec.cancel ? DIALOG.buttonOffset : 0, DIALOG.buttonY, () => { close(); spec.confirm?.(); }, true, DIALOG.buttonWidth, 'green', true);
    }
    private dialogBody(panel: Node, spec: DialogSpec): void {
        const viewport = this.nodeAt('DialogTextViewport', panel, DIALOG.bodyX, DIALOG.bodyY);
        viewport.addComponent(UITransform).setContentSize(DIALOG.bodyWidth,DIALOG.bodyHeight);
        viewport.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        const content = this.nodeAt('DialogTextContent', viewport, 0, DIALOG.bodyHeight/2);
        const transform = content.addComponent(UITransform); transform.setAnchorPoint(.5,1);
        const body = this.label(content,spec.text,0,0,25,DIALOG.bodyWidth-18);
        body.horizontalAlign = spec.explanation ? Label.HorizontalAlign.LEFT : Label.HorizontalAlign.CENTER;
        body.verticalAlign = Label.VerticalAlign.TOP; body.lineHeight = 38;
        body.overflow = Label.Overflow.RESIZE_HEIGHT;
        body.node.getComponent(UITransform)!.setAnchorPoint(.5,1);
        body.updateRenderData(true);
        const layout = dialogTextLayout(body.node.getComponent(UITransform)!.height,!!spec.explanation);
        transform.setContentSize(DIALOG.bodyWidth,layout.contentHeight);
        body.node.setPosition(-6,layout.textY);
        const scroll = viewport.addComponent(ScrollView); scroll.content = content;
        scroll.horizontal = false; scroll.vertical = layout.scrollable;
        scroll.inertia = true; scroll.elastic = false; scroll.cancelInnerEvents = true;
        scroll.scrollToTop(0);
        if (layout.scrollable) {
            const indicator = this.nodeAt('ScrollIndicator',viewport,DIALOG.bodyWidth/2-3,0).addComponent(Graphics);
            const draw = () => {
                const height = DIALOG.bodyHeight, thumb = Math.max(24,height*height/layout.contentHeight);
                const maximum = Math.max(1,layout.contentHeight-height);
                const ratio = Math.max(0,Math.min(1,scroll.getScrollOffset().y/maximum));
                indicator.clear(); indicator.fillColor = new Color(255,255,255,40); indicator.rect(-2,-height/2,4,height); indicator.fill();
                indicator.fillColor = new Color(241,235,217,200); indicator.roundRect(-2,height/2-thumb-ratio*(height-thumb),4,thumb,2); indicator.fill();
            };
            viewport.on(ScrollView.EventType.SCROLLING,draw); draw();
        }
    }
    private playResultSound(r: Result): void { const id = resultSoundId(r,this.session?.userId ?? ''); if (id) this.playSound(id); }
    private publishPresentation(stage: string): void {
        const matchId = this.session?.state.room?.matchId, key = `${matchId}.${stage}`;
        if (key === this.publishedPresentation) return;
        this.publishedPresentation = key;
        if (!sys.isNative) hostEvent('presentation', { stage, matchId });
    }
    private renderResult(): void {
        if (this.overlay.getChildByName('Confirmation')) return;
        const old = this.overlay.getChildByName('Result');
        const r = this.result;
        const rewardKey = this.resultStage === 'result' ? this.settlement?.settlementId ?? this.settlement?.status ?? '' : '';
        const paintKey = `${r?.matchId}.${this.resultStage}.${rewardKey}`;
        if (old && r && !this.resultClosed.has(r.matchId) && this.resultPaintKey === paintKey) return;
        old?.removeFromParent(); old?.destroy();
        this.mvpTick = undefined;
        this.resultCountdown = undefined;
        if (!r || this.resultClosed.has(r.matchId)) return;
        this.resultPaintKey = paintKey;
        this.publishPresentation(this.resultStage);
        // The recording briefly returns to the frozen board between MVP and
        // result. OS screenshot flashes/thumbnails are deliberately excluded.
        if (this.resultStage === 'transition') return;
        const panel = this.nodeAt('Result', this.overlay); const self = r.participants.findIndex(p => p.userId === this.session?.userId);
        if (this.resultStage === 'line') {
            for (const p of (r.winningLine ?? []).slice(0, 5)) { const v = this.position(p); const ring = this.image(panel, 'UI019:win-ring', v.x, v.y + UI.boardY, this.size * 90 / 1204); const stone = this.image(ring, r.winnerSeat === 1 ? 'UI004:stone-black' : 'UI005:stone-white', 0, 0, this.size * 80 / 1204);
                if (this.resultAge < .1) { const delay = (r.winningLine?.indexOf(p) ?? 0) * .42; tween(ring).delay(delay).to(.22, { scale: new Vec3(1.25, 1.25, 1) }).to(.22, { scale: Vec3.ONE }).start(); tween(stone).delay(delay).to(.22, { scale: new Vec3(1.08, 1.08, 1) }).to(.22, { scale: Vec3.ONE }).start(); }
            } return;
        }
        panel.addComponent(UITransform);
        const mask = panel.addComponent(Graphics); mask.fillColor = new Color(0, 0, 0, this.resultStage === 'mvp' ? 172 : 133);
        const { width, height } = this.containerSize(); this.fitFullPanel(panel, width, height);
        panel.on(Node.EventType.TOUCH_END, (e: EventTouch) => e.propagationStopped = true);
        if (this.resultStage === 'mvp') {
            const winner = r.participants[r.winnerSeat ?? 0];
            const halo = this.image(panel, 'UI020:mvp-halo', 0, UI.mvpAvatarY, 255);
            const portrait = this.avatar(panel, winner?.profile, winner?.userId, 0, UI.mvpAvatarY, 168, r.winnerSeat ?? 0);
            const banner = this.nodeAt('MvpNameplate',panel,0,UI.mvpBannerY);
            this.image(banner, 'UI021:mvp', 0, 0, 620, 207);
            const name = this.label(banner, winner?.profile?.nickname || winner?.userId || '', 55, -14, 28, 270);
            name.isBold = true; name.enableOutline = true; name.outlineColor = new Color(90, 16, 170); name.outlineWidth = 3;
            const fragments = this.nodeAt('MvpHexFragments',panel,0,UI.mvpAvatarY);
            const shards: Node[] = [];
            for (let i=0;i<32;i++) {
                const shard=this.nodeAt('Hex',fragments); const g=shard.addComponent(Graphics);
                const c=[new Color(122,248,255,170),new Color(246,158,253,150),new Color(248,255,239,210)][i%3];
                g.fillColor=c; const radius=7+i%5*4;
                for (let j=0;j<6;j++) { const a=Math.PI*j/3; if(j===0)g.moveTo(Math.cos(a)*radius,Math.sin(a)*radius);else g.lineTo(Math.cos(a)*radius,Math.sin(a)*radius); }
                g.close();g.fill();shards.push(shard);
            }
            const scan=this.nodeAt('MvpScan',panel,0,UI.mvpAvatarY);
            const ink=scan.addComponent(Graphics);
            for (let i=0;i<7;i++) { ink.fillColor=new Color(i%2?255:146,241,255,70+i*13);ink.rect(-340,-17+i*5,680,2+i%2);ink.fill(); }
            const sweep=this.nodeAt('Sweep',banner);
            const g=sweep.addComponent(Graphics);g.fillColor=new Color(157,249,255,110);g.rect(-2,-24,4,48);g.fill();
            this.mvpTick = age => {
                const motion=mvpMotion(age);
                this.opacity(panel,motion.exit);
                this.opacity(portrait,motion.portrait); this.opacity(halo,motion.portrait);
                portrait.setScale(.88+.12*motion.portrait,.88+.12*motion.portrait,1); halo.angle=age*22;
                banner.setPosition(-140*(1-motion.banner)**2,UI.mvpBannerY); this.opacity(banner,motion.banner);
                this.opacity(fragments,motion.flash); this.opacity(scan,motion.flash*.9);
                scan.setPosition(Math.sin(age*70)*32,UI.mvpAvatarY-45+Math.sin(age*29)*60);
                shards.forEach((shard,i)=>{const a=i*2.399;const spread=35+(1-motion.portrait)*(80+i%8*17);shard.setPosition(Math.cos(a)*spread,Math.sin(a)*spread*.65);shard.angle=age*100+i*20;});
                sweep.setPosition(-280+(age*.7%1)*560,0);this.opacity(sweep,age>.65?.75:0);
            };
            this.mvpTick(Math.max(0,this.resultAge-FX.lineEnd));
            this.confetti(panel, true); return;
        }
        const draw = isDrawResult(r), win = !draw && self >= 0 && self === r.winnerSeat;
        const animateEntry = !this.resultEntryPlayed.has(r.matchId) && this.resultAge <= this.resultDelay + .2;
        this.resultEntryPlayed.add(r.matchId);
        if (draw || self >= 0) {
            const badge = this.image(panel, draw ? 'UI032:draw-proposed' : win ? 'UI031:victory' : 'UI022:defeat', 0, 105, draw ? UI.drawResult.badgeWidth : 490, draw ? UI.drawResult.badgeHeight : win ? 245 : 327);
            if (animateEntry) { badge.setScale(.65, .65, 1); tween(badge).to(.35, { scale: Vec3.ONE }, { easing: 'backOut' }).start(); }
        } else this.label(panel, '对局结束', 0, 105, 42, 500);
        for (const seat of [1, 0]) {
            const red = seat === 1, winner = !draw && r.winnerSeat === seat;
            const x = red ? winner ? -70 : -185 : winner ? 70 : 185, y = draw ? red ? UI.drawResult.redY : UI.drawResult.blueY : red ? 320 : -82;
            const person = r.participants[seat];
            const bar = this.image(panel, red ? 'UI023:result-red' : 'UI023:result-blue', x, y, 580, draw ? UI.drawResult.barHeight : 127);
            if (draw) {
                this.decorateDrawResultBar(bar,red);
                if (animateEntry) { bar.setPosition(x+(red?-160:160),y); tween(bar).to(.35,{position:new Vec3(x,y,0)},{easing:'quadOut'}).start(); }
            }
            this.avatar(bar, person?.profile, person?.userId, red ? 168 : -168, 0, draw ? UI.drawResult.avatar : 88, seat);
            this.image(bar, red ? 'UI011:side-black' : 'UI011:side-white', red ? 250 : -250, 0, draw ? UI.drawResult.stone : 46);
            this.label(bar, person?.profile?.nickname || person?.userId || '', draw ? red ? 25 : -25 : red ? -25 : 50, draw ? 19 : 23, draw ? 23 : 25, draw ? 180 : 270);
            this.image(bar, 'UI025:trophy', draw ? red ? -50 : -120 : red ? -148 : -67, draw ? -24 : -28, draw ? 32 : 44);
            // Only the local account's actual award is private-queryable. The
            // opponent's amount is explicitly a base reward, never invented credit.
            const own = self === seat, settled = own && this.settlement?.status === 'settled';
            const amount = settled ? `到账 +${this.settlement!.grantedReward}` : own ? '奖励同步中' : `基础 +${resultBaseReward(r, seat)}`;
            const reward = this.label(bar, amount, draw ? red ? 25 : -25 : red ? -25 : 65, draw ? -24 : -28, 24, draw ? 180 : 240);
            reward.color = red ? new Color(255, 164, 155) : new Color(159, 222, 255);
            if (winner) this.image(bar, 'UI024:crown-win', red ? -225 : 225, 64, 96, 75);
            if (r.loserSeat === seat && r.reason !== 'five_in_row') this.label(bar, resultReason(r), red ? -25 : 55, -55, 15, 220);
        }
        const s = this.settlement;
        if (self >= 0 && s?.status === 'settled') this.session?.settlementSeen(r.matchId);
        if (self >= 0 && s?.status !== 'settled') this.button(panel, '重试奖励同步', 0, -178, () => this.session?.querySettlement(r.matchId), true, 165, 'blue', true);
        else this.label(panel, self < 0 ? '观战对局结束' : s?.limitedReward ? `基础 +${s.baseReward} · 每日限额，实际 +${s.grantedReward}` : '奖杯已到账', 0, -192, 18, 650);
        const close = this.button(panel, '', -166, UI.resultButtonY, () => { this.resultClosed.add(r.matchId); this.render(); }, true, 200, 'gold', true);
        this.resultCountdown = close.getComponentInChildren(Label)!;
        this.button(panel, '再来一局', 166, UI.resultButtonY, () => this.readyAgain(), this.session?.seat() !== -1, 200);
        if (win) this.confetti(panel);
    }
    private decorateDrawResultBar(bar: Node, red: boolean): void {
        const ink = this.nodeAt('DrawRewardDetails',bar).addComponent(Graphics);
        ink.fillColor = new Color(255,255,255,32); ink.roundRect(red?-70:-140,-40,200,32,16); ink.fill();
        ink.strokeColor = white; ink.lineWidth = 2;
        const edge = red ? 228 : -228, inward = red ? -8 : 8;
        for (const y of [-42,42]) { ink.moveTo(edge+inward,y); ink.lineTo(edge,y); ink.lineTo(edge,y+(y<0?8:-8)); ink.stroke(); }
        ink.fillColor = new Color(183,181,235,85);
        for (let row=0;row<12;row++) for(let col=0;col<4;col++) { ink.circle((red?-134:134)+(col-1.5)*5+row%2*2.5,-38+row*7,1.4);ink.fill(); }
    }
    private confetti(parent: Node, mvp = false): void {
        for (let i = 0; i < (mvp ? 10 : 32); i++) {
            const x = ((i * 83) % 690) - 345, y = ((i * 67) % 760) - 370;
            const key = mvp ? 'UI031:sparkle' : ['UI031:confetti-cyan', 'UI031:confetti-pink', 'UI031:confetti-gold'][i % 3];
            const p = this.image(parent, key, x, y, mvp ? 12 : 14);
            if (mvp) tween(p).delay(i * .08).repeatForever(tween().to(.6, { scale: new Vec3(.3, .3, 1) }).to(.7, { scale: Vec3.ONE })).start();
            else tween(p).delay((i * .173) % 1.2).repeatForever(tween().to(2.6 + ((i * 37) % 101) / 45, { position: new Vec3(x + 18, -450, 0), angle: 180 + i * 11 }).set({ position: new Vec3(x, 450 + i * 17 % 180, 0), angle: 0 })).start();
        }
    }
    update(dt: number): void {
        if (this.hidden) return;
        const r = this.session?.state.room;
        if (r?.phase === 'turn' && r.turn?.mode === 'manual') {
            const remaining = Math.ceil((r.turn.deadlineAtMs - this.session!.serverNow()) / 1000);
            const key = `${r.matchId}.${r.turn.turnId}.${remaining}`;
            if (remaining > 0 && remaining <= 3 && !this.warned.has(key)) { this.warned.add(key); this.playSound(4); }
        }
        this.renderStatus();
        this.advanceResultPresentation(true);
        if (r?.phase === 'starting') this.openingTick?.(Math.max(0,FX.openingDuration-(r.openingEndsAtMs-this.session!.serverNow())/1000));
        if (this.resultStage === 'mvp' && this.result && !this.resultClosed.has(this.result.matchId)) this.mvpTick?.(this.resultAge-FX.lineEnd);
        if (this.turnCue?.isValid) {
            const motion=turnBannerMotion((Date.now()-this.turnCueStarted)/1000);
            if (!motion.visible || r?.phase !== 'turn' || this.turnCueKey !== `${r.matchId}.${r.turn?.turnId}`) this.clearTurnCue();
            else { this.turnCue.children[0]?.setPosition(motion.x,0);this.opacity(this.turnCue,motion.opacity); }
        }
        this.settlementTimer += dt;
        if (this.settlementTimer >= 2) { this.settlementTimer = 0; if (this.result?.participants.some(p => p.userId === this.session?.userId) && this.settlement?.status !== 'settled') this.session?.querySettlement(this.result.matchId); }
    }
    private advanceResultPresentation(sound: boolean): void {
        if (this.result && !this.resultClosed.has(this.result.matchId)) {
            // Creator clamps dt after a stalled/background frame. Wall elapsed
            // time, not accumulated dt, prevents a 10-second card lingering or
            // an old MVP replaying when the game returns to the foreground.
            const timeline = resultTimeline(this.resultWallStarted, Date.now(), this.resultDelay);
            this.resultAge = timeline.age;
            if (this.resultDelay>0) for (const event of this.effectAudioGate.poll(this.result.matchId,this.resultAge,sound)) {
                if (event==='mvp') this.playSound(6); else this.playResultSound(this.result);
            }
            if (timeline.closed) { this.resultClosed.add(this.result.matchId); this.render(); return; }
            const next = timeline.stage;
            if (next !== this.resultStage) {
                this.resultStage = next;
                this.renderResult();
            }
            if (this.resultStage === 'result') {
                const key = `${this.result.matchId}.${Math.floor(this.resultAge)}`;
                if (key !== this.countdownKey) { this.countdownKey = key; this.renderResult(); }
                if (this.resultCountdown) this.resultCountdown.string = `关闭 ${Math.max(0, Math.ceil(10 - (this.resultAge - this.resultDelay)))}`;
            }
        }
    }
    private playSound(id: number): void { if (this.hidden || !this.sound || !this.hostAudio) return; if (this.cocosAudio) this.cocosAudio.play(id); else this.webAudio?.play(id); }
    private toggleSound(): void {
        this.sound = !this.sound; sys.localStorage.setItem(`gomoku.sound.${this.session!.userId}`, String(this.sound)); this.syncSoundGate();
        if (this.sound) { if (sys.isNative) this.playSound(1); else this.webAudio?.unlockAndPlay(1); }
        this.render();
    }
    private syncSoundGate(): void { const allowed=!this.hidden && this.sound && this.hostAudio; this.webAudio?.setAllowed(allowed); this.cocosAudio?.setAllowed(allowed); }
    private stopSound(): void { this.webAudio?.stopAll(); this.cocosAudio?.stopAll(); }
    private hide = (): void => { this.hidden = true; if(this.lobbyTitle)this.lobbyTitle.enabled=false; this.autoplayPress = false; this.press = undefined; this.pendingTap = undefined; this.clearTurnCue(); this.syncSoundGate(); Tween.stopAllByTarget(this.board); };
    private show = (): void => { this.hidden = false; if(this.lobbyTitle)this.lobbyTitle.enabled=true; this.syncSoundGate(); this.advanceResultPresentation(false); this.session?.synchronize(); };
    private async exit(): Promise<void> { if (!this.session) return; if (this.session.seat() >= 0) { try { await this.session.command('leave'); } catch (e) { this.notice = this.errorText((e as Error).message); this.render(); return; } } hostEvent('exit-complete'); this.render(); }
    private cleanup = (): void => {
        if (this.cleaned) return;
        this.cleaned = true;
        director.off(Director.EVENT_AFTER_DRAW, this.renderedReady);
        view.off('canvas-resize', this.fitContainerLayers, this);
        game.off(Game.EVENT_HIDE, this.hide, this); game.off(Game.EVENT_SHOW, this.show, this);
        this.session?.destroy(); this.stopSound(); this.webAudio?.destroy(); this.cocosAudio?.destroy();
        this.clearTurnCue();
        for (const f of this.portraitFrames.values()) { f.texture?.destroy(); f.destroy(); }
        this.portraitFrames.clear(); this.portraitTargets.clear();
        this.frames.clear(); this.loadingPortraits.clear();
        this.finishHost?.(); this.finishHost = undefined;
    };
    private destroyGame(): void {
        this.node.destroy();
        // No rendering frame is guaranteed after the host removes its Surface.
        this.cleanup();
    }
    onDestroy(): void { this.cleanup(); if (isValid(this.node, true)) this.node.off(Node.EventType.NODE_DESTROYED, this.cleanup, this); }
}
