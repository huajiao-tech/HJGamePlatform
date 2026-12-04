import { builtinResMgr, EffectAsset, Graphics, Material, Mask, Node, Sprite, SpriteFrame, Texture2D, UITransform, Vec4 } from 'cc';
import { gameResources as resources } from './GameResources';
import { Rotation } from './BallOrientation';
import { aboveClothRadius } from './PocketDisplay';

/** Canonical cue/solid/stripe pigments, shared with still-image baking and Graphics fallback. */
export const BALL_COLORS = ['f4f3e9', 'efbd21', '2868b3', 'c92124', '7439a3', 'df7820', '228744', '892b21', '16191c'] as const;
/** Cocos sprite shader: analytic sphere shading, rotating stripes and number discs. */
export class BallSurface {
    private nodes: Node[] = [];
    private materials: Material[] = [];
    private frame?: SpriteFrame;
    private effect?: EffectAsset;
    private above: Node;
    private below: Node;
    private clips: Node[] = [];
    private clipOrigins: ({ x: number; y: number; depth: number } | undefined)[] = [];
    private disposed = false;
    ready = false;
    constructor(private parent: Node, private failed: (message: string) => void) {
        this.below = new Node('BelowClothBalls'); parent.addChild(this.below);
        this.above = new Node('OnClothBalls'); parent.addChild(this.above);
        resources.load('ball-surface', EffectAsset, (error, effect) => {
            if (this.disposed) return;
            if (error || !effect) { this.failed('球面材质加载失败'); return; }
            effect.addRef(); this.effect = effect;
            this.frame = new SpriteFrame(); this.frame.packable = false;
            this.frame.texture = builtinResMgr.get<Texture2D>('white-texture');
            for (let id = 0; id < 16; id++) {
                const clip = new Node('PocketMask' + id); this.below.addChild(clip);
                clip.addComponent(UITransform);
                clip.addComponent(Mask).type = Mask.Type.GRAPHICS_STENCIL;
                clip.active = false; this.clips.push(clip);
                const node = new Node('Sphere' + id); this.above.addChild(node);
                node.addComponent(UITransform);
                const sprite = node.addComponent(Sprite);
                sprite.sizeMode = Sprite.SizeMode.CUSTOM; sprite.spriteFrame = this.frame;
                const material = new Material(); material.initialize({ effectAsset: effect });
                const hex = BALL_COLORS[id > 8 ? id - 8 : id], c = parseInt(hex, 16);
                material.setProperty('ballColor', new Vec4((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, 1));
                material.setProperty('ballFlags', new Vec4(id > 8 ? 1 : 0, id > 0 ? 1 : 0, 0, 0));
                sprite.customMaterial = material;
                node.active = false; this.nodes.push(node); this.materials.push(material);
            }
            this.ready = true;
        });
    }
    draw(id: number, x: number, y: number, radius: number, q: Rotation, visible: boolean, alpha = 1,
         pocket?: { x: number; y: number; radius: number; depth: number }): void {
        const node = this.nodes[id]; if (!node) return;
        const clip = this.clips[id]; clip.active = visible && !!pocket;
        this.clipOrigins[id] = pocket;
        node.active = visible; if (!visible) return;
        node.parent = pocket ? clip : this.above;
        if (pocket) {
            clip.setPosition(pocket.x, pocket.y);
            clip.getComponent(UITransform)!.setContentSize(pocket.radius * 2, pocket.radius * 2);
            // One stencil for the sphere AND number: aperture union visible cap.
            // Native/Web 2D batches do not use world-z for occlusion.
            const stencil = clip.getComponent(Graphics)!; stencil.clear();
            stencil.circle(0, 0, pocket.radius); stencil.fill();
            const cap = aboveClothRadius(radius, pocket.depth);
            if (cap > 0) { stencil.circle(x - pocket.x, y - pocket.y, cap); stencil.fill(); }
            node.setPosition(x - pocket.x, y - pocket.y, 0);
        } else node.setPosition(x, y, 0);
        // Margin accommodates the soft contact shadow without enlarging the collision silhouette.
        node.getComponent(UITransform)!.setContentSize(radius * 2.4, radius * 2.4);
        this.materials[id].setProperty('ballRotation', new Vec4(q.x, q.y, q.z, q.w));
        // A falling ball has no contact shadow on the cloth above it.
        this.materials[id].setProperty('ballOpacity', new Vec4(alpha, pocket ? 1 : 0,
            pocket ? Math.min(0, pocket.depth / radius) : 0, 0));
    }
    placeNumber(id: number, label: Node, x: number, y: number): void {
        const pocket = this.clipOrigins[id];
        label.parent = pocket ? this.clips[id] : this.above;
        label.setPosition(x - (pocket?.x ?? 0), y - (pocket?.y ?? 0), 0);
    }
    destroy(): void {
        this.disposed = true;
        for (const node of this.nodes) node.destroy();
        for (const material of this.materials) material.destroy();
        this.frame?.destroy(); this.effect?.decRef();
        this.below.destroy(); this.above.destroy(); this.clips = [];
        this.nodes = []; this.materials = []; this.ready = false;
    }
}
