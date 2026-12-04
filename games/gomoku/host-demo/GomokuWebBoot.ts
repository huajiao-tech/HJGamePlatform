import { _decorator, assetManager, Component, director } from 'cc';
const { ccclass } = _decorator;
/** H5-only entry; the production game remains an independently loadable Bundle. */
@ccclass('GomokuWebBoot')
export class GomokuWebBoot extends Component {
    onLoad(): void {
        assetManager.loadBundle('gomoku',(error,bundle)=>{
            if(error || !bundle) { console.error('gomoku_bundle_load_failed'); return; }
            (globalThis as any).hjGameBundle=bundle;
            bundle.loadScene('Gomoku',(sceneError,scene)=>{
                if(sceneError || !scene) { console.error('gomoku_scene_load_failed'); return; }
                director.runScene(scene);
            });
        });
    }
}
