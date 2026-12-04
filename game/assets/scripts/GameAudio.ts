import { AudioClip, AudioSource, director, Node, resources, sys } from 'cc';
import { gameResources } from './GameResources';
import type { PracticeExports } from './PracticeCore';
import type { TrajectoryFrame } from './AuthorityState';
import type { RuntimeApi } from '../launcher/LauncherProtocol';
import type { AssetManager } from 'cc';

type Lane = 'physical' | 'ui' | 'notice';
export const EFFECTS = {
    cue: { lane: 'physical', duration: .14 }, cue_strong: { lane: 'physical', duration: .21 },
    ball: { lane: 'physical', duration: .11 }, rail: { lane: 'physical', duration: .22 },
    pocket: { lane: 'physical', duration: .37 },
    button: { lane: 'ui', duration: .10 }, button_confirm: { lane: 'ui', duration: .24 },
    aim_wheel_long: { lane: 'ui', duration: .12 }, aim_wheel_short: { lane: 'ui', duration: .07 },
    click_target_ball: { lane: 'ui', duration: .18 },
    rack: { lane: 'notice', duration: .41 }, you_are_turn: { lane: 'notice', duration: .42 },
    combo: { lane: 'notice', duration: .58 }, clock: { lane: 'notice', duration: .39 },
    win: { lane: 'notice', duration: 1.05 }, lose: { lane: 'notice', duration: .82 },
    amazing: { lane: 'notice', duration: .94 },
} as const;
export type SoundName = keyof typeof EFFECTS;
const NAMES = Object.keys(EFFECTS) as SoundName[];
const BACKGROUND_KEY = 'billiards.backgroundAudio.enabled';
const BACKGROUND_VOLUME = .6;
const NOTICE_PRIORITY: Partial<Record<SoundName, number>> = { win: 6, lose: 6, clock: 5, you_are_turn: 4, combo: 3, amazing: 2, rack: 1 };
const priority = (name: SoundName): number => NOTICE_PRIORITY[name] ?? 0;
// Some pinned Launchers expose live state, others expose the same values in context/platform events.
type AudioRuntime = RuntimeApi & { state?: () => Readonly<{ paused?: boolean; soundEnabled?: boolean; volume?: number }> };
type HostAudio = typeof globalThis & { billiardsSetSoundEnabled?: (enabled: boolean) => void;
    cocosGameRuntime?: AudioRuntime; hjGameBundle?: AssetManager.Bundle };
interface Voice { source: AudioBufferSourceNode; gain: GainNode; lane: Lane; name: SoundName; until: number }
interface NativeVoice { source: AudioSource; lane: Lane; name?: SoundName; until: number }

