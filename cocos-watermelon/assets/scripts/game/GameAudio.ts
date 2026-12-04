import { AudioClip, AudioSource, Node } from "cc";
import { AUDIO_CUES, AudioCue, AudioDriver, AudioMixer } from "../platform/AudioMixer";
import { loadGameResource } from "./GameResources";

/** Preassigned sources avoid decoding/changing clips during the first action. */
export class GameAudio implements AudioDriver {
  readonly mixer = new AudioMixer(this);
  private root: Node;
  private disposed = false;
  private clips = new Map<AudioCue, AudioClip>();
  private sources = new Map<AudioCue, AudioSource[]>();
  private slots = new Map<number, AudioSource>();
  private loading?: Promise<void>;
  private warned = new Set<AudioCue>();
  constructor(parent: Node) { this.root = new Node("GameAudio"); this.root.setParent(parent); }
  load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = Promise.all(AUDIO_CUES.map(cue => new Promise<void>(resolve => {
      if (this.clips.has(cue) || this.disposed) { resolve(); return; }
      loadGameResource(`audio/${cue}`, AudioClip, (error, clip) => {
        if (this.disposed) { resolve(); return; }
        if (error || !clip) {
          if (!this.warned.has(cue)) { console.warn(`[WatermelonAudio] resource unavailable: ${cue}`); this.warned.add(cue); }
          resolve(); return;
        }
        clip.addRef(); this.clips.set(cue, clip);
        const sources: AudioSource[] = [];
        for (let i = 0; i < (cue === "merge" ? 4 : 1); i++) {
          const node = new Node(`Audio-${cue}-${i}`); node.setParent(this.root);
          const source = node.addComponent(AudioSource); source.playOnAwake = false; source.clip = clip;
          sources.push(source);
        }
        this.sources.set(cue, sources); resolve();
      });
    }))).then(() => { this.loading = undefined; });
    return this.loading;
  }
  duration(cue: AudioCue): number { return this.clips.get(cue)?.getDuration() ?? 0; }
  play(slot: number, cue: AudioCue, loop: boolean, volume: number): boolean {
    if (this.disposed) return false;
    const assigned = this.slots.get(slot);
    const pool = this.sources.get(cue);
    if (!pool) return false;
    const source = assigned && pool.indexOf(assigned) !== -1 ? assigned : pool.find(candidate => {
      for (const used of this.slots.values()) if (used === candidate) return false;
      return true;
    });
    if (!source) return false;
    if (assigned !== source) this.stop(slot);
    this.slots.set(slot, source);
    source.loop = loop; source.volume = volume; source.play(); return true;
  }
  volume(slot: number, volume: number): void { const source = this.slots.get(slot); if (source) source.volume = volume; }
  stop(slot: number): void { const source = this.slots.get(slot); if (source) source.stop(); this.slots.delete(slot); }
  pause(slot: number): void { this.slots.get(slot)?.pause(); }
  resetEffects(): void { this.mixer.resetEffects(); }
  dispose(): void {
    if (this.disposed) return;
    this.mixer.dispose(); this.disposed = true;
    for (const sources of this.sources.values()) for (const source of sources) { source.stop(); source.clip = null; }
    this.root.destroy(); this.sources.clear(); this.slots.clear();
    for (const clip of this.clips.values()) clip.decRef(); this.clips.clear();
  }
}
