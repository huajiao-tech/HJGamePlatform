import { Color, EditBox, Graphics, Label, Layers, Node, UITransform } from "cc";

export type EntryAction = "single" | "multiplayer" | "primary" | "secondary" | "join" | "retry";
export interface EntryScreenState {
  phase: "loading" | "lobby" | "waiting";
  mode: "single" | "multiplayer";
  publicRoom?: boolean;
  canSelectMode?: boolean;
  progress: number;
  nickname: string;
  connected: boolean;
  busy: boolean;
  error: string;
  loadingFailed: boolean;
  roomCode: string;
  userId: string;
  hostId: string;
  players: Array<{ id: string; name: string; ready: boolean; left: boolean }>;
  primaryLabel: string;
  primaryEnabled: boolean;
  secondaryEnabled: boolean;
  status: string;
}

type Point = { x: number; y: number };
interface Target { action: EntryAction; x: number; y: number; width: number; height: number; enabled: boolean; }
interface ButtonView { graphics: Graphics; label: Label; target: Target; kind: "green" | "brown"; enabled: boolean | null; title: string; }
const INK = "453D35", MUTED = "947D65", GREEN = "548C63", CREAM = "FFF9EB";
const READY_PAGE_LIFT = 120;

/** Entry presentation only. Room authority and all actions remain with NetworkSession. */
export class EntryScreen {
  readonly root: Node;
  readonly roomInput: EditBox;
  private background: Graphics;
  private content: Node;
  private targets: Target[] = [];
  private key = "";
  private backgroundDirty = true;
  private state: EntryScreenState | null = null;
  private floaters: Array<{ node: Node; x: number; y: number; phase: number }> = [];
  private elapsed = 0;
  private buttons = new Map<EntryAction, ButtonView>();
  private errorLabel?: Label;
  private layoutX = 0;
  private layoutY = 0;

  constructor(parent: Node, private readonly makeFruit: (level: number, radius: number) => Node) {
    this.root = this.node("EntryScreen", parent, 720, 1280);
    this.background = this.node("EntryBackground", this.root).addComponent(Graphics);
    this.content = this.node("EntryContent", this.root);
    const field = this.node("EntryRoomCode", this.root, 330, 60);
    field.setPosition(-105, -470);
    const text = this.label(field, "", 25, INK, 310, 56);
    const placeholder = this.label(field, "输入 6 位房号", 20, MUTED, 310, 56);
    this.roomInput = field.addComponent(EditBox);
    this.roomInput.textLabel = text;
    this.roomInput.placeholderLabel = placeholder;
    this.roomInput.placeholder = "输入 6 位房号";
    this.roomInput.maxLength = 6;
    this.roomInput.inputMode = EditBox.InputMode.SINGLE_LINE;
    this.roomInput.returnType = EditBox.KeyboardReturnType.DONE;
    for (const child of [...field.children]) {
      if (child !== text.node && child !== placeholder.node) child.destroy();
    }
    this.root.on(Node.EventType.ACTIVE_IN_HIERARCHY_CHANGED, () => {
      this.key = "";
      this.backgroundDirty = true;
    });
  }

  update(state: EntryScreenState): void {
    const previousPhase = this.state?.phase;
    this.state = state;
    if (state.phase !== previousPhase) this.positionContent();
    if (!this.root.activeInHierarchy) return;
    if (this.backgroundDirty) { this.drawBackground(); this.backgroundDirty = false; }
    // ACK/busy/status changes do not replace Graphics or touch targets. Native
    // renderers otherwise see a destroyed tree while the same button is held.
    const key = state.phase === "loading" ? JSON.stringify({ ...state, progress: Math.floor(state.progress * 100) }) :
      JSON.stringify([state.phase, state.mode, state.publicRoom, state.canSelectMode, state.roomCode, state.userId, state.hostId, state.nickname,
        state.players.map(player => [player.id, player.name, player.ready, player.left])]);
    if (key === this.key) { this.refreshControls(state); return; }
    this.key = key;
    this.targets = [];
    this.floaters = [];
    this.buttons.clear(); this.errorLabel = undefined;
    for (const child of [...this.content.children]) { child.active = false; child.removeFromParent(); child.destroy(); }
    const joining = !state.publicRoom && state.phase === "lobby" && state.mode === "multiplayer";
    this.roomInput.node.active = joining;
    this.roomInput.enabled = joining && state.connected && !state.busy;
    if (state.phase === "loading") this.loading(state);
    else this.selection(state);
    this.refreshControls(state);
  }

  animate(delta: number): void {
    this.elapsed += Math.min(delta, 0.1);
    if (this.state?.phase !== "loading" || !this.root.activeInHierarchy) return;
    for (const fruit of this.floaters) fruit.node.setPosition(fruit.x, fruit.y + Math.sin(this.elapsed * 1.7 + fruit.phase) * 5);
  }

