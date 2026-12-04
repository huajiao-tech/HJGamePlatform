import { Color, Graphics, Label, Node, UITransform } from 'cc';
import { PlayerPortraits } from './PlayerPortraits';
import type { ResultCard } from './ResultFlow';

/** Fixed portrait/crown layers also cover avatars whose downloads finish after the result. */
export class ResultPresentation {
    readonly root: Node;
    private readonly ink: Graphics;
    private readonly crown: Graphics;
    private readonly portraits: PlayerPortraits;
    private readonly title: Label;
    private readonly names: Label[];
    private readonly versus: Label;
    private readonly close: Label;
    private readonly ready: Label;
    private width = 390;
    private height = 540;
    private scale = 1;
    private key = '';
    private readyVisible = false;
    private backgroundViewport?: { width: number; height: number; x: number; y: number };

    constructor(parent: Node) {
        this.root = new Node('ResultScene'); parent.addChild(this.root);
        this.root.addComponent(UITransform);
        const background = new Node('ResultPanel'); this.root.addChild(background);
        this.ink = background.addComponent(Graphics);
        this.title = this.label('ResultTitle');
        this.names = [this.label('ResultName0'), this.label('ResultName1')];
        this.versus = this.label('ResultVS'); this.versus.isBold = true;
        this.close = this.label('ResultClose'); this.ready = this.label('ResultReady');
        const portraits = new Node('ResultPortraits'); this.root.addChild(portraits);
        this.portraits = new PlayerPortraits(portraits);
        const marks = new Node('ResultCrown'); this.root.addChild(marks); this.crown = marks.addComponent(Graphics);
        this.root.active = false;
    }
    private label(name: string): Label {
        const node = new Node(name); this.root.addChild(node);
        const label = node.addComponent(Label); label.overflow = Label.Overflow.SHRINK;
        return label;
    }
    private text(label: Label, text: string, x: number, y: number, width: number, size: number, color: string): void {
        const s = this.scale;
        label.string = text; label.fontSize = size * s; label.lineHeight = (size + 5) * s;
        label.color = new Color().fromHEX(color); label.node.setPosition(x * s, y * s);
        label.node.getComponent(UITransform)!.setContentSize(width * s, (size + 14) * s);
    }
    setBackgroundViewport(width: number, height: number, x = 0, y = 0): void {
        if (![width, height, x, y].every(Number.isFinite) || width <= 0 || height <= 0) return;
        const old = this.backgroundViewport;
        if (old?.width === width && old.height === height && old.x === x && old.y === y) return;
        this.backgroundViewport = { width, height, x, y }; this.key = '';
    }
    render(card: ResultCard, seconds: number, width: number, height: number, prepare: boolean): void {
        const visible = this.root.active;
        this.root.active = true; this.width = width; this.height = height;
        this.scale = Math.min(1, width / 390, height / 390); this.readyVisible = prepare;
        const s = this.scale, key = JSON.stringify([card, seconds, width, height, prepare]);
        if (!visible || key !== this.key) {
            this.key = key; this.root.getComponent(UITransform)!.setContentSize(width, height);
            const g = this.ink; g.clear(); this.crown.clear();
            const background = this.backgroundViewport ?? { width, height, x: 0, y: 0 };
            g.fillColor = new Color(0, 0, 0, 145);
            g.rect(background.x - background.width / 2, background.y - background.height / 2,
                background.width, background.height); g.fill();
            const box = (x: number, y: number, w: number, h: number, r: number, color: string) => {
                g.fillColor = new Color().fromHEX(color); g.roundRect((x - w / 2) * s, (y - h / 2) * s, w * s, h * s, r * s); g.fill();
            };
            box(0, 0, 344, 292, 14, '#A38E80'); box(0, 0, 342, 290, 13, '#302B32');
            const win = card.outcome !== 'loss', ribbon = win ? '#E94348' : '#A97682';
            for (const side of [-1, 1]) {
                g.fillColor = new Color().fromHEX(win ? '#AD303F' : '#775662');
                g.moveTo(side * 130 * s, 91 * s); g.lineTo(side * 168 * s, 91 * s);
                g.lineTo(side * 157 * s, 116 * s); g.lineTo(side * 168 * s, 141 * s);
                g.lineTo(side * 130 * s, 141 * s); g.close(); g.fill();
            }
            box(0, 122, 274, 58, 3, ribbon);
            const title = card.outcome === 'win' ? '你赢了！' : card.outcome === 'loss' ? '你输了！' : `${card.names[card.winner]}获胜`;
            this.text(this.title, title, 0, 122, 258, 27, '#FFF0CE');
            this.title.isBold = true;
            for (let i = 0; i < 2; i++) {
                const x = i ? 91 : -91;
                g.fillColor = new Color().fromHEX(i === card.winner ? '#F5D378' : '#C9BFC8');
                g.circle(x * s, 22 * s, 36 * s); g.fill();
                g.fillColor = new Color().fromHEX('#585360'); g.circle(x * s, 22 * s, 33 * s); g.fill();
                g.fillColor = new Color().fromHEX('#DBD5DA'); g.circle(x * s, 29 * s, 9 * s); g.fill();
                g.roundRect((x - 17) * s, 3 * s, 34 * s, 16 * s, 7 * s); g.fill();
                this.text(this.names[i], card.names[i], x, -34, 123, 15, '#F7F0EA');
            }
            this.text(this.versus, 'VS', 0, 22, 57, 30, '#F5CD58');
            const crown = this.crown, cx = (card.winner ? 91 : -91) * s;
            crown.fillColor = new Color().fromHEX('#FFDA61');
            crown.moveTo(cx - 17 * s, 49 * s); crown.lineTo(cx - 22 * s, 66 * s);
            crown.lineTo(cx - 8 * s, 60 * s); crown.lineTo(cx, 75 * s);
            crown.lineTo(cx + 8 * s, 60 * s); crown.lineTo(cx + 22 * s, 66 * s);
            crown.lineTo(cx + 17 * s, 49 * s); crown.close(); crown.fill();
            box(prepare ? -79 : 0, -101, 134, 43, 22, '#947781');
            this.text(this.close, `关闭（${seconds}）`, prepare ? -79 : 0, -101, 128, 17, '#FFF0EA');
            this.ready.node.active = prepare;
            if (prepare) {
                box(79, -101, 134, 43, 22, '#F8D65D');
                this.text(this.ready, '准备', 79, -101, 128, 17, '#57411F');
            }
        }
        for (let i = 0; i < 2; i++) this.portraits.show(i, card.profiles[i]?.avatarUrl || '', (i ? 91 : -91) * s, 22 * s, 64 * s, true);
    }
    hit(x: number, y: number): 'close' | 'ready' | '' {
        const s = this.scale;
        if (Math.abs(y + 101 * s) > 22 * s) return '';
        if (Math.abs(x - (this.readyVisible ? -79 : 0) * s) <= 67 * s) return 'close';
        if (this.readyVisible && Math.abs(x - 79 * s) <= 67 * s) return 'ready';
        return '';
    }
    hide(): void { this.root.active = false; this.key = ''; }
    destroy(): void { this.portraits.destroy(); this.root.destroy(); }
}
