import type { PlatformNetwork } from "./PlatformWire";
export interface ClientConfig {
  server: string;
  allowLoopbackHttp: boolean;
  userId: string;
  nickname: string;
  token?: string;
  platform?: PlatformNetwork;
}
/** Development build configuration; a remote server requires HTTPS and an externally supplied credential. */
export function clientConfig(storage: {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}): ClientConfig {
  const configured =
    (globalThis as unknown as { WATERMELON_CONFIG?: Partial<ClientConfig> })
      .WATERMELON_CONFIG || {};
  let userId = configured.userId || storage.getItem("watermelon.testUser");
  if (!userId) {
    userId = `test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    storage.setItem("watermelon.testUser", userId);
  }
  return {
    server: "http://127.0.0.1:8130",
    allowLoopbackHttp: true,
    userId,
    nickname: configured.nickname || `玩家${userId.slice(-4)}`,
    ...configured,
  };
}
export function serverOrigin(
  config: Pick<ClientConfig, "server" | "allowLoopbackHttp">,
): string {
  const value = config.server.replace(/\/$/, "");
  if (
    /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/i.test(value)
  )
    return value;
  if (
    config.allowLoopbackHttp &&
    /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):[0-9]{1,5}$/.test(value)
  )
    return value;
  throw Error("服务地址必须使用 HTTPS；本地 HTTP 必须显式允许 loopback");
}
export function validWatermelonEndpoint(url: unknown): url is string {
  const match = typeof url === "string" && url.length <= 512 &&
    /^wss:\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?\/watermelon\/v2\/ws$/i.exec(url);
  return !!match && (!match[2] || (+match[2] >= 1 && +match[2] <= 65535));
}
export function discoverWatermelonConnection(endpoint: string): { promise: Promise<string>; cancel: () => void } {
  // JSB does not provide the browser URL constructor. The host endpoint has
  // already been validated by platformNetwork.
  const origin = /^wss:\/\/([^/]+)\/v2\/ws$/.exec(endpoint);
  if (!origin) throw Error("游戏服务地址无效");
  const xhr = new XMLHttpRequest();
  const promise = new Promise<string>((resolve, reject) => {
    const fail = () => reject(Error("获取大西瓜连接地址失败"));
    xhr.open("POST", `https://${origin[1]}/v2/sdk/session/connection`, true);
    xhr.timeout = 8000;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onload = () => {
      try {
        if (xhr.status !== 200 || xhr.responseText.length > 16384) throw Error();
        const response = JSON.parse(xhr.responseText);
        const url = response.data?.wss_endpoint;
        if (response.ret_code !== 0 || !validWatermelonEndpoint(url)) throw Error();
        resolve(url);
      } catch { fail(); }
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = fail;
    xhr.send(JSON.stringify({ game: "watermelon" }));
  });
  return { promise, cancel: () => xhr.abort() };
}

export function jsonRequest(url: string, body?: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(body === undefined ? "GET" : "POST", url, true);
    xhr.timeout = 10000;
    if (body !== undefined)
      xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onerror = () => reject(Error("网络连接失败"));
    xhr.ontimeout = () => reject(Error("网络请求超时"));
    xhr.onload = () => {
      try {
        if (xhr.status < 200 || xhr.status >= 300)
          throw Error(`HTTP ${xhr.status}`);
        if (xhr.responseText.length > 24576) throw Error("响应过大");
        resolve(JSON.parse(xhr.responseText));
      } catch (e) {
        reject(e);
      }
    };
    xhr.send(body === undefined ? null : JSON.stringify(body));
  });
}
