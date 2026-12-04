import { sys } from 'cc';
import type { Config } from './Session';

export const CAPABILITY = 'game.gomoku.session';
type HostEvent = Readonly<{
    type: 'pause' | 'resume' | 'setAudio' | 'destroy' | 'platform' | 'viewport';
    width?: number; height?: number; enabled?: boolean;
    event?: string; payload?: Readonly<Record<string, unknown>>;
}>;
type RuntimeApi = Readonly<{
    context(): { platform: Readonly<Record<string, unknown>> };
    attach(handler: (event: HostEvent) => void): () => void;
    ready(): void;
    released(): void;
    event(payload: Record<string, unknown>): void;
    error(message: string): void;
}>;
type Globals = typeof globalThis & { cocosGameRuntime?: RuntimeApi };
const globals = globalThis as Globals;
export function usesCocosAudio(): boolean { return sys.isNative; }
export function initialSoundEnabled(): boolean { return globals.cocosGameRuntime?.context().platform.soundEnabled !== false; }
export function launchConfig(): Config | undefined {
    const options = globals.cocosGameRuntime?.context().platform;
    if (options) return { ...options } as unknown as Config;
    return undefined;
}
export function bindHost(handler: (event: HostEvent) => void): () => void {
    const api = globals.cocosGameRuntime;
    const detach = api?.attach(handler);
    let finished = false;
    // The game destroys its Session (and socket) before acknowledging release.
    return () => { if (finished) return; finished = true; detach?.();
        api?.released(); };
}
export function ready(): void { globals.cocosGameRuntime?.ready(); }
export function startupFailed(): void { globals.cocosGameRuntime?.error('gomoku_startup_failed'); }
export function hostEvent(type: string, payload: Record<string, unknown> = {}): void {
    const event = { type, payload };
    if (globals.cocosGameRuntime) globals.cocosGameRuntime.event(event);
}
