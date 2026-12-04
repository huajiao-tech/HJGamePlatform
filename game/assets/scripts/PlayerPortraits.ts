import { assetManager, ImageAsset, Mask, Node, Sprite, SpriteFrame, Texture2D, UITransform } from 'cc';

/** Two seat portraits only. Late downloads cannot replace a new occupant or a destroyed scene. */
export class PlayerPortraits {
    private dead = false;
    private entries = [0, 1].map(() => ({ url: '', generation: 0, node: undefined as Node | undefined,
        sprite: undefined as Sprite | undefined, frame: undefined as SpriteFrame | undefined,
        texture: undefined as Texture2D | undefined, image: undefined as ImageAsset | undefined }));
    constructor(private parent: Node) {}
    private clear(index: number): void {
        const e = this.entries[index];
        if (e.sprite) e.sprite.spriteFrame = null;
        e.frame?.destroy(); e.texture?.destroy(); e.image?.decRef();
        e.frame = undefined; e.texture = undefined; e.image = undefined;
    }
    show(index: number, url: string, x: number, y: number, diameter: number, visible: boolean): boolean {
        if (this.dead) return false;
        const e = this.entries[index];
        if (url !== e.url) {
            e.url = url; const generation = ++e.generation; this.clear(index);
            if (url) assetManager.loadRemote<ImageAsset>(url, { ext: '.png' }, (error, image) => {
                if (error || !image) return;
                image.addRef();
                if (this.dead || generation !== e.generation) { image.decRef(); return; }
                if (!e.node) {
                    e.node = new Node('SeatPortrait' + index); this.parent.addChild(e.node);
                    e.node.addComponent(UITransform);
                    e.node.addComponent(Mask).type = Mask.Type.GRAPHICS_ELLIPSE;
                    const content = new Node('Image'); e.node.addChild(content); content.addComponent(UITransform);
                    e.sprite = content.addComponent(Sprite); e.sprite.sizeMode = Sprite.SizeMode.CUSTOM;
                }
                e.image = image; e.texture = new Texture2D(); e.texture.image = image;
                e.frame = new SpriteFrame(); e.frame.texture = e.texture; e.frame.packable = false;
                e.sprite!.spriteFrame = e.frame; e.node.active = false; // Positioned by the next redraw.
            });
        }
        if (e.node) {
            e.node.active = visible && !!e.frame;
            e.node.setPosition(x, y);
            e.node.getComponent(UITransform)!.setContentSize(diameter, diameter);
            e.sprite!.node.getComponent(UITransform)!.setContentSize(diameter, diameter);
        }
        return visible && !!e.frame;
    }
    destroy(): void {
        this.dead = true;
        this.entries.forEach((e, i) => { ++e.generation; this.clear(i); e.node?.destroy(); });
    }
}
