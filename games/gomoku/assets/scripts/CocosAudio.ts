import { AudioClip, AudioSource, Node } from 'cc';

/** Game-owned, stoppable voices. Never queue an effect for a later load/unmute. */
export class CocosSoundBank {
    private clips = new Map<number, AudioClip>();
    private sources: AudioSource[] = [];
    private allowed = false;
    private volume = 1;
    private dead = false;
    private next = 0;
    constructor(parent: Node) {
        for (let i = 0; i < 6; i++) {
            const node = new Node(`GomokuSound${i}`); node.setParent(parent);
            const source = node.addComponent(AudioSource); source.playOnAwake = false;
            this.sources.push(source);
        }
    }
    load(id: number, clip: AudioClip): void { if (!this.dead) this.clips.set(id, clip); }
    setAllowed(allowed: boolean): void { if (this.dead) return; this.allowed = allowed; if (!allowed) this.stopAll(); }
    setVolume(volume: number): void {
        if (this.dead || !Number.isFinite(volume)) return;
        this.volume = Math.max(0, Math.min(1, volume));
        for (const source of this.sources) source.volume = .25 * this.volume;
        if (!this.volume) this.stopAll();
    }
    play(id: number): boolean {
        const clip = this.clips.get(id);
        if (this.dead || !this.allowed || !this.volume || !clip) return false;
        const source = this.sources[this.next++ % this.sources.length];
        source.stop(); source.clip = clip; source.volume = .25 * this.volume; source.play();
        return true;
    }
    stopAll(): void { for (const source of this.sources) source.stop(); }
    destroy(): void {
        if (this.dead) return;
        this.dead = true; this.allowed = false; this.stopAll(); this.clips.clear();
        for (const source of this.sources) source.node.destroy();
        this.sources = [];
    }
}
