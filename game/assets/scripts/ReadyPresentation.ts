import { Color, Graphics, Label, Mask, Node, Sprite, SpriteFrame, UITransform } from 'cc';
import { gameResources as resources } from './GameResources';
import type { PlayerProfile } from './AuthorityState';
import { PlayerPortraits } from './PlayerPortraits';

export interface ReadyPresentationState {
    online: boolean;
    compactHost: boolean;
    seats: [string, string];
    ready: [boolean, boolean];
    profiles?: [PlayerProfile | null, PlayerProfile | null];
    seat: number;
    status: string;
    primaryLabel: string;
    primaryEnabled: boolean;
    primaryVisible: boolean;
    secondaryLabel: string;
    secondaryEnabled: boolean;
    soundStatus: string;
    backgroundStatus: string;
}

export type ReadyHit = 'primary' | 'secondary' | 'menu' | 'sound' | 'background' | 'sync' | 'close' | '';

/** The waiting screen owns its artwork and hit regions, not the room lifecycle. */
export class ReadyPresentation {
    readonly root: Node;
    private readonly base: Graphics;
    private readonly ink: Graphics;
    private readonly readyMarks: Graphics;
    private readonly menuInk: Graphics;
    private readonly backgroundClip: Node;
    private readonly background: Sprite;
    private readonly crest: Sprite;
    private readonly versusBadge: Sprite;
    private readonly portraits: PlayerPortraits;
    private readonly status: Label;
    private readonly versus: Label;
    private readonly versusShadow: Label;
    private readonly names: Label[];
    private readonly primary: Label;
    private readonly secondary: Label;
    private readonly menuRows: Label[];
    private frames: SpriteFrame[] = [];
    private width = 0;
    private height = 0;
    private scale = 1;
    private menuOpen = false;
    private primaryShown = true;
    private buttonY = -205;
    private dead = false;
    private lastKey = '';

    constructor(parent: Node) {
        this.root = new Node('ReadyScene'); parent.addChild(this.root);
        this.root.addComponent(UITransform);
        const baseNode = new Node('ReadyFallbackBackground'); this.root.addChild(baseNode);
        this.base = baseNode.addComponent(Graphics);
        this.backgroundClip = new Node('ReadyBackgroundClip'); this.root.addChild(this.backgroundClip);
        this.backgroundClip.addComponent(UITransform);
        this.backgroundClip.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        this.background = this.sprite('ReadyBackground', 'ready/diamond-background/spriteFrame', this.backgroundClip);
        const inkNode = new Node('ReadyControls'); this.root.addChild(inkNode);
        this.ink = inkNode.addComponent(Graphics);
        this.crest = this.sprite('ReadyCrest', 'ready/billiards-crest/spriteFrame');
        this.versusBadge = this.sprite('ReadyVersusBadge', 'ready/versus-medallion/spriteFrame');
        this.status = this.label('ReadyStatus', 12);
        this.versusShadow = this.label('ReadyVersusShadow', 28);
        this.versus = this.label('ReadyVersus', 28);
        this.versus.isBold = true;
        this.names = [this.label('ReadyName0', 13), this.label('ReadyName1', 13)];
        this.primary = this.label('ReadyPrimary', 16);
        this.secondary = this.label('ReadySecondary', 16);
        // Downloads add children asynchronously; keep them inside a fixed layer below ready marks.
        const portraitLayer = new Node('ReadyPortraits'); this.root.addChild(portraitLayer);
        this.portraits = new PlayerPortraits(portraitLayer);
        const markNode = new Node('ReadyMarks'); this.root.addChild(markNode);
        this.readyMarks = markNode.addComponent(Graphics);
        // Keep both menu artwork and text above portraits, including late downloads.
        const menuLayer = new Node('ReadyMenu'); this.root.addChild(menuLayer);
        this.menuInk = menuLayer.addComponent(Graphics);
        this.menuRows = [this.label('ReadyMenuSound', 12, menuLayer), this.label('ReadyMenuBackground', 12, menuLayer), this.label('ReadyMenuSync', 12, menuLayer),
            this.label('ReadyMenuClose', 12, menuLayer)];
        this.root.active = false;
    }

