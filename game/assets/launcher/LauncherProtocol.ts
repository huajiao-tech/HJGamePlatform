/** Shared Native Launcher protocol; no game, account or renderer dependencies. */
export type LaunchContext = Readonly<{
    protocolVersion: 1;
    gameId: string;
    launchId: string;
    sessionId: string;
    seq: number; // Session generation; independent from Native VM epoch and View mount identity.
    bundleRoot: string;
    bundleName: string;
    entryScene: string;
    version: string;
    sdkVersion?: string; // Actual public SDK capability version from Native VERSION.
    platform: Readonly<Record<string, unknown>>;
}>;
export type HostEvent = Readonly<{
    type: 'pause' | 'resume' | 'setAudio' | 'destroy' | 'platform' | 'viewport';
    width?: number;
    height?: number;
    enabled?: boolean;
    reason?: string;
    event?: string;
    payload?: Record<string, unknown>;
}>;
export type RuntimeApi = Readonly<{
    context: () => LaunchContext;
    attach: (handler: (event: HostEvent) => void) => () => void;
    ready: () => void;
    released: () => void;
    event: (payload: Record<string, unknown>) => void;
    error: (message: string) => void;
}>;
export type LauncherAudioState = Readonly<{ enabled: boolean; volume: number; paused: boolean }>;
export type LauncherPort = {
    audio?: (state: LauncherAudioState) => void;
    send: (type: string, value: Record<string, unknown>) => void;
    // Cancellation owns only queued scene activation. In-flight asset work must
    // still invoke completed before the VM may be released.
    load: (context: LaunchContext, cancelled: () => boolean, completed: (error?: Error) => void) => () => void;
    installApi: (api: RuntimeApi) => void;
};

function object(value: unknown): value is Record<string, any> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function freeze<T>(value: T): T {
    if (value && typeof value === 'object') {
        Object.keys(value).forEach(key => freeze((value as Record<string, unknown>)[key]));
        Object.freeze(value);
    }
    return value;
}
function validContext(value: unknown): value is LaunchContext {
    if (!object(value) || value.protocolVersion !== 1 || !Number.isSafeInteger(value.seq) || value.seq < 1) return false;
    const id = /^[A-Za-z0-9_.-]{1,128}$/;
    for (const name of ['gameId', 'launchId', 'sessionId', 'bundleName', 'entryScene']) {
        if (typeof value[name] !== 'string' || !id.test(value[name]) || value[name] === '.' || value[name] === '..') return false;
    }
    if (typeof value.version !== 'string' || !value.version || typeof value.bundleRoot !== 'string' || !value.bundleRoot.startsWith('/') ||
        value.bundleRoot.split('/').some((part: string) => part === '..' || part === '.') || value.bundleRoot.includes('\\')) return false;
    return object(value.platform);
}

/** Exactly one dynamic load per VM epoch. A second game requires a real Native Engine reset. */
export class LauncherProtocol {
    private contextValue?: LaunchContext;
    private audioState = { enabled: true, volume: 1, paused: false };
    private handlers = new Set<(event: HostEvent) => void>();
    private loading = false;
    private releaseRequested = false;
    private releasedValue = false;
    private readyValue = false;
    private readyRequested = false;
    private sceneActivated = false;
    private gameReleaseAcknowledged = false;
    private cancelLoad?: () => void;

    constructor(private readonly port: LauncherPort) {}

