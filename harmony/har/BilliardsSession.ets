import { SDK_VERSION } from './SDKBuildInfo';
import cocos from 'libcocos.so';
import { GPLayoutState, GPLayoutRequest, GPLayoutResult, GPLayoutInsets } from './GameViewLayout';
import { common } from '@kit.AbilityKit';
import { BilliardsRuntime } from './BilliardsRuntime';
import { BilliardsLoadingAnimation } from './BilliardsLoadingAnimation';
import { GPContext, GPNetwork, GPPreparedContent, GPTicket, GPAcknowledgement, GPBridgeMessage, GPAudioCommand } from './PlatformTypes';

export interface BilliardsPlayableRegion { x: number; y: number; width: number; height: number; }
interface PendingDispatch { resolve: (accepted: boolean) => void; timeout: number; }
interface SurfaceEvent { surfaceId: number; sessionGeneration: number; mountToken: string; }
interface MountEvent { sessionGeneration: number; mountToken: string; accepted?: boolean; }
interface MountDrainEvent extends MountEvent { drainGeneration: number; leaseCount: number; targetCount: number; }
interface RenderTargetEvent {
  sessionGeneration: number; runtimeEpoch: number; mountToken: string; surfaceId: number;
  deviceEpoch: number; targetGeneration: number; targetKind: string; requestId?: number;
  frameSequence?: number; presentSequence?: number;
}
interface MountOwnership {
  authorized: boolean; revoked: boolean; drained: boolean;
  authorization: Promise<boolean>; authorize: (accepted: boolean) => void;
  completion: Promise<void>; complete: () => void;
}
interface ResetEvent { protocolVersion: number; runtimeEpoch: number; requestId: number; sessionGeneration: number; }
interface ResetCompletion {
  requestId: number; sessionGeneration: number; oldRuntimeEpoch: number; runtimeEpoch: number;
  deviceEpoch: number; targetGeneration: number; targetKind: string; unstarted: boolean;
}
interface LifecycleFailure extends RenderTargetEvent { protocolVersion: number; stage: string; reason: string; }
interface LauncherEvent { protocolVersion: number; runtimeEpoch: number; gameId?: string; sessionId?: string; seq?: number; payload?: Object; }
interface LayoutEvent { type: string; payload: GPLayoutResult; }
interface ConfigureContext { bundleRoot: string; }
interface SDKViewportEvent { method: string; args: Array<number | boolean>; }
interface ViewportEvent { width: number; height: number; x: number; y: number; playableWidth: number; playableHeight: number; compactHostPresentation: boolean; }
interface LauncherPlatform { network: GPNetwork; }
interface LauncherContext { protocolVersion: number; gameId: string; launchId: string; sessionId: string; seq: number; bundleRoot: string; bundleName: string; entryScene: string; version: string; sdkVersion: string; displayDensity: number; platform: LauncherPlatform; }
interface LauncherCommand { type: string; gameId?: string; sessionId?: string; seq?: number; context?: LauncherContext; event?: string; payload?: Object; enabled?: boolean; width?: number; height?: number; }
export type BilliardsEventListener = (method: string, payload: string) => void;

