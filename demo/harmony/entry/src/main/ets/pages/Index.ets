import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { LengthMetrics } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';
import { GamePlatformView, GPGameInfo, GPGameViewModel } from 'game-platform-v2';
import { DemoRoom } from '../LobbyClient';
import { formatLobbyTime, LobbyHost, LobbyState } from '../LobbyHost';

const PAGE = '#111B24';
const PANEL = '#192934';
const TEXT = '#E8F0F4';
const MUTED = '#A9BDC9';
const BORDER = '#405B6C';
const PRIMARY = '#31675A';
const DANGER = '#693C43';
const SUCCESS = '#A8DBC7';
const AMBER = '#F1CA7B';

interface DemoConfig {
  origin: string;
}

enum PrivacyChoice { Pending, Granted, Denied, Revoked }

@Component
struct DemoButton {
  @Prop label: string = '';
  @Prop available: boolean = true;
  @Prop danger: boolean = false;
  @Prop compact: boolean = false;
  pressed: () => void = (): void => {};

  build() {
    Button(this.label, { type: ButtonType.Normal })
      .fontSize(this.compact ? 12 : 14).fontColor(TEXT).height(this.compact ? 34 : 42)
      .padding({ left: this.compact ? 7 : 12, right: this.compact ? 7 : 12 })
      .border({ radius: this.compact ? 5 : 7, color: BORDER, width: 1 })
      .backgroundColor(this.danger ? DANGER : PRIMARY)
      .enabled(this.available).onClick((): void => { this.pressed(); })
  }
}

