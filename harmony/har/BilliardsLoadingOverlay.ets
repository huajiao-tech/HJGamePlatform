import { BilliardsLoadingAnimation } from './BilliardsLoadingAnimation';
import { GPLayoutInsets } from './GameViewLayout';

/** Native loading presentation shared by every Harmony game Surface. */
@Component
export struct BilliardsLoadingOverlay {
  @Prop safeInsets: GPLayoutInsets = { left: 0, top: 0, right: 0, bottom: 0 };
  loadingAnimation: BilliardsLoadingAnimation = new BilliardsLoadingAnimation();
  @State private visible: boolean = true;
  @State private percent: number = -1;
  @State private caption: string = '正在启动游戏…';
  @State private loadingOpacity: number = 1;
  @State private surfaceWidth: number = 0;
  @State private surfaceHeight: number = 0;
  private stripeOffset: number = 0;
  private frameTimer: number = -1;
  private canvasReady: boolean = false;
  private canvas: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));

  aboutToAppear(): void {
    this.updateFrame();
    if (this.visible) this.frameTimer = setInterval((): void => this.updateFrame(), 16);
  }

  aboutToDisappear(): void {
    this.stopFrames();
    this.canvasReady = false;
  }

  private stopFrames(): void {
    if (this.frameTimer >= 0) clearInterval(this.frameTimer);
    this.frameTimer = -1;
  }

  private updateFrame(): void {
    const frame = this.loadingAnimation.sample(Date.now());
    this.visible = frame.visible;
    if (!frame.visible) {
      this.stopFrames();
      return;
    }
    this.percent = frame.percent;
    this.caption = frame.caption;
    this.loadingOpacity = frame.opacity;
    this.stripeOffset = frame.stripeOffset;
    this.drawProgress();
  }

  private barWidth(): number { return Math.min(280, Math.max(0, this.surfaceWidth - this.safeInsets.left - this.safeInsets.right) * 0.72); }

  private roundedRect(x: number, y: number, width: number, height: number, radius: number): void {
    const r = Math.min(radius, width / 2, height / 2);
    const c = this.canvas;
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + width - r, y);
    c.quadraticCurveTo(x + width, y, x + width, y + r);
    c.lineTo(x + width, y + height - r);
    c.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    c.lineTo(x + r, y + height);
    c.quadraticCurveTo(x, y + height, x, y + height - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  private drawProgress(): void {
    if (!this.canvasReady || this.barWidth() <= 4) return;
    const c = this.canvas;
    const width = this.barWidth();
    c.clearRect(0, 0, width, 30);
    this.roundedRect(1, 1, width - 2, 28, 14);
    c.fillStyle = '#263122';
    c.fill();
    c.strokeStyle = '#D7D66B';
    c.lineWidth = 2;
    c.stroke();
    const fillWidth = Math.round((width - 4) * (this.percent < 0 ? 0.35 : this.percent / 100));
    if (fillWidth <= 0) return;
    c.save();
    if (this.percent < 0) c.translate(((Date.now() % 1400) / 1400 * 1.35 - 0.35) * (width - 4), 0);
    this.roundedRect(2, 2, fillWidth, 26, 13);
    c.clip();
    const gradient = c.createLinearGradient(2, 0, 2 + fillWidth, 0);
    gradient.addColorStop(0, '#FFBD42');
    gradient.addColorStop(1, '#FF8126');
    c.fillStyle = gradient;
    c.fillRect(2, 2, fillWidth, 26);
    c.strokeStyle = 'rgba(255,255,255,0.2745)';
    c.lineWidth = 8;
    for (let x = -28; x < fillWidth + 56; x += 28) {
      // Android repeats a clipped 28 x 26 bitmap; keep each tile's line fragments within its bounds.
      c.save();
      c.beginPath();
      c.rect(2 + x + this.stripeOffset, 2, 28, 26);
      c.clip();
      c.beginPath();
      c.moveTo(2 + x - 7 + this.stripeOffset, 28);
      c.lineTo(2 + x + 11 + this.stripeOffset, 2);
      c.moveTo(2 + x + 14 + this.stripeOffset, 28);
      c.lineTo(2 + x + 32 + this.stripeOffset, 2);
      c.stroke();
      c.restore();
    }
    c.restore();
  }

  build() {
    if (this.visible) {
      Stack() {
        Column() {
          Stack() {
            Canvas(this.canvas)
              .width(this.barWidth())
              .height(30)
              .onReady((): void => { this.canvasReady = true; this.drawProgress(); })
              .onAreaChange((): void => this.drawProgress())
            Text(this.caption)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(Color.White)
              .maxLines(1)
          }
          .width(this.barWidth())
          .height(30)
          .margin({ top: 14 })
        }
        .offset({ x: (this.safeInsets.left - this.safeInsets.right) / 2,
          y: (this.safeInsets.top - this.safeInsets.bottom) / 2 - Math.max(0, this.surfaceHeight - this.safeInsets.top - this.safeInsets.bottom) * 0.02 })
      }
      .id('game-platform-loading')
      .width('100%')
      .height('100%')
      .linearGradient({ direction: GradientDirection.Bottom,
        colors: [['#173C18', 0], ['#3F751F', 0.5], ['#173C18', 1]] })
      .opacity(this.loadingOpacity)
      .hitTestBehavior(HitTestMode.Block)
      .onTouch((event: TouchEvent): void => event.stopPropagation())
      .onAreaChange((_old: Area, area: Area): void => {
        this.surfaceWidth = Number(area.width);
        this.surfaceHeight = Number(area.height);
      })
    }
  }
}
