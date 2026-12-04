import webview from '@ohos.web.webview';

export class OverlayFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;

  constructor(x: number = 0, y: number = 0, width: number = 0, height: number = 0) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
  }
}

@Observed
export class HostedWeb {
  readonly tag: number;
  frame = new OverlayFrame();
  visible = true;
  readonly controller = new webview.WebviewController();
  attached = false;
  address = '';
  private navigation?: () => void;
  private script?: string;

  constructor(tag: number) {
    this.tag = tag;
  }

  open(address: string): void {
    this.address = address;
    this.navigate(() => this.controller.loadUrl(address));
  }

  load(content: string, mimeType: string, encoding: string, baseUrl: string): void {
    this.address = baseUrl;
    this.navigate(() => this.controller.loadData(content, mimeType, encoding, baseUrl));
  }

  evaluate(source: string): void {
    if (!this.attached) {
      this.script = source;
      return;
    }
    void this.controller.runJavaScript(source).catch(() => {
      console.warn('Game WebView script did not execute');
    });
  }

  connect(): void {
    this.attached = true;
    const navigation = this.navigation;
    const script = this.script;
    this.navigation = undefined;
    this.script = undefined;
    navigation?.();
    if (script) this.evaluate(script);
  }

  private navigate(action: () => void): void {
    if (this.attached) action();
    else this.navigation = action;
  }
}

// Values are consumed by the pinned Cocos Worker and Native video adapter.
export enum HostedVideoEvent {
  Playing = 0,
  Paused = 1,
  Stopped = 2,
  Completed = 3,
  Clicked = 5,
  Ready = 6,
  TimeChanged = 7,
  ExitedFullscreen = 1000,
}

@Observed
export class HostedVideo {
  readonly tag: number;
  frame = new OverlayFrame();
  visible = true;
  readonly controller = new VideoController();
  source: string | Resource = '';
  duration = 0;
  time = 0;
  private ready = false;
  private playWhenReady = false;

  constructor(tag: number) {
    this.tag = tag;
  }

  replaceSource(source: string | Resource): void {
    this.ready = false;
    this.duration = 0;
    this.time = 0;
    this.source = source;
  }

  prepare(duration: number): void {
    this.duration = duration;
    this.ready = true;
    if (this.playWhenReady) this.play();
  }

  play(): void {
    this.playWhenReady = !this.ready;
    if (this.ready) this.controller.start();
  }

  pause(): void {
    this.playWhenReady = false;
    this.controller.pause();
  }

  stop(): void {
    this.playWhenReady = false;
    this.controller.stop();
  }

  seek(seconds: number): void {
    this.controller.setCurrentTime(seconds, SeekMode.Accurate);
  }
}

@Component
export struct HostedWebView {
  @ObjectLink item: HostedWeb;
  notify: (name: string, address: string) => void = () => {};

  private report(name: string, address: string): void {
    if (address !== 'about:blank' || this.item.address === address) this.notify(name, address);
  }

  build() {
    Web({ src: 'about:blank', controller: this.item.controller })
      .width(this.item.frame.width)
      .height(this.item.frame.height)
      .position({ x: this.item.frame.x, y: this.item.frame.y })
      .visibility(this.item.visible ? Visibility.Visible : Visibility.None)
      .imageAccess(true)
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(true)
      .onControllerAttached(() => this.item.connect())
      .onPageBegin(event => this.report('onPageBegin', event?.url ?? this.item.address))
      .onPageEnd(event => this.report('onPageEnd', event?.url ?? this.item.address))
      .onErrorReceive(event => this.report('onErrorReceive', event?.request.getRequestUrl() ?? this.item.address))
      .onHttpErrorReceive(event => this.report('onErrorReceive', event?.request.getRequestUrl() ?? this.item.address))
  }
}

@Component
export struct HostedVideoView {
  @ObjectLink item: HostedVideo;
  notify: (event: HostedVideoEvent, value?: number) => void = () => {};

  build() {
    Video({ src: this.item.source, controller: this.item.controller })
      .width(this.item.frame.width)
      .height(this.item.frame.height)
      .position({ x: this.item.frame.x, y: this.item.frame.y })
      .visibility(this.item.visible ? Visibility.Visible : Visibility.None)
      .controls(false)
      .onPrepared(event => {
        const duration = event?.duration ?? 0;
        this.item.prepare(duration);
        this.notify(HostedVideoEvent.Ready, duration);
      })
      .onUpdate(event => {
        this.item.time = event?.time ?? 0;
        this.notify(HostedVideoEvent.TimeChanged, this.item.time);
      })
      .onFinish(() => {
        this.notify(HostedVideoEvent.Completed);
        this.item.seek(0);
      })
      .onStart(() => this.notify(HostedVideoEvent.Playing))
      .onPause(() => this.notify(HostedVideoEvent.Paused))
      .onStop(() => this.notify(HostedVideoEvent.Stopped))
      .onClick(() => this.notify(HostedVideoEvent.Clicked))
      .onFullscreenChange(event => {
        if (event && !event.fullscreen) this.notify(HostedVideoEvent.ExitedFullscreen);
      })
  }
}
