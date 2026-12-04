import { _decorator, Color, Component, Graphics, Layers, Node, Sprite, SpriteFrame, UIOpacity, UITransform } from 'cc';
import { sampleTitleTrack, TitleAnimationResource } from './TitleMotion';
const { ccclass } = _decorator;

@ccclass('GomokuLobbyTitle')
export class LobbyTitle extends Component {
    private resource?: TitleAnimationResource;
    private elapsed = 0;
    private group!: Node;
    private stone!: Node;
    private whiteTrail!: Node;
    private blackTrail!: Node;
    initialize(resource: TitleAnimationResource, frames: Map<string,SpriteFrame>): void {
        this.resource = resource;
        this.node.addComponent(UITransform).setContentSize(resource.canvas.width,resource.canvas.height);
        this.group = this.child('TitleMotion',this.node);
        this.whiteTrail = this.trail(resource.trails[0]);
        this.blackTrail = this.trail(resource.trails[1]);
        for (const item of resource.sprites) {
            const node = this.child(item.id,this.group);
            node.addComponent(UITransform).setContentSize(item.width,item.height);
            const sprite = node.addComponent(Sprite); sprite.sizeMode = Sprite.SizeMode.CUSTOM;
            sprite.spriteFrame = frames.get(item.key)!;
            if (item.id==='flying-black') this.stone = node;
        }
        this.paint();
    }
    private child(name: string,parent: Node): Node {
        const node = new Node(name); node.layer = Layers.Enum.UI_2D; node.setParent(parent); return node;
    }
    private trail(spec: TitleAnimationResource['trails'][number]): Node {
        const node = this.child(`${spec.id}Trail`,this.group); node.setPosition(spec.x,spec.y);
        node.addComponent(UIOpacity);
        const g = node.addComponent(Graphics), length = Math.hypot(spec.dx,spec.dy);
        const nx = -spec.dy/length, ny = spec.dx/length;
        for (const softness of [1,.65,.3]) for (let i=0;i<20;i++) {
            const a=i/20,b=(i+1)/20,wa=(3+spec.width*a)*softness/2,wb=(3+spec.width*b)*softness/2;
            g.fillColor = new Color(228,240,255,Math.round(spec.alpha*(1-a)*(1-a)/3));
            g.moveTo(spec.dx*a+nx*wa,spec.dy*a+ny*wa); g.lineTo(spec.dx*b+nx*wb,spec.dy*b+ny*wb);
            g.lineTo(spec.dx*b-nx*wb,spec.dy*b-ny*wb); g.lineTo(spec.dx*a-nx*wa,spec.dy*a-ny*wa); g.close(); g.fill();
        }
        return node;
    }
    update(dt: number): void {
        if (!this.resource) return;
        // Decorative elapsed time freezes when inactive/hidden; no server timer,
        // network revision, ready refresh or audio cue owns this loop.
        this.elapsed = (this.elapsed+Math.max(0,Math.min(dt,.1)))%this.resource.duration;
        this.paint();
    }
    private paint(): void {
        if (!this.resource) return;
        const root = sampleTitleTrack(this.resource.root,this.resource.duration,this.elapsed);
        const stone = sampleTitleTrack(this.resource.stone,this.resource.duration,this.elapsed);
        this.group.setPosition(root.x,root.y); this.group.setScale(root.scale,root.scale,1); this.group.angle=root.angle;
        this.stone.setPosition(stone.x,stone.y); this.stone.setScale(stone.scale,stone.scale,1); this.stone.angle=stone.angle;
        this.blackTrail.setPosition(stone.x,stone.y); this.blackTrail.angle=stone.angle-50;
        this.whiteTrail.getComponent(UIOpacity)!.opacity=Math.round(root.strength*255);
        this.blackTrail.getComponent(UIOpacity)!.opacity=Math.round(stone.strength*255);
    }
}