@Entry
@Component
struct Index {
  @State private privacyChoice: PrivacyChoice = PrivacyChoice.Pending;
  @State private releasingSession: boolean = false;
  @State private origin: string = '';
  @State private input: string = '';
  @State private manualJoin: boolean = false;
  @State private connected: boolean = false;
  @State private busy: boolean = false;
  @State private userId: string = '';
  @State private environment: string = '';
  @State private selectedGameId: string = '';
  @State private status: string = '';
  @State private error: string = '';
  @State private invite: string = '';
  @State private directoryStatus: string = '正在读取房间…';
  @State private directoryHealthy: boolean = false;
  @State private refreshingRooms: boolean = false;
  @State private copyStatus: string = '';
  @State private copyValue: string = '';
  @State private games: GPGameInfo[] = [];
  @State private gameOptions: SelectOption[] = [];
  @State private rooms: DemoRoom[] = [];
  @State private room: DemoRoom | undefined = undefined;
  @State private model: GPGameViewModel | undefined = undefined;
  private host?: LobbyHost;
  private copyAttempt: number = 0;

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const raw = context.resourceManager.getRawFileContentSync('demo-config.json');
      const decoded = util.TextDecoder.create('utf-8').decodeToString(raw);
      this.origin = (JSON.parse(decoded) as DemoConfig).origin;
    } catch (_) {
      this.origin = '';
    }
  }

  private acceptPrivacy(): void {
    if (this.privacyChoice === PrivacyChoice.Granted || this.releasingSession) return;
    this.privacyChoice = PrivacyChoice.Granted;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.host = new LobbyHost(context, (state: LobbyState): void => {
      if (state.room?.room_id !== this.room?.room_id) this.clearCopy();
      this.connected = state.connected;
      this.busy = state.busy;
      this.userId = state.userId;
      this.environment = state.environment;
      this.selectedGameId = state.selectedGameId;
      this.status = state.status;
      this.error = state.error;
      this.invite = state.invite;
      this.directoryStatus = state.directoryStatus;
      this.directoryHealthy = state.directoryHealthy;
      this.refreshingRooms = state.refreshingRooms;
      if (this.games !== state.games) {
        this.games = state.games;
        this.gameOptions = this.games.map((game: GPGameInfo): SelectOption => ({ value: game.name }));
      }
      this.rooms = state.rooms;
      this.room = state.room;
      this.model = state.model;
    });
    if (this.origin) void this.host.connect(this.origin);
  }

  aboutToDisappear(): void {
    this.clearCopy();
    void this.host?.dispose();
    this.host = undefined;
    this.privacyChoice = PrivacyChoice.Pending;
  }

  private async withdrawPrivacy(): Promise<void> {
    const host = this.host;
    if (!host) return;
    this.host = undefined;
    this.privacyChoice = PrivacyChoice.Revoked;
    this.releasingSession = true;
    this.clearCopy();
    this.input = '';
    this.userId = '';
    this.invite = '';
    this.rooms = [];
    this.room = undefined;
    this.model = undefined;
    await host.dispose();
    this.releasingSession = false;
  }

  private gameName(id: string): string {
    return this.games.find((game: GPGameInfo): boolean => game.mgId === id)?.name ?? '游戏';
  }

  private canClose(room: DemoRoom): boolean {
    return room.created_by === this.userId;
  }

  private clearCopy(): void {
    this.copyAttempt++;
    this.copyStatus = '';
    this.copyValue = '';
  }

  private async copy(value: string): Promise<void> {
    if (!value) return;
    this.clearCopy();
    const attempt = this.copyAttempt;
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value));
      if (attempt === this.copyAttempt) this.copyStatus = '已复制';
    } catch (_) {
      if (attempt === this.copyAttempt) {
        this.copyStatus = '请手动复制';
        this.copyValue = value;
      }
    }
  }

  private confirmClose(room: DemoRoom): void {
    this.getUIContext().showAlertDialog({
      title: '关闭房间',
      message: '将结束此房间所有参与者的玩法，确定继续吗？\n\n' + room.room_id,
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: {
        value: '确认关闭',
        fontColor: '#B62D39',
        action: (): void => { this.clearCopy(); void this.host?.close(room); }
      }
    });
  }

  @Builder
  private header(): void {
    Column({ space: 8 }) {
      Row({ space: 12 }) {
        Text('游戏平台 Demo').fontSize(15).fontWeight(FontWeight.Bold).fontColor(TEXT)
        if (this.environment) {
          Text(this.environment.toUpperCase())
            .fontSize(11)
            .fontColor(AMBER)
            .padding({ top: 2, bottom: 2, left: 5, right: 5 })
            .border({ color: '#8D7034', width: 1, radius: 4 })
        }
        Blank()
        DemoButton({ label: '撤回同意', compact: true, pressed: (): void => { void this.withdrawPrivacy(); } })
      }.width('100%')
      Text(this.userId ? '用户 ' + this.userId : '正在创建用户…')
        .fontSize(12)
        .fontColor(MUTED)
        .width('100%')
        .wordBreak(WordBreak.BREAK_ALL)
    }.alignItems(HorizontalAlign.Start).padding({ top: 14, bottom: 14, left: 20, right: 20 })
      .width('100%').backgroundColor(PANEL)
  }

  @Builder
  private welcome(): void {
    Column({ space: 16 }) {
      Text('一起打一局').fontSize(28).fontWeight(FontWeight.Bold).fontColor(TEXT)
      Text('创建房间，或从下方列表直接加入。').fontSize(15).fontColor(MUTED)
      Row({ space: 8 }) {
        if (this.games.length > 1) {
          Text('游戏').fontSize(15).fontColor(TEXT)
          Select(this.gameOptions)
            .selected(this.games.findIndex((game: GPGameInfo): boolean => game.mgId === this.selectedGameId))
            .value(this.gameName(this.selectedGameId))
            .font({ size: 14 }).fontColor(PAGE).backgroundColor('#F4F7FA').borderRadius(5)
            .width(116).height(36).enabled(!this.busy)
            .onSelect((index: number): void => {
              const game = this.games[index];
              if (game) this.host?.selectGame(game.mgId);
            })
        }
        DemoButton({
          label: this.games.length === 1 ? '创建' + this.games[0].name + '房间' : '创建房间',
          available: this.connected && !this.busy,
          pressed: (): void => { this.clearCopy(); void this.host?.create(); }
        })
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 16, bottom: 24 })
  }

  @Builder
  private joinByInvite(): void {
    Column({ space: 12 }) {
      Row({ space: 5 }) {
        Text(this.manualJoin ? '▾' : '▸').fontSize(15).fontColor(TEXT)
        Text('通过房号或邀请链接加入').fontSize(15).fontColor(TEXT)
      }.width('100%').height(30)
        .accessibilityText('通过房号或邀请链接加入')
        .onClick((): void => { this.manualJoin = !this.manualJoin; })
      if (this.manualJoin) {
        TextInput({ text: this.input, placeholder: '粘贴完整房号或邀请链接' })
          .type(InputType.URL)
          .onChange((value: string): void => { this.input = value; })
          .accessibilityText('房号或邀请链接')
          .fontSize(14).height(42).border({ radius: 7, color: BORDER, width: 1 })
          .backgroundColor('#223A49').fontColor(TEXT).placeholderColor(MUTED)
          .enabled(!this.busy)
        DemoButton({ label: '加入房间', available: this.connected && !this.busy,
          pressed: (): void => { this.clearCopy(); void this.host?.join(this.input); } })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 20 })
  }

  @Builder
  private directoryCard(room: DemoRoom): void {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(this.gameName(room.mg_id) + (room.created_by === this.userId ? ' · 我创建的房间' : ''))
          .fontSize(17).fontWeight(FontWeight.Bold).fontColor(TEXT).layoutWeight(1)
        Text(room.state === 'open' ? '开放' : '关闭中')
          .fontSize(12).fontColor(room.state === 'open' ? SUCCESS : AMBER)
      }.width('100%')
      Text(room.room_id).fontSize(12).fontColor(MUTED).width('100%').wordBreak(WordBreak.BREAK_ALL)
      Text((room.member_count ?? 0).toString() + ' 名成员' +
        (room.created_at ? ' · ' + formatLobbyTime(room.created_at) : ''))
        .fontSize(13).fontColor(MUTED)
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
        DemoButton({ label: '加入房间', available: this.directoryHealthy && !this.busy && room.state === 'open',
          pressed: (): void => { this.clearCopy(); void this.host?.join(room.room_id); } })
        DemoButton({ label: '复制邀请', available: this.directoryHealthy && !this.busy && room.state === 'open',
          pressed: (): void => { void this.copy(this.host?.inviteFor(room) ?? ''); } })
        if (this.canClose(room)) {
          DemoButton({ label: room.state === 'open' ? '关闭房间' : '关闭中…', danger: true,
            available: this.directoryHealthy && !this.busy && room.state === 'open',
            pressed: (): void => { this.confirmClose(room); } })
        }
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).backgroundColor(PANEL)
      .border({ color: '#334B5B', radius: 10, width: 1 })
  }

  @Builder
  private directory(): void {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Text('房间列表').fontSize(20).fontWeight(FontWeight.Bold).fontColor(TEXT).layoutWeight(1)
        DemoButton({ label: '刷新列表', available: this.connected && !this.busy && !this.refreshingRooms,
          pressed: (): void => { void this.host?.refresh(); } })
      }.width('100%')
      Text('每 5 秒自动刷新 · 可直接加入或关闭本 Demo 的房间')
        .fontSize(13).fontColor(MUTED).width('100%')
      Text(this.directoryStatus).fontSize(13).fontColor(MUTED).width('100%')
      if (this.directoryHealthy && this.rooms.length === 0) {
        Text('还没有房间，创建一个邀请朋友加入吧。')
          .fontSize(14).fontColor(TEXT).textAlign(TextAlign.Center)
          .width('100%').padding({ top: 38, bottom: 38, left: 12, right: 12 })
          .border({ color: BORDER, radius: 10, width: 1, style: BorderStyle.Dashed })
      }
      ForEach(this.rooms, (room: DemoRoom) => {
        this.directoryCard(room)
      }, (room: DemoRoom): string => room.room_id + ':' + room.state + ':' + (room.member_count ?? 0).toString())
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 20 })
  }

  @Builder
  private feedback(compact: boolean): void {
    if (this.status || this.copyStatus) {
      Text([this.status, this.copyStatus].filter((item: string): boolean => item.length > 0).join(' · '))
        .fontSize(compact ? 11 : 15).fontColor(SUCCESS).width('100%')
        .padding(compact ? { top: 2, bottom: 3, left: 8, right: 8 } : { top: 8, bottom: 8 })
    }
    if (this.error) {
      Text(this.error).fontSize(compact ? 11 : 14).fontColor('#FFC2B8').width('100%')
        .padding(compact ? { top: 2, bottom: 3, left: 8, right: 8 } : { top: 4, bottom: 6 })
    }
    if (this.copyValue) {
      Column({ space: 6 }) {
        Text('房号或邀请链接，可选中后手动复制').fontSize(12).fontColor(MUTED)
        Text(this.copyValue).fontSize(12).fontColor(TEXT).width('100%').wordBreak(WordBreak.BREAK_ALL)
          .textSelectable(TextSelectableMode.SELECTABLE_FOCUSABLE).copyOption(CopyOptions.LocalDevice)
        DemoButton({ label: '关闭复制框', pressed: (): void => { this.clearCopy(); } })
      }.alignItems(HorizontalAlign.Start).width('100%').padding(8)
        .border({ color: '#8D7034', radius: 8, width: 1 })
    }
  }

  @Builder
  private lobby(): void {
    Scroll() {
      Column() {
        this.header()
        Divider().color('#334753')
        Column() {
          this.welcome()
          this.joinByInvite()
          Divider().color('#334753')
          this.directory()
          this.feedback(false)
          if (!this.connected && !this.busy) {
            Column({ space: 8 }) {
              TextInput({ text: this.origin, placeholder: 'https://大厅域名' })
                .type(InputType.URL).onChange((value: string): void => { this.origin = value; })
                .fontSize(14).height(42).backgroundColor('#223A49').fontColor(TEXT).placeholderColor(MUTED)
              DemoButton({ label: '重新连接', available: this.origin.trim().length > 0,
                pressed: (): void => { void this.host?.connect(this.origin); } })
            }.alignItems(HorizontalAlign.Start).width('100%')
          }
        }.width('100%').constraintSize({ maxWidth: 1120 })
          .alignItems(HorizontalAlign.Start).padding({ top: 16, bottom: 22, left: 14, right: 14 })
      }.width('100%')
    }.width('100%').height('100%').scrollBar(BarState.Auto).align(Alignment.Top)
  }

  @Builder
  private game(room: DemoRoom): void {
    Column() {
      Row({ space: 4 }) {
        Text('房号 ' + room.room_id).fontSize(11).fontColor(MUTED).layoutWeight(1)
          .maxLines(1).wordBreak(WordBreak.BREAK_ALL).textOverflow({ overflow: TextOverflow.Ellipsis })
        DemoButton({ label: '复制房号', compact: true, pressed: (): void => { void this.copy(room.room_id); } })
        DemoButton({ label: '复制邀请', compact: true, available: this.invite.length > 0,
          pressed: (): void => { void this.copy(this.invite); } })
        DemoButton({ label: '退出', compact: true, available: !this.busy,
          pressed: (): void => { this.clearCopy(); void this.host?.leave(); } })
        DemoButton({ label: '撤回同意', compact: true, pressed: (): void => { void this.withdrawPrivacy(); } })
        if (this.canClose(room)) {
          DemoButton({ label: '关房', compact: true, available: !this.busy, danger: true,
            pressed: (): void => { this.confirmClose(room); } })
        }
      }.width('100%').padding({ top: 3, bottom: 3, left: 6, right: 6 }).backgroundColor(PANEL)
      Divider().color('#334753')
      this.feedback(true)
      if (this.model) {
        GamePlatformView({ model: this.model }).layoutWeight(1).width('100%')
      } else {
        Blank().layoutWeight(1)
      }
    }.width('100%').height('100%')
  }

  @Builder
  private privacyNotice(): void {
    Column({ space: 14 }) {
      Text('游戏隐私说明').fontSize(23).fontWeight(FontWeight.Bold).fontColor(TEXT)
      Text('同意后，Demo 会连接测试大厅。进房时，SDK 会将应用内用户标识、房间号和短期凭证发给游戏平台。昵称和头像用于向房间内的玩家展示。')
        .fontSize(15).fontColor(MUTED)
      Text('你可以拒绝或在大厅和游戏页撤回同意。拒绝或撤回后，Demo 不再连接大厅或进入联机游戏。')
        .fontSize(15).fontColor(MUTED)
      if (this.privacyChoice === PrivacyChoice.Denied) {
        Text('已拒绝').fontSize(15).fontColor(MUTED)
      } else if (this.privacyChoice === PrivacyChoice.Revoked) {
        Text(this.releasingSession ? '已撤回，正在关闭会话' : '已撤回同意').fontSize(15).fontColor(MUTED)
      }
      Row({ space: 12 }) {
        DemoButton({ label: '拒绝', available: !this.releasingSession,
          pressed: (): void => { this.privacyChoice = PrivacyChoice.Denied; } })
        DemoButton({ label: '同意并继续', available: !this.releasingSession,
          pressed: (): void => { this.acceptPrivacy(); } })
      }
    }.alignItems(HorizontalAlign.Start).padding(20).width('100%').constraintSize({ maxWidth: 560 })
  }

  build() {
    Column() {
      if (this.privacyChoice !== PrivacyChoice.Granted) {
        this.privacyNotice()
      } else if (this.room) {
        this.game(this.room)
      } else {
        this.lobby()
      }
    }.width('100%').height('100%').backgroundColor(PAGE)
  }
}
