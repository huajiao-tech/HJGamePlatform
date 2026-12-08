import process from '@ohos.process';
import { GPErrorReport } from './ErrorCatalogGenerated';
import { util } from '@kit.ArkTS';

export function mainThread(): void {
  if (process.tid !== process.pid) throw new Error('GamePlatformV2 requires the UI thread');
}
export function opaque(value: string, maximum: number): boolean {
  if (typeof value !== 'string' || value.length === 0 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
  try { return encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, 'x').length <= maximum; } catch (_) { return false; }
}
export function gameID(value: string): boolean {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) &&
    (value.length < 19 || value <= '9223372036854775807');
}
export function decode(bytes: Uint8Array): string { return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes); }
export function encode(value: string): Uint8Array { return new util.TextEncoder().encodeInto(value); }
export class GPFailure extends Error {
  readonly code: number;
  readonly reportSource: string;
  readonly sourceRetryable?: boolean;

  constructor(code: number, message: string, reportSource?: string, sourceRetryable?: boolean) {
    super(message); this.code = code; this.sourceRetryable = sourceRetryable;
    this.reportSource = reportSource ?? (/^[a-z][a-z0-9_]*$/.test(message) ? message : 'unknown');
  }
}
export class GPServiceConfig {
  readonly baseUrl: string;
  constructor(baseUrl: string) { this.baseUrl = baseUrl; }
}
export class GPInitParams {
  readonly appId: string;
  readonly appKey: string;
  readonly service: GPServiceConfig;
  readonly userId: string;
  readonly showinfo: boolean;
  constructor(appId: string, appKey: string, userId: string, service: GPServiceConfig, showinfo: boolean = false) { this.appId = appId; this.appKey = appKey; this.userId = userId; this.service = service; this.showinfo = showinfo; }

  static forApplication(appId: string, appKey: string, service: GPServiceConfig, showinfo: boolean = false): GPInitParams {
    return new GPInitParams(appId, appKey, '', service, showinfo);
  }
}
/** mgId is a canonical decimal int64 string: ArkTS number cannot represent all int64 IDs. */
export class GPLoadParams {
  readonly userId: string;
  readonly roomId: string;
  readonly code: string;
  readonly mgId: string;
  readonly language: string;
  constructor(userId: string, roomId: string, code: string, mgId: string, language: string = 'zh-CN') { this.userId = userId; this.roomId = roomId; this.code = code; this.mgId = mgId; this.language = language;  }
}
export class GPGameInfo {
  readonly mgId: string;
  readonly name: string;
  readonly module: string;
  constructor(mgId: string, name: string, module: string) { this.mgId = mgId; this.name = name; this.module = module;  }
}
export type GPCompletion = (code: number, message: string) => void;
export interface GPGameListener {
  onGameViewLayoutChanged?(resultJson: string): void;
  onGameStarted(): void;
  onExpireCode(): void;
  onGameDestroyed(): void;
  onGameStateChange(state: string, dataJson: string): void;
  onPlayerStateChange(userId: string, state: string, dataJson: string): void;
  onError(code: number, message: string): void;
}
export class GPGameListenerAdapter implements GPGameListener {
  onGameViewLayoutChanged(_resultJson: string): void {}
  onGameStarted(): void {}
  onExpireCode(): void {}
  onGameDestroyed(): void {}
  onGameStateChange(_state: string, _dataJson: string): void {}
  onPlayerStateChange(_userId: string, _state: string, _dataJson: string): void {}
  onError(_code: number, _message: string): void {}
}
export interface GPContext {
  generation: number; environment: string; appId: string; mgId: string;
  roomId: string; userId: string; sessionId: string;
}
export interface GPNetwork {
  hostContract: number; generation: number; environment: string; appId: string; mgId: string;
  roomId: string; expectedUserId: string; sessionId: string; token: string; clientId: string;
  module: string; endpoint: string; wss_endpoint?: string;
}
export interface GPBridgeMessage {
  schema: number; type: string; context: GPContext; payload: Object;
}
export interface GPGameModule { mgId: string; module: string; version: string; }
export interface GPManifest {
  schema: number; sdkVersion: string; hostContract: number; launcherSHA256: string; compileOnly: boolean;
  engineBuildId: string; minimumAPI: number;
}
export interface GPResource { url: string; size: number; sha256: string; platform: string; }
export interface GPRemoteGame { mg_id: string; name: string; module: string; module_version: string; content_game_id: string; sdk_version: string; resource?: GPResource; }
export interface GPContentFile { path: string; size: number; sha256: string; }
export interface GPContentManifest { schemaVersion: number; gameId: string; version: string; platform?: string; minSdkVersion?: string; runtimeApiVersion: number; bundleName: string; entryScene: string; files: GPContentFile[]; }
export interface GPPreparedContent { root: string; manifest: GPContentManifest; }
export interface GPLoading { stage: string; completedBytes: number; totalBytes: number; retryable: boolean; error_report?: GPErrorReport; }
export interface GPRuntimeState { uid?: string; state: string; value: Object; }
export interface GPRuntimeEvent { type: string; payload: Object; }
export interface GPUser { uid: string; nick_name: string; avatar_url: string; gender: string; }
export interface GPData {
  environment?: string; host_contract?: number; release_id?: string; mg_info_list?: GPRemoteGame[];
  session_id?: string; ticket?: string; expire_date?: number; refresh_after_ms?: number;
  room_id?: string; mg_id?: string; user_info?: GPUser; game?: GPRemoteGame; wss_endpoint?: string;
}
export interface GPReply { ret_code: number; ret_msg: string; data: GPData; }
export interface GPRoom {
  id: string; revision: number; phase: string; matchId: string; module?: string;
  seats: string[]; ready: boolean[]; departed: boolean[];
}
export interface GPEvent extends GPContext {
  schema: number; type: string; state?: string; code?: string; room?: GPRoom;
}
export interface GPCommandInput {
  isIn?: boolean; seatIndex?: number; teamId?: number; isReady?: boolean;
  isPlaying?: boolean; reportGameInfoExtras?: string; isOpen?: boolean; volume?: number;
}
export interface GPStateCommand { name: string; payload: GPCommandInput; }
export interface GPAudioCommand { enabled?: boolean; volume?: number; }
export interface GPCommand { kind: string; payload: Record<string, boolean | number>; }
export interface GPAcknowledgement { request: number; accepted: boolean; }

export interface GPRequest {
  app_id?: string; app_key?: string; environment?: string; user_id?: string; uid?: string;
  platform?: string; package_id?: string; room_id?: string; mg_id?: string; code?: string;
  client_id?: string; session_id?: string; sdk_version?: string; runtime_version?: string;
  resource_version?: string; host_contract?: number;
  game?: string;
}
export interface GPTicket { token: string; expire_date: number; }
