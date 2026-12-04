import { loadGameResource } from "./GameResources";
import { assetManager, Asset, ImageAsset, Rect, Size, SpriteFrame, Texture2D } from "cc";
import { AppearanceLease } from "./FixedAppearance";
import { FRUIT_ATLAS_HEIGHT, FRUIT_ATLAS_RECTS, FRUIT_ATLAS_RESOURCE, FRUIT_ATLAS_WIDTH } from "./FruitAtlasLayout";

const TIMEOUT_MS = 12000;
/** A late callback still releases its asset; switching or destroying a scene cannot leak it. */
function retained<T extends Asset>(start: (done: (error: Error | null, asset: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => { settled = true; reject(Error("Bundled appearance resource timed out")); }, TIMEOUT_MS);
    const done = (error: Error | null, asset: T): void => {
      if (asset) asset.addRef();
      if (settled) { if (asset) asset.decRef(); return; }
      settled = true; clearTimeout(timer);
      if (error || !asset) { if (asset) asset.decRef(); reject(error || Error("Missing bundled appearance resource")); }
      else resolve(asset);
    };
    try { start(done); }
    catch (error) { settled = true; clearTimeout(timer); reject(error); }
  });
}
export async function loadAppearanceImage(path: string): Promise<AppearanceLease<SpriteFrame>> {
  const image = await retained<ImageAsset>(done => loadGameResource(path, ImageAsset, done));
  if (image.width < 1 || image.height < 1 || image.width > 2048 || image.height > 2048 || path.includes("/fruit-") && image.width !== image.height) {
    image.decRef(); throw Error("Bundled image dimensions are invalid");
  }
  return imageLease(image);
}

/** One loader per appearance owner; late results never populate another scene. */
export function createAppearanceImageLoader(): (path: string) => Promise<AppearanceLease<SpriteFrame>> {
  let atlas: Promise<FruitAtlas> | undefined;
  return async path => {
    const fruit = /^appearance\/garden\/fruit-(\d+)$/.exec(path);
    if (!fruit) return loadAppearanceImage(path);
    const level = Number(fruit[1]);
    if (!Number.isSafeInteger(level) || !FRUIT_ATLAS_RECTS[level]) throw Error("Invalid fruit appearance level");
    if (!atlas) {
      const pending = loadFruitAtlas(() => { if (atlas === pending) atlas = undefined; });
      atlas = pending;
      void pending.catch(() => { if (atlas === pending) atlas = undefined; });
    }
    return (await atlas).acquire(level);
  };
}

interface FruitAtlas { acquire(level: number): AppearanceLease<SpriteFrame>; }
async function loadFruitAtlas(onEmpty: () => void): Promise<FruitAtlas> {
  const image = await retained<ImageAsset>(done => loadGameResource(FRUIT_ATLAS_RESOURCE, ImageAsset, done));
  if (image.width !== FRUIT_ATLAS_WIDTH || image.height !== FRUIT_ATLAS_HEIGHT) {
    image.decRef(); throw Error("Fruit atlas dimensions are invalid");
  }
  const texture = new Texture2D();
  try {
    texture.setWrapMode(Texture2D.WrapMode.CLAMP_TO_EDGE, Texture2D.WrapMode.CLAMP_TO_EDGE);
    texture.image = image;
  } catch (error) { texture.destroy(); image.decRef(); throw error; }
  let users = 0;
  return { acquire(level) {
    const [x, y, width, height] = FRUIT_ATLAS_RECTS[level];
    const frame = new SpriteFrame(); frame.texture = texture;
    frame.rect = new Rect(x, y, width, height); frame.originalSize = new Size(width, height);
    users++;
    let released = false;
    return { value: frame, release() {
      if (released) return;
      released = true; frame.destroy();
      if (--users === 0) { texture.destroy(); image.decRef(); onEmpty(); }
    } };
  } };
}
/** Identity portraits use Cocos networking; game artwork remains in the ZIP. */
export async function loadPortraitImage(url: string): Promise<AppearanceLease<SpriteFrame>> {
  if (!url.startsWith("https://")) throw Error("Invalid portrait URL");
  const image = await retained<ImageAsset>(done => assetManager.loadRemote<ImageAsset>(url, { ext: ".png" }, done));
  if (image.width < 1 || image.height < 1 || image.width > 2048 || image.height > 2048) {
    image.decRef(); throw Error("Invalid portrait dimensions");
  }
  return imageLease(image);
}
function imageLease(image: ImageAsset): AppearanceLease<SpriteFrame> {
  const texture = new Texture2D(); texture.image = image;
  const frame = new SpriteFrame(); frame.texture = texture;
  let released = false;
  return { value: frame, release() {
    if (released) return;
    released = true; frame.destroy(); texture.destroy(); image.decRef();
  } };
}