    private sprite(name: string, path: string, parent: Node = this.root): Sprite {
        const node = new Node(name); parent.addChild(node); node.addComponent(UITransform);
        const sprite = node.addComponent(Sprite); sprite.sizeMode = Sprite.SizeMode.CUSTOM;
        resources.load(path, SpriteFrame, (error, frame) => {
            if (error || !frame || this.dead) return;
            frame.addRef(); this.frames.push(frame);
            sprite.spriteFrame = frame;
            if (sprite === this.background) this.fitBackground();
        });
        return sprite;
    }

    private fitBackground(): void {
        const size = this.background.spriteFrame?.originalSize;
        const sourceWidth = size?.width || 941, sourceHeight = size?.height || 1672;
        const cover = Math.max((this.backgroundWidth || this.width) / sourceWidth, (this.backgroundHeight || this.height) / sourceHeight);
        this.background.node.getComponent(UITransform)!.setContentSize(sourceWidth * cover, sourceHeight * cover);
    }

    private label(name: string, size: number, parent: Node = this.root): Label {
        const node = new Node(name); parent.addChild(node);
        const label = node.addComponent(Label); label.fontSize = size; label.lineHeight = size + 4;
        label.overflow = Label.Overflow.SHRINK;
        return label;
    }

    private set(label: Label, value: string, x: number, y: number, width: number, height: number, size: number, hex = '#F5F1E8'): void {
        label.string = value; label.fontSize = size; label.lineHeight = size + 4;
        label.color = new Color().fromHEX(hex);
        label.node.getComponent(UITransform)!.setContentSize(width, height);
        label.node.setPosition(x, y);
    }

    setViewport(width: number, height: number): void {
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
        if (this.width === width && this.height === height) return;
        this.width = width; this.height = height;
        this.scale = Math.min(1, width / 390, height / 540);
        this.backgroundClip.getComponent(UITransform)!.setContentSize(width, height);
        this.fitBackground();
        this.root.getComponent(UITransform)!.setContentSize(width, height);
        this.lastKey = '';
    }
    private backgroundWidth = 0;
    private backgroundHeight = 0;
    private backgroundX = 0;
    private backgroundY = 0;
    setBackgroundViewport(width: number, height: number, x = 0, y = 0): void {
        if (this.backgroundWidth !== width || this.backgroundHeight !== height || this.backgroundX !== x || this.backgroundY !== y)
            this.lastKey = '';
        this.backgroundWidth = width; this.backgroundHeight = height;
        this.backgroundX = x; this.backgroundY = y;
        this.backgroundClip.getComponent(UITransform)!.setContentSize(width, height);
        this.backgroundClip.setPosition(x, y); this.fitBackground();
    }

