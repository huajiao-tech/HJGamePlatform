import { Node, Label, UITransform, Color, Button, BlockInputEvents } from 'cc';
import { NetworkSession } from './NetworkSession';

/** A separate minimal module used to verify game switching without physics. */
export class LobbyProbe {
    readonly root = new Node('LobbyProbe');
    private status: Label;
    private action: Label;
    private button: Button;
    constructor(parent: Node, private session: () => NetworkSession | undefined) {
        parent.addChild(this.root);
        this.root.addComponent(UITransform).setContentSize(390, 844);
        this.root.addComponent(BlockInputEvents);
        const title = this.label('房间演示', 90, 26); title.color = new Color(230, 220, 170);
        this.status = this.label('正在连接…', 20, 18);
        this.action = this.label('加入', -80, 22);
        this.action.node.getComponent(UITransform)!.setContentSize(240, 64);
        this.button = this.action.node.addComponent(Button);
        this.action.node.on(Button.EventType.CLICK, () => {
            const network = this.session(); if (!network || network.busy) return;
            void network.command(network.seat < 0 ? 'join' : 'leave').catch(() => {});
        });
    }
    private label(text: string, y: number, size: number): Label {
        const node = new Node('ProbeLabel'); this.root.addChild(node); node.setPosition(0, y);
        const label = node.addComponent(Label); label.string = text; label.fontSize = size;
        label.lineHeight = size + 8; label.horizontalAlign = Label.HorizontalAlign.CENTER;
        return label;
    }
    render(): void {
        const n = this.session(), room = n?.room;
        this.status.string = n?.connection === 'connected' && room
            ? `房间 ${room.id}\n已加入 ${room.seats.filter(Boolean).length} 人` : '正在连接…';
        this.action.string = n && n.seat >= 0 ? '离开座位' : '加入';
        this.button.interactable = n?.connection === 'connected' && !n.busy;
    }
    destroy(): void { this.root.destroy(); }
}
