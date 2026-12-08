import { common } from '@kit.AbilityKit';
import { GPLayoutState, GPLayoutOptions, GPLayoutCompletion } from './GameViewLayout';
import { util } from '@kit.ArkTS';
import { PlatformConfiguration } from './PlatformConfiguration';
import { PlatformHTTP, nativeDemoSecurity } from './PlatformHTTP';
import { PlatformContent, validResource } from './PlatformContent';
import { LocalGameDelivery, GPLocalDevelopmentCleanupResult } from './LocalGameDelivery';
import { SDK_VERSION } from './SDKBuildInfo';
import { ErrorCatalogGenerated, GPErrorReport } from './ErrorCatalogGenerated';
import { BilliardsSession, GPGameViewModel } from './BilliardsSession';
import { GPInitParams, GPLoadParams, GPGameInfo, GPCompletion, GPGameListener, GPFailure,
  GPRequest, GPTicket, GPContext, GPNetwork, GPEvent, GPData, GPRemoteGame, GPRuntimeEvent, GPRuntimeState, GPLoading, GPCommandInput, GPCommand, GPStateCommand, GPAudioCommand, mainThread, opaque, gameID } from './PlatformTypes';

interface GPPresentation { renderReady: boolean; sessionGeneration: number; mountToken: string; }

let generation: number = 0;
let active: GPGameController | undefined;
let maintenance: boolean = false;
let cleanupTask: Promise<GPLocalDevelopmentCleanupResult> | undefined;
function nextGeneration(): number { generation++; return generation; }
function versions(body: GPRequest): GPRequest {
  body.sdk_version = SDK_VERSION; body.runtime_version = '2.0.0';
  body.resource_version = '2.0.0'; body.host_contract = 2; return body;
}
function failure(error: Error): GPFailure { return error instanceof GPFailure ? error : new GPFailure(2103, 'transport_error'); }