  applyLayout(width: number, height: number, offsetX: number, offsetY: number): void {
    this.root.getComponent(UITransform)!.setContentSize(width, height);
    const cover = Math.max(width / 720, height / 1280);
    this.background.node.setScale(cover, cover, 1);
    this.layoutX = offsetX; this.layoutY = offsetY;
    this.positionContent();
  }

  private positionContent(): void {
    const lift = this.state?.phase === "waiting" ? READY_PAGE_LIFT : 0;
    this.content.setPosition(this.layoutX, this.layoutY + lift);
    this.roomInput.node.setPosition(this.layoutX - 105, this.layoutY + lift - 470);
  }

  action(pressed: Point, released: Point): EntryAction | null {
    if (!this.root.activeInHierarchy) return null;
    const lift = this.state?.phase === "waiting" ? READY_PAGE_LIFT : 0;
    const inside = (p: Point, target: Target) => Math.abs(p.x - target.x) <= target.width / 2 && Math.abs(p.y - lift - target.y) <= target.height / 2;
    return this.targets.find(t => t.enabled && inside(pressed, t) && inside(released, t))?.action || null;
  }

  private drawBackground(): void {
    const g = this.background; g.clear();
    this.rect(g, -1200, -1800, 2400, 3600, 0, "F9EBCF");
    // Warm paper with a soft central glow; the bottom plane follows the reference's checker floor.
    this.ellipse(g, 0, 100, 600, 650, "FFF6E2", 125);
    this.ellipse(g, 0, 320, 430, 400, "FFF9EB", 115);
    this.rect(g, -1200, -1800, 2400, 1510, 0, "F2B487");
    const rows = [-290, -342, -414, -512, -646, -830, -1080, -1430, -1800];
    for (let row = 0; row < rows.length - 1; row++) {
      const top = rows[row], bottom = rows[row + 1];
      const topScale = 1 + (-top - 290) / 460, bottomScale = 1 + (-bottom - 290) / 460;
      for (let column = -16; column < 16; column++) {
        const left = column * 88, right = (column + 1) * 88;
        g.fillColor = this.color((column + row) % 2 === 0 ? "F8C59B" : "EFA578");
        g.moveTo(left * topScale, top); g.lineTo(right * topScale, top);
        g.lineTo(right * bottomScale, bottom); g.lineTo(left * bottomScale, bottom); g.close(); g.fill();
      }
    }
    this.rect(g, -1200, -300, 2400, 20, 0, "F9EBCF", 90);
    for (let y = -230; y < 950; y += 73) for (let x = -900; x < 950; x += 73) this.circle(g, x + (y % 2) * 12, y, 1.1, "D7C6A6", 55);
  }

  private fruit(level: number, radius: number, x: number, y: number, loading = false): Node {
    const fruit = this.makeFruit(level, radius); fruit.setParent(this.content); fruit.setPosition(x, y);
    if (loading) this.floaters.push({ node: fruit, x, y, phase: level * 1.3 });
    return fruit;
  }

  private title(loading: boolean): void {
    // The selection page has no title block; keep its fruit cluster near the mode tabs.
    const y = loading ? 105 : 230;
    const g = this.graphics("FruitShadow");
    this.ellipse(g, 0, y - 69, 118, 14, "CCB48D", 70);
    this.fruit(7, 45, -95, y + 35, loading).angle = 12;
    this.fruit(10, 78, 0, y, loading);
    this.fruit(1, 33, 105, y + 58, loading).angle = -12;
    this.fruit(3, 20, -120, y - 65, loading).angle = 12;
    this.fruit(4, 22, 99, y - 57, loading);
  }

  private loading(state: EntryScreenState): void {
    this.title(true);
    this.text("合成大西瓜", 0, 300, 43, INK, 600, 65, true);
    this.text("把小快乐，慢慢合成大西瓜", 0, 252, 19, MUTED, 600, 34);
    const progress = Math.max(0, Math.min(1, state.progress));
    const g = this.graphics("LoadingProgress");
    this.rect(g, -263, -130, 526, 53, 27, "B69875");
    this.rect(g, -259, -125, 518, 49, 25, "FFF2D5");
    this.rect(g, -254, -121, 508, 41, 21, "655A43");
    const width = Math.max(0, Math.min(500, progress * 500));
    if (width > 0) {
      this.rect(g, -250, -117, width, 33, Math.min(16, width / 2), "EEA24D");
      this.rect(g, -246, -113, Math.max(0, width - 8), 10, 5, "FFD58C", 150);
    }
    this.text(state.loadingFailed ? "加载未完成" : `正在加载… ${Math.floor(progress * 100)}%`, 0, -101, 21, "FFF9EB", 480, 38, true);
    this.text(state.error || state.status || "正在准备水果与房间", 0, -165, 18, state.loadingFailed ? "B86551" : MUTED, 590, 62);
    if (state.loadingFailed) this.button("retry", "重新加载", 0, -268, 300, 64, "green", !state.busy);
    this.text("水果就绪，就一起开始吧", 0, -435, 17, "AB795B", 580, 34);
  }

