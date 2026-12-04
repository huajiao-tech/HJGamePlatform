import { Node, Sprite, SpriteFrame, UITransform } from 'cc';
import { gameResources as resources } from './GameResources';

/** Baked ball-surface artwork shared by the side rails and pocket tray. */
export class HudBallArt {
    // The ball-surface shader draws the sphere inside a 2.4-radius sprite quad.
    private static readonly ART_TO_BALL = 1.2;
    static readonly SIDE_SLOTS = 14;
    static readonly POCKET_SLOTS = 15;
    readonly root: Node;
    private readonly slots: Sprite[] = [];
    private readonly transforms: UITransform[] = [];
    private readonly lastX: number[] = [];
    private readonly lastY: number[] = [];
    private readonly lastExtent: number[] = [];
    private readonly frames = new Map<number, SpriteFrame>();
    private dead = false;

    constructor(parent: Node, private readonly redraw: () => void) {
        this.root = new Node('HudBallArt');
        parent.addChild(this.root);
        this.root.addComponent(UITransform);
        for (let index = 0; index < HudBallArt.SIDE_SLOTS + HudBallArt.POCKET_SLOTS; index++) {
            const node = new Node(`HudBallSlot${index}`);
            this.root.addChild(node);
            this.transforms.push(node.addComponent(UITransform));
            const sprite = node.addComponent(Sprite);
            sprite.sizeMode = Sprite.SizeMode.CUSTOM;
            sprite.trim = false;
            node.active = false;
            this.slots.push(sprite);
            this.lastX.push(Number.NaN);
            this.lastY.push(Number.NaN);
            this.lastExtent.push(Number.NaN);
        }
        for (let id = 0; id <= 15; id++) {
            const name = id ? `ball-${id < 10 ? '0' : ''}${id}` : 'slot-empty';
            resources.load(`hud-balls/${name}/spriteFrame`, SpriteFrame, (error, frame) => {
                if (this.dead) return;
                if (error || !frame) {
                    console.warn(`[hud-balls] ${name} unavailable; using graphics fallback`);
                    return;
                }
                frame.addRef();
                this.frames.set(id, frame);
                this.redraw();
            });
        }
    }

    /** Returns false until the texture is ready so Graphics can draw a temporary fallback. */
    setSlot(index: number, id: number, x: number, y: number, diameter: number,
            visible: boolean, present: boolean): boolean {
        if (index < 0 || index >= this.slots.length) return false;
        const sprite = this.slots[index];
        const artId = present && id >= 1 && id <= 15 ? id : 0;
        const frame = this.frames.get(artId);
        const shown = visible && !!frame && Number.isFinite(diameter) && diameter > 0;
        if (sprite.node.active !== shown) sprite.node.active = shown;
        if (!shown) return false;
        if (sprite.spriteFrame !== frame) sprite.spriteFrame = frame!;
        // Match the shader's visible sphere; transparent padding keeps its contact shadow.
        const extent = diameter * HudBallArt.ART_TO_BALL;
        if (this.lastExtent[index] !== extent) {
            this.transforms[index].setContentSize(extent, extent);
            this.lastExtent[index] = extent;
        }
        if (this.lastX[index] !== x || this.lastY[index] !== y) {
            sprite.node.setPosition(x, y);
            this.lastX[index] = x;
            this.lastY[index] = y;
        }
        return true;
    }

    destroy(): void {
        this.dead = true;
        for (const sprite of this.slots) sprite.spriteFrame = null;
        for (const frame of this.frames.values()) frame.decRef();
        this.frames.clear();
        this.root.destroy();
    }
}
