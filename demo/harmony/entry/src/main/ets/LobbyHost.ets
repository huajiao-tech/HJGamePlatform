import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { GamePlatformV2, GPGameController, GPGameInfo, GPGameListenerAdapter, GPGameViewModel,
  GPInitParams, GPLoadParams, GPServiceConfig } from 'game-platform-v2';
import { DemoGame, DemoProfile, DemoRoom, DemoRooms, LobbyClient, parseInvite, secureOrigin } from './LobbyClient';

interface PlayerState {
  isIn: boolean;
}

interface SessionState {
  state: string;
  reason: string;
}

export interface LobbyState {
  connected: boolean;
  busy: boolean;
  status: string;
  error: string;
  userId: string;
  environment: string;
  games: GPGameInfo[];
  selectedGameId: string;
  rooms: DemoRoom[];
  directoryStatus: string;
  directoryHealthy: boolean;
  refreshingRooms: boolean;
  room?: DemoRoom;
  model?: GPGameViewModel;
  invite: string;
}

export function formatLobbyTime(timestamp: number): string {
  const time = new Date(timestamp);
  return time.getHours().toString().padStart(2, '0') + ':' +
    time.getMinutes().toString().padStart(2, '0') + ':' + time.getSeconds().toString().padStart(2, '0');
}

class LobbyListener extends GPGameListenerAdapter {
  private readonly host: LobbyHost;
  private readonly generation: number;

  constructor(host: LobbyHost, generation: number) {
    super();
    this.host = host;
    this.generation = generation;
  }

  onGameStarted(): void {
    this.host.started(this.generation);
  }

  onExpireCode(): void {
    void this.host.renewCode(this.generation);
  }

  onGameDestroyed(): void {
    this.host.destroyed(this.generation);
  }

  onGameStateChange(name: string, data: string): void {
    this.host.gameState(this.generation, name, data);
  }

  onPlayerStateChange(user: string, name: string, data: string): void {
    this.host.playerState(this.generation, user, name, data);
  }

  onError(code: number, message: string): void {
    this.host.sdkError(this.generation, code, message);
  }
}

export class LobbyHost {
  static active?: LobbyHost;
  private readonly sdk: GamePlatformV2;
  private readonly changed: (state: LobbyState) => void;
  private client?: LobbyClient;
  private profile?: DemoProfile;
  private games: GPGameInfo[] = [];
  private selectedGameId = '';
  private rooms: DemoRoom[] = [];
  private directoryStatus = '正在读取房间…';
  private directoryHealthy = false;
  private refreshingRooms = false;
  private directoryEpoch = 0;
  private directoryTimer = -1;
  private room?: DemoRoom;
  private controller?: GPGameController;
  private model?: GPGameViewModel;
  private busy = false;
  private foreground = true;
  private disposed = false;
  private status = '输入 HTTPS 大厅地址后连接';
  private error = '';
  private invite = '';
  private generation = 0;
  private seatIn = false;
  private sessionClosed = false;
  private renewing = false;
  private createGame = '';
  private createID = '';
  private handleDeparture?: (confirmed: boolean) => void;
  private handleDestroy?: () => void;
  private releaseTask?: Promise<void>;
  private disposal?: Promise<void>;

  constructor(context: common.UIAbilityContext, changed: (state: LobbyState) => void) {
    this.changed = changed;
    this.sdk = new GamePlatformV2(context);
    LobbyHost.active = this;
    this.render();
  }

  async connect(input: string): Promise<void> {
    if (this.room || this.controller) return;
    await this.perform('正在连接大厅…', async (): Promise<void> => {
      const origin = secureOrigin(input);
      this.stopDirectory();
      this.profile = undefined;
      this.games = [];
      this.rooms = [];
      this.directoryStatus = '正在读取房间…';
      this.directoryHealthy = false;
      this.sdk.uninitSDK();
      if (this.client?.origin !== origin) {
        this.client?.dispose();
        this.client = new LobbyClient(origin);
        this.selectedGameId = '';
        this.createGame = '';
        this.createID = '';
      }
      const client = this.client!;
      const profile = await client.bootstrap();
      if (this.disposed) return;
      this.profile = profile;
      this.render();
      await this.initialize(profile);
      if (this.disposed) return;
      const catalog = this.sdk.getMGList();
      const authorizedGames: GPGameInfo[] = [];
      profile.games.forEach((game: DemoGame): void => {
        const authorized = catalog.find((info: GPGameInfo): boolean => info.mgId === game.mg_id);
        if (authorized) authorizedGames.push(new GPGameInfo(authorized.mgId, game.name, authorized.module));
      });
      if (!authorizedGames.length) throw new Error('游戏授权尚未就绪');
      this.games = authorizedGames;
      if (!this.hasGame(this.selectedGameId)) this.selectedGameId = this.games[0].mgId;
      this.status = '从列表加入房间，或创建新房间';
      this.startDirectory();
    });
  }