/** Independent platform API. The caller and callbacks must use the UI thread. */
export class GamePlatformV2 {
  static clearLocalDevelopmentCache(ability: common.UIAbilityContext): Promise<GPLocalDevelopmentCleanupResult> {
    mainThread();
    if (cleanupTask) return cleanupTask;
    if (!LocalGameDelivery.hasCleanupData(ability)) {
      const cleared: GPLocalDevelopmentCleanupResult = { status: 'cleared' };
      return Promise.resolve(cleared);
    }
    maintenance = true;
    const busy = !!active;
    const task = Promise.resolve().then((): Promise<GPLocalDevelopmentCleanupResult> => LocalGameDelivery.clear(ability, busy))
      .catch((): GPLocalDevelopmentCleanupResult => ({ status: 'failed', reason: 'mode_write_failed' }))
      .finally((): void => { maintenance = false; cleanupTask = undefined; });
    cleanupTask = task; return task;
  }
  /** Call once at process startup from the host's Debug build branch. */
  static enableLocalDevelopment(ability: common.UIAbilityContext): Promise<void> {
    mainThread();
    if (active) return Promise.reject(new GPFailure(2102, 'local_restart_required'));
    return LocalGameDelivery.enable(ability);
  }
  private initialized: boolean = false;
  private generation: number = 0;
  private http: PlatformHTTP = new PlatformHTTP();
  private params?: GPInitParams;
  private config?: PlatformConfiguration;
  private games: GPGameInfo[] = [];
  private initializations: Set<Promise<void>> = new Set<Promise<void>>();
  private ability: common.UIAbilityContext;
  constructor(ability: common.UIAbilityContext) { this.ability = ability;  mainThread();  }
  initSDK(params: GPInitParams, completion: GPCompletion): void {
    mainThread();
    if (active && active.belongsTo(this)) { completion(2102, 'destroy_before_initializing'); return; }
    this.generation = nextGeneration(); const epoch = this.generation;
    this.initialized = false; this.params = undefined; this.config = undefined; this.games = []; this.http.cancel();
    if (!params || !opaque(params.appId, 128) || !opaque(params.appKey, 256) ||
      (params.userId !== '' && !opaque(params.userId, 200)) || !params.service) { completion(2001, 'invalid_argument'); return; }
    const operation = this.initialize(params, epoch, completion);
    this.initializations.add(operation);
    void operation.finally((): void => { this.initializations.delete(operation); });
  }
  private async initialize(params: GPInitParams, epoch: number, completion: GPCompletion): Promise<void> {
    try {
      const config = await PlatformConfiguration.read(this.ability, params.service);
      if (epoch !== this.generation) return;
      const data = await this.http.post(config.origin, '/v2/sdk/init', versions({ app_id: params.appId,
        app_key: params.appKey,
        platform: 'harmony', package_id: this.ability.applicationInfo.name }));
      if (epoch !== this.generation) return;
      if (data.host_contract !== 2 || !Array.isArray(data.mg_info_list)) throw new GPFailure(2013, 'upgrade_required');
      if (!opaque(data.environment!, 32)) throw new GPFailure(2013, 'invalid_runtime_context');
      config.environment = data.environment!;
      const accepted: GPGameInfo[] = []; const ids = new Set<string>();
      data.mg_info_list!.forEach((remote): void => {
        if (!gameID(remote.mg_id) || ids.has(remote.mg_id) || typeof remote.name !== 'string') throw new GPFailure(2013, 'invalid_catalog');
        ids.add(remote.mg_id);
        if (!opaque(remote.module, 64) || !opaque(remote.module_version, 32)) throw new GPFailure(2013, 'invalid_catalog');
        accepted.push(new GPGameInfo(remote.mg_id, remote.name, remote.module));
      });
      this.params = params; this.config = config; this.games = accepted; this.initialized = true; completion(0, '');
    } catch (error) {
      if (epoch === this.generation) { const e = failure(error as Error); completion(e.code, e.message); }
    }
  }
  getMGList(): GPGameInfo[] { mainThread(); return this.games.slice(); }
  loadMG(params: GPLoadParams, listener: GPGameListener): GPGameController {
    mainThread(); const controller = new GPGameController(this, this.ability, this.params, this.config, params, listener);
    let error = 0;
    if (active || maintenance) error = 2101;
    else if (!this.initialized || !this.params || !this.config) error = 2102;
    else if (!params || !opaque(params.userId, 200) || (this.params.userId !== '' && params.userId !== this.params.userId) ||
      !opaque(params.roomId, 128) || !opaque(params.code, 8192) || !gameID(params.mgId)) error = 2001;
    else if (params.language !== 'zh-CN') error = 2014;
    if (error) { setTimeout((): void => controller.reject(error), 0); return controller; }
    active = controller; setTimeout((): void => { controller.load(); }, 0); return controller;
  }
  uninitSDK(): void {
    mainThread(); if (active && active.belongsTo(this)) active.destroyMG();
    this.generation = nextGeneration(); this.http.cancel(); this.initialized = false;
    this.params = undefined; this.config = undefined; this.games = [];
  }
  /** Internal pre-controller barrier; running controllers use their actual onGameDestroyed receipt. */
  async uninitSDKAndWait(): Promise<void> {
    mainThread();
    if (active && active.belongsTo(this)) throw new GPFailure(2102, 'destroy_before_initialization_drain');
    this.uninitSDK();
    await Promise.all([this.http.close(), ...Array.from(this.initializations)]);
  }
}