    receive(json: string): void {
        let command: Record<string, any>;
        try {
            if (json.length > 64 * 1024) throw new Error('Oversized Launcher command');
            const value = JSON.parse(json);
            if (!object(value)) throw new Error('Invalid Launcher command');
            command = value;
        } catch { this.report('Invalid Launcher command'); return; }
        if (command.type === 'load') {
            if (this.contextValue) {
                // Idempotent retransmission only; a new identity can never reuse a dirty JS VM.
                if (!this.same(command.context)) this.report('Launcher VM is already assigned');
                return;
            }
            if (!validContext(command.context)) { this.report('Invalid Launcher load context'); return; }
            this.begin(freeze(JSON.parse(JSON.stringify(command.context))));
            return;
        }
        if (!this.same(command) || this.releasedValue) return;
        if (['pause', 'resume', 'setAudio', 'destroy', 'platform', 'viewport'].indexOf(command.type) < 0) return;
        if (command.type === 'viewport' && ![command.width, command.height].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 16384)) return;
        if (command.type === 'setAudio' && typeof command.enabled !== 'boolean') return;
        if (command.type === 'platform' && (typeof command.event !== 'string' || !/^[a-z0-9_.-]{1,64}$/.test(command.event) || !object(command.payload))) return;
        if (command.type === 'destroy') {
            if (this.releaseRequested) return;
            this.audioState.paused = true; this.port.audio?.({ ...this.audioState });
            this.releaseRequested = true;
            try { this.cancelLoad?.(); }
            catch { this.report('Game load cancellation failed'); }
            if (!this.loading && this.handlers.size === 0) { this.released(); return; }
        } else if (this.releaseRequested) return;
        if (command.type === 'pause' || command.type === 'destroy') this.audioState.paused = true;
        if (command.type === 'resume') this.audioState.paused = false;
        const audio = command.type === 'setAudio' ? command : command.type === 'platform' && command.event === 'set-audio' ? command.payload : undefined;
        if (audio) {
            if (typeof audio.enabled === 'boolean') this.audioState.enabled = audio.enabled;
            if (typeof audio.volume === 'number' && Number.isFinite(audio.volume)) this.audioState.volume = Math.max(0, Math.min(1, audio.volume));
        }
        this.port.audio?.({ ...this.audioState });
        for (const handler of [...this.handlers]) {
            try { handler(command as HostEvent); }
            catch { this.report('Game lifecycle handler failed'); }
        }
    }

    private begin(context: LaunchContext): void {
        this.contextValue = context;
        this.audioState = { enabled: context.platform.soundEnabled !== false, volume: typeof context.platform.volume === "number" && Number.isFinite(context.platform.volume) ? Math.max(0, Math.min(1, context.platform.volume)) : 1, paused: false };
        this.port.audio?.({ ...this.audioState });
        this.loading = true;
        const api: RuntimeApi = Object.freeze({
            context: () => context,
            attach: (handler: (event: HostEvent) => void) => {
                if (this.releaseRequested || this.releasedValue) throw new Error('Game is releasing');
                this.handlers.add(handler);
                return () => { this.handlers.delete(handler); };
            },
            ready: () => {
                if (this.releaseRequested || this.releasedValue || this.readyValue) return;
                this.readyRequested = true;
                this.publishReady();
            },
            released: () => this.released(),
            event: (payload: Record<string, unknown>) => { if (!this.releaseRequested && !this.releasedValue) this.send('event', { payload }); },
            error: (_message: string) => this.report('Game reported a runtime failure'),
        });
        this.port.installApi(api);
        const completed = (error?: Error): void => {
            if (!this.loading) return;
            this.loading = false;
            this.cancelLoad = undefined;
            if (this.releaseRequested) { if (this.handlers.size === 0 || this.gameReleaseAcknowledged) this.released(); return; }
            if (error) this.report('Dynamic Bundle failed to load');
            else { this.sceneActivated = true; this.publishReady(); }
            // Scene loaded is NOT ready. The game must explicitly call api.ready().
        };
        try {
            const cancel = this.port.load(context, () => this.releaseRequested, completed);
            if (this.loading) {
                this.cancelLoad = cancel;
                // A synchronous port callback can reenter the host before load
                // returns its cancellation handle.
                if (this.releaseRequested) cancel();
            }
        } catch { completed(new Error('Dynamic Bundle failed to load')); }
    }

    private publishReady(): void {
        if (this.sceneActivated && !this.loading && this.readyRequested && !this.readyValue && !this.releaseRequested && !this.releasedValue) {
            this.readyValue = true; this.send('ready');
        }
    }

    private released(): void {
        if (!this.releaseRequested || this.releasedValue) return;
        this.gameReleaseAcknowledged = true;
        if (this.loading) return;
        this.releasedValue = true;
        this.handlers.clear();
        this.send('released'); // Native still owes actual Engine cleanup and new Launcher handshake.
    }
    private same(value: unknown): boolean {
        const current = this.contextValue;
        return !!current && object(value) && value.gameId === current.gameId && value.sessionId === current.sessionId && value.seq === current.seq;
    }
    private send(type: string, extra: Record<string, unknown> = {}): void {
        const context = this.contextValue;
        this.port.send(type, { protocolVersion: 1, gameId: context?.gameId ?? '', sessionId: context?.sessionId ?? '', seq: context?.seq ?? 0, ...extra });
    }
    private report(message: string): void { if (!this.releasedValue) this.send('error', { message }); }
}
