import nativerender, { context } from 'libcocos.so';
import window from '@ohos.window';
import webview from '@ohos.web.webview';
import { GPLayoutRect, GPLayoutInsets } from '../GameViewLayout';

import { util } from '@kit.ArkTS';
import { BilliardsPlayableRegion, BilliardsSession, GPGameViewModel } from '../BilliardsSession';
import { BilliardsLoadingOverlay } from '../BilliardsLoadingOverlay';
import { ContextType } from '../common/Constants';
import { HostTextInput, HostTextInputRequest } from '../HostTextInput';
import { HostedVideo, HostedVideoEvent, HostedVideoView, HostedWeb, HostedWebView, OverlayFrame } from '../HostMediaOverlays';
import { WorkerPort } from '../common/WorkerPort';
import { common, Want } from '@kit.AbilityKit';

const page: context = nativerender.getContext(ContextType.JSPAGE_LIFECYCLE);
const engineUtils: context = nativerender.getContext(ContextType.ENGINE_UTILS);

engineUtils.registerFunction('executeMethodAsync', (method: Function, data: string, reply: Function): void => {
  method?.(data, reply);
});
engineUtils.registerFunction('executeMethodSync', (method: Function, data: string): string | boolean | number | undefined => {
  return method?.(data);
});

interface WebNotification {
  viewTag: number;
  url: string;
}

interface VideoNotification {
  videoTag: number;
  videoEvent: HostedVideoEvent;
  args?: number;
}

@Component
export struct GamePlatformView {
  @ObjectLink @Watch('attachRuntime') model: GPGameViewModel;
  private ownerId: string = util.generateRandomUUID(true);
  private boundSession?: BilliardsSession;
  @Prop @Watch('applyViewport') playableRegion?: BilliardsPlayableRegion = undefined;
  @Prop @Watch('applyViewport') compactHostPresentation: boolean = false;
  private surfaceWidth: number = 0;
  private surfaceHeight: number = 0;
  private layoutArea?: Area;
  private layoutWindow?: window.Window;
  private windowLookup: boolean = false;
  @State private layoutSafe: GPLayoutInsets = { left: 0, top: 0, right: 0, bottom: 0 };
  private avoidChanged = (): void => { this.measureAvoidArea(); };
  private measureAvoidArea(): void {
    const session = this.currentSession(), win = this.layoutWindow, area = this.layoutArea;
    if (!session || !win || !area) return;
    const bounds = win.getWindowProperties().windowRect;
    const x = Number(area.globalPosition.x) - Number(px2vp(bounds.left));
    const y = Number(area.globalPosition.y) - Number(px2vp(bounds.top));
    const safe: GPLayoutInsets = { left: 0, top: 0, right: 0, bottom: 0 };
    for (const type of [window.AvoidAreaType.TYPE_SYSTEM, window.AvoidAreaType.TYPE_CUTOUT, window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR]) {
      const avoid = win.getWindowAvoidArea(type);
      safe.left = Math.max(safe.left, Math.max(0, Number(px2vp(avoid.leftRect.left + avoid.leftRect.width)) - x));
      safe.top = Math.max(safe.top, Math.max(0, Number(px2vp(avoid.topRect.top + avoid.topRect.height)) - y));
      if (avoid.rightRect.width > 0) safe.right = Math.max(safe.right, x + this.surfaceWidth - Number(px2vp(avoid.rightRect.left)));
      if (avoid.bottomRect.height > 0) safe.bottom = Math.max(safe.bottom, y + this.surfaceHeight - Number(px2vp(avoid.bottomRect.top)));
    }
    session.safeInsets = safe; this.applyViewport();
  }
  @State private layoutRegions: Rectangle[] = [{ x: 0, y: 0, width: '100%', height: '100%' }];
  @State private resourceReady: boolean = false;
  @State private webViews: HostedWeb[] = [];
  @State private videos: HostedVideo[] = [];
  private textRequest?: HostTextInputRequest;
  private textDialog?: CustomDialogController;
  private workPort: WorkerPort = WorkerPort.getInstance();
  private attachRuntime(): void { this.aboutToAppear(); }

