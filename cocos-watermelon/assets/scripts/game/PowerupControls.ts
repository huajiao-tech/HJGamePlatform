import { Color, Graphics, Layers, Node, Sprite, UIOpacity, UITransform } from "cc";
import { BitmapNumber, PowerupArt } from "./PowerupArt";

export type PowerupAction = "shake" | "remove" | "cancel";
export interface PowerupControlsState {
  visible: boolean; shakeRemaining: number; removeRemaining: number; enabled: boolean;
  selecting: boolean; busy: boolean; shaking: boolean; removing?: boolean;
  visualEnabled?: boolean; deferAllowed?: boolean; queued?: "shake" | "remove" | null;
}
type Point = { x: number; y: number };
interface ToolButton { badge: Graphics; graphics: Graphics; icon: Sprite; iconOpacity: UIOpacity; opacity: UIOpacity; count: BitmapNumber;
  haloSelected: boolean | null; badgeDirty: boolean; lastCount: number; }
const SHAKE_X = -179, REMOVE_X = -94, ROW_Y = -252, RADIUS = 42;

/** Pure local controls. Counts and permissions are committed authority state. */
export class PowerupControls {
  readonly root: Node;
  private readonly opacity: UIOpacity;
  private readonly shake: ToolButton;
  private readonly remove: ToolButton;
  private visualFlags = -1;
  private visualShakeCount = -1;
  private visualRemoveCount = -1;
  private readonly state: PowerupControlsState = { visible: false, shakeRemaining: 0, removeRemaining: 0,
    enabled: false, selecting: false, busy: false, shaking: false };
  constructor(parent: Node) {
    this.root = this.node("PowerupControls", parent, 720, 1280);
    this.opacity = this.root.addComponent(UIOpacity); this.opacity.opacity = 0;
    this.shake = this.tool("Shake", SHAKE_X); this.remove = this.tool("Remove", REMOVE_X);
    // Native onDisable invalidates Graphics drawInfos. Preserve active tool
    // hierarchies, and redraw if a scene owner did disable their ancestor.
    this.root.on(Node.EventType.ACTIVE_IN_HIERARCHY_CHANGED, () => {
      this.visualFlags = -1;
      this.shake.haloSelected = null; this.remove.haloSelected = null;
      this.shake.badgeDirty = true; this.remove.badgeDirty = true;
      if (this.root.activeInHierarchy) this.update(this.state);
    });
  }
  setArt(art: PowerupArt): void {
    this.shake.icon.spriteFrame = art.frame("shake"); this.remove.icon.spriteFrame = art.frame("hammer");
    this.shake.count.setArt(art); this.remove.count.setArt(art);
  }
  update(state: PowerupControlsState): boolean {
    const current = this.state;
    // Own one snapshot: callers reuse mutable frame records, while action()
    // must always see current permissions even when no drawing is needed.
    current.visible = state.visible; current.enabled = state.enabled;
    current.shakeRemaining = this.remaining(state.shakeRemaining); current.removeRemaining = this.remaining(state.removeRemaining);
    current.selecting = state.selecting; current.busy = state.busy; current.shaking = state.shaking;
    current.removing = !!state.removing; current.visualEnabled = state.visualEnabled ?? state.enabled;
    current.deferAllowed = !!state.deferAllowed; current.queued = state.queued ?? null;
    // Permission/ACK changes still update hit testing, but never invalidate
    // Native artwork unless its visible appearance actually changes.
    const flags = +current.visible | (+current.selecting << 1) | (+current.shaking << 2) |
      (+current.removing << 3) | (+current.visualEnabled << 4) | (+(current.queued === "shake") << 5);
    if (flags === this.visualFlags && current.shakeRemaining === this.visualShakeCount &&
      current.removeRemaining === this.visualRemoveCount) return false;
    if (!this.root.activeInHierarchy) return false;
    this.visualFlags = flags; this.visualShakeCount = current.shakeRemaining; this.visualRemoveCount = current.removeRemaining;
    const rootOpacity = current.visible ? 255 : 0;
    if (this.opacity.opacity !== rootOpacity) this.opacity.opacity = rootOpacity;
    if (!current.visible) return true;
    const enabled = !!current.visualEnabled && !current.shaking && !current.removing;
    this.updateTool(this.shake, current.shakeRemaining, current.shaking || current.queued === "shake",
      enabled && current.shakeRemaining > 0, current.selecting);
    this.updateTool(this.remove, current.removeRemaining, current.selecting || !!current.removing,
      enabled && current.removeRemaining > 0, false);
    return true;
  }
  action(pressed: Point, released: Point): PowerupAction | null {
    const state = this.state;
    if (!state?.visible || !this.root.activeInHierarchy) return null;
    const inside = (x: number) => this.inside(pressed, x) && this.inside(released, x);
    if ((state.selecting && inside(REMOVE_X)) || (state.queued === "shake" && inside(SHAKE_X))) return "cancel";
    if (state.shaking || state.removing || (!state.deferAllowed && (!state.enabled || state.busy))) return null;
    if (state.shakeRemaining > 0 && inside(SHAKE_X)) return "shake";
    if (!state.selecting && state.removeRemaining > 0 && inside(REMOVE_X)) return "remove";
    return null;
  }
  private remaining(value: number): number { return Number.isSafeInteger(value) && value > 0 ? value : 0; }
  private inside(point: Point, x: number): boolean { return Math.abs(point.x - x) <= RADIUS && Math.abs(point.y - ROW_Y) <= RADIUS; }
  private tool(name: string, x: number): ToolButton {
    const node = this.node(`Powerup${name}`, this.root, 84, 84); node.setPosition(x, ROW_Y);
    const graphics = node.addComponent(Graphics), opacity = node.addComponent(UIOpacity);
    const art = this.node("ToolSticker", node, 72, 72), icon = art.addComponent(Sprite);
    icon.sizeMode = Sprite.SizeMode.CUSTOM; icon.trim = false;
    const iconOpacity = art.addComponent(UIOpacity);
    // Keep gold and digits in a later sibling: a parent Graphics always draws
    // before its child icon, so drawing the badge in that parent hides its rim.
    const badgeNode = this.node("UseCountBadge", node, 24, 24); badgeNode.setPosition(21, -21);
    const badge = badgeNode.addComponent(Graphics);
    const count = new BitmapNumber(badgeNode, 23, 1); count.node.setPosition(0, 0);
    return { graphics, badge, icon, iconOpacity, opacity, count, haloSelected: null, badgeDirty: true, lastCount: -1 };
  }
  private updateTool(button: ToolButton, remaining: number, selected: boolean, enabled: boolean, dim: boolean): void {
    if (button.lastCount !== remaining) { button.lastCount = remaining; button.count.setText(String(remaining)); }
    const opacity = dim ? 140 : 255, iconOpacity = dim || selected || enabled ? 255 : 120;
    if (button.opacity.opacity !== opacity) button.opacity.opacity = opacity;
    if (button.iconOpacity.opacity !== iconOpacity) button.iconOpacity.opacity = iconOpacity;
    if (button.haloSelected !== selected) {
      button.haloSelected = selected;
      const g = button.graphics; g.clear();
      if (selected) {
        for (let radius = 44; radius >= 32; radius -= 4) this.circle(g, 0, 0, radius, "FFD850", 22 + (44 - radius) * 4);
        g.strokeColor = this.color("FFF19C"); g.lineWidth = 2; g.circle(0, 0, 35); g.stroke();
      }
    }
    if (!button.badgeDirty) return;
    button.badgeDirty = false;
    const badge = button.badge; badge.clear();
    this.circle(badge, 0, 0, 12, "9B612D"); this.circle(badge, -.5, 1, 10.8, "F4B731");
    this.circle(badge, -1, 2, 8.4, "FFE48A");
  }
  private node(name: string, parent: Node, width: number, height: number): Node {
    const node = new Node(name); node.layer = Layers.Enum.UI_2D; node.setParent(parent);
    node.addComponent(UITransform).setContentSize(width, height); return node;
  }
  private color(hex: string, alpha = 255): Color { const color = new Color(); Color.fromHEX(color, hex); color.a = alpha; return color; }
  private circle(g: Graphics, x: number, y: number, radius: number, hex: string, alpha = 255): void {
    g.fillColor = this.color(hex, alpha); g.circle(x, y, radius); g.fill();
  }
}
