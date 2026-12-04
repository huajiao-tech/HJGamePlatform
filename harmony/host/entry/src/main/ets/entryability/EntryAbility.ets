import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { HostHarness } from '../HostHarness';
export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void { stage.loadContent('pages/Index'); }
  onForeground(): void { HostHarness.active?.resume(); }
  onBackground(): void { HostHarness.active?.pause(); }
  onDestroy(): void { HostHarness.active?.dispose(); }
}
