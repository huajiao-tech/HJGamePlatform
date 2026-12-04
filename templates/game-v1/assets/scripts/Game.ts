import { _decorator, Component, director, Director, isValid, Node } from 'cc';
import { createExample } from './Example';

const { ccclass } = _decorator;

/** SDK lifecycle adapter. Put gameplay in a separate component; never use Native reflection. */
@ccclass('HJGameTemplate')
export class Game extends Component {
    private api: any;
    private detach?: () => void;
    private destroyed = false;
    private cleaned = false;
    private example?: ReturnType<typeof createExample>;
    private ready = () => { if (!this.destroyed && !this.cleaned) this.api?.ready(); };
    // NODE_DESTROYED is delivered before Cocos destroys event processors and
    // children. Component.onDestroy runs afterwards and must not touch them.
    private cleanup = () => {
        if (this.cleaned) return;
        this.cleaned = true;
        director.off(Director.EVENT_AFTER_DRAW, this.ready);
        this.example?.dispose(); this.example = undefined;
        this.node.emit('sdk-cleanup');
    };

    onLoad(): void {
        this.api = (globalThis as any).cocosGameRuntime;
        if (!this.api) throw new Error('Run this game with the HJGame Launcher');
        this.example = createExample(this.node);
        this.node.once(Node.EventType.NODE_DESTROYED, this.cleanup);
        this.detach = this.api.attach((event: { type: string; enabled?: boolean }) => {
            if (event.type === 'destroy') this.node.destroy();
            else if (event.type === 'pause' || event.type === 'resume') {
                this.example?.setPaused(event.type === 'pause');
                this.node.emit('sdk-' + event.type, event);
            }
            // Gameplay components consume pause/resume/setAudio through this narrow boundary.
            else this.node.emit('sdk-' + event.type, event);
        });
        director.once(Director.EVENT_AFTER_DRAW, this.ready);
    }

    onDestroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.cleanup(); // Also covers removal of just this component on a live node.
        if (isValid(this.node, true)) this.node.off(Node.EventType.NODE_DESTROYED, this.cleanup);
        this.detach?.();
        this.api?.released();
        this.api = undefined;
    }
}