  async refresh(): Promise<void> {
    await this.refreshDirectory(true);
  }

  selectGame(gameID: string): void {
    if (this.busy || this.room || !this.hasGame(gameID)) return;
    this.selectedGameId = gameID;
    this.render();
  }

  inviteFor(room: DemoRoom): string {
    if (!this.client || !this.hasGame(room.mg_id)) return '';
    return this.client.invite(room);
  }

  async create(gameID: string = this.selectedGameId): Promise<void> {
    if (!this.profile || this.room || !this.hasGame(gameID)) return;
    await this.perform('正在创建房间', async (): Promise<void> => {
      if (this.createGame !== gameID || !this.createID) {
        this.createGame = gameID;
        this.createID = 'create-' + util.generateRandomUUID();
      }
      const room = await this.client!.create(this.profile!.user_id, gameID, this.createID);
      this.createID = '';
      await this.enter(room, room.room_id, gameID);
    });
  }

  async join(input: string): Promise<void> {
    if (!this.profile || !this.games.length || this.room) return;
    await this.perform('正在加入房间', async (): Promise<void> => {
      const binding = parseInvite(this.client!.origin, input);
      if (binding.gameID && !this.hasGame(binding.gameID)) throw new Error('邀请链接不属于此测试入口');
      const offered = await this.client!.room(binding.roomID);
      if (offered.room_id !== binding.roomID || (binding.gameID && offered.mg_id !== binding.gameID)) {
        throw new Error('邀请游戏与房间不匹配');
      }
      if (!this.hasGame(offered.mg_id)) throw new Error('当前应用未获准接入此游戏');
      const room = await this.client!.join(this.profile!.user_id, binding.roomID);
      await this.enter(room, binding.roomID, offered.mg_id);
    });
  }

  async leave(): Promise<void> {
    if (!this.room || !this.profile) return;
    await this.perform('正在退出房间…', async (): Promise<void> => {
      const room = this.room!;
      if (this.seatIn && !this.sessionClosed) await this.leaveSeat();
      await this.client!.leave(this.profile!.user_id, room);
      await this.releaseRuntime();
      this.returnToLobby('已退出');
    });
  }

  async close(target?: DemoRoom): Promise<void> {
    const room = target ?? this.room;
    if (!room || !this.profile || this.profile.user_id !== room.created_by) return;
    if (this.room && this.room.room_id !== room.room_id) return;
    await this.perform('正在关闭房间', async (): Promise<void> => {
      let result = await this.client!.close(this.profile!.user_id, room.room_id);
      const deadline = Date.now() + 60000;
      while (result.state === 'closing' && Date.now() < deadline && !this.disposed) {
        this.status = '正在等待服务端确认关房…';
        this.render();
        await new Promise<void>(resolve => setTimeout(resolve, 1000));
        if (this.disposed) return;
        result = await this.client!.room(room.room_id);
      }
      if (result.state !== 'closed' || result.room_id !== room.room_id || result.mg_id !== room.mg_id ||
        !result.close_operation_id || !Number.isSafeInteger(result.closed_at) || result.closed_at! <= 0) {
        throw new Error('尚未确认平台关闭事实，请刷新后重试');
      }
      if (this.room?.room_id === room.room_id) await this.releaseRuntime();
      this.rooms = this.rooms.filter((item: DemoRoom): boolean => item.room_id !== room.room_id);
      this.returnToLobby('房间已关闭');
    });
  }

  pause(): void {
    this.foreground = false;
    this.stopDirectory();
    this.controller?.pauseMG();
  }

  resume(): void {
    this.foreground = true;
    this.controller?.playMG();
    this.startDirectory();
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    this.stopDirectory();
    this.handleDeparture?.(false);
    this.client?.dispose();
    const release = this.releaseRuntime();
    this.sdk.uninitSDK();
    if (LobbyHost.active === this) LobbyHost.active = undefined;
    this.disposal = release.then((): Promise<void> => this.sdk.uninitSDKAndWait());
    return this.disposal;
  }

  started(generation: number): void {
    if (!this.current(generation) || this.busy) return;
    this.status = '游戏已连接';
    this.error = '';
    this.render();
  }

  async renewCode(generation: number): Promise<void> {
    if (!this.current(generation) || this.renewing || this.sessionClosed) return;
    this.renewing = true;
    try {
      const code = await this.client!.code(this.profile!.user_id, this.room!);
      if (this.current(generation)) this.controller!.updateCode(code);
    } catch (error) {
      if (this.current(generation) && !this.busy) {
        this.error = '续期失败：' + this.message(error as Error);
        this.render();
      }
    } finally {
      if (this.generation === generation) this.renewing = false;
    }
  }

