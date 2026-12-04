import { _decorator, Component, director, Director } from 'cc';

// Verification-only game: no game.billiards.core or host/business dependencies.
const { ccclass } = _decorator;
@ccclass('CoreSmoke')
export class CoreSmoke extends Component {
    private detach?: () => void;
    private api: any;
    private ready = () => this.api?.ready();
    onLoad(): void {
        this.api = (globalThis as any).cocosGameRuntime;
        if (!this.api) throw new Error('Launcher is required');
        this.detach = this.api.attach((event: { type: string }) => {
            if (event.type === 'destroy') this.node.destroy();
        });
        director.once(Director.EVENT_AFTER_DRAW, this.ready);
    }
    onDestroy(): void {
        director.off(Director.EVENT_AFTER_DRAW, this.ready);
        this.detach?.();
        this.api?.released();
        this.api = undefined;
    }
}