export class GPGameController {
  private layout: GPLayoutState = new GPLayoutState();
  updateGameViewLayout(options: GPLayoutOptions, completion?: GPLayoutCompletion): void {
    mainThread();
    if (this.runtime?.legacyLayoutActive) { completion?.(JSON.stringify({ status: 'rejected', reason: 'invalid_state' })); return; }
    this.layout.changed = (json: string): void => { if (!this.destroyed) this.listener.onGameViewLayoutChanged?.(json); };
    if (this.layout.update(options, completion)) this.runtime?.refreshLayout();
  }
  getGameViewLayout(): string { mainThread(); return this.layout.snapshot(); }
  private view: GPGameViewModel = new GPGameViewModel();
  private runtime?: BilliardsSession;
  private content?: PlatformContent;
  private launch?: GPRemoteGame;
  private network?: GPNetwork;
  private moduleLoaded: boolean = false;
  private http: PlatformHTTP = new PlatformHTTP();
  private epoch: number = nextGeneration();
  private request: number = 0;
  private clientId: string = 'harmony-' + util.generateRandomUUID(true);
  private sessionId: string = '';
  private ticket: string = '';
  private expires: number = 0;
  private module: string = '';
  private currentCode: string = '';
  private pendingCode?: string;
  private destroyed: boolean = false;
  private failed: boolean = false;
  private terminated: boolean = false;
  private windowPresented: boolean = false;
  private releaseTask?: Promise<void>;
  private revokeTask?: Promise<void>;
  private releaseCompleted: boolean = false;
  private releaseReported: boolean = false;
  private sceneReady: boolean = false;
  private connected: boolean = false;
  private hasState: boolean = false;
  private started: boolean = false;
  private renewing: boolean = false;
  private waitingCode: boolean = false;
  private refreshTimer: number = -1;
  private codeTimer: number = -1;
  private retryAttempt: number = 0;
  private contentPhase: string = 'checking';
  private resourceVersion: string = '';
  private minimumSdk: string = '';
  private bundlePath: string = '';
  private resourceSHA: string = '';
  private usbRequested: boolean = false;
  private contentErrorReport?: GPErrorReport;
  private states: Map<string, string> = new Map<string, string>();
  private players: Map<string, Map<string, string>> = new Map<string, Map<string, string>>();
  private owner: GamePlatformV2;
  private ability: common.UIAbilityContext;
  private init: GPInitParams | undefined;
  private config: PlatformConfiguration | undefined;
  private params: GPLoadParams;
  private listener: GPGameListener;
  constructor(owner: GamePlatformV2, ability: common.UIAbilityContext, init: GPInitParams | undefined, config: PlatformConfiguration | undefined, params: GPLoadParams, listener: GPGameListener) { this.owner = owner; this.ability = ability; this.init = init; this.config = config; this.params = params; this.listener = listener;  this.currentCode = params ? params.code : '';  }
  private refreshInfo(stage: string): void {
    if (!this.init?.showinfo || this.destroyed) { this.view.infoText = ''; return; }
    const gameId = this.launch?.content_game_id ?? '待授权';
    const source = this.content?.source ?? 'preparing';
    const zipPath = LocalGameDelivery.packagePath(gameId);
    const cache = this.content?.cacheHit ? ' / 缓存' : '';
    this.view.infoText = 'SDK ' + SDK_VERSION + ' | ' + gameId + ' ' + (this.resourceVersion || '准备中') + '\n' +
      (this.config?.environment ?? '准备中') + ' | ' + source + cache + ' | ' + stage + '\n' +
      '最低 SDK: ' + (this.resourceVersion ? (this.minimumSdk || '未声明（旧包规则）') : '尚未读取') + '\n' +
      'USB 路径: ' + (zipPath || '未启用') + '\n' + 'ZIP: ' + (this.content?.archivePath || '尚未准备') + '\n' + 'Bundle: ' + (this.bundlePath || '尚未准备') + '\n' +
      'SHA-256: ' + (this.resourceSHA || '尚未选定') +
      (source === 'network' && this.usbRequested ? '\nUSB 未命中，使用正常网络资源' : '');
  }
  belongsTo(owner: GamePlatformV2): boolean { return owner === this.owner; }
  reject(code: number): void { this.fail(code, 'load_rejected'); }
  getGameView(): GPGameViewModel { mainThread(); return this.view; }
  private scope(): GPContext {
    return { generation: this.epoch, environment: this.config!.environment, appId: this.init!.appId,
      mgId: this.params.mgId, roomId: this.params.roomId, userId: this.params.userId, sessionId: this.sessionId };
  }
  private current(epoch: number, request: number): boolean { return !this.destroyed && !this.failed && !this.terminated && this.epoch === epoch && this.request === request; }
  async load(): Promise<void> {
    if (this.destroyed || this.failed || this.terminated || !this.init || !this.config) return;
    const epoch = this.epoch, request = ++this.request; let sessionAccepted = false;
    try {
      const data = await this.http.post(this.config.origin, '/v2/sdk/session', versions({ app_id: this.init.appId,
        app_key: this.init.appKey, uid: this.params.userId,
        room_id: this.params.roomId, mg_id: this.params.mgId, code: this.currentCode, client_id: this.clientId,
        platform: 'harmony', package_id: this.ability.applicationInfo.name }));
      if (!this.current(epoch, request)) return;
      this.accept(data, false); sessionAccepted = true;
      this.module = this.launch!.module;
      const network: GPNetwork = { hostContract: 2, environment: this.config.environment, appId: this.init.appId,
        mgId: this.params.mgId, roomId: this.params.roomId, expectedUserId: this.params.userId,
        sessionId: this.sessionId, token: this.ticket, clientId: this.clientId, generation: this.epoch,
        module: this.module, endpoint: this.config.endpoint };
      if ((this.module === 'billiards' || this.module === 'watermelon') &&
        this.config.environment === 'test' && nativeDemoSecurity(this.config.origin)) {
        // Use the same scoped certificate handling as the other Demo HTTPS requests.
        const discovered = await this.http.post(this.config.origin, '/v2/sdk/session/connection', { game: this.module });
        if (this.destroyed || this.failed || this.terminated || epoch !== this.epoch) return;
        const expected = this.module === 'watermelon' ? this.config.origin.replace(/^https:/, 'wss:') + '/watermelon/v2/ws' : network.endpoint;
        if (discovered.wss_endpoint !== expected) throw new GPFailure(2103, 'invalid_wss_endpoint');
        network.wss_endpoint = discovered.wss_endpoint;
        network.token = this.ticket;
      }
      this.network = network;
      this.runtime = new BilliardsSession(this.scope(), network, (method: string, payload: string): void => this.nativeEvent(method, payload));
      this.runtime.layout = this.layout;
      this.view.session = this.runtime; this.view.visible = true;
      const content = new PlatformContent(this.ability, (stage: GPLoading): void => {
        if (!this.destroyed && !this.failed && !this.terminated && epoch === this.epoch) {
          if (stage.error_report) this.contentErrorReport = stage.error_report;
          if (stage.stage !== 'fatal_error' && stage.stage !== 'retryable_error') this.contentPhase = stage.stage;
          this.refreshInfo(stage.stage);
          this.runtime?.loadingAnimation.update(stage.stage, stage.completedBytes, stage.totalBytes);
          this.state('gp_loading', JSON.stringify(stage));
        }
      });
      this.content = content;
      const contentGameId = this.launch!.content_game_id;
      this.usbRequested = LocalGameDelivery.usbMode();
      const prepared = await content.prepare(this.launch!.resource!, contentGameId, this.config.engineBuildId,
        (check: () => void) => LocalGameDelivery.select(contentGameId, check, this.usbRequested));
      // Ticket renewal changes HTTP request numbers while this immutable resource is downloading.
      if (this.destroyed || this.failed || this.terminated || epoch !== this.epoch) return;
      this.resourceVersion = prepared.manifest.version; this.minimumSdk = prepared.manifest.minSdkVersion ?? '';
      this.bundlePath = prepared.root; this.resourceSHA = content.selectedSHA;
      this.refreshInfo('starting');
      this.state('gp_loading', JSON.stringify({ stage: 'starting', completedBytes: content.totalBytes,
        totalBytes: content.totalBytes, retryable: false }));
      this.runtime.prepare(prepared);
    } catch (error) {
      if (!this.current(epoch, request) && !(sessionAccepted && !this.destroyed && !this.failed && !this.terminated && epoch === this.epoch)) return;
      const e = failure(error as Error); if (e.code === 2009 || e.code === 2018) this.needCode(); else this.fail(e.code, e.message, this.content ? (this.contentErrorReport ?? ErrorCatalogGenerated.report('content', e.reportSource, e.code, this.contentPhase)) : undefined);
    }
  }
  private accept(data: GPData, same: boolean): void {
    const game = data.game;
    if (!game || game.mg_id !== this.params.mgId || !opaque(game.module, 64) || !opaque(game.module_version, 32) ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(game.content_game_id) || game.sdk_version !== SDK_VERSION ||
      !same && !validResource(game.resource) || same && (!this.launch || game.content_game_id !== this.launch.content_game_id ||
        game.module !== this.launch.module || game.module_version !== this.launch.module_version || game.sdk_version !== this.launch.sdk_version ||
        game.resource !== undefined && (!this.launch.resource || game.resource.url !== this.launch.resource.url || game.resource.size !== this.launch.resource.size || game.resource.sha256 !== this.launch.resource.sha256 || game.resource.platform !== this.launch.resource.platform)) ||
      !data.session_id || !opaque(data.session_id, 128) || !data.ticket || !opaque(data.ticket, 2048) ||
      !Number.isSafeInteger(data.expire_date) || data.expire_date! <= Date.now() ||
      !Number.isSafeInteger(data.refresh_after_ms) || data.refresh_after_ms! < 0 ||
      data.room_id !== this.params.roomId || data.mg_id !== this.params.mgId ||
      !data.user_info || data.user_info.uid !== this.params.userId || same && data.session_id !== this.sessionId) throw new GPFailure(2103, 'invalid_session_response');
    if (!same) this.launch = game;
    this.sessionId = data.session_id; this.ticket = data.ticket; this.expires = data.expire_date!;
    this.waitingCode = false; this.retryAttempt = 0; if (this.codeTimer >= 0) clearTimeout(this.codeTimer); this.codeTimer = -1;
    this.scheduleRefresh(Math.max(250, data.refresh_after_ms!));
  }
  private scheduleRefresh(delay: number): void {
    if (this.refreshTimer >= 0) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout((): void => { this.refreshTimer = -1; this.renew(); }, delay);
  }
  updateCode(code: string): void {
    mainThread(); if (this.destroyed || this.failed || this.terminated) return;
    if (!opaque(code, 8192)) { this.listener.onError(2001, 'invalid_code'); return; }
    this.renew(code);
  }
  private async renew(code?: string): Promise<void> {
    if (this.destroyed || this.failed || this.terminated || !this.config) return;
    if (this.renewing) { if (code !== undefined) this.pendingCode = code; return; }
    if (!this.sessionId) { if (code !== undefined) { this.currentCode = code; await this.load(); } else this.needCode(); return; }
    if (this.waitingCode && code === undefined) return;
    if (this.refreshTimer >= 0) clearTimeout(this.refreshTimer); this.refreshTimer = -1;
    this.renewing = true; const epoch = this.epoch, request = ++this.request;
    const body: GPRequest = { session_id: this.sessionId }; if (code !== undefined) body.code = code;
    try {
      const data = await this.http.post(this.config.origin, code === undefined ? '/v2/sdk/session/refresh' : '/v2/sdk/session/reauthenticate', body, this.ticket);
      if (!this.current(epoch, request)) return;
      this.accept(data, true);
      this.connected = false;
      if (this.network) this.network.token = this.ticket;
      if (this.moduleLoaded && this.runtime && !await this.runtime.dispatch('ticket', { token: this.ticket, expire_date: this.expires } as GPTicket)) throw new GPFailure(2104, 'ticket_delivery_failed');
    } catch (error) {
      if (!this.current(epoch, request)) return;
      const e = failure(error as Error);
      if (e.code === 2008 || e.code === 2009 || e.code === 2010 || e.code === 2018) this.needCode();
      else if (e.code === 2103 || e.code === 2015 || e.code === 2016) this.retryRenew(code);
      else this.fail(e.code, e.message);
    } finally {
      this.renewing = false; this.loadRuntime();
      const pending = this.pendingCode; this.pendingCode = undefined;
      if (pending !== undefined && !this.destroyed && !this.failed && !this.terminated) this.renew(pending);
    }
  }
  private retryRenew(code?: string): void {
    if (Date.now() >= this.expires) { this.needCode(); return; }
    const delay = Math.min(1000 * Math.pow(2, Math.min(this.retryAttempt++, 3)), Math.max(1, this.expires - Date.now()));
    if (this.refreshTimer >= 0) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout((): void => {
      this.refreshTimer = -1;
      if (Date.now() >= this.expires) this.needCode(); else this.renew(code);
    }, delay);
  }
  private needCode(): void {
    if (this.destroyed || this.failed || this.terminated) return; this.connected = false;
    if (this.refreshTimer >= 0) clearTimeout(this.refreshTimer); this.refreshTimer = -1;
    if (this.waitingCode) { this.state('gp_session', JSON.stringify({ state: 'needs_auth', reason: 'needs_auth' })); return; }
    this.waitingCode = true;
    this.codeTimer = setTimeout((): void => { if (this.waitingCode) this.fail(2018, 'authentication_deadline'); }, 30000);
    const request = this.request;
    // The host may destroy or synchronously supply code from the state callback.
    this.state('gp_session', JSON.stringify({ state: 'needs_auth', reason: 'needs_auth' }));
    if (!this.destroyed && !this.failed && !this.terminated && this.waitingCode && request === this.request && this.pendingCode === undefined) this.listener.onExpireCode();
  }
  private nativeEvent(method: string, payload: string): void {
    if (method === 'releaseError') {
      if (this.destroyed && !this.releaseCompleted) this.reportReleaseFailure('native_release_failed');
      return;
    }
    if (this.destroyed || this.failed || this.terminated) return;
    if (method === 'windowPresented' || method === 'windowUnavailable') {
      try {
        const presentation = JSON.parse(payload) as GPPresentation;
        if (presentation.sessionGeneration !== this.epoch || typeof presentation.mountToken !== 'string' ||
          typeof presentation.renderReady !== 'boolean' || presentation.renderReady !== (method === 'windowPresented')) return;
        this.windowPresented = presentation.renderReady;
        this.state('gp_presentation', JSON.stringify(presentation)); this.maybeStarted();
      } catch (_) { this.fail(2104, 'invalid_presentation_event'); }
      return;
    }
    if (method === 'sceneReady') { this.sceneReady = true; this.state('gp_loading', JSON.stringify({ stage: 'scene_ready', completedBytes: 0, totalBytes: 0, retryable: false })); this.loadRuntime(); this.maybeStarted(); return; }
    if (method === 'event') {
      try {
        const event = JSON.parse(payload) as GPRuntimeEvent;
        if (event.type === 'network') this.nativeEvent('networkChanged', JSON.stringify(event.payload));
        else if (event.type === 'game-state') { const state = event.payload as GPRuntimeState; if (!opaque(state.state, 64) || !state.value) throw new Error('state'); this.state(state.state, JSON.stringify(state.value)); }
        else if (event.type === 'player-state') { const state = event.payload as GPRuntimeState; if (!state.uid || !opaque(state.uid, 200) || !opaque(state.state, 64) || !state.value) throw new Error('player'); this.player(state.uid, state.state, JSON.stringify(state.value)); }
      } catch (_) { this.fail(2104, 'invalid_runtime_event'); } return;
    }
    if (method === 'sdkError' || method === 'error') { this.fail(2104, 'runtime_error'); return; }
    if (method !== 'networkChanged') return;
    try {
      const event = JSON.parse(payload) as GPEvent, scope = this.scope();
      if (event.schema !== 2 || event.generation !== scope.generation || event.environment !== scope.environment ||
        event.appId !== scope.appId || event.mgId !== scope.mgId || event.roomId !== scope.roomId ||
        event.userId !== scope.userId || event.sessionId !== scope.sessionId) return;
      if (event.type === 'connection') {
        this.connected = event.state === 'connected';
        if (this.connected) { this.state('gp_session', JSON.stringify({ state: 'connected', reason: '' })); this.maybeStarted(); }
        else if (event.state === 'credential-required') this.renew();
        else if (event.state === 'error') this.fail(2103, 'connection_failed');
        else this.state('gp_session', JSON.stringify({ state: 'reconnecting', reason: event.state }));
      } else if (event.type === 'credential-required') this.renew();
      else if (event.type === 'state') {
        const room = event.room;
        if (!room || room.id !== this.params.roomId || !Number.isSafeInteger(room.revision) || room.revision < 1) throw new Error('room');
        this.hasState = true; this.maybeStarted();
      } else if (event.type === 'error') {
        const reason = event.code ?? 'runtime_error';
        if (reason === 'game_closed') this.terminateConnection();
        else if (reason === 'needs_auth' || reason === 'unauthenticated') this.needCode();
        else if (['compute_busy', 'stale_state', 'invalid_phase', 'room_full'].indexOf(reason) >= 0) this.listener.onError(2104, reason);
        else this.fail(reason === 'maintenance' ? 2017 : reason === 'upgrade_required' ? 2013 : 2104, reason);
      }
    } catch (_) { this.fail(2104, 'invalid_runtime_event'); }
  }
  private loadRuntime(): void {
    if (this.destroyed || this.failed || this.terminated || !this.sceneReady || this.moduleLoaded || this.renewing || this.waitingCode || !this.network || !this.runtime || Date.now() >= this.expires) return;
    this.moduleLoaded = true; this.network.token = this.ticket;
    this.state('gp_session', JSON.stringify({ state: 'synchronizing', reason: '' }));
    this.runtime.dispatch('load', this.network).then((accepted: boolean): void => {
      if (!this.destroyed && !this.failed && !this.terminated && !accepted) this.fail(2104, 'platform_load_rejected');
    });
  }
  private state(key: string, json: string): void {
    if (this.destroyed || this.states.get(key) === json) return;
    this.states.set(key, json); this.listener.onGameStateChange(key, json);
  }
  private player(uid: string, state: string, json: string): void {
    if (this.destroyed || this.failed || this.terminated) return;
    let entries = this.players.get(uid); if (!entries) { entries = new Map<string, string>(); this.players.set(uid, entries); }
    if (entries.get(state) === json) return; entries.set(state, json); this.listener.onPlayerStateChange(uid, state, json);
  }
  private maybeStarted(): void {
    if (!this.destroyed && !this.failed && !this.terminated && !this.started && !this.waitingCode &&
      !this.renewing && Date.now() < this.expires && this.sceneReady && this.connected && this.hasState && this.windowPresented) {
      this.started = true; this.runtime?.loadingAnimation.complete(Date.now()); this.refreshInfo('ready');
      this.state('gp_loading', JSON.stringify({ stage: 'ready', completedBytes: 0, totalBytes: 0, retryable: false }));
      // The host can synchronously destroy or replace authentication from a state callback.
      if (!this.destroyed && !this.failed && !this.terminated && !this.waitingCode && !this.renewing && Date.now() < this.expires) this.listener.onGameStarted();
      else if (!this.destroyed) this.started = false;
    }
  }
  /** Completion reports JS dispatch only; observe the authoritative listener for gameplay success. */
  async notifyStateChange(state: string, json: string, completion?: GPCompletion): Promise<void> {
    mainThread(); let code = 0;
    try {
      if (this.destroyed || this.failed || this.terminated || !this.started || !this.connected || Date.now() >= this.expires || !this.runtime) throw new GPFailure(2102, 'invalid_state');
      if (typeof json !== 'string' || json.length > 16384) throw new GPFailure(2001, 'invalid_argument');
      const input = JSON.parse(json) as GPCommandInput;
      if (!input || Array.isArray(input)) throw new GPFailure(2001, 'invalid_argument');
      if (state === 'app_common_open_sound' || state === 'app_common_game_sound_volume') {
        const audio: GPAudioCommand = {};
        if (state === 'app_common_open_sound') {
          if (typeof input.isOpen !== 'boolean' || Object.keys(input).some((key: string): boolean => key !== 'isOpen')) throw new GPFailure(2001, 'invalid_argument');
          audio.enabled = input.isOpen;
        } else {
          if (!Number.isInteger(input.volume) || input.volume! < 0 || input.volume! > 100 || Object.keys(input).some((key: string): boolean => key !== 'volume')) throw new GPFailure(2001, 'invalid_argument');
          audio.volume = input.volume! / 100;
        }
        if (!await this.runtime.dispatch('set-audio', audio)) throw new GPFailure(2104, 'command_delivery_failed');
      } else {
        if (!/^[a-z][a-z0-9_]{0,127}$/.test(state)) throw new GPFailure(2001, 'invalid_argument');
        const command: GPStateCommand = { name: state, payload: input };
        if (!await this.runtime.dispatch('command', command)) throw new GPFailure(2104, 'command_delivery_failed');
      }
    } catch (error) { code = error instanceof GPFailure ? error.code : 2001; }
    completion?.(code, code ? 'command_rejected' : '');
  }
  getGameState(state: string): string { mainThread(); return this.states.get(state) ?? '{}'; }
  getPlayerState(uid: string, state: string): string { mainThread(); return this.players.get(uid)?.get(state) ?? '{}'; }
  playMG(): void { mainThread(); if (!this.destroyed && !this.failed && !this.terminated) this.runtime?.visibility(true); }
  pauseMG(): void { mainThread(); if (!this.destroyed) this.runtime?.visibility(false); }
  /** A closed connection is terminal for its ticket; only the host authority can classify global gameplay end. */
  private terminateConnection(): void {
    if (this.destroyed || this.failed || this.terminated) return;
    this.terminated = true; this.connected = false; this.windowPresented = false;
    this.request++; this.http.cancel(); this.clearTimers(); this.pendingCode = undefined;
    this.runtime?.visibility(false);
    this.state('gp_session', JSON.stringify({ state: 'terminated', reason: 'game_closed', retryable: false }));
  }
  /** Internal presentation barrier for a host transferring the same Session to a new View. */
  async detachPresentation(): Promise<void> { mainThread(); await this.runtime?.detachPresentation(); }
  private fail(code: number, message: string, report?: GPErrorReport): void {
    this.refreshInfo('error [' + code + ']');
    if (this.destroyed || this.failed || this.terminated) return; this.failed = true; this.connected = false;
    this.request++; this.http.cancel(); this.clearTimers(); this.runtime?.visibility(false);
    this.state('gp_session', JSON.stringify({ state: 'failed', reason: message, error_code: code,
      retryable: [2015, 2016, 2017].indexOf(code) >= 0 || ['transport_error', 'connection_failed'].indexOf(message) >= 0,
      error_report: report ?? ErrorCatalogGenerated.report('platform', message, code, 'session') }));
    if (!this.destroyed) this.listener.onError(code, message);
  }
  private clearTimers(): void {
    if (this.refreshTimer >= 0) clearTimeout(this.refreshTimer); if (this.codeTimer >= 0) clearTimeout(this.codeTimer);
    this.refreshTimer = -1; this.codeTimer = -1;
  }
  destroyMG(): void {
    mainThread(); if (this.destroyed) return;
    this.layout.close();
    this.destroyed = true; this.view.infoText = ''; this.request++; this.http.cancel(); this.clearTimers(); this.view.visible = false;
    if (this.config && this.sessionId && this.ticket) {
      const revoke = new PlatformHTTP();
      this.revokeTask = revoke.post(this.config.origin, '/v2/sdk/session/destroy', { session_id: this.sessionId }, this.ticket)
        .then((_data: GPData): void => {}).catch((_error: Error): void => {}).finally((): void => revoke.cancel());
    }
    this.ticket = ''; this.currentCode = ''; this.pendingCode = undefined; this.states.clear(); this.players.clear();
    // Native owns its window until actual detach. UI removal and native cleanup
    // can run independently; a timer must not pretend to order the two.
    this.releaseTask = this.finishDestroy();
  }
  private reportReleaseFailure(reason: string): void {
    if (this.releaseReported) return; this.releaseReported = true;
    this.listener.onError(2104, reason);
  }
  private async finishDestroy(): Promise<void> {
    const report = (): void => this.reportReleaseFailure('destroy_not_confirmed');
    const timeout = setTimeout(report, 8000);
    let contentClosed = false, transportClosed = false, released = false;
    const content = (async (): Promise<void> => {
      try { await this.content?.close(); contentClosed = true; } catch (_) { report(); }
    })();
    const transport = (async (): Promise<void> => {
      try { await this.http.close(); await this.revokeTask; transportClosed = true; } catch (_) { report(); }
    })();
    const runtime = (async (): Promise<void> => {
      try { released = this.runtime ? await this.runtime.destroy() : true; } catch (_) { report(); }
    })();
    await Promise.all([content, transport, runtime]);
    clearTimeout(timeout);
    if (!contentClosed || !transportClosed || !released) { report(); return; }
    if (this.releaseCompleted) return; this.releaseCompleted = true;
    this.view.session = undefined; this.runtime = undefined;
    if (active === this) active = undefined;
    this.listener.onGameDestroyed();
  }
}