  private selection(state: EntryScreenState): void {
    this.title(false);
    const waiting = state.phase === "waiting";
    if (waiting && !state.publicRoom) {
      const g = this.graphics("RoomPill");
      this.rect(g, -159, 115, 318, 35, 18, CREAM);
      this.text(`房间  ${state.roomCode}`, 0, 133, 22, GREEN, 300, 34, true);
    }
    this.tabs(state, waiting);
    const players = waiting ? state.players.filter(p => !p.left) : [{ id: state.userId, name: state.nickname, ready: false, left: false }];
    if (state.mode === "multiplayer" || waiting && !state.publicRoom) {
      for (let i = 0; i < 8; i++) this.avatar(players[i], i, -216 + (i % 4) * 144, -65 - Math.floor(i / 4) * 130, state, waiting);
    } else {
      this.fruit(2, 42, -135, -120).angle = 12;
      this.fruit(3, 54, 130, -137).angle = -12;
      this.avatar(players[0], 0, 0, -102, state, false);
    }
    const enabled = state.primaryEnabled && state.connected && !state.busy;
    if (waiting) {
      this.button("secondary", state.publicRoom ? "退出参赛" : "退出房间", -145, -350, 260, 66, "brown", state.secondaryEnabled && state.connected && !state.busy);
      this.button("primary", state.primaryLabel, 145, -350, 260, 66, "green", enabled);

    } else {
      this.button("primary", state.primaryLabel, 0, -350, 560, 66, "green", enabled);
      if (state.mode === "multiplayer") {
        this.text("已有房间？输入房号直接加入", 0, -422, 17, MUTED, 600, 32);
        const g = this.graphics("RoomInputFrame");
        this.rect(g, -279, -504, 350, 65, 26, "D6B896");
        this.rect(g, -277, -500, 346, 61, 25, CREAM);
        this.button("join", "加入房间", 190, -470, 180, 62, "brown", state.connected && !state.busy);
      } else this.text("移动水果，松手投放，同种水果碰撞合成", 0, -435, 18, MUTED, 620, 40);
    }
    this.errorLabel = this.text(state.error, 0, -435, 18, "A85C48", 620, 60);

  }

  private tabs(state: EntryScreenState, waiting: boolean): void {
    const g = this.graphics("ModeTabs");
    this.rect(g, -281, 54, 562, 62, 31, "B79D82");
    this.rect(g, -278, 58, 556, 57, 29, "D9C9B4");
    const multi = !state.publicRoom && waiting || state.mode === "multiplayer";
    const x = multi ? -138 : 138;
    this.rect(g, x - 137, 59, 274, 54, 27, "9D6D54");
    this.rect(g, x - 134, 64, 268, 48, 24, "B78363");
    this.ellipse(g, x - 105, 98, 8, 4, "F1CEAB", 150);
    this.text("多人模式", -139, 86, 24, multi ? CREAM : "776552", 258, 48, true);
    this.text("单人模式", 139, 86, 24, multi ? "776552" : CREAM, 258, 48, true);
    if (!waiting || state.canSelectMode) {
      this.targets.push({ action: "multiplayer", x: -140, y: 85, width: 280, height: 62, enabled: !state.busy });
      this.targets.push({ action: "single", x: 140, y: 85, width: 280, height: 62, enabled: !state.busy });
    }
  }

  private avatar(player: EntryScreenState["players"][number] | undefined, index: number, x: number, y: number, state: EntryScreenState, waiting: boolean): void {
    const g = this.graphics(`Seat-${index}`);
    const mine = player?.id === state.userId;
    this.circle(g, x, y - 3, 41, "C9AA87", 150);
    this.circle(g, x, y, 40, mine ? GREEN : CREAM);
    this.circle(g, x, y, 36, player ? (mine ? "DDEBD4" : "E8D5B7") : "958879");
    if (player) this.fruit((index * 3) % 10, 28, x, y + 2);
    else {
      this.circle(g, x, y + 8, 9, "FFF7E7");
      this.ellipse(g, x, y - 14, 18, 11, "FFF7E7");
    }
    if (player && waiting) {
      this.circle(g, x + 27, y - 28, 12, CREAM);
      this.circle(g, x + 27, y - 28, 10, player.ready ? GREEN : "BF9874");
      this.text(player.ready ? "✓" : "…", x + 27, y - 28, 16, "FFFFFF", 25, 24, true);
    }
    if (player?.id === state.hostId && waiting) {
      this.rect(g, x - 40, y + 26, 42, 20, 9, "CE9E4C");
      this.text("房主", x - 19, y + 36, 12, "FFFFFF", 40, 20, true);
    }
    this.text(player ? `${mine ? "我 · " : ""}${player.name}` : "等待加入", x, y - 57, 16, player ? INK : "AA8E70", 137, 28);
    if (player && waiting) this.text(player.ready ? "已准备" : "未准备", x, y - 79, 14, player.ready ? GREEN : MUTED, 135, 24);
  }