  gameState(generation: number, name: string, data: string): void {
    if (!this.current(generation) || name !== 'gp_session') return;
    try {
      const state = JSON.parse(data) as SessionState;
      if (state.state === 'terminated' && state.reason === 'game_closed') {
        this.sessionClosed = true;
        this.handleDeparture?.(true);
        if (!this.busy) {
          this.status = '房间已由房主关闭';
          this.render();
        }
      } else if (state.reason === 'left') {
        this.seatIn = false;
        this.handleDeparture?.(true);
      } else if (!this.busy && state.state === 'reconnecting') {
        this.status = '连接中断，正在恢复';
        this.render();
      } else if (!this.busy && state.state === 'connected' && this.status === '连接中断，正在恢复') {
        this.status = '游戏已连接';
        this.render();
      }
    } catch (_) {
      // State payloads only affect the active session when they match the expected shape.
    }
  }

  playerState(generation: number, user: string, name: string, data: string): void {
    if (!this.current(generation) || user !== this.profile?.user_id || name !== 'mg_common_player_in') return;
    try {
      const state = JSON.parse(data) as PlayerState;
      if (typeof state.isIn !== 'boolean') return;
      this.seatIn = state.isIn;
      if (!this.seatIn) this.handleDeparture?.(true);
    } catch (_) {
      // Keep the last valid authoritative seat value.
    }
  }

  destroyed(generation: number): void {
    if (generation !== this.generation) return;
    this.model = undefined;
    this.controller = undefined;
    this.handleDestroy?.();
    this.handleDestroy = undefined;
    this.releaseTask = undefined;
    this.render();
  }

  sdkError(generation: number, code: number, message: string): void {
    if (!this.current(generation)) return;
    if (this.handleDestroy && message === 'destroy_not_confirmed') {
      this.status = '游戏仍在清理，暂时无法切换';
      this.render();
      return;
    }
    if (this.busy) return;
    this.error = '游戏错误 ' + code.toString() + ' · ' + this.message(new Error(message));
    this.render();
  }

  private async enter(room: DemoRoom, roomID: string, gameID: string): Promise<void> {
    if (this.disposed) return;
    if (room.room_id !== roomID || room.mg_id !== gameID || room.state !== 'open' ||
      !room.membership_id || !room.invite_path) throw new Error('大厅返回的房间无效');
    this.stopDirectory();
    this.room = room;
    this.seatIn = false;
    this.sessionClosed = false;
    this.renewing = false;
    this.invite = this.client!.invite(room);
    const code = await this.client!.code(this.profile!.user_id, room);
    if (this.disposed) return;
    this.generation++;
    const params = new GPLoadParams(this.profile!.user_id, room.room_id, code, room.mg_id);
    this.controller = this.sdk.loadMG(params, new LobbyListener(this, this.generation));
    this.model = this.controller.getGameView();
    if (!this.foreground) this.controller.pauseMG();
    this.status = '正在加载游戏…';
  }

