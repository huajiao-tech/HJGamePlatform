export interface ConnectionConfig { endpoint: string; wss_endpoint?: string; sessionId: string; token: string }

// JSB has no browser URL constructor. Keep this independent of browser APIs.
export function validEndpoint(raw: unknown): raw is string {
    if (typeof raw !== 'string' || raw.length > 2048) return false;
    const m = /^(wss?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?(\/[^\s?#\\]*)$/.exec(raw);
    return !!m && (m[1] === 'wss' || ['localhost', '127.0.0.1', '[::1]'].includes(m[2])) &&
        (!m[3] || Number(m[3]) > 0 && Number(m[3]) <= 65535);
}

export function connectionURL(endpoint: string): string {
    if (!validEndpoint(endpoint)) throw Error('invalid_wss_endpoint');
    const m = /^(wss?):\/\/([^/]+)\//.exec(endpoint)!;
    return `${m[1] === 'wss' ? 'https' : 'http'}://${m[2]}/v2/sdk/session/connection`;
}

export type ConnectionRequest = { promise: Promise<string>; cancel(): void };
export type ConnectionRequester = (url: string) => ConnectionRequest;
function requestConnection(url: string): ConnectionRequest {
    const xhr = new XMLHttpRequest();
    const promise = new Promise<string>((resolve, reject) => {
        const fail = () => reject(Error('connection_discovery_failed'));
        xhr.open('POST', url, true); xhr.timeout = 8000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = () => {
            try {
                if (xhr.status !== 200 || xhr.responseText.length > 16384) throw Error();
                const body = JSON.parse(xhr.responseText);
                if (body.ret_code !== 0 || !validEndpoint(body.data?.wss_endpoint)) throw Error();
                resolve(body.data.wss_endpoint);
            } catch { fail(); }
        };
        xhr.onerror = xhr.ontimeout = xhr.onabort = fail;
        xhr.send(JSON.stringify({ game: 'billiards' }));
    });
    return { promise, cancel: () => xhr.abort() };
}

/** One load generation, including discovery, belongs to exactly one game scope. */
export class ConnectionDiscovery<T extends ConnectionConfig> {
    private epoch = 0;
    private pending?: ConnectionRequest;
    private config?: T;
    constructor(private ready: (config: T) => void, private failed: (code: string) => void,
        private request: ConnectionRequester = requestConnection) {}
    load(config: T): void {
        this.cancel(); this.config = { ...config };
        const epoch = this.epoch;
        let promise: Promise<string>;
        try {
            if (config.wss_endpoint !== undefined) {
                if (!validEndpoint(config.wss_endpoint)) throw Error('invalid_wss_endpoint');
                promise = Promise.resolve(config.wss_endpoint);
            } else {
                this.pending = this.request(connectionURL(config.endpoint));
                promise = this.pending.promise;
            }
        } catch { promise = Promise.reject(Error('connection_discovery_failed')); }
        void promise.then(endpoint => {
            if (epoch !== this.epoch || !this.config) return;
            if (!validEndpoint(endpoint)) throw Error('invalid_wss_endpoint');
            this.pending = undefined;
            this.config = { ...this.config, endpoint, wss_endpoint: endpoint };
            this.ready({ ...this.config });
        }).catch(() => {
            if (epoch !== this.epoch) return;
            this.pending = undefined;
            this.failed('connection_discovery_failed');
        });
    }
    ticket(token: string): void {
        if (!this.config) return;
        this.config.token = token;
    }
    cancel(): void {
        this.epoch++; const pending = this.pending;
        this.pending = undefined; this.config = undefined;
        pending?.cancel();
    }
}
