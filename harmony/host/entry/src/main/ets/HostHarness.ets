import { common } from '@kit.AbilityKit';
import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import process from '@ohos.process';
import { GamePlatformV2, GPGameController, GPInitParams, GPServiceConfig, GPLoadParams, GPGameListener,
  GPGameViewModel } from 'game-platform-v2';

interface HostFixture {
  schema: number; runId: string; appId: string; appKey: string; environment: string; baseUrl: string;
  userId: string; roomId: string; mgId: string; mockOrigin: string; password: string;
  scenario: string; probeMgId: string;
}
interface MockRequest { uid?: string; password?: string; }
interface MockData { access_token?: string; code?: string; }
interface MockReply { ret_code: number; data: MockData; }
interface EventRecord { event: string; timeMs: number; cycle: number; }
interface HostReport { schema: number; runId: string; scenario: string; passed: boolean; reason: string;
  cycles: number; events: EventRecord[]; }
interface State { state?: string; isIn?: boolean; seats?: string[]; }

/** Debug-only host. Credentials live only in the private file/memory, never in logs or the HAR. */
export class HostHarness implements GPGameListener {
  static active?: HostHarness;
  private context: common.UIAbilityContext;
  private fixture?: HostFixture;
  private sdk?: GamePlatformV2;
  private controller?: GPGameController;
  private changed: (model: GPGameViewModel, state: string) => void;
  private events: EventRecord[] = [];
  private requests: Set<http.HttpRequest> = new Set<http.HttpRequest>();
  private loginToken: string = '';
  private cycle: number = 0;
  private stage: string = 'created';
  private finished: boolean = false;
  private wantedPass: boolean = false;
  private reason: string = '';
  private renewRequested: boolean = false;
  private reconnectSeen: boolean = false;
  private timeout: number = -1;
  constructor(context: common.UIAbilityContext, changed: (model: GPGameViewModel, state: string) => void) {
    this.context = context; this.changed = changed; HostHarness.active = this;
  }
  async start(): Promise<void> {
    try {
      this.checkpoint('waiting_fixture');
      const file = this.context.getApplicationContext().filesDir + '/platform-fixture.json';
      // API24 exposes the debug app sandbox only after its first launch. The
      // driver sends the private fixture through hdc file transfer while this
      // host waits; no credentials are passed in Want arguments or logs.
      const until = Date.now() + 20000;
      while (!this.finished && !fs.accessSync(file) && Date.now() < until) {
        await new Promise<void>((resolve): void => { setTimeout(resolve, 100); });
      }
      if (this.finished) return;
      const raw = fs.readTextSync(file); if (raw.length > 65536) throw new Error('fixture');
      const fixture = JSON.parse(raw) as HostFixture; fs.unlinkSync(file);
      if (fixture.schema !== 1 || !/^[a-f0-9]{32}$/.test(fixture.runId) || fixture.environment !== 'test' ||
        !/^https:\/\/[^/?#@\s]+$/.test(fixture.mockOrigin) ||
        ['load','lifecycle','switch','reauth','renewal'].indexOf(fixture.scenario) < 0 ||
        !fixture.appId || !fixture.appKey || !fixture.userId || !fixture.roomId || !fixture.password || !fixture.mgId) throw new Error('fixture');
      this.fixture = fixture; this.stage = 'initializing';
      this.checkpoint('sdk_init');
      this.timeout = setTimeout((): void => this.stop(false, 'journey_timeout'), 90000);
      this.sdk = new GamePlatformV2(this.context);
      this.sdk.initSDK(new GPInitParams(fixture.appId, fixture.appKey, fixture.userId, new GPServiceConfig(fixture.baseUrl)), (code: number): void => {
        if (this.finished) return;
        if (code !== 0) { this.stop(false, 'sdk_init_' + code); return; }
        if (!this.sdk!.getMGList().some(game => game.mgId === fixture.mgId) ||
          fixture.scenario === 'switch' && !this.sdk!.getMGList().some(game => game.mgId === fixture.probeMgId)) {
          this.stop(false, 'catalog_mismatch'); return;
        }
        this.checkpoint('catalog_ready'); this.record('init_ok'); this.login();
      });
    } catch (_) { this.stop(false, 'fixture_invalid'); }
  }
  private async request(path: string, body: MockRequest): Promise<MockData> {
    if (!this.fixture || this.finished || ['/app/login','/app/code'].indexOf(path) < 0) throw new Error('state');
    const request = http.createHttp(); this.requests.add(request);
    const header: Record<string, string> = { 'Content-Type':'application/json' };
    if (this.loginToken) header['Authorization'] = 'Bearer ' + this.loginToken;
    let timeout = -1;
    try {
      const deadline = new Promise<http.HttpResponse>((_resolve, reject): void => {
        timeout = setTimeout((): void => { request.destroy(); reject(new Error('timeout')); }, 8000);
      });
      const response = await Promise.race([request.request(this.fixture.mockOrigin + path, {
        method:http.RequestMethod.POST, header:header, extraData:JSON.stringify(body), usingCache:false,
        expectDataType:http.HttpDataType.STRING, maxLimit:262144, maxRedirects:0, connectTimeout:3000, readTimeout:3000
      }),deadline]);
      if (response.responseCode !== 200 || typeof response.result !== 'string' || response.result.length > 262144) throw new Error('response');
      const value = JSON.parse(response.result) as MockReply;
      if (value.ret_code !== 0 || !value.data) throw new Error('response'); return value.data;
    } finally { if (timeout >= 0) clearTimeout(timeout); request.destroy(); this.requests.delete(request); }
  }
  private async login(): Promise<void> {
    try {
      const result = await this.request('/app/login', { uid:this.fixture!.userId, password:this.fixture!.password });
      if (this.finished) return;
      if (!result.access_token) throw new Error('token'); this.loginToken = result.access_token; this.record('app_login_ok'); await this.load();
    } catch (_) { this.stop(false, 'app_login_failed'); }
  }
  private async load(): Promise<void> {
    try {
      const data = await this.request('/app/code', {} as MockRequest);
      if (this.finished) return;
      if (!data.code) throw new Error('code'); this.stage = 'loading'; this.record('app_code_ok');
      const game = this.fixture!.scenario === 'switch' && this.cycle === 1 ? this.fixture!.probeMgId : this.fixture!.mgId;
      this.controller = this.sdk!.loadMG(new GPLoadParams(this.fixture!.userId, this.fixture!.roomId,
        data.code, game, 'zh-CN'), this);
      this.changed(this.controller.getGameView(), 'loading');
    } catch (_) { this.stop(false, 'load_failed'); }
  }
  onGameStarted(): void {
    if (this.finished || this.stage !== 'loading') { this.stop(false, 'duplicate_started'); return; }
    this.checkpoint('game_started'); this.record('game_started'); this.stage = 'joining';
    this.controller!.notifyStateChange('app_common_self_in', '{"isIn":true}', (code: number): void => {
      if (code) this.stop(false, 'join_dispatch_' + code);
    });
  }
  onExpireCode(): void {
    if (this.finished) return;
    if (this.fixture!.scenario === 'renewal') {
      if (this.renewRequested || this.stage !== 'waiting_expiry') { this.stop(false, 'unexpected_expiry'); return; }
      this.renewRequested = true; this.stage = 'reauthenticating';
    }
    this.record('expire_code'); this.refreshCode();
  }
  private async refreshCode(): Promise<void> {
    try {
      const data = await this.request('/app/code', {} as MockRequest);
      if (this.finished) return; if (!data.code) throw new Error('code'); this.record('code_updated'); this.controller!.updateCode(data.code);
    } catch (_) { this.stop(false, 'new_code_failed'); }
  }
  onGameStateChange(name: string, json: string): void {
    if (this.finished) return;
    try {
      const value = JSON.parse(json) as State;
      if (name === 'gp_module_state' && Array.isArray(value.seats)) this.membership(value.seats.indexOf(this.fixture!.userId) >= 0);
      if (name === 'gp_session' && this.stage === 'reauthenticating') {
        if (value.state === 'reconnecting') this.reconnectSeen = true;
        if (value.state === 'connected' && this.reconnectSeen) { this.record('reauth_connected'); this.leave(); }
      }
    } catch (_) { this.stop(false, 'state_invalid'); }
  }
  onPlayerStateChange(uid: string, state: string, json: string): void {
    if (this.finished || uid !== this.fixture!.userId || state !== 'mg_common_player_in') return;
    try { const value = JSON.parse(json) as State; if (typeof value.isIn === 'boolean') this.membership(value.isIn); }
    catch (_) { this.stop(false, 'player_state_invalid'); }
  }
  private membership(inside: boolean): void {
    if (this.stage === 'joining' && inside) {
      this.record('authoritative_joined');
      if (this.fixture!.scenario === 'reauth' && !this.renewRequested) {
        this.renewRequested = true; this.stage = 'reauthenticating'; this.refreshCode();
      } else if (this.fixture!.scenario === 'renewal') this.stage = 'waiting_expiry';
      else this.leave();
    } else if (this.stage === 'leaving' && !inside) {
      this.record('authoritative_left'); this.stage = 'destroying'; this.controller!.destroyMG();
    }
  }
  private leave(): void {
    this.stage = 'leaving'; this.controller!.notifyStateChange('app_common_self_in', '{"isIn":false}', (code: number): void => {
      if (code) this.stop(false, 'leave_dispatch_' + code);
    });
  }
  onGameDestroyed(): void {
    this.record('game_destroyed'); this.controller = undefined;
    this.changed(new GPGameViewModel(), 'destroyed');
    if (this.finished) { this.writeReport(); return; }
    this.cycle++;
    const total = this.fixture!.scenario === 'lifecycle' || this.fixture!.scenario === 'switch' ? 3 : 1;
    if (this.cycle < total) this.load(); else this.stop(true, 'completed');
  }
  onError(code: number, _message: string): void { this.stop(false, 'sdk_error_' + code); }
  private record(event: string): void {
    if (process.pid !== process.tid) { this.stop(false, 'callback_off_main'); return; }
    this.events.push({ event:event, timeMs:Date.now(), cycle:this.cycle });
    this.checkpoint(event + '_' + this.cycle);
  }
  private stop(passed: boolean, reason: string): void {
    if (this.finished) return; this.finished = true; this.wantedPass = passed; this.reason = reason;
    this.checkpoint('stopped');
    if (this.timeout >= 0) clearTimeout(this.timeout);
    this.requests.forEach((request: http.HttpRequest): void => request.destroy()); this.requests.clear(); this.loginToken = '';
    if (this.controller) {
      this.controller.destroyMG();
      // A failed destruction must remain a failed journey; write a safe bounded report without fabricating a destroyed event.
      setTimeout((): void => this.writeReport(), 9000);
    } else this.writeReport();
  }
  private writeReport(): void {
    const report: HostReport = { schema:1, runId:this.fixture?.runId ?? '', scenario:this.fixture?.scenario ?? '',
      passed:this.wantedPass && !this.controller, reason:this.reason, cycles:this.cycle, events:this.events };
    try {
      const file = fs.openSync(this.context.getApplicationContext().filesDir + '/platform-result.json', fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try { fs.writeSync(file.fd, JSON.stringify(report)); fs.fsyncSync(file.fd); } finally { fs.closeSync(file); }
      this.checkpoint('report_written');
    } catch (_) { /* Driver treats a missing report as failed. */ }
    this.sdk?.uninitSDK(); this.changed(new GPGameViewModel(), report.passed ? 'PASS' : 'FAIL');
  }
  private checkpoint(phase: string): void {
    // Fixed test-only phases, never fixture contents or raw platform errors.
    try {
      const file = fs.openSync(this.context.getApplicationContext().filesDir + '/platform-diagnostic.json',
        fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try { fs.writeSync(file.fd, JSON.stringify({ schema:1, phase:phase })); } finally { fs.closeSync(file); }
    } catch (_) { /* Missing diagnostics are never a passing journey. */ }
  }
  pause(): void { this.controller?.pauseMG(); }
  resume(): void { this.controller?.playMG(); }
  dispose(): void { this.stop(false, 'host_closed'); }
}