    render(state: ReadyPresentationState): void {
        const s = this.scale, occupied = state.seats.map(Boolean);
        this.primaryShown = state.primaryVisible;
        const key = JSON.stringify([this.width, this.height, state.online, state.compactHost, state.seats, state.ready, state.profiles, state.seat,
            state.status, state.primaryLabel, state.primaryEnabled, state.primaryVisible, state.secondaryLabel, state.secondaryEnabled,
            state.soundStatus, state.backgroundStatus, this.menuOpen]);
        if (key !== this.lastKey) {
            this.lastKey = key;
            const bg = this.base; bg.clear(); bg.fillColor = new Color(18, 13, 14, 255);
            const bgWidth = this.backgroundWidth || this.width, bgHeight = this.backgroundHeight || this.height;
            bg.rect(this.backgroundX - bgWidth / 2, this.backgroundY - bgHeight / 2, bgWidth, bgHeight); bg.fill();
            const g = this.ink; g.clear();
            const marks = this.readyMarks; marks.clear();
            const menu = this.menuInk; menu.clear();
            const box = (x: number, y: number, w: number, h: number, color: string, radius: number, ink = g): void => {
                ink.fillColor = new Color().fromHEX(color); ink.roundRect(x - w / 2, y - h / 2, w, h, radius); ink.fill();
            };
            const crestW = 246 * s, crestH = 203 * s;
            this.crest.node.setPosition(0, 161 * s);
            this.crest.node.getComponent(UITransform)!.setContentSize(crestW, crestH);
            const seatLift = state.compactHost ? 23 : 0;
            const guideY = (state.compactHost ? 36 : 28) * s;
            // A framed enamel ribbon keeps changing room guidance readable over the diamond backdrop.
            box(0, guideY, 302 * s, 35 * s, '#B47B35', 17 * s);
            box(0, guideY, 299 * s, 32 * s, '#081D49', 16 * s);
            box(0, guideY, 292 * s, 26 * s, '#0D3472', 13 * s);
            g.strokeColor = new Color().fromHEX('#D9AF62'); g.lineWidth = 1.1 * s;
            for (const direction of [-1, 1]) {
                const x = direction * 133 * s;
                g.moveTo(x - 5 * s, guideY); g.lineTo(x, guideY + 5 * s);
                g.lineTo(x + 5 * s, guideY); g.lineTo(x, guideY - 5 * s); g.lineTo(x - 5 * s, guideY);
            }
            g.stroke();
            this.set(this.status, state.status, 0, guideY, 253 * s, 28 * s, 13 * s, '#F9E8C3');
            // The two server seats remain fixed. There is deliberately no 1v1/2v2 picker.
            for (let i = 0; i < 2; i++) {
                const x = (i ? 96 : -96) * s, y = (-57 + seatLift) * s;
                g.fillColor = new Color().fromHEX(occupied[i] ? '#D7A948' : '#D6D2CE'); g.circle(x, y, 47 * s); g.fill();
                g.fillColor = new Color().fromHEX('#16151A'); g.circle(x, y, 42 * s); g.fill();
                g.fillColor = new Color().fromHEX('#E3E3E4'); g.circle(x, y + 9 * s, 11 * s); g.fill();
                g.roundRect(x - 20 * s, y - 22 * s, 40 * s, 20 * s, 9 * s); g.fill();
                if (!occupied[i]) {
                    g.fillColor = new Color().fromHEX('#17191E'); g.circle(x + 28 * s, y - 27 * s, 14 * s); g.fill();
                    g.strokeColor = new Color().fromHEX('#F7F3EC'); g.lineWidth = 2 * s;
                    g.moveTo(x + 21 * s, y - 27 * s); g.lineTo(x + 35 * s, y - 27 * s);
                    g.moveTo(x + 28 * s, y - 34 * s); g.lineTo(x + 28 * s, y - 20 * s); g.stroke();
                }
                if (occupied[i] && state.ready[i]) {
                    marks.fillColor = new Color().fromHEX('#69BB3E'); marks.circle(x + 29 * s, y - 33 * s, 13 * s); marks.fill();
                    marks.strokeColor = new Color().fromHEX('#FFFFFF'); marks.lineWidth = 2.5 * s;
                    marks.moveTo(x + 23 * s, y - 33 * s); marks.lineTo(x + 28 * s, y - 38 * s); marks.lineTo(x + 36 * s, y - 28 * s); marks.stroke();
                }
                const name = !occupied[i] ? '等待入座' : state.profiles?.[i]?.nickname || (state.seat === i ? '你' : `玩家 ${i + 1}`);
                this.set(this.names[i], name, x, (-121 + seatLift) * s, 126 * s, 23 * s, 13 * s);
            }
            const versusY = (-57 + seatLift) * s;
            this.versusBadge.node.setPosition(0, versusY);
            this.versusBadge.node.getComponent(UITransform)!.setContentSize(82 * s, 82 * s);
            this.set(this.versusShadow, 'VS', 0, versusY - 2 * s, 61 * s, 42 * s, 27 * s, '#071635');
            this.set(this.versus, 'VS', 0, versusY, 61 * s, 42 * s, 27 * s, '#FFF0BE');
            this.buttonY = state.compactHost ? -150 : -205;
            const btnY = this.buttonY * s, btnW = 151 * s, btnH = 47 * s;
            box(-83 * s, btnY, btnW, btnH, state.secondaryEnabled ? '#C9974D' : '#61564B', 23 * s);
            box(-83 * s, btnY, btnW - 3 * s, btnH - 3 * s, state.secondaryEnabled ? '#113A7C' : '#363D4A', 22 * s);
            if (state.primaryVisible) {
                box(83 * s, btnY, btnW, btnH, state.primaryEnabled ? '#FFF1B8' : '#777367', 23 * s);
                box(83 * s, btnY, btnW - 3 * s, btnH - 3 * s, state.primaryEnabled ? '#D7A546' : '#716A5C', 22 * s);
                box(83 * s, btnY - 2 * s, btnW - 8 * s, btnH - 9 * s, state.primaryEnabled ? '#E9BA62' : '#777164', 19 * s);
            }
            this.set(this.secondary, state.secondaryLabel || (state.online ? '观战中' : '本地模式'), -83 * s, btnY, btnW - 8 * s, btnH, 16 * s,
                state.secondaryEnabled ? '#FFF0CA' : '#C8C9BE');
            this.set(this.primary, state.primaryLabel, 83 * s, btnY, btnW - 8 * s, btnH, 16 * s,
                state.primaryEnabled ? '#38270E' : '#D8D2C2');
            this.primary.node.active = state.primaryVisible;
            const menuX = Math.min(this.width / 2 - 31 * s, 169 * s), menuY = 35 * s;
            menu.fillColor = new Color().fromHEX('#28262A'); menu.circle(menuX, menuY, 18 * s); menu.fill();
            menu.strokeColor = new Color().fromHEX('#C8C4C1'); menu.lineWidth = 2 * s;
            for (let y = -6; y <= 6; y += 6) { menu.moveTo(menuX - 8 * s, menuY + y * s); menu.lineTo(menuX + 8 * s, menuY + y * s); } menu.stroke();
            if (this.menuOpen) {
                const panelX = Math.min(this.width / 2 - 92 * s, 95 * s), panelY = -76 * s;
                box(panelX, panelY, 177 * s, 189 * s, '#26232A', 13 * s, menu);
                for (let i = 0; i < 3; i++) box(panelX, panelY + (58 - i * 46) * s, 151 * s, 39 * s, '#454047', 9 * s, menu);
                this.set(this.menuRows[0], state.soundStatus, panelX, panelY + 58 * s, 143 * s, 37 * s, 12 * s);
                this.set(this.menuRows[1], state.backgroundStatus, panelX, panelY + 12 * s, 143 * s, 37 * s, 12 * s);
                this.set(this.menuRows[2], '重新同步', panelX, panelY - 34 * s, 143 * s, 37 * s, 12 * s);
                this.set(this.menuRows[3], '关闭', panelX, panelY - 80 * s, 143 * s, 29 * s, 12 * s, '#D9CBAE');
            }
            for (const label of this.menuRows) label.node.active = this.menuOpen;
        }
        for (let i = 0; i < 2; i++) {
            const x = (i ? 96 : -96) * s, url = state.profiles?.[i]?.avatarUrl || '';
            this.portraits.show(i, state.seats[i] ? url : '', x, (-57 + (state.compactHost ? 23 : 0)) * s, 78 * s, !!state.seats[i]);
        }
    }