  private initialize(profile: DemoProfile): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const params = GPInitParams.forApplication(profile.app_id, profile.app_key,
        new GPServiceConfig(profile.platform_origin));
      this.sdk.initSDK(params, (code: number, message: string): void => {
        if (code === 0) resolve();
        else reject(new Error('SDK ' + code.toString() + ' · ' + message));
      });
    });
  }

  private leaveSeat(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout((): void => finish(false), 8000);
      const finish = (confirmed: boolean): void => {
        clearTimeout(timer);
        this.handleDeparture = undefined;
        if (confirmed) resolve();
        else reject(new Error('游戏尚未确认离座，请重试'));
      };
      this.handleDeparture = finish;
      void this.controller!.notifyStateChange('app_common_self_in', '{"isIn":false}', (code: number): void => {
        if (code && this.handleDeparture === finish) finish(false);
      });
    });
  }

  private releaseRuntime(): Promise<void> {
    const controller = this.controller;
    if (!controller) return Promise.resolve();
    if (!this.releaseTask) {
      this.releaseTask = new Promise<void>((resolve: () => void): void => { this.handleDestroy = resolve; });
      controller.destroyMG();
    }
    return this.releaseTask;
  }

  private returnToLobby(status: string): void {
    this.room = undefined;
    this.invite = '';
    this.seatIn = false;
    this.sessionClosed = false;
    this.status = status;
    this.directoryHealthy = false;
    this.stopDirectory();
    this.startDirectory();
    this.render();
  }

  private canPollDirectory(): boolean {
    return !this.disposed && this.foreground && !this.room && this.profile !== undefined && this.games.length > 0;
  }

  private startDirectory(): void {
    if (!this.canPollDirectory() || this.directoryTimer !== -1) return;
    this.directoryTimer = setInterval((): void => { void this.refreshDirectory(); }, 5000);
    void this.refreshDirectory();
  }

  private stopDirectory(): void {
    if (this.directoryTimer !== -1) clearInterval(this.directoryTimer);
    this.directoryTimer = -1;
    this.directoryEpoch++;
    this.refreshingRooms = false;
  }

  private async refreshDirectory(manual: boolean = false): Promise<void> {
    if (!this.canPollDirectory() || this.refreshingRooms) return;
    const epoch = this.directoryEpoch;
    const profile = this.profile!;
    const client = this.client!;
    this.refreshingRooms = true;
    if (manual) this.directoryStatus = '正在刷新…';
    this.render();
    try {
      const data = await client.list();
      if (epoch !== this.directoryEpoch) return;
      this.validateDirectory(data, profile);
      if (data.boot_id !== profile.boot_id) {
        const fresh = await client.bootstrap(profile.user_id);
        if (epoch !== this.directoryEpoch) return;
        if (fresh.boot_id !== data.boot_id || fresh.user_id !== profile.user_id || fresh.app_id !== profile.app_id ||
          fresh.app_key !== profile.app_key || fresh.environment !== profile.environment ||
          fresh.platform_origin !== profile.platform_origin || fresh.public_origin !== profile.public_origin) {
          throw new Error('Demo 正在重启，请刷新列表');
        }
        this.profile = fresh;
      }
      this.rooms = data.rooms.filter((room: DemoRoom): boolean => this.hasGame(room.mg_id));
      this.directoryHealthy = true;
      this.directoryStatus = this.rooms.length.toString() + ' 间房 · 更新于 ' + formatLobbyTime(Date.now());
    } catch (error) {
      if (epoch !== this.directoryEpoch) return;
      this.directoryHealthy = false;
      this.directoryStatus = '刷新失败：' + this.message(error as Error) + '，可手动重试';
    } finally {
      if (epoch === this.directoryEpoch) {
        this.refreshingRooms = false;
        this.render();
      }
    }
  }

  private validateDirectory(data: DemoRooms, profile: DemoProfile): void {
    if (!data.boot_id || !Array.isArray(data.rooms) || data.rooms.length > 128) {
      throw new Error('房间列表响应无效');
    }
    const seen = new Set<string>();
    const games = new Set<string>(profile.games.map((game: DemoGame): string => game.mg_id));
    for (const room of data.rooms) {
      if (!room || !games.has(room.mg_id) || typeof room.room_id !== 'string' ||
        !/^d-[A-Za-z0-9_-]{1,120}$/.test(room.room_id) || !room.room_id.startsWith('d-' + data.boot_id + '-') ||
        seen.has(room.room_id) || (room.state !== 'open' && room.state !== 'closing') || !room.created_by ||
        !Number.isSafeInteger(room.member_count) || room.member_count! < 0 ||
        !Number.isSafeInteger(room.created_at) || room.created_at! <= 0) {
        throw new Error('房间列表响应无效');
      }
      seen.add(room.room_id);
    }
  }

  private hasGame(gameID: string): boolean {
    return this.games.some((game: GPGameInfo): boolean => game.mgId === gameID);
  }

  private current(generation: number): boolean {
    return !this.disposed && generation === this.generation && this.controller !== undefined;
  }

  private message(error: Error): string {
    const message = error.message ?? '';
    switch (message) {
      case 'demo_room_closed': return '房间已关闭，请选择其他房间';
      case 'demo_room_not_found': return '房间已不存在，请刷新列表';
      case 'demo_reset': return '服务已重启，请刷新列表';
      case 'demo_capacity': return 'Demo 容量已满，请稍后重试';
    }
    return message.length > 0 && message.length < 100 ? message : '连接失败，请检查大厅地址与网络';
  }

  private async perform(status: string, action: () => Promise<void>): Promise<void> {
    if (this.busy || this.disposed) return;
    const previous = this.status;
    this.busy = true;
    this.status = status;
    this.error = '';
    this.render();
    try {
      await action();
    } catch (error) {
      this.status = previous;
      this.error = this.message(error as Error);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private render(): void {
    if (this.disposed) return;
    this.changed({
      connected: this.games.length > 0, busy: this.busy, status: this.status, error: this.error,
      userId: this.profile?.user_id ?? '', environment: this.profile?.environment ?? '',
      games: this.games, selectedGameId: this.selectedGameId, rooms: this.rooms,
      directoryStatus: this.directoryStatus,
      directoryHealthy: this.directoryHealthy, refreshingRooms: this.refreshingRooms,
      room: this.room, model: this.model, invite: this.invite
    });
  }
}
