import { url } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';

export interface DemoGame {
  mg_id: string;
  name: string;
}

export interface DemoProfile {
  user_id: string;
  boot_id: string;
  app_id: string;
  app_key: string;
  environment: string;
  public_origin: string;
  platform_origin: string;
  owner_only_close: boolean;
  games: DemoGame[];
}

export interface DemoRoom {
  room_id: string;
  mg_id: string;
  state: string;
  created_by: string;
  created_at?: number;
  member_count?: number;
  membership_id?: string;
  invite_path?: string;
  close_operation_id?: string;
  closed_at?: number;
}

export interface DemoRooms {
  boot_id: string;
  rooms: DemoRoom[];
}

interface DemoCode {
  user_id: string;
  room_id: string;
  mg_id: string;
  membership_id: string;
  code: string;
}

interface DemoLeave {
  left: boolean;
}

interface DemoReply<T> {
  ret_code: number;
  ret_msg: string;
  data: T;
}

interface DemoRequest {
  user_id?: string;
  mg_id?: string;
  request_id?: string;
  room_id?: string;
  membership_id?: string;
}

export interface Invite {
  roomID: string;
  gameID: string;
}

const GUEST = /(?:^|[;,\r\n]\s*)(__Host-game-demo-guest=[A-Za-z0-9._~%-]+)/;
const ROOM_ID = /^d-[A-Za-z0-9_-]{1,120}$/;
const GAME_ID = /^[1-9][0-9]{0,18}$/;

export function secureOrigin(input: string): string {
  const value = input.trim();
  const parsed = new url.URL(value);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
    (value !== parsed.origin && value !== parsed.origin + '/')) throw new Error('请输入 HTTPS 大厅地址');
  return parsed.origin;
}

export function parseInvite(origin: string, input: string): Invite {
  const value = input.trim();
  if (!value) throw new Error('请填写房号');
  if (!value.includes('://')) {
    if (!ROOM_ID.test(value)) throw new Error('房号格式无效');
    return { roomID: value, gameID: '' };
  }
  const parsed = new url.URL(value);
  const roomIDs = parsed.params.getAll('room_id');
  const gameIDs = parsed.params.getAll('mg_id');
  if (parsed.origin !== origin || parsed.username || parsed.password || parsed.pathname !== '/demo/' ||
    parsed.hash || roomIDs.length !== 1 || gameIDs.length > 1 || !ROOM_ID.test(roomIDs[0]) ||
    (gameIDs.length === 1 && !GAME_ID.test(gameIDs[0]))) {
    throw new Error('邀请链接不属于此测试入口');
  }
  return { roomID: roomIDs[0], gameID: gameIDs[0] ?? '' };
}

export class LobbyClient {
  readonly origin: string;
  private guest = '';
  private requests: Set<http.HttpRequest> = new Set<http.HttpRequest>();
  private disposed = false;

  constructor(origin: string) {
    this.origin = origin;
  }

  async bootstrap(userID?: string): Promise<DemoProfile> {
    const body: DemoRequest = { user_id: userID };
    const profile = await this.request<DemoProfile>('bootstrap', http.RequestMethod.POST, body);
    if (!this.guest || profile.public_origin !== this.origin || profile.environment !== 'test' ||
      profile.owner_only_close !== true || !profile.user_id || !profile.boot_id || !profile.app_id || !profile.app_key ||
      !Array.isArray(profile.games) || !profile.games.every((game: DemoGame): boolean =>
        !!game && GAME_ID.test(game.mg_id) && typeof game.name === 'string' && game.name.length > 0) ||
      secureOrigin(profile.platform_origin) !== profile.platform_origin) {
      throw new Error('大厅配置或访客凭证无效');
    }
    return profile;
  }

  list(): Promise<DemoRooms> {
    return this.request<DemoRooms>('rooms');
  }

  room(roomID: string): Promise<DemoRoom> {
    return this.request<DemoRoom>(this.roomPath(roomID));
  }

  create(userID: string, gameID: string, requestID: string): Promise<DemoRoom> {
    const body: DemoRequest = { user_id: userID, mg_id: gameID, request_id: requestID };
    return this.request<DemoRoom>('rooms', http.RequestMethod.POST, body);
  }