    hit(x: number, y: number): ReadyHit {
        const s = this.scale, near = (cx: number, cy: number, w: number, h: number) =>
            Math.abs(x - cx * s) <= w * s / 2 && Math.abs(y - cy * s) <= h * s / 2;
        if (this.menuOpen) {
            const panelX = Math.min(this.width / 2 / s - 92, 95), panelY = -53;
            if (near(panelX, panelY + 35, 151, 39)) return 'sound';
            if (near(panelX, panelY - 11, 151, 39)) return 'background';
            if (near(panelX, panelY - 57, 151, 39)) return 'sync';
            this.menuOpen = false; this.lastKey = ''; return 'close';
        }
        const menuX = Math.min(this.width / 2 / s - 31, 169);
        if (near(menuX, 35, 40, 40)) { this.menuOpen = true; this.lastKey = ''; return 'menu'; }
        if (near(-83, this.buttonY, 151, 47)) return 'secondary';
        if (this.primaryShown && near(83, this.buttonY, 151, 47)) return 'primary';
        return '';
    }

    closeMenu(): void { this.menuOpen = false; this.lastKey = ''; }

    /** Creator releases Graphics render data while this subtree is inactive. */
    invalidate(): void { this.lastKey = ''; }

    destroy(): void {
        this.dead = true; this.portraits.destroy();
        this.background.spriteFrame = null; this.crest.spriteFrame = null; this.versusBadge.spriteFrame = null;
        for (const frame of this.frames) frame.decRef();
        this.frames = [];
        this.root.destroy();
    }
}
