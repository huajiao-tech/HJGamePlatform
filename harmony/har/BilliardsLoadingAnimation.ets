export interface BilliardsLoadingFrame {
  visible: boolean;
  percent: number;
  stripeOffset: number;
  opacity: number;
  caption: string;
}

/** Session-owned presentation; only measured download bytes produce a percentage. */
export class BilliardsLoadingAnimation {
  private active: boolean = false;
  private startedAt: number = 0;
  private completedAt: number = -1;
  private percent: number = -1;
  private caption: string = '正在启动游戏…';

  start(now: number): void {
    this.active = true; this.startedAt = now; this.completedAt = -1;
    this.percent = -1; this.caption = '正在启动游戏…';
  }
  update(stage: string, completedBytes: number, totalBytes: number): void {
    this.percent = stage === 'downloading' && totalBytes > 0 ?
      Math.min(100, Math.max(0, Math.floor(completedBytes / totalBytes * 100))) : -1;
    if (stage === 'checking') this.caption = '正在检查游戏资源…';
    else if (stage === 'downloading') this.caption = this.percent >= 0 ? `正在下载游戏 ${this.percent}%` : '正在下载游戏…';
    else if (stage === 'verifying') this.caption = '正在校验游戏资源…';
    else if (stage === 'installing') this.caption = '正在准备游戏资源…';
    else this.caption = '正在启动游戏…';
  }
  complete(now: number): void {
    if (!this.active || this.completedAt >= 0) return;
    this.completedAt = now; this.percent = 100; this.caption = '游戏已就绪';
  }
  cancel(): void { this.active = false; }
  sample(now: number): BilliardsLoadingFrame {
    const elapsed = Math.max(0, now - this.startedAt);
    const fade = this.completedAt < 0 ? 0 : Math.min(1, Math.max(0, now - this.completedAt) / 180);
    if (fade === 1) this.active = false;
    return { visible: this.active, percent: this.percent, caption: this.caption,
      stripeOffset: -28 * (elapsed % 700) / 700, opacity: 1 - fade };
  }
}
