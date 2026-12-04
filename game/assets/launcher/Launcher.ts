import { _decorator, assetManager, AssetManager, Component, Director, director, sys, AudioSource, AudioClip } from 'cc';
import { LauncherProtocol, RuntimeApi } from './LauncherProtocol';

type RuntimeGlobal = typeof globalThis & {
    hjGameSetCocosAudio?: (enabled: boolean, volume: number, paused: boolean) => void;
    hjGameNativeHost?: (method: string, payload: string) => string | void;
    hjGameRuntimeEpoch?: number;
    hjGameHostJson?: (json: string) => void;
    cocosGameRuntime?: RuntimeApi;
    hjGameBundle?: AssetManager.Bundle;
};
const { ccclass } = _decorator;

/** Fixed, host-neutral Launcher. This node has no Canvas/camera or game resources. */
@ccclass('Launcher')
export class Launcher extends Component {
    onLoad(): void {
        const globals = globalThis as RuntimeGlobal;
        if (!globals.hjGameNativeHost || !Number.isSafeInteger(globals.hjGameRuntimeEpoch)) throw new Error('Native Launcher bridge is unavailable');
        if (sys.isNative && (!AudioSource || !AudioClip)) throw new Error("Cocos audio module is unavailable");
        director.addPersistRootNode(this.node);
        const native = globals.hjGameNativeHost;
        const epoch = globals.hjGameRuntimeEpoch;
        const protocol = new LauncherProtocol({
            audio: value => globals.hjGameSetCocosAudio?.(value.enabled, value.volume, value.paused),
            send: (type, value) => native(type, JSON.stringify({ ...value, runtimeEpoch: epoch })),
            installApi: api => { globals.cocosGameRuntime = api; },
            load: (context, cancelled, completed) => {
                let finished = false;
                let queuedLaunch: (() => void) | undefined;
                const finish = (error?: Error): void => {
                    if (finished) return;
                    finished = true;
                    if (queuedLaunch) director.off(Director.EVENT_END_FRAME, queuedLaunch);
                    queuedLaunch = undefined;
                    completed(error);
                };
                // Cocos recognizes a bare local path only under its writable
                // Documents directory on iOS. Our verified private cache lives
                // in Application Support. Use its supported file:// transport;
                // keep the validated context/audio root as a real filesystem path.
                const location = sys.os === sys.OS.IOS ? `file://${context.bundleRoot}` : context.bundleRoot;
                assetManager.loadBundle(location, (error, bundle) => {
                    if (finished) return;
                    if (error || !bundle) { finish(error || new Error('Missing Bundle')); return; }
                    if (cancelled()) { finish(); return; }
                    if (bundle.name !== context.bundleName) { finish(new Error('Bundle name mismatch')); return; }
                    globals.hjGameBundle = bundle;
                    bundle.loadScene(context.entryScene, (sceneError, scene) => {
                        if (finished) return;
                        if (sceneError || !scene) { finish(sceneError || new Error('Missing scene')); return; }
                        if (cancelled()) { finish(); return; }
                        // Own the same END_FRAME boundary as Director.runScene,
                        // so cancellation can remove it after Surface detachment.
                        // Native reset must not wait for a frame that cannot run.
                        queuedLaunch = (): void => {
                            queuedLaunch = undefined;
                            if (finished) return;
                            if (cancelled()) { finish(); return; }
                            try { director.runSceneImmediate(scene, undefined, () => finish()); }
                            catch { finish(new Error('Scene activation failed')); }
                        };
                        director.once(Director.EVENT_END_FRAME, queuedLaunch);
                    });
                });
                return (): void => {
                    if (!queuedLaunch || finished) return;
                    // Asset callbacks still in flight are joined by their real
                    // completion; only an activation that has not begun is canceled.
                    finish();
                };
            },
        });
        globals.hjGameHostJson = json => protocol.receive(json);
        native('launcherReady', JSON.stringify({ protocolVersion: 1, runtimeEpoch: epoch }));
    }
}