  private currentSession(expected: BilliardsSession | undefined = this.boundSession,
    mountToken: string = this.ownerId): BilliardsSession | undefined {
    return mountToken === this.ownerId && expected && expected === this.boundSession && expected === this.model.session && expected.ownsView(mountToken)
      ? expected : undefined;
  }

  private onRuntimeEvent(name: string, callback: Function): void {
    const session = this.boundSession;
    const mountToken = this.ownerId;
    this.workPort.on(name, (...args: ESObject[]): ESObject => {
      if (!this.currentSession(session, mountToken)) return undefined;
      return callback(...args);
    }, this);
  }

  private applyViewport(): void {
    const session = this.currentSession();
    if (session && this.surfaceWidth > 0 && this.surfaceHeight > 0) {
      const mount = this.ownerId;
      session.layout.inputChanged = (regions: GPLayoutRect[]): void => {
        if (!this.currentSession(session, mount)) return;
        this.layoutSafe = session.layout.loadingInsets();
        this.layoutRegions = !session.layout.usesProtocol ? [{ x: 0, y: 0, width: '100%', height: '100%' }] : regions.length ? regions.map((r: GPLayoutRect): Rectangle =>
          { return { x: r.x, y: r.y, width: r.width, height: r.height }; }) : [{ x: 0, y: 0, width: 0, height: 0 }];
      };
      session.setViewport(this.surfaceWidth, this.surfaceHeight, this.playableRegion, this.compactHostPresentation);
    }
  }

  private onSurfaceAreaChanged(session: BilliardsSession, area: Area, mountToken: string = this.ownerId): void {
    if (!this.currentSession(session, mountToken)) return;
    this.surfaceWidth = Number(area.width);
    this.surfaceHeight = Number(area.height);
    this.layoutArea = area;
    if (this.layoutWindow) this.measureAvoidArea();
    else if (!this.windowLookup) { this.windowLookup = true; window.getLastWindow(getContext(this)).then((win: window.Window): void => {
      this.windowLookup = false;
      if (!this.currentSession(session, mountToken)) return;
      this.layoutWindow = win; win.on('avoidAreaChange', this.avoidChanged); this.measureAvoidArea();
    }).catch((): void => { this.windowLookup = false; if (this.currentSession(session, mountToken)) session.onNativeEvent('sdkError', 'safe_area_unavailable'); }); }
    this.applyViewport();
  }

  private onSurfaceLoad(session: BilliardsSession, component: object | undefined, mountToken: string = this.ownerId): void {
    if (!component || !this.currentSession(session, mountToken) || !session.beginViewBinding(mountToken)) return;
    try {
      const bound: boolean = nativerender.bindXComponent(component, session.bindingEpoch, mountToken);
      if (!this.currentSession(session, mountToken)) return;
      if (bound) {
        if (session.engineStarting()) this.workPort.postMessage('onXCLoad', [session.bindingEpoch, mountToken]);
      } else session.onNativeEvent('sdkError', 'xcomponent_binding_failed');
    } catch (_) {
      if (this.currentSession(session, mountToken)) session.onNativeEvent('sdkError', 'xcomponent_binding_failed');
    } finally { session.finishViewBinding(); }
  }
  private panOption: PanGestureOptions = new PanGestureOptions({ direction: PanDirection.Up | PanDirection.Down});
  private showTextInput(request: HostTextInputRequest): void {
    this.closeTextInput();
    this.textRequest = request;
    this.textDialog = new CustomDialogController({
      builder: HostTextInput({
        request,
        onInput: (value: string): void => {
          if (request !== this.textRequest || !this.currentSession()) return;
          request.value = value;
          this.workPort.postMessage('onTextInput', value);
        },
        onFinish: (confirmed: boolean): void => this.finishTextInput(request, confirmed),
      }),
      alignment: DialogAlignment.Bottom,
      cancel: (): void => this.finishTextInput(request, false),
    });
    this.textDialog.open();
  }

