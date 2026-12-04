import { CORE_ID } from "./CoreIdentity";
import { validWatermelonEndpoint } from "./ClientConfig";
import type { Command, RoomState } from "./NetworkSession";

export interface PlatformNetwork {
  hostContract: 2; environment: "test" | "prod"; appId: string; mgId: string;
  module: "watermelon"; endpoint: string; wss_endpoint?: string; roomId: string; sessionId: string;
  token: string; expectedUserId: string; clientId: string; generation: number;
}
export interface WatchBoard {
  matchId: string; status: string; reason: string; ticks: number; score: number;
  currentLevel: number; nextLevel: number;
  fruits: Array<{ id: number; level: number; x: number; y: number; angle: number; bornAt: number }>;
  frameSequence: number; presentationReset: boolean;
  frames: Array<{ sequence: number; ticks: number; score: number; currentLevel: number; nextLevel: number; fruits: WatchBoard["fruits"]; events: unknown[] }>;
}
export function platformNetwork(value: unknown): PlatformNetwork {
  const v = value as PlatformNetwork;
  if (!v || ["appId", "roomId", "sessionId", "token", "clientId", "expectedUserId", "endpoint"].some(key => typeof (v as any)[key] !== "string" || !(v as any)[key] || (v as any)[key].length > 8192) || v.hostContract !== 2 || v.module !== "watermelon" || v.mgId !== "20000003" ||
    ["test", "prod"].indexOf(v.environment) === -1 || !/^[A-Za-z0-9_.-]{1,200}$/.test(v.appId) ||
    !/^[A-Za-z0-9_.-]{1,128}$/.test(v.roomId) || !v.expectedUserId || !v.sessionId || !v.token || !v.clientId ||
    !Number.isSafeInteger(v.generation) || v.generation < 1 ||
    (v.wss_endpoint !== undefined && !validWatermelonEndpoint(v.wss_endpoint)) ||
    !/^wss:\/\/[^\s/@?#]+\/v2\/ws$/.test(v.endpoint) && !/^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]+\/v2\/ws$/.test(v.endpoint))
    throw Error("游戏平台会话无效");
  return { ...v };
}
export function platformScope(v: PlatformNetwork): Record<string, unknown> {
  return { generation: v.generation, environment: v.environment, appId: v.appId, mgId: v.mgId,
    roomId: v.roomId, userId: v.expectedUserId, sessionId: v.sessionId };
}
export function platformRequest(v: PlatformNetwork, type: string, requestId: string, data: Record<string, unknown>): unknown {
  const base = { type, requestId, hostContract: 2 };
  if (type === "auth") return { ...base, sessionId: v.sessionId, token: v.token, clientId: v.clientId };
  if (type === "command") return { ...base, command: data.command as Command };
  if (type === "game_message") return { ...base, roomId: v.roomId, payload: data.payload };
  if (type === "heartbeat") return { ...base, type: "game_message", roomId: v.roomId, payload: { kind: "heartbeat", matchId: data.matchId } };
  return { ...base, type: "sync", roomId: v.roomId };
}
export function verifyPlatformIdentity(message: any, v: PlatformNetwork): void {
  if (message.protocol !== 2 || message.hostContract !== 2) throw Error("平台协议版本不匹配");
  if (message.roomId && message.roomId !== v.roomId) throw Error("平台房间不匹配");
  if (message.type === "authenticated" && (message.userId !== v.expectedUserId ||
    message.mode?.coreId !== CORE_ID || message.mode?.presentationVersion !== 4 || message.mode?.authority !== "client" ||
    message.mode?.checkpointSchema !== 3 || message.mode?.gameRuleVersion !== 5)) throw Error("游戏规则或身份不匹配，请更新整包");
}
export type PublicRoomState = Pick<RoomState, "id" | "matchId" | "revision" | "phase" | "mode" | "host" | "players">;
export function publicRoom(room: RoomState): PublicRoomState {
  return { id: room.id, matchId: room.matchId, revision: room.revision, phase: room.phase, mode: room.mode,
    host: room.host, players: room.players.map(p => ({ id: p.id, name: p.name, score: p.score, status: p.status, ready: p.ready, rank: p.rank, left: p.left })) };
}
