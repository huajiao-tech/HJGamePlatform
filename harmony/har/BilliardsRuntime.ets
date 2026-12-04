import cocos, { context } from 'libcocos.so';
import { AbilityLifecycleCallback, common, UIAbility } from '@kit.AbilityKit';
import { ContextType } from './common/Constants';
import { WorkerPort } from './common/WorkerPort';
import { WorkerManager } from './cocos/WorkerManager';
interface NativeEvent { type: string; payload: string; }
/** One engine worker, one owner; each game is assigned a fresh Launcher VM epoch. */
export class BilliardsRuntime {
  private static initialized: boolean = false;
  private static ability?: common.UIAbilityContext;
  private static listener?: (method: string, payload: string) => void;
  private static launcher: string = '';
  static attach(ability: common.UIAbilityContext, listener: (method: string, payload: string) => void): void {
    BilliardsRuntime.listener = listener;
    BilliardsRuntime.ability = ability;
    if (!BilliardsRuntime.initialized) {
      const app: context = cocos.getContext(ContextType.APP_LIFECYCLE);
      const engine: context = cocos.getContext(ContextType.ENGINE_UTILS);
      app.onCreate(); engine.resourceManagerInit(ability.resourceManager); engine.writablePathInit(ability.filesDir);
      // The embedded Runtime has no Cocos EntryAbility. Forward the owning
      // Ability lifecycle before background rendering loses its window queue.
      // This listener lives with the single process-wide engine worker.
      const lifecycle: AbilityLifecycleCallback = {
        onAbilityCreate(): void {},
        onWindowStageCreate(): void {},
        onWindowStageActive(): void {},
        onWindowStageInactive(): void {},
        onWindowStageDestroy(): void {},
        onAbilityDestroy(): void {},
        onAbilityContinue(): void {},
        onAbilityBackground(): void {},
        onAbilityWillBackground(current: UIAbility): void {
          if (current.context === BilliardsRuntime.ability) app.onHide();
        },
        onAbilityForeground(current: UIAbility): void {
          if (current.context === BilliardsRuntime.ability) app.onShow();
        }
      };
      ability.getApplicationContext().on('abilityLifecycle', lifecycle);
      const port = WorkerPort.getInstance(); port.initPort(WorkerManager.getInstance().getWorker());
      port.on('gamePlatformNativeEvent', (raw: string): void => {
        try {
          const event = JSON.parse(raw) as NativeEvent;
          if (typeof event.type !== 'string' || typeof event.payload !== 'string') return;
          if (event.type === 'launcherReady') BilliardsRuntime.launcher = event.payload;
          BilliardsRuntime.listener?.(event.type, event.payload);
        } catch (_) { /* No untrusted native payload or credential reaches logs. */ }
      });
      port.on('billiardsHostEvent', (method: string, payload: string): void => BilliardsRuntime.listener?.(method, payload));
      app.onShow(); BilliardsRuntime.initialized = true;
    }
    if (BilliardsRuntime.launcher) {
      const ready = BilliardsRuntime.launcher;
      setTimeout((): void => { if (BilliardsRuntime.listener === listener) listener('launcherReady', ready); }, 0);
    }
  }
  static resetting(): void { BilliardsRuntime.launcher = ''; }
  static authorizeMount(generation: number, mountToken: string): void {
    WorkerPort.getInstance().postMessage('gamePlatformAuthorizeMount', [generation, mountToken]);
  }
  static revokeMount(generation: number, mountToken: string): void { cocos.revokeMount(generation, mountToken); }
  static armPresent(requestId: number, generation: number, epoch: number, mountToken: string): void {
    WorkerPort.getInstance().postMessage('gamePlatformArmPresent', [requestId, generation, epoch, mountToken]);
  }
  static requestReset(requestId: number, epoch: number, bindingEpoch: number): void {
    // Worker messages remain deliverable before the first JSVM/Launcher exists.
    WorkerPort.getInstance().postMessage('gamePlatformReset', [requestId, epoch, bindingEpoch]);
  }
  static release(): void { BilliardsRuntime.listener = undefined; }
}
