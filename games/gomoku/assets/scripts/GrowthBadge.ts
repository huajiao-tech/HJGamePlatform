import { _decorator, Color, Component, Graphics, Label, Layers, Node, Sprite, SpriteFrame, UITransform } from 'cc';
import type { Growth } from './State';
import { growthBadgeVisual, UI } from './Presentation';
const { ccclass } = _decorator;

/** Lobby badge. Keep dynamic numbers out of textures. All trophy
 * keys resolve to the same reviewed screenshot-guided cup artwork. */
@ccclass('GomokuGrowthBadge')
export class GrowthBadge extends Component {
    private level!: Label;
    private stars!: Label;
    private progress!: Label;
    private fill!: Graphics;
    private painted = '';

    initialize(frames: Map<string, SpriteFrame>, explain: () => void, details: () => void): void {
        const ui = this.node.addComponent(UITransform);
        ui.setContentSize(232, 80); ui.setAnchorPoint(36 / 232, .5);
        const plate = this.child('ReferenceBackdrop', this.node).addComponent(Graphics);
        // Small translucent purple-to-navy capsule, behind the circular badge.
        // Analytic strip bounds preserve round ends without a stretched bitmap.
        const radius = 29, right = 166;
        for (let x = -29; x < right + radius; x += 2) {
            const middle = x + 1, distance = middle < 0 ? middle : Math.max(0, middle - right);
            const half = Math.sqrt(Math.max(0, radius * radius - distance * distance));
            const t = Math.max(0, Math.min(1, (middle + 29) / 224));
            plate.fillColor = new Color(Math.round(92 - 66 * t), Math.round(65 - 34 * t), Math.round(88 - 43 * t), Math.round(210 * (1 - t)));
            plate.rect(x, 6 - half, 2, half * 2); plate.fill();
        }
        const badge = this.child('TrophyExplanation', this.node);
        badge.addComponent(UITransform).setContentSize(UI.growthBadge.diameter, UI.growthBadge.diameter);
        const ring = badge.addComponent(Graphics);
        for (const [radius, color] of [[36, new Color(123, 102, 126)], [31, new Color(109, 127, 136)], [27.5, new Color(10, 22, 31)]] as const) {
            ring.fillColor = color; ring.circle(0, 0, radius); ring.fill();
        }
        this.image(badge, 'UI025:trophy', frames, 0, 0, UI.growthBadge.trophyWidth, UI.growthBadge.trophyHeight);
        badge.on(Node.EventType.TOUCH_END, explain);

        const info = this.child('GrowthDetails', this.node, 107, 5);
        info.addComponent(UITransform).setContentSize(142, 72);
        info.on(Node.EventType.TOUCH_END, details);
        this.level = this.text(info, 'Level', -31, 18, 18, 76, new Color(158, 205, 218));
        const star = this.image(info, 'PG002:star-filled', frames, 20, 18, 23, 23);
        star.getComponent(Sprite)!.color = new Color(255, 202, 74);
        this.stars = this.text(info, 'Stars', 43, 18, 17, 30, new Color(241, 242, 232));

        const track = this.child('StarProgress', info, UI.growthBadge.trackX - 107, UI.growthBadge.trackY - 5);
        track.addComponent(UITransform).setContentSize(UI.growthBadge.trackWidth, UI.growthBadge.trackHeight);
        const ink = track.addComponent(Graphics), w = UI.growthBadge.trackWidth, h = UI.growthBadge.trackHeight;
        ink.fillColor = new Color(36, 36, 54, 240); ink.roundRect(-w / 2, -h / 2, w, h, h / 2); ink.fill();
        this.fill = this.child('MintProgressFill', track).addComponent(Graphics);
        this.progress = this.text(track, 'ProgressCount', 0, 0, 15, w - 6, new Color(230, 245, 244));
        this.setGrowth();
    }

    setGrowth(g?: Growth): void {
        const visual = growthBadgeVisual(g), key = JSON.stringify(visual);
        if (key === this.painted) return;
        this.painted = key;
        this.level.string = visual.level; this.stars.string = visual.stars; this.progress.string = visual.progress;
        const width = UI.growthBadge.trackWidth * visual.fraction, height = UI.growthBadge.trackHeight;
        this.fill.clear();
        if (width > 0) {
            this.fill.fillColor = new Color(111, 195, 151);
            this.fill.roundRect(-UI.growthBadge.trackWidth / 2, -height / 2, width, height, Math.min(width / 2, height / 2));
            this.fill.fill();
        }
    }
    private child(name: string, parent: Node, x = 0, y = 0): Node {
        const node = new Node(name); node.layer = Layers.Enum.UI_2D; node.setParent(parent); node.setPosition(x, y); return node;
    }
    private image(parent: Node, key: string, frames: Map<string, SpriteFrame>, x: number, y: number, width: number, height: number): Node {
        const node = this.child(key, parent, x, y); node.addComponent(UITransform).setContentSize(width, height);
        const sprite = node.addComponent(Sprite); sprite.sizeMode = Sprite.SizeMode.CUSTOM; sprite.spriteFrame = frames.get(key)!; return node;
    }
    private text(parent: Node, name: string, x: number, y: number, font: number, width: number, color: Color): Label {
        const node = this.child(name, parent, x, y); node.addComponent(UITransform).setContentSize(width, font * 1.8);
        const label = node.addComponent(Label); label.fontSize = font; label.lineHeight = font * 1.25;
        label.horizontalAlign = Label.HorizontalAlign.CENTER; label.verticalAlign = Label.VerticalAlign.CENTER;
        label.overflow = Label.Overflow.CLAMP; label.isBold = true; label.color = color;
        label.enableOutline = true; label.outlineColor = new Color(27, 47, 56); label.outlineWidth = 1.5; return label;
    }
}
