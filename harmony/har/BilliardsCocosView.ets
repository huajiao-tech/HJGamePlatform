import nativerender,{context} from 'libcocos.so';
import window from '@ohos.window';
import { GPLayoutRect, GPLayoutInsets } from '../GameViewLayout';

import { WorkerManager } from '../cocos/WorkerManager';
import { util } from '@kit.ArkTS';
import { GPGameViewModel } from '../BilliardsSession';
import { BilliardsSession } from '../BilliardsSession';
import { BilliardsLoadingOverlay } from '../BilliardsLoadingOverlay';
import { BilliardsPlayableRegion } from '../BilliardsSession';
import { ContextType } from '../common/Constants';
import { EditBoxDialog, EditboxShowInfo } from '../components/EditBoxDialog';
import { CocosWebView, LoadType, WebViewInfo } from '../components/CocosWebView';
import { CocosVideoPlayer, VideoInfo } from '../components/CocosVideoPlayer';
import { MessageEvent } from '@ohos.worker';
import { WorkerPort } from '../common/WorkerPort';
import { common, Want } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';

const nativePageLifecycle :context = nativerender.getContext(ContextType.JSPAGE_LIFECYCLE);
const nativeAppLifecycle :context = nativerender.getContext(ContextType.APP_LIFECYCLE);
const engineUtils :context = nativerender.getContext(ContextType.ENGINE_UTILS);