/** Session-owned audio. Dropped short effects are never queued for later playback. */
export class GameAudio {
    private enabled = true;
    private active = true;
    private backgroundEnabled = true;
    private backgroundFailed = false;
    private backgroundLoading = false;
    private backgroundGeneration = 0;
    private backgroundAbort?: AbortController;
    private backgroundBuffer?: AudioBuffer;
    private backgroundVoice?: { source: AudioBufferSourceNode; gain: GainNode };
    private backgroundClip?: AudioClip;
    private backgroundSource?: AudioSource;
    private backgroundPlaying = false;
    private webAuthorized = false;
    private hostEnabled = true;
    private hostVolume = 1;
    private detachHost?: () => void;
    private visible = true;
    private dead = false;
    private context?: AudioContext;
    private buffers: Partial<Record<SoundName, AudioBuffer>> = {};
    private voices: Voice[] = [];
    private loading = false;
    private failed = false;
    private abort?: AbortController;
    private epoch = 0;
    private resumeEpoch = -1;
    private readonly cocosNative = sys.isNative;
    private cocosVoices: NativeVoice[] = [];
    private cocosClips: Partial<Record<SoundName, AudioClip>> = {};
    private cocosLoading = false;
    private audioPathReported = false;
    private shotKey = '';
    private cuePower = 0;
    private knownPower = false;
    private heard = new Set<number>();
    private aimDistance = 0;
    private lastAim = -Infinity;
    private hostSetter = (enabled: boolean): void => {
        if (typeof enabled !== 'boolean' || this.dead) return;
        this.hostEnabled = enabled;
        if (!enabled) this.suspendAudio(); else this.syncBackground();
    };
    constructor(private onSuspend?: () => void) {
        try { this.backgroundEnabled = sys.localStorage.getItem(BACKGROUND_KEY) !== 'false'; } catch { /* Storage is optional. */ }
        (globalThis as HostAudio).billiardsSetSoundEnabled = this.hostSetter;
        const api = this.cocosNative ? (globalThis as HostAudio).cocosGameRuntime : undefined;
        if (api) {
            const state = api.state?.();
            this.visible = state?.paused !== true;
            this.hostEnabled = state?.soundEnabled ?? api.context().platform.soundEnabled !== false;
            const volume = state?.volume ?? api.context().platform.volume;
            if (typeof volume === 'number' && Number.isFinite(volume)) this.hostVolume = Math.min(1, Math.max(0, volume));
            this.detachHost = api.attach(event => {
                if (this.dead) return;
                if (event.type === 'destroy') this.endSession();
                else if (event.type === 'pause') this.setVisible(false);
                else if (event.type === 'resume') this.setVisible(true);
                else if (event.type === 'setAudio' || event.type === 'platform' && event.event === 'set-audio') {
                    const previousEnabled = this.hostEnabled, previousVolume = this.hostVolume;
                    const enabled = event.type === 'setAudio' ? event.enabled : event.payload?.enabled;
                    if (typeof enabled === 'boolean') this.hostEnabled = enabled;
                    if (event.type === 'platform' && typeof event.payload?.volume === 'number' && Number.isFinite(event.payload.volume)) {
                        this.hostVolume = Math.min(1, Math.max(0, event.payload.volume));
                    }
                    if (previousEnabled !== this.hostEnabled || previousVolume !== this.hostVolume) this.suspendAudio();
                    this.syncBackground();
                }
            });
        }
    }
    private hostAllowed(): boolean {
        const state = this.cocosNative ? (globalThis as HostAudio).cocosGameRuntime?.state?.() : undefined;
        return !this.dead && this.active && this.hostEnabled && this.hostVolume > 0 && this.visible &&
            state?.paused !== true && state?.soundEnabled !== false && (state?.volume ?? 1) > 0;
    }
    private allowed(): boolean { return this.enabled && this.hostAllowed(); }
    audible(): boolean { return this.allowed(); }
    /** Call synchronously from a real gesture. Authorization never replays a past event. */
    gesture(): void {
        if (!this.hostAllowed() || !this.enabled && !this.backgroundEnabled) return;
        if (this.cocosNative) { this.ensureCocosAudio(); this.syncBackground(); return; }
        this.webAuthorized = true;
        try {
            if (!this.context) this.context = new AudioContext();
            const context = this.context, epoch = this.epoch; this.resumeEpoch = epoch;
            if (context.state !== 'running') void context.resume().then(() => {
                if (!this.hostAllowed() || this.resumeEpoch !== this.epoch) {
                    if (context.state !== 'closed') void context.suspend().catch(() => {});
                } else if (epoch === this.epoch) this.syncBackground();
            }).catch(() => {});
            if (!this.failed && !this.loading && !Object.keys(this.buffers).length) void this.load(context);
            this.syncBackground();
        } catch { this.failed = true; }
    }
    /** Scene-ready entry; Web still waits for a real gesture. */
    start(): void { if (!this.dead) this.syncBackground(); }
    toggleBackground(): void {
        if (this.dead) return;
        this.backgroundEnabled = !this.backgroundEnabled;
        try { sys.localStorage.setItem(BACKGROUND_KEY, String(this.backgroundEnabled)); } catch { /* Keep the session choice. */ }
        if (!this.backgroundEnabled) this.stopBackground();
        else { this.gesture(); this.syncBackground(); }
    }
    backgroundStatus(): string {
        if (!this.backgroundEnabled) return '背景音乐：关';
        if (this.backgroundFailed) return '背景音乐不可用';
        if (!this.hostEnabled || this.hostVolume === 0) return '背景音乐：开（宿主静音）';
        return '背景音乐：开';
    }
    private syncBackground(): void {
        if (!this.hostAllowed() || !this.backgroundEnabled || this.backgroundFailed) return;
        if (this.cocosNative) {
            if (!this.backgroundClip) {
                if (this.backgroundLoading || !director.getScene()) return;
                const host = globalThis as HostAudio, runtime = host.cocosGameRuntime;
                if (runtime && host.hjGameBundle?.name !== runtime.context().bundleName) { this.backgroundFailed = true; return; }
                this.backgroundLoading = true;
                const generation = this.backgroundGeneration;
                const loaded = (error: Error | null, clip?: AudioClip | null): void => {
                    if (this.dead || generation !== this.backgroundGeneration) return;
                    this.backgroundLoading = false;
                    if (error || !clip) { this.backgroundFailed = true; return; }
                    clip.addRef(); this.backgroundClip = clip; this.syncBackground();
                };
                if (runtime) gameResources.load('audio/background', AudioClip, loaded);
                else resources.load('audio/background', AudioClip, loaded);
                return;
            }
            if (this.backgroundPlaying) return;
            const scene = director.getScene(); if (!scene) return;
            if (!this.backgroundSource) {
                const node = new Node('BilliardsBackground'); scene.addChild(node);
                this.backgroundSource = node.addComponent(AudioSource);
                this.backgroundSource.playOnAwake = false;
                this.backgroundSource.loop = true;
                this.backgroundSource.clip = this.backgroundClip;
            }
            this.backgroundSource.volume = BACKGROUND_VOLUME * this.hostVolume;
            this.backgroundSource.play(); this.backgroundPlaying = true;
        } else {
            const context = this.context;
            if (!this.webAuthorized || !context) return;
            if (context.state !== 'running') {
                const epoch = this.epoch; this.resumeEpoch = epoch;
                void context.resume().then(() => {
                    if (!this.hostAllowed() || this.resumeEpoch !== this.epoch) {
                        if (context.state !== 'closed') void context.suspend().catch(() => {});
                    } else if (epoch === this.epoch && context.state === 'running') this.syncBackground();
                }).catch(() => {});
                return;
            }
            if (!this.backgroundBuffer) {
                if (!this.backgroundLoading) void this.loadBackground(context);
                return;
            }
            if (this.backgroundVoice) return;
            try {
                const source = context.createBufferSource(), gain = context.createGain();
                source.buffer = this.backgroundBuffer; source.loop = true;
                gain.gain.value = BACKGROUND_VOLUME * this.hostVolume;
                source.connect(gain); gain.connect(context.destination);
                this.backgroundVoice = { source, gain }; source.start();
            } catch { this.backgroundFailed = true; this.stopBackground(); }
        }
    }
    private async loadBackground(context: AudioContext): Promise<void> {
        this.backgroundLoading = true;
        const generation = this.backgroundGeneration;
        const controller = new AbortController(); this.backgroundAbort = controller;
        const timeout = window.setTimeout(() => controller.abort(), 10000);
        try {
            const response = await fetch(new URL('audio/background.mp3', document.baseURI).href, { signal: controller.signal });
            if (!response.ok) throw new Error(`Background HTTP ${response.status}`);
            const buffer = await context.decodeAudioData(await response.arrayBuffer());
            if (!this.dead && generation === this.backgroundGeneration && !controller.signal.aborted) this.backgroundBuffer = buffer;
            else if (!this.dead && generation === this.backgroundGeneration) this.backgroundFailed = true;
        } catch { if (!this.dead && generation === this.backgroundGeneration) this.backgroundFailed = true; }
        finally {
            window.clearTimeout(timeout);
            if (generation === this.backgroundGeneration) { this.backgroundLoading = false; this.backgroundAbort = undefined; this.syncBackground(); }
        }
    }
    private stopBackground(): void {
        this.backgroundSource?.stop(); this.backgroundPlaying = false;
        const voice = this.backgroundVoice; this.backgroundVoice = undefined;
        if (voice) { try { voice.source.stop(); } catch { /* Already stopped. */ } voice.source.disconnect(); voice.gain.disconnect(); }
    }
    private suspendAudio(): void { this.stopBackground(); this.stop(); }
    endSession(): void {
        this.active = false; ++this.backgroundGeneration;
        this.backgroundAbort?.abort(); this.backgroundAbort = undefined; this.backgroundLoading = false;
        this.suspendAudio();
    }
    private async load(context: AudioContext): Promise<void> {
        this.loading = true;
        const controller = new AbortController(); this.abort = controller;
        const timeout = window.setTimeout(() => { controller.abort(); if (!this.dead) this.failed = true; }, 10000);
        try {
            const entries = await Promise.all(NAMES.map(async name => {
                const response = await fetch(new URL(`audio/${name}.wav`, document.baseURI).href, { signal: controller.signal });
                if (!response.ok) throw new Error(`Sound HTTP ${response.status}`);
                return [name, await context.decodeAudioData(await response.arrayBuffer())] as const;
            }));
            if (!this.dead && !controller.signal.aborted) for (const [name, buffer] of entries) this.buffers[name] = buffer;
            else if (!this.dead) this.failed = true;
        } catch { if (!this.dead) this.failed = true; }
        finally { window.clearTimeout(timeout); this.loading = false; }
    }
    private ensureCocosAudio(): void {
        if (!this.cocosNative || this.dead || this.cocosLoading || this.cocosVoices.length) return;
        const scene = director.getScene(); if (!scene) return;
        const host = globalThis as HostAudio, runtime = host.cocosGameRuntime, bundle = host.hjGameBundle;
        if (runtime && (!bundle || bundle.name !== runtime.context().bundleName)) { this.failed = true; return; }
        this.cocosLoading = true;
        for (let i = 0; i < 8; i++) {
            const node = new Node(`BilliardsSound${i}`); scene.addChild(node);
            const source = node.addComponent(AudioSource); source.playOnAwake = false;
            this.cocosVoices.push({ source, lane: i < 6 ? 'physical' : i === 6 ? 'ui' : 'notice', until: 0 });
        }
        for (const name of NAMES) {
            const loaded = (error: Error | null, clip?: AudioClip | null): void => {
                if (this.dead) return;
                if (error || !clip) this.failed = true; else this.cocosClips[name] = clip;
            };
            if (runtime) gameResources.load(`audio/${name}`, AudioClip, loaded);
            else resources.load(`audio/${name}`, AudioClip, loaded);
        }
    }
    toggle(): void {
        if (this.enabled && !sys.isNative && this.context?.state !== 'running') { this.gesture(); return; }
        this.enabled = !this.enabled; if (!this.enabled) this.stop(); else this.gesture();
    }
    resetForSession(): void {
        if (this.dead) return;
        this.endSession(); this.active = true; this.backgroundFailed = false;
        this.enabled = true; this.shotKey = ''; this.heard.clear(); this.cuePower = 0;
        if (this.cocosNative) this.ensureCocosAudio();
        this.syncBackground();
    }
    setVisible(visible: boolean): void {
        this.visible = visible;
        if (!visible) { this.onSuspend?.(); this.suspendAudio(); } else this.syncBackground();
    }
    status(): string {
        if (!this.hostEnabled) return '宿主静音';
        if (!this.enabled) return '音效：关';
        if (this.failed) return '音效不可用';
        if (this.cocosNative) return NAMES.every(name => !!this.cocosClips[name]) ? '音效：开' : '音效加载中';
        if (this.context?.state !== 'running') return '点击启用音效';
        return NAMES.every(name => !!this.buffers[name]) ? '音效：开' : '音效加载中';
    }
    /** Resets only on a different operation; authorizing a prediction retains event IDs. */
    prepareShot(key: string, breaking: boolean | undefined, frames?: TrajectoryFrame[], power?: number): void {
        if (key !== this.shotKey) { this.shotKey = key; this.heard.clear(); this.cuePower = 0; this.knownPower = false; }
        if (typeof power === 'number' && Number.isFinite(power)) { this.cuePower = power; this.knownPower = true; }
        else if (!this.knownPower && breaking !== undefined && frames?.length) {
            const cue = frames.find(frame => frame.kind === 'CUE');
            if (cue && Number.isFinite(cue.strength)) this.cuePower = cue.strength;
        }
    }
    aimWheel(delta: number, now = Date.now()): void {
        if (!Number.isFinite(delta)) return;
        this.aimDistance += Math.abs(delta);
        if (this.aimDistance < 10 || now - this.lastAim < 50) return;
        this.aimDistance %= 10; this.lastAim = now;
        this.playEffect(Math.abs(delta) > 3 ? 'aim_wheel_long' : 'aim_wheel_short', .16);
    }
    consume(core: PracticeExports, breaking = false, discard = false): void {
        const count = core.practice_event_count(); if (!count) return;
        const strengths = [0, 0, 0, 0];
        try {
            const rows = new Float64Array(core.memory.buffer, core.practice_events(), count * 8);
            for (let i = 0; i < count; i++) {
                const kind = rows[i * 8 + 2], strength = rows[i * 8 + 7];
                if (kind >= 1 && kind <= 4 && Number.isFinite(strength)) strengths[kind - 1] = Math.max(strengths[kind - 1], strength);
            }
        } finally { core.practice_clear_events(); }
        if (discard) return;
        const names: SoundName[] = [strengths[0] > .5 ? 'cue_strong' : 'cue', 'ball', 'rail', 'pocket'];
        for (let i = 0; i < 4; i++) if (strengths[i] > .04) this.playEffect(names[i], Math.min(1, strengths[i]));
    }
    authority(frames: (TrajectoryFrame & { presentationSequence?: number })[]): void {
        const names: Record<string, SoundName> = { CUE: this.cuePower > .5 ? 'cue_strong' : 'cue', BALL_CONTACT: 'ball', CUSHION_CONTACT: 'rail', POCKET: 'pocket' };
        const batch = new Set<SoundName>();
        for (const frame of frames) {
            const name = frame.kind === 'CUE' ? frame.strength > .5 ? 'cue_strong' : 'cue' : names[frame.kind];
            const sequence = frame.presentationSequence ?? frame.sequence;
            if (Number.isSafeInteger(sequence)) {
                if (this.heard.has(sequence)) continue;
                if (this.heard.size >= 256) this.heard.delete(this.heard.values().next().value!);
                this.heard.add(sequence);
            }
            if (name && !batch.has(name)) { batch.add(name); this.playEffect(name, Math.max(0, Math.min(1, frame.strength))); }
        }
    }
    /** Returns false when dropped. No pending queue exists, including for long notifications. */
    playEffect(name: SoundName, volume = .22): boolean {
        if (!this.allowed() || !EFFECTS[name] || !Number.isFinite(volume) || volume <= 0) return false;
        const lane = EFFECTS[name].lane, now = Date.now();
        if (this.cocosNative) {
            this.ensureCocosAudio();
            const clip = this.cocosClips[name]; if (!clip) return false;
            const pool = this.cocosVoices.filter(voice => voice.lane === lane);
            const voice = pool.find(v => v.until <= now) ?? pool.reduce((a, b) => a.until < b.until ? a : b);
            if (lane === 'notice' && voice.until > now && voice.name && priority(voice.name) > priority(name)) return false;
            voice.source.stop(); voice.source.clip = clip; voice.source.volume = Math.min(1, volume) * this.hostVolume;
            voice.name = name; voice.until = now + (clip.getDuration?.() || EFFECTS[name].duration) * 1000;
            voice.source.play();
            if (!this.audioPathReported && (globalThis as HostAudio).cocosGameRuntime?.context().version === '0.0.0') {
                this.audioPathReported = true;
                console.info('[HJGameCapability] game=billiards backend=Cocos.AudioSource operation=play-called');
            }
            return true;
        }
        const context = this.context, buffer = this.buffers[name];
        if (!context || context.state !== 'running' || !buffer) return false;
        const pool = this.voices.filter(v => v.lane === lane);
        const old = pool[0];
        if (lane === 'notice' && old && old.until > now && priority(old.name) > priority(name)) return false;
        if (pool.length >= (lane === 'physical' ? 6 : 1)) this.retire(old);
        try {
            const source = context.createBufferSource(), gain = context.createGain();
            const voice: Voice = { source, gain, lane, name, until: now + buffer.duration * 1000 };
            source.buffer = buffer; gain.gain.value = Math.min(1, volume) * this.hostVolume;
            source.connect(gain); gain.connect(context.destination);
            source.onended = () => this.retire(voice);
            this.voices.push(voice); source.start(); return true;
        } catch { this.failed = true; this.stop(); return false; }
    }
    private retire(voice: Voice): void {
        voice.source.onended = null;
        try { voice.source.stop(); } catch { /* Already ended. */ }
        voice.source.disconnect(); voice.gain.disconnect(); this.voices = this.voices.filter(v => v !== voice);
    }
    stop(suspend = true): void {
        this.aimDistance = 0; this.lastAim = -Infinity;
        if (this.cocosNative) { for (const voice of this.cocosVoices) { voice.source.stop(); voice.until = 0; voice.name = undefined; } return; }
        for (const voice of [...this.voices]) this.retire(voice);
        if (suspend && (!this.hostAllowed() || !this.backgroundEnabled) && this.context && this.context.state !== 'closed') {
            ++this.epoch; void this.context.suspend().catch(() => {});
        }
    }
    destroy(): void {
        if (this.dead) return;
        this.dead = true; this.endSession(); this.abort?.abort(); this.buffers = {}; this.backgroundBuffer = undefined;
        this.detachHost?.(); this.detachHost = undefined;
        if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
        for (const voice of this.cocosVoices) voice.source.node.destroy();
        this.backgroundSource?.node.destroy(); this.backgroundSource = undefined;
        this.backgroundClip?.decRef(); this.backgroundClip = undefined;
        this.cocosVoices = []; this.cocosClips = {}; this.heard.clear();
        if ((globalThis as HostAudio).billiardsSetSoundEnabled === this.hostSetter) delete (globalThis as HostAudio).billiardsSetSoundEnabled;
    }
}