  private finishTextInput(request: HostTextInputRequest, confirmed: boolean): void {
    if (request !== this.textRequest || !this.currentSession()) return;
    this.closeTextInput();
    if (confirmed) this.workPort.postMessage('onConfirm', request.value);
    this.workPort.postMessage('onComplete', request.value);
  }

  private closeTextInput(): void {
    const dialog = this.textDialog;
    this.textRequest = undefined;
    this.textDialog = undefined;
    dialog?.close();
  }

  private web(tag: number): HostedWeb | undefined {
    return this.webViews.find((item: HostedWeb) => item.tag === tag);
  }

  private video(tag: number): HostedVideo | undefined {
    return this.videos.find((item: HostedVideo) => item.tag === tag);
  }

  private frame(x: number, y: number, width: number, height: number): OverlayFrame {
    return new OverlayFrame(px2vp(x), px2vp(y), px2vp(width), px2vp(height));
  }

  private reportWeb(item: HostedWeb, name: string, address: string): void {
    if (!this.currentSession() || this.web(item.tag) !== item) return;
    const message: WebNotification = { viewTag: item.tag, url: address };
    this.workPort.postMessage(name, message);
  }

  private reportVideo(item: HostedVideo, event: HostedVideoEvent, value?: number): void {
    if (!this.currentSession() || this.video(item.tag) !== item) return;
    const message: VideoNotification = { videoTag: item.tag, videoEvent: event };
    if (value !== undefined) message.args = value;
    this.workPort.postMessage('onVideoEvent', message);
  }

  private async openRuntimeLink(ability: common.UIAbilityContext, address: string): Promise<void> {
    const target = address.trim();
    const separator = target.indexOf(':');
    const scheme = separator > 0 ? target.substring(0, separator) : '';
    const request: Want = {
      uri: /^[a-z][a-z0-9+.-]*$/i.test(scheme) ? target : 'https://' + target,
      action: 'ohos.want.action.viewData',
      entities: ['entity.system.browsable'],
      parameters: { 'ohos.ability.params.showDefaultPicker': true },
    };
    try {
      await ability.startAbility(request);
    } catch (_) {
      console.warn('Game link could not be opened');
    }
  }

  private registerTextInput(): void {
    // The engine uses positional arguments, including slots for options not rendered by this host.
    this.onRuntimeEvent('showEditBox', (value?: string, action?: string, keyboard?: string, limit?: number,
      _x?: number, _y?: number, _width?: number, _height?: number, _hold?: boolean, _multiline?: boolean,
      _fontSize?: number, _fontColor?: number, background?: number, _background?: number, _bold?: boolean,
      _italic?: boolean, underline?: boolean, _underlineColor?: number, alignment?: number): void => {
      this.showTextInput(new HostTextInputRequest(value, action, keyboard, limit, background, underline, alignment));
    });
    this.onRuntimeEvent('hideEditBox', () => this.closeTextInput());
  }

