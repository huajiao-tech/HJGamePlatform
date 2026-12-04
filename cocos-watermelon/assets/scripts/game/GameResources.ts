import { Asset, assetManager, Constructor, resources } from "cc";

/** hjgame packs resources inside the one game Bundle; standalone Creator uses resources. */
export function loadGameResource<T extends Asset>(path: string, type: Constructor<T>, done: (error: Error | null, asset: T) => void): void {
  const bundleName = (globalThis as any).cocosGameRuntime?.context().bundleName;
  if (!bundleName || bundleName === 'resources') { resources.load(path, type, done); return; }
  const bundle = assetManager.getBundle(bundleName);
  if (!bundle) { done(Error("游戏资源包尚未加载"), null as unknown as T); return; }
  bundle.load(`resources/${path}`, type, done);
}
