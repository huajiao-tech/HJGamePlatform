import { common } from '@kit.AbilityKit';
import { GamePlatformView, GPGameViewModel } from 'game-platform-v2';
import { HostHarness } from '../HostHarness';
@Entry
@Component
struct Index {
  @State private model: GPGameViewModel = new GPGameViewModel();
  @State private status: string = 'starting';
  private harness?: HostHarness;
  aboutToAppear(): void {
    this.harness = new HostHarness(this.getUIContext().getHostContext() as common.UIAbilityContext,
      (model: GPGameViewModel, state: string): void => { this.model = model; this.status = state; });
    this.harness.start();
  }
  aboutToDisappear(): void { this.harness?.dispose(); }
  build() {
    Column() {
      Text('GamePlatformV2 — local verification').fontSize(18).height(44)
      Text(this.status).fontSize(16).height(32)
      GamePlatformView({ model: this.model }).layoutWeight(1).width('100%')
    }.width('100%').height('100%').backgroundColor('#101b18')
  }
}