  private registerWebViews(): void {
    this.onRuntimeEvent('createWebView', (tag: number): void => {
      if (!this.web(tag)) this.webViews = [...this.webViews, new HostedWeb(tag)];
    });
    this.onRuntimeEvent('removeWebView', (tag: number): void => {
      this.webViews = this.webViews.filter((item: HostedWeb) => item.tag !== tag);
    });
    this.onRuntimeEvent('loadUrl', (tag: number, address: string) => this.web(tag)?.open(address));
    this.onRuntimeEvent('loadHTMLString', (tag: number, content: string, base: string) =>
      this.web(tag)?.load(content, 'text/html', 'UTF-8', base));
    this.onRuntimeEvent('loadData', (tag: number, content: string, mime: string, encoding: string, base: string) =>
      this.web(tag)?.load(content, mime, encoding, base));
    this.onRuntimeEvent('evaluateJS', (tag: number, script: string) => this.web(tag)?.evaluate(script));
    this.onRuntimeEvent('reload', (tag: number) => this.webController(tag)?.refresh());
    this.onRuntimeEvent('stopLoading', (tag: number) => this.webController(tag)?.stop());
    this.onRuntimeEvent('canGoForward', (tag: number) => this.webController(tag)?.accessForward() ?? false);
    this.onRuntimeEvent('canGoBack', (tag: number) => this.webController(tag)?.accessBackward() ?? false);
    this.onRuntimeEvent('goForward', (tag: number) => this.webController(tag)?.forward());
    this.onRuntimeEvent('goBack', (tag: number) => this.webController(tag)?.backward());
    this.onRuntimeEvent('setWebViewRect', (tag: number, x: number, y: number, width: number, height: number): void => {
      const item = this.web(tag);
      if (item) item.frame = this.frame(x, y, width, height);
    });
    this.onRuntimeEvent('setVisible', (tag: number, visible: boolean): void => {
      const item = this.web(tag);
      if (item) item.visible = visible;
    });
  }

  private webController(tag: number): webview.WebviewController | undefined {
    const item = this.web(tag);
    return item?.attached ? item.controller : undefined;
  }

  private registerVideos(): void {
    this.onRuntimeEvent('createVideo', (tag: number): void => {
      if (!this.video(tag)) this.videos = [...this.videos, new HostedVideo(tag)];
    });
    this.onRuntimeEvent('removeVideo', (tag: number): void => {
      this.videos = this.videos.filter((item: HostedVideo) => item.tag !== tag);
    });
    this.onRuntimeEvent('setVideoUrl', (tag: number, kind: number, location: string): void => {
      const item = this.video(tag);
      if (item) item.replaceSource(kind === 1 ? $rawfile('Resources/' + location) : location);
    });
    this.onRuntimeEvent('setVideoRect', (tag: number, x: number, y: number, width: number, height: number): void => {
      const item = this.video(tag);
      if (item) item.frame = this.frame(x, y, width, height);
    });
    this.onRuntimeEvent('startVideo', (tag: number) => this.video(tag)?.play());
    this.onRuntimeEvent('resumeVideo', (tag: number) => this.video(tag)?.play());
    this.onRuntimeEvent('pauseVideo', (tag: number) => this.video(tag)?.pause());
    this.onRuntimeEvent('stopVideo', (tag: number) => this.video(tag)?.stop());
    this.onRuntimeEvent('getVideoDuration', (tag: number) => this.video(tag)?.duration ?? 0);
    this.onRuntimeEvent('seekVideoTo', (tag: number, seconds: number) => this.video(tag)?.seek(seconds));
    this.onRuntimeEvent('setVideoVisible', (tag: number, visible: boolean): void => {
      const item = this.video(tag);
      if (item) item.visible = visible;
    });
    this.onRuntimeEvent('setFullScreenEnabled', (tag: number, enabled: boolean): void => {
      const controller = this.video(tag)?.controller;
      if (enabled) controller?.requestFullscreen(true);
      else controller?.exitFullscreen();
    });
    this.onRuntimeEvent('currentTime', (tag: number) => this.video(tag)?.time ?? 0);
  }

  aboutToAppear(): void {
    const session = this.model.session;
    if (this.boundSession && this.boundSession !== session) this.aboutToDisappear();
    if (!session) { this.resourceReady = false; return; }
    if (this.boundSession === session && session.ownsView(this.ownerId)) return;
    this.ownerId = util.generateRandomUUID(true);
    const mountToken = this.ownerId;
    const ability = getContext(this) as common.UIAbilityContext;
    this.resourceReady = false;
    if (!session.attachView(ability, mountToken)) return;
    if (this.boundSession !== session) {
      this.surfaceWidth = 0; this.surfaceHeight = 0;
      this.layoutRegions = session.layout.usesProtocol ? [{ x: 0, y: 0, width: 0, height: 0 }] : [{ x: 0, y: 0, width: '100%', height: '100%' }];
      this.layoutSafe = { left: 0, top: 0, right: 0, bottom: 0 };
    }
    this.boundSession = session;
    this.workPort.targetOff(this);
    void session.authorizeView(mountToken).then((accepted: boolean): void => {
      if (this.currentSession(session, mountToken)) this.resourceReady = accepted;
    });

    this.registerTextInput();
    this.registerWebViews();
    this.registerVideos();
    this.onRuntimeEvent('exitGame', () => this.currentSession()?.onNativeEvent('sdkError', 'game_exit_requested'));
    this.onRuntimeEvent('openUrl', (address: string): void => { void this.openRuntimeLink(ability, address); });
  }