/** Private generic Runtime adapter. It contains no game-id/module admission table. */
export class BilliardsSession {
  layout: GPLayoutState = new GPLayoutState();
  safeInsets: GPLayoutInsets = { left: 0, top: 0, right: 0, bottom: 0 };
  get legacyLayoutActive(): boolean { return this.playableRegion !== undefined; }
  private layoutFrame?: GPLayoutResult;
  readonly loadingAnimation: BilliardsLoadingAnimation = new BilliardsLoadingAnimation();
  private static sequence: number = 0;
  private ready: boolean = false;
  private closing: boolean = false;
  private resetting: boolean = false;
  private resetStarted: boolean = false;
  private resetRequest: number = 0;
  private resetEvidence?: ResetCompletion;
  private resetLauncherEpoch: number = 0;
  private surfacePresent: boolean = false;
  private surfaceEverAttached: boolean = false;
  private surfaceObserved: boolean = false;
  // Native presents only the latest ready lease; older ready leases never
  // become current again merely because the newer one was destroyed.
  private readySurfaceId: number = 0;
  private destroyedSurfaceId: number = 0;
  // Every registered lease must actually be destroyed, including never-ready ones.
  private surfaces: Map<number, string> = new Map<number, string>();
  private engineStartRequested: boolean = false;
  private bindingInProgress: boolean = false;
  private bindingSealed: boolean = false;
  private resetCompleted: boolean = false;
  private releaseCompleted: boolean = false;
  private releaseTask?: Promise<boolean>;
  private resolveRelease?: (released: boolean) => void;
  private pending: Map<number, PendingDispatch> = new Map<number, PendingDispatch>();
  private viewportWidth: number = 0;
  private viewportHeight: number = 0;
  private rendering: boolean = true;
  private playableRegion?: BilliardsPlayableRegion;
  private compactHostPresentation: boolean = false;
  private loaded: boolean = false;
  private viewOwner: string = '';
  private mounts: Map<string, MountOwnership> = new Map<string, MountOwnership>();
  private sceneReady: boolean = false;
  private target?: RenderTargetEvent;
  private targetDeviceFloor: number = 0;
  private targetGenerationFloor: number = 0;
  private presentRequest: number = 0;
  private presentationReady: boolean = false;
  private attached: boolean = false;
  private runtimeEpoch: number = 0;
  private content?: GPPreparedContent;
  readonly scope: GPContext;
  private network: GPNetwork;
  private listener: BilliardsEventListener;
  constructor(scope: GPContext, network: GPNetwork, listener: BilliardsEventListener) {
    this.scope = scope; this.network = network; this.listener = listener; this.loadingAnimation.start(Date.now());
  }
  get bindingEpoch(): number { return this.scope.generation; }
  ownsView(ownerId: string): boolean { return !this.closing && this.viewOwner === ownerId; }
  authorizeView(ownerId: string): Promise<boolean> {
    if (!this.ownsView(ownerId)) return Promise.resolve(false);
    const existing = this.mounts.get(ownerId);
    if (existing) return existing.revoked || existing.drained ? Promise.resolve(false) : existing.authorization;
    let authorize: (accepted: boolean) => void = (_accepted: boolean): void => {};
    let complete: () => void = (): void => {};
    const authorization = new Promise<boolean>((resolve): void => { authorize = resolve; });
    const completion = new Promise<void>((resolve): void => { complete = resolve; });
    const mount: MountOwnership = { authorized: false, revoked: false, drained: false,
      authorization: authorization, authorize: authorize, completion: completion, complete: complete };
    const previous: Promise<void>[] = [];
    this.mounts.forEach((value: MountOwnership): void => { if (!value.drained) previous.push(value.completion); });
    this.mounts.set(ownerId, mount);
    void Promise.all(previous).then((): void => {
      if (!this.ownsView(ownerId) || mount.revoked) return;
      BilliardsRuntime.authorizeMount(this.bindingEpoch, ownerId);
    }).catch((_error: Error): void => { this.listener('sdkError', 'mount_authorization_failed'); });
    return authorization;
  }
  private invalidatePresentation(ownerId: string): void {
    this.layoutFrame = undefined; this.layout.visibility(false); this.layout.invalidateSurface();
    this.target = undefined; this.presentRequest = 0; this.presentationReady = false; this.surfacePresent = false;
    if (!this.closing) this.listener('windowUnavailable', JSON.stringify({ renderReady: false,
      sessionGeneration: this.bindingEpoch, mountToken: ownerId }));
  }
  private revokeView(ownerId: string): Promise<void> {
    const mount = this.mounts.get(ownerId);
    if (!mount || mount.drained) return Promise.resolve();
    if (!mount.revoked) {
      mount.revoked = true; mount.authorize(false);
      this.invalidatePresentation(ownerId);
      // Revocation happens synchronously before ArkUI can dispatch more native Created/Show callbacks.
      try { BilliardsRuntime.revokeMount(this.bindingEpoch, ownerId); }
      catch (_) { /* Preserve ownership until Native confirms this exact mount drained. */ }
    }
    return mount.completion;
  }
  detachPresentation(): Promise<void> {
    const completions: Promise<void>[] = [];
    this.mounts.forEach((_mount: MountOwnership, ownerId: string): void => { completions.push(this.revokeView(ownerId)); });
    this.viewOwner = '';
    return Promise.all(completions).then((): void => {});
  }
  beginViewBinding(ownerId: string): boolean {
    const mount = this.mounts.get(ownerId);
    if (!this.ownsView(ownerId) || !mount?.authorized || mount.revoked || this.bindingInProgress) return false;
    this.bindingInProgress = true; return true;
  }
  finishViewBinding(): void { this.bindingInProgress = false; this.completeRelease(); }
  prepare(content: GPPreparedContent): void { if (!this.closing) { this.content = content; this.loadContent(); } }
  attachView(ability: common.UIAbilityContext, viewOwner: string): boolean {
    if (this.closing) return false;
    if (this.mounts.get(viewOwner)?.revoked) return false;
    if (this.viewOwner && this.viewOwner !== viewOwner) { this.listener('sdkError', 'container_already_attached'); return false; }
    this.viewOwner = viewOwner; this.attached = true;
    BilliardsRuntime.attach(ability, (method: string, payload: string): void => this.onNativeEvent(method, payload)); return true;
  }
  engineStarting(): boolean {
    if (this.closing) return false;
    this.engineStartRequested = true; return true;
  }
  onNativeEvent(method: string, payload: string): void {
    if (this.releaseCompleted) return;
    if (method === 'lifecycleFailed') {
      try {
        const event = JSON.parse(payload) as LifecycleFailure;
        if (event.protocolVersion !== 1 || event.sessionGeneration !== this.bindingEpoch ||
          !/^[a-z][a-z0-9_]{0,63}$/.test(event.stage) || !/^[a-z][a-z0-9_]{0,63}$/.test(event.reason)) return;
        const mount = this.mounts.get(event.mountToken);
        if (this.closing) {
          if (event.requestId !== this.resetRequest && !(event.requestId === 0 && mount?.revoked)) return;
          this.listener('releaseError', 'native_release_failed');
        } else if (event.requestId === 0 && this.ownsView(event.mountToken) && mount && !mount.revoked) {
          this.invalidatePresentation(event.mountToken); this.listener('sdkError', 'native_lifecycle_failed');
        }
      } catch (_) {}
      return;
    }
    if (method === 'mountAuthorized' || method === 'mountDrained') {
      try {
        const event = JSON.parse(payload) as MountDrainEvent;
        const mount = this.mounts.get(event.mountToken);
        if (event.sessionGeneration !== this.bindingEpoch || !mount) return;
        if (method === 'mountAuthorized') {
          if (mount.revoked || mount.drained || !this.ownsView(event.mountToken)) return;
          mount.authorized = event.accepted === true; mount.authorize(mount.authorized);
          if (!mount.authorized) { void this.revokeView(event.mountToken); this.listener('sdkError', 'mount_authorization_failed'); }
        } else if (mount.revoked && Number.isSafeInteger(event.drainGeneration) && event.drainGeneration > 0 &&
          event.leaseCount === 0 && event.targetCount === 0 && !mount.drained) {
          mount.drained = true; mount.authorize(false); mount.complete(); this.completeRelease();
        }
      } catch (_) { /* Only exact Native ownership acknowledgements advance a mount. */ }
      return;
    }
    if (method === 'targetReady' || method === 'targetPresented' || method === 'targetRetired') {
      try {
        const event = JSON.parse(payload) as RenderTargetEvent;
        if (!this.validTarget(event)) return;
        if (method === 'targetRetired') { if (this.sameTarget(event)) this.invalidatePresentation(event.mountToken); return; }
        const mount = this.mounts.get(event.mountToken);
        if (this.closing || !mount?.authorized || mount.revoked || !this.ownsView(event.mountToken)) return;
        if (method === 'targetReady') {
          if (this.sameTarget(event)) return;
          if (event.deviceEpoch < this.targetDeviceFloor || event.deviceEpoch === this.targetDeviceFloor &&
            event.targetGeneration <= this.targetGenerationFloor) return;
          this.invalidatePresentation(event.mountToken); this.target = event;
          this.targetDeviceFloor = event.deviceEpoch; this.targetGenerationFloor = event.targetGeneration;
          this.readySurfaceId = event.surfaceId; this.surfacePresent = true; this.surfaceEverAttached = true;
          this.layout.visibility(this.rendering); this.applyViewport();
          this.loadContent(); this.armWindowPresent();
        } else if (this.sceneReady && this.sameTarget(event) && event.runtimeEpoch === this.runtimeEpoch &&
          Number.isSafeInteger(event.frameSequence) && event.frameSequence! > 0 &&
          Number.isSafeInteger(event.presentSequence) && event.presentSequence! > 0 &&
          event.requestId === this.presentRequest && this.presentRequest > 0 && !this.presentationReady) {
          this.presentationReady = true;
          if (this.layoutFrame) { this.layout.acknowledge(this.layoutFrame); this.layoutFrame = undefined; }
          this.listener('windowPresented', JSON.stringify({ renderReady: true, sessionGeneration: this.bindingEpoch,
            mountToken: event.mountToken }));
        }
      } catch (_) { /* A mismatched target cannot prove window presentation. */ }
      return;
    }
    if (method === 'resetCompleted') {
      try {
        const event = JSON.parse(payload) as ResetCompletion;
        if (!this.resetting || event.requestId !== this.resetRequest || event.sessionGeneration !== this.bindingEpoch ||
          event.oldRuntimeEpoch !== this.runtimeEpoch) return;
        if (event.unstarted === true) {
          if (this.ready || this.loaded || this.runtimeEpoch !== 0 || event.runtimeEpoch !== 0 || event.deviceEpoch !== 0 ||
            event.targetGeneration !== 0) return;
          this.resetCompleted = true;
        } else {
          if (!Number.isSafeInteger(event.runtimeEpoch) || event.runtimeEpoch <= this.runtimeEpoch ||
            !Number.isSafeInteger(event.deviceEpoch) || event.deviceEpoch <= 0 ||
            !Number.isSafeInteger(event.targetGeneration) || event.targetGeneration <= 0 || event.targetKind !== 'control') return;
          this.resetEvidence = event;
          this.resetCompleted = this.resetLauncherEpoch === event.runtimeEpoch;
        }
        this.completeRelease();
      } catch (_) {}
      return;
    }
    if (method === 'surfaceRegistered' || method === 'surfaceDestroyed') {
      try {
        const event = JSON.parse(payload) as SurfaceEvent;
        if (event.sessionGeneration !== this.bindingEpoch || !this.mounts.has(event.mountToken) ||
          !Number.isSafeInteger(event.surfaceId) || event.surfaceId < 0) return;
        if (event.surfaceId === 0) return;
        if (method === 'surfaceRegistered') {
          if (event.surfaceId > this.destroyedSurfaceId) this.surfaces.set(event.surfaceId, event.mountToken);
          this.surfaceObserved = true;
        } else {
          if (this.surfaces.get(event.surfaceId) !== event.mountToken) return;
          this.surfaceObserved = true;
          this.destroyedSurfaceId = Math.max(this.destroyedSurfaceId, event.surfaceId);
          this.surfaces.delete(event.surfaceId);
          if (this.target?.surfaceId === event.surfaceId && this.target.mountToken === event.mountToken) this.invalidatePresentation(event.mountToken);
          this.completeRelease();
        }
      } catch (_) { /* A malformed/old Surface event cannot confirm native release. */ }
      return;
    }
    if (method === 'resetStarted') {
      try {
        const event = JSON.parse(payload) as ResetEvent;
        if (!this.resetting || event.requestId !== this.resetRequest || event.sessionGeneration !== this.bindingEpoch || event.protocolVersion !== 1 ||
          !Number.isSafeInteger(event.runtimeEpoch) || event.runtimeEpoch < 1 ||
          this.runtimeEpoch > 0 && event.runtimeEpoch !== this.runtimeEpoch || this.resetStarted) return;
        this.runtimeEpoch = event.runtimeEpoch; this.resetStarted = true;
      } catch (_) {}
      return;
    }
    if (method === 'sdkError') {
      if (!this.closing) this.listener('sdkError', payload === 'xcomponent_binding_failed' || payload === 'game_exit_requested' ? payload : 'runtime_error');
      return;
    }
    if (method === 'dispatchAck') {
      try {
        const ack = JSON.parse(payload) as GPAcknowledgement, entry = this.pending.get(ack.request);
        if (!entry) return; clearTimeout(entry.timeout); this.pending.delete(ack.request); entry.resolve(ack.accepted === true);
      } catch (_) {} return;
    }
    try {
      const event = JSON.parse(payload) as LauncherEvent;
      if (method === 'launcherReady') {
        if (event.protocolVersion !== 1 || !Number.isSafeInteger(event.runtimeEpoch) || event.runtimeEpoch <= 0) return;
        if (this.resetting && event.runtimeEpoch > this.runtimeEpoch) {
          this.resetLauncherEpoch = event.runtimeEpoch;
          this.resetCompleted = this.resetEvidence?.runtimeEpoch === event.runtimeEpoch;
          this.completeRelease(); return;
        }
        if (this.closing) return;
        if (!this.loaded) { this.runtimeEpoch = event.runtimeEpoch; this.ready = true; this.loadContent(); } return;
      }
      if (event.runtimeEpoch !== this.runtimeEpoch || event.protocolVersion !== 1 || !this.content ||
        event.gameId !== this.content.manifest.gameId || event.sessionId !== this.scope.sessionId || event.seq !== this.scope.generation) return;
      if (method === 'released' && this.closing) { this.beginReset(); return; }
      if (this.closing) return;
      if (method === 'ready' && !this.sceneReady) { this.sceneReady = true; this.visibility(this.rendering); this.applyViewport(); this.listener('sceneReady', ''); this.armWindowPresent(); }
      else if (method === 'event' && event.payload) {
        const layoutEvent = event.payload as LayoutEvent;
        if (layoutEvent.type === 'game-view-layout-capabilities') { if (layoutEvent.payload) this.layout.capability(layoutEvent.payload.version); }
        else if (layoutEvent.type === 'game-view-layout') {
          if (!this.layout.matches(layoutEvent.payload)) return;
          if (!this.layout.validResult(layoutEvent.payload)) { this.layout.acknowledge(layoutEvent.payload); return; }
          this.layoutFrame = layoutEvent.payload;
          this.presentationReady = false; this.armWindowPresent();
        } else this.listener('event', JSON.stringify(event.payload));
      }
      else if (method === 'error') this.listener('sdkError', 'runtime_error');
    } catch (_) { if (!this.closing) this.listener('sdkError', 'invalid_runtime_event'); }
  }
  private validTarget(event: RenderTargetEvent): boolean {
    return event.sessionGeneration === this.bindingEpoch && event.targetKind === 'window' &&
      typeof event.mountToken === 'string' && this.mounts.has(event.mountToken) &&
      [event.runtimeEpoch, event.surfaceId, event.deviceEpoch, event.targetGeneration].every((value: number): boolean =>
        Number.isSafeInteger(value) && value > 0) && this.surfaces.get(event.surfaceId) === event.mountToken;
  }
  private sameTarget(event: RenderTargetEvent): boolean {
    const target = this.target;
    return !!target && target.sessionGeneration === event.sessionGeneration && target.runtimeEpoch === event.runtimeEpoch &&
      target.mountToken === event.mountToken && target.surfaceId === event.surfaceId && target.deviceEpoch === event.deviceEpoch &&
      target.targetGeneration === event.targetGeneration && target.targetKind === event.targetKind;
  }
  private armWindowPresent(): void {
    const target = this.target;
    if (!this.sceneReady || this.closing || !target || target.runtimeEpoch !== this.runtimeEpoch ||
      !this.ownsView(target.mountToken)) return;
    this.presentRequest = ++BilliardsSession.sequence;
    BilliardsRuntime.armPresent(this.presentRequest, this.bindingEpoch, this.runtimeEpoch, target.mountToken);
  }
  private loadContent(): void {
    if (!this.ready || !this.content || this.loaded || this.closing || !this.surfacePresent || this.target?.runtimeEpoch !== this.runtimeEpoch) return;
    const manifest = this.content.manifest;
    const context: LauncherContext = { protocolVersion: 1, gameId: manifest.gameId, launchId: 'harmony-' + this.scope.generation,
      sessionId: this.scope.sessionId, seq: this.scope.generation, bundleRoot: this.content.root, bundleName: manifest.bundleName,
      entryScene: manifest.entryScene, version: manifest.version, sdkVersion: SDK_VERSION,
      displayDensity: Number(vp2px(1)), platform: { network: this.network } };
    const configuration: ConfigureContext = { bundleRoot: this.content.root };
    cocos.evalString('globalThis.hjGameConfigureRuntime(' + JSON.stringify(JSON.stringify(configuration)) + ')');
    this.loaded = true;
    this.send({ type: 'load', context: context }).then((accepted: boolean): void => { if (!accepted && !this.closing) this.listener('sdkError', 'launcher_load_rejected'); });
  }
  private send(command: LauncherCommand): Promise<boolean> {
    if (!this.ready) return Promise.resolve(false);
    const request = ++BilliardsSession.sequence;
    return new Promise<boolean>((resolve): void => {
      const timeout = setTimeout((): void => { this.pending.delete(request); resolve(false); }, 5000);
      this.pending.set(request, { resolve: resolve, timeout: timeout });
      cocos.evalString('globalThis.hjGameDispatch(' + request + ',' + JSON.stringify(JSON.stringify(command)) + ')');
    });
  }
  dispatch(type: string, payload: Object): Promise<boolean> {
    if (this.closing) return Promise.resolve(false);
    if (type === 'set-audio') {
      const audio = payload as GPAudioCommand;
      if (audio.enabled !== undefined) this.send({ type: 'setAudio', gameId: this.content?.manifest.gameId, sessionId: this.scope.sessionId, seq: this.scope.generation, enabled: audio.enabled });
      return this.send({ type: 'platform', gameId: this.content?.manifest.gameId, sessionId: this.scope.sessionId, seq: this.scope.generation, event: 'set-audio', payload: audio });
    }
    if (type === 'ticket') { const next = payload as GPTicket; this.network.token = next.token; }
    if (!this.loaded) return Promise.resolve(type === 'ticket');
    const envelope: GPBridgeMessage = { schema: 2, type: type, context: this.scope, payload: payload };
    return this.send({ type: 'platform', gameId: this.content!.manifest.gameId, sessionId: this.scope.sessionId, seq: this.scope.generation,
      event: 'platform', payload: envelope });
  }
  setViewport(width: number, height: number, region?: BilliardsPlayableRegion, compactHostPresentation: boolean = false): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    if (this.layout.configured && region !== undefined) { this.layout.conflict(); return; }
    this.viewportWidth = width; this.viewportHeight = height; this.playableRegion = region; this.compactHostPresentation = compactHostPresentation; this.applyViewport();
  }
  refreshLayout(): void { this.applyViewport(); }
  private applyViewport(): void {
    if (!this.loaded || this.closing) return;
    if (this.layout.configured) {
      this.layout.send = (request: GPLayoutRequest): void => {
        this.layoutFrame = undefined;
        this.send({ type: 'platform', gameId: this.content!.manifest.gameId, sessionId: this.scope.sessionId,
          seq: this.scope.generation, event: 'game-view-layout', payload: request });
      };
      this.layout.measure(this.viewportWidth, this.viewportHeight, this.safeInsets);
      if (this.sceneReady) this.layout.sceneReady();
      if (this.layout.usesProtocol) return;
    }
    const r = this.playableRegion;
    this.send({ type: 'viewport', gameId: this.content!.manifest.gameId, sessionId: this.scope.sessionId, seq: this.scope.generation,
      width: this.viewportWidth, height: this.viewportHeight });
    // Existing room presentation is a game concern, routed through the standard platform event.
    const viewport: SDKViewportEvent = { method: 'Viewport', args: [this.viewportWidth, this.viewportHeight, r?.x ?? 0, r?.y ?? 0,
      r?.width ?? this.viewportWidth, r?.height ?? this.viewportHeight, this.compactHostPresentation] };
    this.send({ type: 'platform', gameId: this.content!.manifest.gameId, sessionId: this.scope.sessionId, seq: this.scope.generation, event: 'sdk', payload: viewport });
  }
  visibility(visible: boolean): void {
    this.layout.visibility(visible);
    this.rendering = visible; if (this.loaded && !this.closing) this.send({ type: visible ? 'resume' : 'pause',
      gameId: this.content!.manifest.gameId, sessionId: this.scope.sessionId, seq: this.scope.generation });
  }
  detachView(ownerId: string): void {
    if (this.viewOwner !== ownerId) return;
    void this.revokeView(ownerId);
    this.viewOwner = ''; this.visibility(false);
  }
  private beginReset(): void {
    if (this.resetting) return; this.resetting = true; BilliardsRuntime.resetting();
    this.resetRequest = ++BilliardsSession.sequence;
    try { BilliardsRuntime.requestReset(this.resetRequest, this.runtimeEpoch, this.bindingEpoch); }
    catch (_) { /* Keep ownership: only a fresh native Launcher epoch can confirm reset. */ }
  }
  destroy(): Promise<boolean> {
    if (this.releaseTask) return this.releaseTask;
    this.closing = true; this.loadingAnimation.cancel();
    this.releaseTask = new Promise<boolean>((resolve): void => { this.resolveRelease = resolve; });
    void this.detachPresentation();
    try { this.bindingSealed = cocos.sealSurfaceBinding(this.bindingEpoch); }
    catch (_) { /* An unsealed native owner cannot be declared released. */ }
    if (!this.bindingSealed) return this.releaseTask;
    if (!this.attached) {
      this.resetCompleted = true; this.completeRelease(); return this.releaseTask;
    }
    if (this.loaded) {
      // A delivery receipt is not a release barrier. Keep this same task alive
      // after a lost/late receipt; released + reset + Surface confirmations own completion.
      void this.send({ type: 'destroy', gameId: this.content!.manifest.gameId,
        sessionId: this.scope.sessionId, seq: this.scope.generation }).catch((_error: Error): void => {});
    } else this.beginReset();
    // The Worker control plane joins bootstrap too; no first scene/frame is required.
    return this.releaseTask;
  }
  private completeRelease(): void {
    if (!this.closing || this.releaseCompleted || !this.bindingSealed || this.bindingInProgress ||
      !this.resetCompleted || this.surfaces.size > 0) return;
    let mountsDrained = true;
    this.mounts.forEach((mount: MountOwnership): void => { if (!mount.drained) mountsDrained = false; });
    if (!mountsDrained) return;
    this.releaseCompleted = true;
    this.pending.forEach((entry: PendingDispatch): void => { clearTimeout(entry.timeout); entry.resolve(false); });
    this.pending.clear(); BilliardsRuntime.release();
    this.resolveRelease?.(true); this.resolveRelease = undefined;
  }
}

@Observed
export class GPGameViewModel { visible: boolean = false; session?: BilliardsSession; infoText: string = ''; }
