import type { HostEvent, RuntimeApi } from '../launcher/LauncherProtocol';

type Globals = typeof globalThis & {
    cocosGameRuntime?: RuntimeApi;
};
type Binding = { api: RuntimeApi; visible: boolean; soundEnabled: boolean; volume: number; dead: boolean; users: Set<string> };
let current: Binding | undefined;

export function hasDynamicGameHost(): boolean { return !!(globalThis as Globals).cocosGameRuntime; }

/** Dynamic games use the shipped Cocos WebSocket. Legacy standalone hosts keep their adapter. */
export function gameSocketFactory(legacy?: (url: string) => WebSocket): ((url: string) => WebSocket) | undefined {
    return hasDynamicGameHost() ? undefined : legacy;
}


/** One binding per fresh VM; the scene supplies its existing lifecycle/action implementation. */
export function bindDynamicGame(handler: (event: HostEvent) => void): () => void {
    const api = (globalThis as Globals).cocosGameRuntime;
    if (!api || current) throw new Error('Invalid dynamic billiards binding');
    const options = api.context().platform;
    const binding = { api, visible: true, soundEnabled: options.soundEnabled !== false, volume: 1, dead: false, users: new Set<string>() };
    current = binding;
    const detach = api.attach(event => {
        if (binding.dead || current !== binding) return;
        if (event.type === 'pause' || event.type === 'destroy') { binding.visible = false; }
        if (event.type === 'resume') binding.visible = true;
        if (event.type === 'setAudio' || event.type === 'platform' && event.event === 'set-audio') {
            const enabled = event.type === 'setAudio' ? event.enabled : event.payload?.enabled;
            if (typeof enabled === 'boolean') { binding.soundEnabled = enabled; }
            if (event.type === 'platform' && typeof event.payload?.volume === 'number' && Number.isFinite(event.payload.volume)) binding.volume = Math.min(1, Math.max(0, event.payload.volume));
        }
        handler(event);
    });
    return () => {
        if (binding.dead) return;
        binding.dead = true; detach();
        if (current === binding) current = undefined;
        // The game's explicit cleanup has removed sockets, listeners and input.
        api.released();
    };
}

export function callDynamicHost(method: string, signature: string, ...args: (string | number)[]): unknown {
    const binding = current;
    if (!binding || binding.dead) return;
    if (method === 'sceneReady') { binding.api.ready(); return; }
    if (method === 'networkConfiguration') {
        const options = binding.api.context().platform;
        // V2 starts only after scene ready, when the coordinator supplies the current ticket.
        if (options.network) return '';
        const network = options as Record<string, unknown>;
        return typeof network.endpoint === 'string' ? JSON.stringify(network) : '';
    }
    const types: Record<string, string> = { networkChanged: 'network', matchChanged: 'match', replayExported: 'replay', operationLog: 'operation-log', sdkError: 'sdk-error', firstFrame: 'first-frame', localReadyResult: 'local-ready', left: 'left' };
    const type = types[method];
    if (!type || args.length !== 1 || typeof args[0] !== 'string') return;
    let payload: unknown;
    try { payload = JSON.parse(args[0]); } catch { return; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    if (type === 'network') publishBilliardsState(binding, payload as Record<string, any>);
    binding.api.event({ type, payload });
}

/** Billiards-specific projection belongs to this downloaded Bundle, not the SDK. */
function publishBilliardsState(binding: Binding, event: Record<string, any>): void {
    const api = binding.api;
    if (event.type !== 'state' || !event.room) return;
    const room = event.room;
    if (!Array.isArray(room.seats) || !Array.isArray(room.ready) || !Array.isArray(room.departed)) return;
    const playing = room.phase !== 'waiting' && room.phase !== 'finished';
    api.event({ type: 'game-state', payload: { state: 'mg_common_game_state', value: { gameState: playing ? 2 : 0 } } });
    const network = api.context().platform.network as Record<string, any> | undefined;
    const users = new Set<string>(binding.users);
    room.seats.filter((id: unknown) => typeof id === 'string' && id).forEach((id: string) => users.add(id));
    if (network?.expectedUserId) users.add(network.expectedUserId);
    binding.users = new Set<string>(room.seats.filter((id: unknown) => typeof id === 'string' && id));
    for (const uid of users) {
        const index = room.seats.indexOf(uid), inside = index >= 0 && room.departed[index] === false;
        const emit = (state: string, value: Record<string, unknown>) => api.event({ type: 'player-state', payload: { uid, state, value } });
        emit('mg_common_player_in', { isIn: inside, seatIndex: index, teamId: 1, reason: -1 });
        emit('mg_common_player_ready', { isReady: inside && room.ready[index] === true });
        emit('mg_common_player_playing', { isPlaying: inside && playing, gameRoundId: room.matchId });
    }
}