  aboutToDisappear(): void {
    this.layoutWindow?.off('avoidAreaChange', this.avoidChanged); this.layoutWindow = undefined; this.layoutArea = undefined;
    this.workPort.targetOff(this);
    const session = this.boundSession;
    const mountToken = this.ownerId;
    this.boundSession = undefined;
    this.ownerId = '';
    this.resourceReady = false;
    this.closeTextInput();
    this.webViews = [];
    this.videos = [];
    this.surfaceWidth = 0; this.surfaceHeight = 0;
    session?.detachView(mountToken);
  }

  onPageShow(): void {
    if (this.currentSession()) page.onPageShow();
  }

  onPageHide(): void {
    if (this.currentSession()) page.onPageHide();
  }

  onBackPress(): void {
    if (this.currentSession()) this.workPort.postMessage('backPress');
  }

  onMouseWheel(session: BilliardsSession, eventType: string, event: PanGestureEvent, mountToken: string = this.ownerId) {
      if (!this.currentSession(session, mountToken)) return;
      if(event.source == SourceType.Mouse) {
        this.workPort.postMessage('gamePlatformMouseWheel', [eventType, event.offsetY, session.bindingEpoch, mountToken]);
      }
  }

  @Builder
  private CocosSurface(session: BilliardsSession, mountToken: string) {
    XComponent({ id: 'hjgame-' + session.bindingEpoch + '-' + mountToken, type: 'surface', libraryname: 'cocos' })
    .width('100%').height('100%')
    .responseRegion(this.layoutRegions)
    .onAreaChange((_previous: Area, area: Area): void => {
      this.onSurfaceAreaChanged(session, area, mountToken);
    })
    .focusable(true)
    .defaultFocus(true)
    .gesture(
      PanGesture(this.panOption)
        .onActionStart((event: GestureEvent) => {
          this.onMouseWheel(session, "actionStart", event, mountToken);
        })
        .onActionUpdate((event: GestureEvent) => {
          this.onMouseWheel(session, "actionUpdate", event, mountToken);
        })
        .onActionEnd((event: GestureEvent) => {
          this.onMouseWheel(session, "actionEnd", event, mountToken);
        })
    )
    .onLoad((context) => {
      this.onSurfaceLoad(session, context, mountToken);
    })
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.resourceReady && this.model.visible && this.boundSession) {
        this.CocosSurface(this.boundSession, this.ownerId)
      }
      ForEach(this.webViews, (item: HostedWeb) => {
        HostedWebView({ item: item, notify: (name: string, url: string) => this.reportWeb(item, name, url) })
      }, (item: HostedWeb) => String(item.tag))
      ForEach(this.videos, (item: HostedVideo) => {
        HostedVideoView({ item: item, notify: (event: HostedVideoEvent, value?: number) => this.reportVideo(item, event, value) })
      }, (item: HostedVideo) => String(item.tag))
      if (this.model.session) {
        BilliardsLoadingOverlay({ loadingAnimation: this.model.session!.loadingAnimation, safeInsets: this.layoutSafe })
      }
      if (this.model.infoText.length > 0) {
        Text(this.model.infoText).fontSize(10).fontColor(Color.White).backgroundColor('#B0000000')
          .padding(4).width('100%').align(Alignment.TopStart).hitTestBehavior(HitTestMode.None)
      }
    }
    .width('100%')
    .height('100%')
  }
}
