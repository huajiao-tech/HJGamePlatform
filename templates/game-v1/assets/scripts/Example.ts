import { Camera, Canvas, Color, Graphics, isValid, Label, Layers, Node, UITransform, Vec3 } from 'cc';

/** Neutral, visible interaction sample. No Native capabilities or network. */
export class SampleState {
    count = 0;
    paused = false;
    private dead = false;
    tap(): number { if (!this.paused && !this.dead) this.count++; return this.count; }
    dispose(): void { this.dead = true; }
}

export function createExample(parent: Node): { setPaused: (paused: boolean) => void; dispose: () => void } {
    const state = new SampleState();
    const root = new Node('Interactive example');
    root.layer = Layers.Enum.UI_2D;
    parent.addChild(root);
    root.addComponent(UITransform).setContentSize(720, 1280);
    const cameraNode = new Node('Example camera'); parent.addChild(cameraNode);
    cameraNode.setPosition(new Vec3(0, 0, 1000));
    const camera = cameraNode.addComponent(Camera);
    camera.projection = Camera.ProjectionType.ORTHO;
    camera.orthoHeight = 640; camera.near = 1; camera.far = 2000;
    camera.visibility = Layers.Enum.UI_2D;
    camera.clearColor = new Color(10, 38, 30, 255);
    const canvas = root.addComponent(Canvas);
    canvas.cameraComponent = camera;
    const card = new Node('Tap card'); card.layer = Layers.Enum.UI_2D; root.addChild(card);
    card.addComponent(UITransform).setContentSize(560, 340);
    const graphics = card.addComponent(Graphics);
    // Each node owns one UI renderer. Graphics uses a dynamic RenderEntity,
    // whereas Label uses a static one; sharing a node aborts Native rendering.
    const text = new Node('Tap counter'); text.layer = Layers.Enum.UI_2D; card.addChild(text);
    text.addComponent(UITransform).setContentSize(560, 340);
    const label = text.addComponent(Label);
    label.fontSize = 32; label.lineHeight = 52;
    label.horizontalAlign = Label.HorizontalAlign.CENTER;
    label.verticalAlign = Label.VerticalAlign.CENTER;
    const render = () => {
        graphics.clear();
        graphics.fillColor = state.count % 2 === 0 ? new Color(27, 98, 73, 255) : new Color(145, 105, 31, 255);
        graphics.roundRect(-280, -170, 560, 340, 28); graphics.fill();
        label.string = 'HJGame Template\nTap to count: ' + state.count + '\n' + (state.paused ? 'Paused' : 'Ready');
    };
    const tap = () => { state.tap(); render(); };
    card.on(Node.EventType.TOUCH_END, tap);
    render();
    let disposed = false;
    return {
        setPaused(paused) { state.paused = paused; render(); },
        dispose() {
            if (disposed) return;
            disposed = true; state.dispose();
            if (isValid(card, true)) card.off(Node.EventType.TOUCH_END, tap);
            // A destroying parent already owns recursive child teardown.
            // Only remove owned nodes ourselves when this component is removed.
            if (isValid(parent, true)) {
                if (isValid(root, true)) root.destroy();
                if (isValid(cameraNode, true)) cameraNode.destroy();
            }
        }
    };
}