function executeMethodAsync(nativeFunc: Function, funcData: string, funCb: Function): void {
  nativeFunc && nativeFunc(funcData, funCb);
}
function executeMethodSync(nativeFunc: Function, funcData: string): string|boolean|number {
  return nativeFunc && nativeFunc(funcData);
}
engineUtils.registerFunction("executeMethodAsync", executeMethodAsync);
engineUtils.registerFunction("executeMethodSync", executeMethodSync);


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
  @State showInfo: EditboxShowInfo = new EditboxShowInfo;
  @State webViewArray: WebViewInfo[] = [];
  @State videoArray: VideoInfo[] = [];
  private webViewIndexMap: Map<number, number> = new Map<number, number>();
  private videoIndexMap: Map<number, number> = new Map<number, number>();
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
  dialogController: CustomDialogController = new CustomDialogController({
    builder: EditBoxDialog({
      showInfo: this.showInfo,
      workPort: this.workPort,
    }),
    cancel: (): void => {
      if (this.currentSession()) this.workPort.postMessage('onComplete', this.showInfo.defaultMessage);
    },
    autoCancel: true,
    alignment: DialogAlignment.Bottom,
    customStyle: true,
  })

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

    this.onRuntimeEvent("showEditBox", (defaultValue?: string,
      confirmType?: string,
      inputType?: string,
      maxLength?: number,
      x?:number,
      y?:number,
      width?:number,
      height?:number,
      confirmHold?: boolean,
      isMultiline?: boolean,
      fontSize?: number,
      fontColor?: number,
      backColor?: number,
      backgroundColor?: number,
      isBold?: boolean,
      isItalic?: boolean,
      isUnderline?: boolean,
      underlineColor?: number,
      textAlignment?: number) => {
      //let param = msg.param as editboxShowInfo;
      this.showInfo.defaultMessage = defaultValue!;
      this.showInfo.backgroundColor = backColor!;
      if(confirmType == 'done') {
        this.showInfo.enterKeyType = EnterKeyType.Done;
      } else if(confirmType == 'send') {
        this.showInfo.enterKeyType = EnterKeyType.Send;
      } else if(confirmType == 'search') {
        this.showInfo.enterKeyType = EnterKeyType.Search;
      } else if(confirmType == 'go') {
        this.showInfo.enterKeyType = EnterKeyType.Go;
      } else if(confirmType == 'next') {
        this.showInfo.enterKeyType = EnterKeyType.Next;
      } else {
        this.showInfo.enterKeyType = EnterKeyType.Done;
      }
      if(inputType == 'password') {
        this.showInfo.type = InputType.Password;
      } else if(inputType === 'email') {
        this.showInfo.type = InputType.Email;
      } else if(inputType === 'number') {
        this.showInfo.type = InputType.Number;
      } else if(inputType === 'digit') {
        this.showInfo.type = InputType.NUMBER_DECIMAL;
      } else if(inputType === 'tel') {
        this.showInfo.type = InputType.PhoneNumber;
      } else if(inputType === 'url') {
        // No url support
      } else {
        this.showInfo.type = InputType.Normal;
      }
      if(maxLength != undefined && maxLength > 0) {
        this.showInfo.maxLength = maxLength;
      } else {
        this.showInfo.maxLength =  65536;
      }

      if(isUnderline != undefined) {
        this.showInfo.showUnderline = isUnderline;
        this.showInfo.underLineColor = underlineColor as number;
      } else {
        this.showInfo.showUnderline = false;
      }

      if(textAlignment == 0) {
        this.showInfo.textAlign = TextAlign.Start;
      } else if(textAlignment == 1) {
        this.showInfo.textAlign = TextAlign.Center;
      } else if(textAlignment == 2) {
        this.showInfo.textAlign = TextAlign.End;
      } else {
        this.showInfo.textAlign = TextAlign.Start;
      }
      this.dialogController?.open();
    });

    this.onRuntimeEvent("hideEditBox",() => {
      this.showInfo.defaultMessage = '';
      this.dialogController?.close();
    });

    this.onRuntimeEvent("createWebView",(tag: number) => {
      this.webViewArray.push(new WebViewInfo(0, 0, 0, 0, tag));
      this.webViewIndexMap.set(tag, this.webViewArray.length - 1);
    });
    this.onRuntimeEvent("removeWebView",(tag: number) => {
      if (this.webViewArray.length > 0) {
        this.webViewArray.splice(this.webViewIndexMap.get(tag) as number, 1);
      }
    });
    this.onRuntimeEvent("loadUrl",(tag: number, url: string) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.loadUrl(url);
      } else {
        this.webViewArray[index].url = url;
        this.webViewArray[index].loadType = LoadType.URL;
      }
    });
    this.onRuntimeEvent("loadHTMLString",(tag: number, contents: string, baseUrl: string) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.loadData(
          contents,
          "text/html",
          "UTF-8",
          baseUrl
        );
      } else {
        this.webViewArray[index].contents = contents;
        this.webViewArray[index].baseUrl = baseUrl;
        this.webViewArray[index].loadType = LoadType.HTML_STRING;
      }
    });
    this.onRuntimeEvent("loadData",(tag: number,
                                  contents: string,
                                  mimeType: string,
                                  encoding: string,
                                  baseUrl: string) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.loadData(
          contents as string,
          mimeType as string,
          encoding as string,
          baseUrl as string
        );
      } else {
        this.webViewArray[index].contents = contents;
        this.webViewArray[index].mimeType = mimeType;
        this.webViewArray[index].encoding = encoding;
        this.webViewArray[index].baseUrl = baseUrl;
        this.webViewArray[index].loadType = LoadType.DATA;
      }

    });
    this.onRuntimeEvent("evaluateJS",(tag: number, jsContents: string) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.runJavaScript(jsContents);
      } else {
        this.webViewArray[index].jsContents = jsContents;
      }

    });

    this.onRuntimeEvent("reload",(tag: number) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.refresh();
      } else {
        console.warn('The webview is not initialized.');
      }
    });

    this.onRuntimeEvent("stopLoading",(tag: number) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.stop();
      } else {
        console.warn('The webview is not initialized.');
      }
    });
    this.onRuntimeEvent("canGoForward",(tag: number) => {
      let index = this.webViewIndexMap.get(tag) as number;
      this.webViewArray[index].controller.accessForward();
    });
    this.onRuntimeEvent("canGoBack",(tag: number) => {
      let index = this.webViewIndexMap.get(tag) as number;
      this.webViewArray[index].controller.accessBackward();
    });
    this.onRuntimeEvent("goForward",(tag: number) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.forward();
      } else {
        console.warn('The webview is not initialized.');
      }
    });
    this.onRuntimeEvent("goBack",(tag: number) => {
      let index = this.webViewIndexMap.get(tag) as number;
      if(this.webViewArray[index].isInited) {
        this.webViewArray[index].controller.backward();
      } else {
        console.warn('The webview is not initialized.');
      }
    });
    this.onRuntimeEvent("setWebViewRect",(tag: number, x: number,y: number,w: number,h: number) => {
      let index = this.webViewIndexMap.get(tag as number) as number;
      this.webViewArray[index].x = px2vp(x as number) as number;
      this.webViewArray[index].y = px2vp(y as number) as number;
      this.webViewArray[index].w = px2vp(w as number) as number;
      this.webViewArray[index].h = px2vp(h as number) as number;
    });
    this.onRuntimeEvent("setVisible",(tag: number, visible: boolean) => {
      let index = this.webViewIndexMap.get(tag) as number;
      this.webViewArray[index].visible = visible as boolean;
    });

    this.onRuntimeEvent("createVideo",(tag: number) => {
      this.videoArray.push(new VideoInfo(0, 0, 0, 0, tag));
      this.videoIndexMap.set(tag, this.videoArray.length - 1);
    });
    this.onRuntimeEvent("removeVideo",(tag: number) => {
      if (this.videoArray.length > 0) {
        this.videoArray.splice(this.videoIndexMap.get(tag) as number, 1);
      }
    });
    this.onRuntimeEvent("setVideoUrl",(tag: number, resourceType:number, url: string) => {
      let index = this.videoIndexMap.get(tag) as number;
      if (resourceType == 1) {
        url = 'Resources/' + url;
        this.videoArray[index].url = $rawfile(url);
      } else {
        this.videoArray[index].url = url;
      }
    });

    this.onRuntimeEvent("setVideoRect",(tag: number, x: number,y: number,w: number,h: number) => {
      let index = this.videoIndexMap.get(tag as number) as number;
      this.videoArray[index].x = px2vp(x as number) as number;
      this.videoArray[index].y = px2vp(y as number) as number;
      this.videoArray[index].w = px2vp(w as number) as number;
      this.videoArray[index].h = px2vp(h as number) as number;
    });
    this.onRuntimeEvent("startVideo",(tag: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      if(this.videoArray[index].duration){
        this.videoArray[index].controller.start();
      }else{
        this.videoArray[index].isPreparedStart = true;
      }
    });
    this.onRuntimeEvent("pauseVideo",(tag: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      this.videoArray[index].controller.pause();
    });
    this.onRuntimeEvent("stopVideo",(tag: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      this.videoArray[index].controller.stop();
    });
    this.onRuntimeEvent("resumeVideo",(tag: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      this.videoArray[index].controller.start();
    });
    this.onRuntimeEvent("getVideoDuration",(tag: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      return this.videoArray[index].duration;
    });
    this.onRuntimeEvent("seekVideoTo",(tag: number, time: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      this.videoArray[index].controller.setCurrentTime(time, SeekMode.Accurate);
    });

    this.onRuntimeEvent("setVideoVisible",(tag: number, visible: boolean) => {
      let index = this.videoIndexMap.get(tag) as number;
      this.videoArray[index].visible = visible as boolean;
    });

    this.onRuntimeEvent("setFullScreenEnabled",(tag: number, fullScreen: boolean) => {
      let index = this.videoIndexMap.get(tag) as number;
      this.videoArray[index].isFullScreen = fullScreen;
    });

    this.onRuntimeEvent("currentTime",(tag: number) => {
      let index = this.videoIndexMap.get(tag) as number;
      return this.videoArray[index].currentTime;
    });

    this.onRuntimeEvent("exitGame",() => {
      this.currentSession()?.onNativeEvent('sdkError', 'game_exit_requested');
    });

    this.onRuntimeEvent("openUrl", (url: string) => {
      let context = getContext() as common.UIAbilityContext;

      let trimmedUrl = url.trim();
      const schemeRegex  = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
      if (!schemeRegex.test(trimmedUrl)) {
        trimmedUrl = "https://" + trimmedUrl;
      }
      let wantInfo: Want = {
        'action': 'ohos.want.action.viewData',
        'entities': ['entity.system.browsable'],
        'uri': trimmedUrl,
        'parameters': {
          'ohos.ability.params.showDefaultPicker': true
        }
      }
      context.startAbility(wantInfo).then(()=>{
        console.log('openUrl success');
      }).catch((err: BusinessError)=>{
        console.warn('openUrl err:', err.code, err.message);
      })
    })
  }

  aboutToDisappear(): void {
    this.layoutWindow?.off('avoidAreaChange', this.avoidChanged); this.layoutWindow = undefined; this.layoutArea = undefined;
    this.workPort.targetOff(this);
    const session = this.boundSession;
    const mountToken = this.ownerId;
    this.boundSession = undefined;
    this.ownerId = '';
    this.resourceReady = false;
    this.surfaceWidth = 0; this.surfaceHeight = 0;
    session?.detachView(mountToken);
  }

  onPageShow(): void  {
    if (!this.currentSession()) return;
    console.log('[LIFECYCLE-Page] cocos onPageShow');
    nativePageLifecycle.onPageShow();
  }

  onPageHide(): void  {
    if (!this.currentSession()) return;
    console.log('[LIFECYCLE-Page] cocos onPageHide');
    nativePageLifecycle.onPageHide();
  }

  onBackPress() {
    if (!this.currentSession()) return;
    console.log("[LIFECYCLE-Page] cocos onBackPress");
    this.workPort.postMessage("backPress");
    // If disable system exit needed, remove comment "return true"
    // return true;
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
    .onDestroy(() => {
      console.log('cocos onDestroy')
    })
  }

  build() {
    Stack() {
      Flex({
        direction: FlexDirection.Column,
        alignItems: ItemAlign.Center,
        justifyContent: FlexAlign.Center
      } as FlexOptions) {
        if (this.resourceReady && this.model.visible && this.boundSession) {
          this.CocosSurface(this.boundSession, this.ownerId)
        }
        ForEach(this.webViewArray, (item: WebViewInfo) => {
          CocosWebView({ viewInfo: item, workPort: this.workPort })
        }, (item: WebViewInfo): string => item.viewTag.toString())

        ForEach(this.videoArray, (item: VideoInfo) => {
          CocosVideoPlayer({ videoInfo: item, workPort: this.workPort })
        }, (item: VideoInfo): string => item.viewTag.toString())
      }
      .width('100%')
      .height('100%')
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
