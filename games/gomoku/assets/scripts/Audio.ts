// H5 owns only its game mix. Never mute a page/host-wide AudioContext.
// Cocos 3.8.8 AudioSource.stop() cannot stop its fire-and-forget one-shots.
export class WebSoundBank {
    private buffers = new Map<number, AudioBuffer>();
    private voices = new Set<AudioBufferSourceNode>();
    private gain: GainNode;
    private allowed = false;
    private destroyed = false;
    private started = 0;
    private stopped = 0;
    private skipped = 0;
    private unlockClick = 0;
    constructor(private context: AudioContext,
        private read: (url: string) => Promise<ArrayBuffer> = async url => {
            const response = await fetch(url); if (!response.ok) throw Error('game audio unavailable'); return response.arrayBuffer();
        }, private changed: (snapshot: { enabled: boolean; activeVoices: number; started: number; stopped: number; skipped: number }) => void = () => {}) {
        this.gain = context.createGain(); this.gain.gain.value = 0; this.gain.connect(context.destination);
        this.report();
    }
    async load(id: number, url: string): Promise<void> {
        const data = await this.read(url);
        if (this.destroyed) return;
        const buffer = await this.context.decodeAudioData(data);
        if (!this.destroyed) this.buffers.set(id, buffer);
        // No deferred play callback: decode completing after mute cannot sound.
    }
    unlock(): void {
        if (this.destroyed || !this.allowed || this.context.state === 'running') return;
        void this.context.resume().catch(() => {}); // No queued/replayed effect.
    }
    // Only a fresh explicit unmute gesture may await context activation. Never
    // use this for gameplay effects or replay it after a later mute/hide.
    unlockAndPlay(id: number): void {
        if (this.destroyed || !this.allowed) return;
        const click = ++this.unlockClick, at = Date.now();
        if (this.context.state === 'running') { this.play(id); return; }
        void this.context.resume().then(() => {
            if (click === this.unlockClick && Date.now() - at < 300) this.play(id);
        }).catch(() => {});
    }
    setAllowed(value: boolean): void {
        if (this.destroyed || value === this.allowed) return;
        this.allowed = value;
        if (!value) this.unlockClick++;
        // Silence synchronously before stopping/cleaning any source nodes.
        this.gain.gain.cancelScheduledValues(this.context.currentTime);
        this.gain.gain.setValueAtTime(value ? .6 : 0, this.context.currentTime);
        if (!value) this.stopAll(); else this.report();
    }
    play(id: number): boolean {
        const buffer = this.buffers.get(id);
        if (this.destroyed || !this.allowed || this.context.state !== 'running' || !buffer) { this.skipped++; this.report(); return false; }
        // A fixed cap, no delayed queue. Never play stale events after unmute.
        if (this.voices.size >= 6) this.stopVoice(this.voices.values().next().value!);
        const source = this.context.createBufferSource(); source.buffer = buffer; source.connect(this.gain);
        source.onended = () => { this.releaseVoice(source, false); this.report(); };
        this.voices.add(source); source.start(); this.started++; this.report(); return true;
    }
    private stopVoice(source: AudioBufferSourceNode): void { this.releaseVoice(source,true); }
    private releaseVoice(source: AudioBufferSourceNode, stopping: boolean): void {
        if (!this.voices.delete(source)) return;
        if (stopping) this.stopped++;
        // Teardown must finish even when a browser audio backend has already
        // disposed a node or throws during disconnect. Gain is already zero
        // when muting; a cleanup error must never abort the UI preference.
        source.onended = null;
        if (stopping) try { source.stop(); } catch {}
        try { source.disconnect(); } catch {}
        try { source.buffer = null; } catch {}
    }
    // Creator's loose Babel array-spread transform assumes arrays: [...Set]
    // becomes [].concat(Set), not its elements. Keep this explicit in exports.
    stopAll(): void { for (const source of Array.from(this.voices)) this.stopVoice(source); this.report(); }
    private report(): void { this.changed({ enabled: this.allowed && !this.destroyed, activeVoices: this.voices.size, started: this.started, stopped: this.stopped, skipped: this.skipped }); }
    destroy(): void {
        if (this.destroyed) return; this.setAllowed(false); this.destroyed = true; this.stopAll(); this.buffers.clear(); try { this.gain.disconnect(); } catch {}
        void this.context.close().catch(() => {});
    }
}
