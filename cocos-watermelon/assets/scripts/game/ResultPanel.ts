import { Color, Graphics, Label, LabelOutline, Layers, Mask, Node, Sprite, SpriteFrame, UITransform } from "cc";
import type { Entry, RoomState } from "../network/NetworkSession";
import type { AppearanceLease } from "./FixedAppearance";
import { loadPortraitImage } from "./CocosAppearance";
import { resultPanelLayout, settlementRows } from "./GamePresentation";

/** Authoritative round standings, shared by players and spectators. */
export class ResultPanel {
  private key = "";
  private generation = 0;
  private frame: Graphics;
  private title: Label;
  private rows: Node;
  private buttons: Node;
  private portraits: Array<{ sprite: Sprite; lease: AppearanceLease<SpriteFrame> }> = [];
  constructor(private root: Node) {
    this.frame = this.node("Panel", root).addComponent(Graphics);
    this.rows = this.node("Standings", root);
    this.buttons = this.node("HostActions", root);
    this.title = this.text(root, "对局结束", 0, 0, 42, "FFF7E7", 440, 84, "945036");
  }
  update(room: RoomState, userId: string, busy: boolean): void {
    const host = room.host === userId;
    const key = JSON.stringify([room.players, host, busy]);
    if (key === this.key) return;
    this.key = key; const generation = ++this.generation;
    this.clear();
    for (const child of [...this.buttons.children]) { child.active = false; child.removeFromParent(); child.destroy(); }
    const layout = resultPanelLayout(room.players.length, host);
    this.paintFrame(layout);
    this.title.node.setPosition(0, layout.height / 2 - 18);
    settlementRows(room.players).slice(0, 8).forEach((player: Entry, index) => {
      const row = this.node("Rank-" + player.id, this.rows); const y = layout.firstRowY - index * layout.rowPitch;
      row.setPosition(0, y);
      const g = this.node("Row", row).addComponent(Graphics);
      this.rect(g, -272, -34, 544, 66, 14, "A86549");
      this.rect(g, -270, -29, 540, 60, 12, index === 0 ? "EAB18A" : "DB9B77");
      this.rect(g, -262, 18, 524, 9, 4, "F7CA9F");
      if (player.id === userId) {
        g.strokeColor = this.color("BCDF4D"); g.lineWidth = 3;
        g.roundRect(-272, -31, 544, 64, 13); g.stroke();
      }
      const rank = player.rank || index + 1;
      this.circle(g, -238, -2, 19, "AD6A40");
      this.circle(g, -238, 1, 18, rank === 1 ? "FFD443" : rank === 2 ? "DEE4E7" : rank === 3 ? "E9A465" : "F2D2B0");
      this.text(row, String(rank), -238, 1, 23, "70452E", 38, 40);
      this.circle(g, -190, 0, 24, "FFE0B3");
      const clip = this.node("PortraitClip", row, 42, 42); clip.setPosition(-190, 0);
      clip.addComponent(Mask).type = Mask.Type.GRAPHICS_ELLIPSE;
      const placeholder = this.node("PortraitBackground", clip).addComponent(Graphics);
      this.circle(placeholder, 0, 0, 21, "B87C5D");
      this.text(clip, Array.from(player.name || player.id)[0], 0, 0, 22, "FFF3DC", 42, 42);
      const sprite = this.node("Portrait", clip, 42, 42).addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM; sprite.trim = false;
      if (player.avatarUrl) void loadPortraitImage(player.avatarUrl).then(lease => {
        if (generation !== this.generation || !this.root.isValid) { lease.release(); return; }
        sprite.spriteFrame = lease.value; this.portraits.push({ sprite, lease });
      }, () => {});
      const name = Array.from(player.name || player.id);
      this.text(row, name.length > 8 ? name.slice(0, 7).join("") + "…" : name.join(""), -24, 0, 23, "FFF5E8", 260, 44, "9C624B");
      this.text(row, String(player.score), 185, 0, 27, "FFE44A", 100, 44, "895130");
      this.star(g, 246, 0, 14, "FFDF45");
    });
    for (const { id, x } of layout.actions) {
      const next = id === "next", text = next ? "再来一局" : "关闭";
      const g = this.node("Button", this.buttons).addComponent(Graphics);
      const green = next && !busy, y = layout.buttonY;
      this.rect(g, x - 130, y - 43, 260, 80, 33, green ? "687A22" : "A16B4F");
      this.rect(g, x - 129, y - 33, 258, 72, 31, green ? "72B824" : busy && next ? "B9B49E" : "C58E69");
      this.rect(g, x - 119, y + 14, 238, 17, 9, green ? "A6D953" : "E5B38E");
      g.fillColor = this.color("FFF5D7"); g.ellipse(x - 99, y + 23, 10, 5); g.fill();
      this.text(this.buttons, text, x, y, 29, "FFF8E9", 245, 64, green ? "639627" : "A77657");
    }
  }
  private paintFrame(layout: ReturnType<typeof resultPanelLayout>): void {
    const g = this.frame, top = layout.height / 2, bottom = -top;
    g.clear();
    this.rect(g, -309, bottom - 9, 618, layout.height, 25, "85533E");
    this.rect(g, -305, bottom - 2, 610, layout.height, 24, "B77852");
    this.rect(g, -299, bottom + 7, 598, layout.height - 10, 21, "F1BD91");
    this.rect(g, -291, bottom + 13, 582, layout.height - 24, 18, "DFA17C");
    this.rect(g, -281, layout.listTop - layout.listHeight - 4, 562, layout.listHeight + 8, 18, "F2BE91");
    this.rect(g, -278, layout.listTop - layout.listHeight, 556, layout.listHeight, 16, "A76449");
    this.rect(g, -271, layout.listTop - layout.listHeight + 7, 542, layout.listHeight - 17, 13, "BC7959");
    // Folded orange ribbon, matching the game's warm illustrated controls.
    const y = top - 18;
    this.polygon(g, [[-196,y+27],[-267,y+20],[-251,y-13],[-267,y-48],[-194,y-43]], "E5A354");
    this.polygon(g, [[196,y+27],[267,y+20],[251,y-13],[267,y-48],[194,y-43]], "E5A354");
    this.polygon(g, [[-204,y-39],[-237,y-39],[-204,y-57]], "B56E3C");
    this.polygon(g, [[204,y-39],[237,y-39],[204,y-57]], "B56E3C");
    this.rect(g, -216, y - 47, 432, 96, 13, "B87D43");
    this.rect(g, -211, y - 40, 422, 91, 11, "F4B95F");
    this.rect(g, -202, y + 30, 404, 13, 6, "FFD18A");
  }
  private rect(g: Graphics, x: number, y: number, w: number, h: number, radius: number, tint: string): void {
    g.fillColor = this.color(tint); g.roundRect(x, y, w, h, radius); g.fill();
  }
  private circle(g: Graphics, x: number, y: number, radius: number, tint: string): void {
    g.fillColor = this.color(tint); g.circle(x, y, radius); g.fill();
  }
  private polygon(g: Graphics, points: number[][], tint: string): void {
    g.fillColor = this.color(tint); g.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) g.lineTo(x, y);
    g.close(); g.fill();
  }
  private star(g: Graphics, x: number, y: number, radius: number, tint: string): void {
    const points = Array.from({length:10}, (_,i) => {
      const angle = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? radius * .48 : radius;
      return [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
    });
    this.polygon(g, points, tint);
  }
  dispose(): void { ++this.generation; this.clear(); }
  private clear(): void {
    for (const { sprite, lease } of this.portraits) { sprite.spriteFrame = null; lease.release(); }
    this.portraits = [];
    for (const child of [...this.rows.children]) { child.active = false; child.removeFromParent(); child.destroy(); }
  }
  private node(name: string, parent: Node, width = 600, height = 780): Node {
    const node = new Node(name); node.layer = Layers.Enum.UI_2D; node.setParent(parent);
    node.addComponent(UITransform).setContentSize(width, height); return node;
  }
  private text(parent: Node, text: string, x: number, y: number, size: number, tint: string, width: number, height: number, outline?: string): Label {
    const node = this.node("Text", parent, width, height); node.setPosition(x, y);
    const label = node.addComponent(Label); label.string = text; label.fontSize = size; label.lineHeight = size * 1.2;
    label.color = this.color(tint); label.horizontalAlign = Label.HorizontalAlign.CENTER;
    label.verticalAlign = Label.VerticalAlign.CENTER; label.overflow = Label.Overflow.SHRINK; label.enableWrapText = false;
    label.isBold = true;
    if (outline) { const stroke = node.addComponent(LabelOutline); stroke.color = this.color(outline); stroke.width = 2; }
    return label;
  }
  private color(hex: string): Color { const color = new Color(); Color.fromHEX(color, hex); return color; }
}
