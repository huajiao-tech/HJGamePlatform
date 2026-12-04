export const AUDIO_CUES = ["bgm", "button", "drop", "merge", "win", "finish", "shake", "hammer",
  "praise_cool", "praise_sweet", "praise_delicious", "praise_fantastic"] as const;
export type AudioCue = typeof AUDIO_CUES[number];
export interface AudioDriver {
  duration(cue: AudioCue): number;
  play(slot: number, cue: AudioCue, loop: boolean, volume: number): boolean;
  volume(slot: number, volume: number): void;
  stop(slot: number): void;
  pause(slot: number): void;
}
interface Effect { cue: AudioCue; remaining: number; priority: number; serial: number; }
const BGM = 0, SHAKE = 1, VOICE = 2, FIRST_EFFECT = 3, EFFECTS = 4;

/** Bounded local presentation audio. No network, authority or playback queue. */
export class AudioMixer {
  private active = false;
  private visible = true;
  private hostEnabled = true;
  private hostVolume = 1;
  private music = true;
  private sound = true;
  private musicPlaying = false;
  private shakePlaying = false;
  private shakeRequested = false;
  private voiceRemaining = 0;
  private duck = 1;
  private time = 0;
  private serial = 0;
  private effects: Array<Effect | null> = [null, null, null, null];
  private lastMerge = -Infinity;
  private lastButton = -Infinity;
  private gains = new Map<number, number>();
  constructor(private readonly driver: AudioDriver) {}
  setActive(active: boolean): void { this.active = active; this.sync(); }
  setVisible(visible: boolean): void { this.visible = visible; this.sync(); }
  setHost(enabled: boolean, volume: number): void {
    this.hostEnabled = enabled; this.hostVolume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0; this.sync();
  }
  setPreferences(music: boolean, sound: boolean): void { this.music = music; this.sound = sound; this.sync(); }
  setShake(active: boolean): void { this.shakeRequested = active; this.sync(); }
  private get audible(): boolean { return this.active && this.visible && this.hostEnabled && this.hostVolume > 0; }
  play(cue: AudioCue): void {
    if (!this.audible || !this.sound || cue === "bgm" || cue === "shake") return;
    const duration = this.driver.duration(cue);
    if (!(duration > 0)) return; // Missing/unready clips are dropped, never replayed later.
    if (cue.indexOf("praise_") === 0) {
      this.driver.stop(VOICE); this.voiceRemaining = 0;
      if (this.driver.play(VOICE, cue, false, this.hostVolume * .8)) this.voiceRemaining = duration + .03;
      this.gains.delete(VOICE); this.sync(); return;
    }
    if (cue === "merge" && this.time - this.lastMerge < .06 || cue === "button" && this.time - this.lastButton < .06) return;
    const priority = cue === "win" || cue === "finish" ? 3 : cue === "hammer" ? 2 : cue === "merge" ? 0 : 1;
    let index = this.effects.findIndex(effect => effect === null);
    if (index < 0) {
      index = 0;
      for (let i = 1; i < EFFECTS; i++) {
        const a = this.effects[i]!, b = this.effects[index]!;
        if (a.priority < b.priority || a.priority === b.priority && a.serial < b.serial) index = i;
      }
      if (priority < this.effects[index]!.priority) return;
      this.driver.stop(FIRST_EFFECT + index); this.effects[index] = null;
    }
    if (!this.driver.play(FIRST_EFFECT + index, cue, false, this.hostVolume * .42)) return;
    this.effects[index] = { cue, remaining: duration, priority, serial: ++this.serial };
    this.gains.delete(FIRST_EFFECT + index);
    if (cue === "merge") this.lastMerge = this.time;
    if (cue === "button") this.lastButton = this.time;
    this.sync();
  }
  advance(delta: number): void {
    if (!Number.isFinite(delta) || delta < 0) return;
    this.time += delta;
    if (this.voiceRemaining > 0) {
      this.voiceRemaining = Math.max(0, this.voiceRemaining - delta);
      if (this.voiceRemaining === 0) { this.driver.stop(VOICE); this.gains.delete(VOICE); }
    }
    for (let i = 0; i < EFFECTS; i++) {
      const effect = this.effects[i];
      if (effect && (effect.remaining -= delta) <= 0) { this.driver.stop(FIRST_EFFECT + i); this.effects[i] = null; }
    }
    const target = this.voiceRemaining > 0 ? .25 : 1;
    const step = delta / (target < this.duck ? .06 : .24);
    this.duck = target < this.duck ? Math.max(target, this.duck - step) : Math.min(target, this.duck + step);
    this.sync();
  }
  resetEffects(): void {
    for (let i = 0; i < EFFECTS; i++) if (this.effects[i]) {
      this.driver.stop(FIRST_EFFECT + i); this.effects[i] = null; this.gains.delete(FIRST_EFFECT + i);
    }
    if (this.voiceRemaining > 0) this.driver.stop(VOICE);
    if (this.shakePlaying) this.driver.stop(SHAKE);
    this.gains.delete(VOICE); this.gains.delete(SHAKE);
    this.voiceRemaining = 0; this.shakePlaying = this.shakeRequested = false;
    this.lastMerge = this.lastButton = -Infinity;
    this.syncGains();
  }
  dispose(): void { this.active = false; this.resetEffects(); this.driver.stop(BGM); this.musicPlaying = false; }
  private sync(): void {
    if (!this.audible || !this.sound) this.resetEffects();
    const music = this.audible && this.music;
    if (music && !this.musicPlaying) this.musicPlaying = this.driver.play(BGM, "bgm", true, this.hostVolume * .28 * this.duck);
    else if (!music && this.musicPlaying) { this.driver.pause(BGM); this.musicPlaying = false; }
    const shake = this.audible && this.sound && this.shakeRequested;
    if (shake && !this.shakePlaying) this.shakePlaying = this.driver.play(SHAKE, "shake", true, this.hostVolume * .22);
    else if (!shake && this.shakePlaying) { this.driver.stop(SHAKE); this.shakePlaying = false; }
    this.syncGains();
  }
  private syncGains(): void {
    const count = this.effects.reduce((n, effect) => n + (effect ? 1 : 0), 0);
    const effects = this.hostVolume * .42 / Math.sqrt(Math.max(1, count)) * (this.voiceRemaining > 0 ? .6 : 1);
    for (let i = 0; i < EFFECTS; i++) if (this.effects[i]) this.gain(FIRST_EFFECT + i, effects);
    if (this.musicPlaying) this.gain(BGM, this.hostVolume * .28 * this.duck);
    if (this.shakePlaying) this.gain(SHAKE, this.hostVolume * .22 * (this.voiceRemaining > 0 ? .6 : 1));
    if (this.voiceRemaining > 0) this.gain(VOICE, this.hostVolume * .8);
  }
  private gain(slot: number, volume: number): void {
    if (this.gains.get(slot) === volume) return;
    this.gains.set(slot, volume); this.driver.volume(slot, volume);
  }
}