  private button(action: EntryAction, title: string, x: number, y: number, width: number, height: number, kind: "green" | "brown", enabled: boolean): void {
    const g = this.graphics(`Button-${action}`);
    const label = this.text(title, x, y, 25, CREAM, width - 30, height - 6, true);
    const target = { action, x, y, width, height, enabled };
    const button = { graphics: g, label, target, kind, enabled: null, title };
    this.buttons.set(action, button); this.targets.push(target);
    this.paintButton(button, title, enabled);
  }

  private refreshControls(state: EntryScreenState): void {
    for (const target of this.targets) {
      target.enabled = target.action === "single" || target.action === "multiplayer"
        ? !state.busy && (state.phase === "lobby" || !!state.canSelectMode && state.connected)
        : target.action === "retry" ? !state.busy
        : state.connected && !state.busy && (target.action !== "primary" || state.primaryEnabled) &&
          (target.action !== "secondary" || state.secondaryEnabled);
      const button = this.buttons.get(target.action);
      if (button) this.paintButton(button, target.action === "primary" ? state.primaryLabel : button.title, target.enabled);
    }
    if (this.errorLabel && this.errorLabel.string !== state.error) this.errorLabel.string = state.error;
    this.roomInput.enabled = !state.publicRoom && state.phase === "lobby" && state.mode === "multiplayer" && state.connected && !state.busy;
  }

  private paintButton(button: ButtonView, title: string, enabled: boolean): void {
    if (button.label.string !== title) button.label.string = title;
    if (button.enabled === enabled) return;
    button.enabled = enabled;
    const { graphics: g, kind, target: { x, y, width, height } } = button;
    g.clear();
    this.rect(g, x - width / 2, y - height / 2 - 5, width, height, height / 2, kind === "green" ? "476F43" : "89634F");
    this.rect(g, x - width / 2, y - height / 2, width, height, height / 2, enabled ? (kind === "green" ? "66994F" : "B18164") : "C2B09A");
    button.label.color = this.color(enabled ? CREAM : "F2E9DD");
  }

  private node(name: string, parent: Node, width = 720, height = 1280): Node {
    const node = new Node(name); node.layer = Layers.Enum.UI_2D; node.setParent(parent);
    node.addComponent(UITransform).setContentSize(width, height); return node;
  }
  private graphics(name: string): Graphics { return this.node(name, this.content).addComponent(Graphics); }
  private color(hex: string, alpha = 255): Color { const c = new Color(); Color.fromHEX(c, hex); c.a = alpha; return c; }
  private rect(g: Graphics, x: number, y: number, width: number, height: number, radius: number, hex: string, alpha = 255): void {
    g.fillColor = this.color(hex, alpha); g.roundRect(x, y, width, height, radius); g.fill();
  }
  private circle(g: Graphics, x: number, y: number, radius: number, hex: string, alpha = 255): void {
    g.fillColor = this.color(hex, alpha); g.circle(x, y, radius); g.fill();
  }
  private ellipse(g: Graphics, x: number, y: number, rx: number, ry: number, hex: string, alpha = 255): void {
    g.fillColor = this.color(hex, alpha); g.ellipse(x, y, rx, ry); g.fill();
  }
  private label(parent: Node, value: string, size: number, hex: string, width: number, height: number, bold = false): Label {
    const label = this.node("EntryText", parent, width, height).addComponent(Label);
    label.string = value; label.fontSize = size; label.lineHeight = size * 1.35; label.fontFamily = "Arial";
    label.isBold = bold; label.color = this.color(hex); label.enableWrapText = true;
    label.horizontalAlign = Label.HorizontalAlign.CENTER; label.verticalAlign = Label.VerticalAlign.CENTER;
    label.overflow = Label.Overflow.SHRINK; return label;
  }
  private text(value: string, x: number, y: number, size: number, hex: string, width: number, height: number, bold = false): Label {
    const label = this.label(this.content, value, size, hex, width, height, bold); label.node.setPosition(x, y); return label;
  }
}
