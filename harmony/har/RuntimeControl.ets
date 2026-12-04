import cocos, { context } from 'libcocos.so';
import { ContextType } from './common/Constants';
import { UiPort } from './workers/ui_port';

/** Worker command admission only. Completion always comes from the Native lifecycle coordinator. */
export function installRuntimeControl(port: UiPort): void {
  let engineStarted: boolean = false;
  port.on('gamePlatformAuthorizeMount', (generation: number, mountToken: string): void => {
    cocos.authorizeMount(generation, mountToken);
  });
  port.on('gamePlatformArmPresent', (requestId: number, generation: number, epoch: number, mountToken: string): void => {
    cocos.armPresent(requestId, generation, epoch, mountToken);
  });
  port.on('gamePlatformMouseWheel', (eventType: string, offsetY: number, generation: number, mountToken: string): void => {
    if ((eventType !== 'actionStart' && eventType !== 'actionUpdate' && eventType !== 'actionEnd') ||
      !Number.isFinite(offsetY) || !Number.isSafeInteger(generation) || generation <= 0 ||
      typeof mountToken !== 'string' || mountToken.length === 0) return;
    // The captured identity survives this queue; Native admits it against the active mount and target.
    const mouseWheel: context = cocos.getContext(ContextType.MOUSE_WHEEL_NAPI);
    mouseWheel.onMouseWheel(eventType, offsetY, generation, mountToken);
  });
  port.on('onXCLoad', (generation: number, mountToken: string): void => {
    const render: context = cocos.getContext(ContextType.NATIVE_RENDER_API);
    if (!render.nativeEngineInit(generation, mountToken)) return;
    if (!engineStarted) { render.nativeEngineStart(); engineStarted = true; }
  });
  port.on('gamePlatformReset', (requestId: number, epoch: number, generation: number): void => {
    // This control path also exists before JSVM/Launcher startup. No script evaluation or fake ready is needed.
    cocos.requestRuntimeReset(requestId, generation, epoch);
  });
}
