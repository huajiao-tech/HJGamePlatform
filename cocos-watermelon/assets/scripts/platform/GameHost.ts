import { RoundResult } from "../core/config";

/** Integration seam. Only LocalGameHost is implemented in v1. Results are local and untrusted. */
export interface GameHost {
  readBestScore(): number;
  writeBestScore(score: number): void;
  readSoundEnabled(): boolean;
  writeSoundEnabled(enabled: boolean): void;
  readMusicEnabled(): boolean;
  writeMusicEnabled(enabled: boolean): void;
  onRoundEnd(result: Readonly<RoundResult>): void;
}

export interface LocalStoragePort {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class LocalGameHost implements GameHost {
  private best = 0;
  private sound = true;
  private music = true;
  constructor(private readonly storage: LocalStoragePort) {
    try {
      const value = Number(storage.getItem("watermelon.v1.best") || 0);
      if (Number.isSafeInteger(value) && value >= 0) this.best = value;
      this.sound = storage.getItem("watermelon.v1.sound") !== "off";
      const music = storage.getItem("watermelon.v1.music");
      this.music = music === null ? this.sound : music !== "off";
      if (music === null) storage.setItem("watermelon.v1.music", this.music ? "on" : "off");
    } catch { /* Private browsing or unavailable storage: this session still works. */ }
  }
  readBestScore(): number { return this.best; }
  writeBestScore(score: number): void {
    if (!Number.isSafeInteger(score) || score <= this.best) return;
    this.best = score;
    try { this.storage.setItem("watermelon.v1.best", String(score)); } catch { /* Keep memory value. */ }
  }
  readSoundEnabled(): boolean { return this.sound; }
  writeSoundEnabled(enabled: boolean): void {
    this.sound = enabled;
    try { this.storage.setItem("watermelon.v1.sound", enabled ? "on" : "off"); } catch { /* Keep memory value. */ }
  }
  readMusicEnabled(): boolean { return this.music; }
  writeMusicEnabled(enabled: boolean): void {
    this.music = enabled;
    try { this.storage.setItem("watermelon.v1.music", enabled ? "on" : "off"); } catch { /* Keep memory value. */ }
  }
  onRoundEnd(result: Readonly<RoundResult>): void { this.writeBestScore(result.score); }
}
