import { Asset, AssetManager, resources } from 'cc';

/** Only the lookup root changes. Web and the unchanged embedded baseline retain
 * Cocos resources; dynamic sessions use their verified, version-pinned Bundle. */
export const gameResources = {
    load<T extends Asset>(path: string, type: new () => T, completed: (error: Error | null, asset: T) => void): void {
        const bundle = (globalThis as typeof globalThis & { hjGameBundle?: AssetManager.Bundle }).hjGameBundle;
        if (bundle) bundle.load(`resources/${path}`, type, completed);
        else resources.load(path, type, completed);
    },
};