  join(userID: string, roomID: string): Promise<DemoRoom> {
    const body: DemoRequest = { user_id: userID };
    return this.request<DemoRoom>(this.roomPath(roomID) + '/join', http.RequestMethod.POST, body);
  }

  async code(userID: string, room: DemoRoom): Promise<string> {
    const body: DemoRequest = { user_id: userID, room_id: room.room_id };
    const issued = await this.request<DemoCode>('codes', http.RequestMethod.POST, body);
    if (!issued.code || issued.user_id !== userID || issued.room_id !== room.room_id ||
      issued.mg_id !== room.mg_id || issued.membership_id !== room.membership_id) throw new Error('游戏短票与房间不匹配');
    return issued.code;
  }

  async leave(userID: string, room: DemoRoom): Promise<void> {
    if (!room.membership_id) throw new Error('房间成员凭证无效');
    const body: DemoRequest = { user_id: userID, membership_id: room.membership_id };
    const result = await this.request<DemoLeave>(this.roomPath(room.room_id) + '/leave', http.RequestMethod.POST, body);
    if (result.left !== true) throw new Error('大厅未确认退出房间');
  }

  close(userID: string, roomID: string): Promise<DemoRoom> {
    const body: DemoRequest = { user_id: userID };
    return this.request<DemoRoom>(this.roomPath(roomID) + '/close', http.RequestMethod.POST, body);
  }

  invite(room: DemoRoom): string {
    const path = room.invite_path ??
      ('/demo/?mg_id=' + encodeURIComponent(room.mg_id) + '&room_id=' + encodeURIComponent(room.room_id));
    const link = this.origin + path;
    const binding = parseInvite(this.origin, link);
    if (binding.roomID !== room.room_id || binding.gameID !== room.mg_id) throw new Error('房间邀请链接无效');
    return link;
  }

  dispose(): void {
    this.disposed = true;
    this.requests.forEach((request: http.HttpRequest): void => request.destroy());
    this.requests.clear();
    this.guest = '';
  }

  private roomPath(roomID: string): string {
    if (!ROOM_ID.test(roomID)) throw new Error('房间号无效');
    return 'rooms/' + roomID;
  }

  private async request<T>(path: string, method: http.RequestMethod = http.RequestMethod.GET,
    body?: DemoRequest): Promise<T> {
    if (this.disposed) throw new Error('lobby_closed');
    const request = http.createHttp();
    this.requests.add(request);
    const headers: Record<string, string> = { 'Accept': 'application/json', 'Origin': this.origin };
    if (body) headers['Content-Type'] = 'application/json';
    if (this.guest) headers['Cookie'] = this.guest;
    const options: http.HttpRequestOptions = {
      method, header: headers, extraData: body ? JSON.stringify(body) : undefined,
      expectDataType: http.HttpDataType.STRING, usingCache: false,
      connectTimeout: 6000, readTimeout: 8000, maxRedirects: 0
    };
    try {
      const response = await request.request(this.origin + '/demo/api/' + path, options);
      if (this.disposed) throw new Error('lobby_closed');
      if (typeof response.result !== 'string') throw new Error('大厅返回了无效响应');
      const reply = JSON.parse(response.result) as DemoReply<T>;
      if (response.responseCode < 200 || response.responseCode >= 300 || reply.ret_code !== 0 || !reply.data) {
        const error = typeof reply.ret_msg === 'string' && /^[a-z][a-z0-9_]{0,64}$/.test(reply.ret_msg) ?
          reply.ret_msg : 'HTTP ' + response.responseCode.toString();
        throw new Error(error);
      }
      if (path === 'bootstrap') {
        const fields = response.header as Record<string, string>;
        const key = Object.keys(fields).find((name: string): boolean => name.toLowerCase() === 'set-cookie');
        const guest = GUEST.exec(response.cookies ?? '') ?? GUEST.exec(key ? String(fields[key]) : '');
        if (!guest) throw new Error('大厅没有返回访客凭证');
        this.guest = guest[1];
      }
      return reply.data;
    } finally {
      if (this.requests.delete(request)) request.destroy();
    }
  }
}
