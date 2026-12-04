import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { LobbyHost } from '../LobbyHost';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    stage.loadContent('pages/Index');
  }

  onForeground(): void {
    LobbyHost.active?.resume();
  }

  onBackground(): void {
    LobbyHost.active?.pause();
  }

  onDestroy(): void {
    LobbyHost.active?.dispose();
  }
}
