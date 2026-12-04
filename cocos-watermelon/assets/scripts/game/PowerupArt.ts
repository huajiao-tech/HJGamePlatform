import { loadGameResource } from "./GameResources";
import { ImageAsset, Layers, Node, Rect, resources, Size, Sprite, SpriteFrame, Texture2D, UITransform } from "cc";
import { scorePulseScale } from "./PowerupVisualState";
import { POWERUP_ATLAS_LAYOUT } from "./PowerupAtlasLayout";

/** One retained texture shared by every tool, praise word and number glyph. */
export class PowerupArt {
  private readonly texture = new Texture2D();
  private readonly frames = new Map<string, SpriteFrame>();
  private released = false;
  private constructor(private readonly image: ImageAsset) {
    this.texture.image = image;
    for (const name of Object.keys(POWERUP_ATLAS_LAYOUT)) {
      const [x, y, width, height] = POWERUP_ATLAS_LAYOUT[name];
      const frame = new SpriteFrame(); frame.texture = this.texture; frame.rect = new Rect(x, y, width, height); frame.originalSize = new Size(width, height);
      this.frames.set(name, frame);
    }
  }
  static load(): Promise<PowerupArt> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { settled = true; reject(Error("游戏界面资源加载超时")); }, 12000);
      loadGameResource("ui/powerup-atlas", ImageAsset, (error, image) => {
        if (image) image.addRef();
        if (settled) { image?.decRef(); return; }
        settled = true; clearTimeout(timer);
        if (error || !image) { image?.decRef(); reject(error || Error("缺少游戏界面资源")); return; }
        if (image.width !== 1024 || image.height !== 1024) { image.decRef(); reject(Error("游戏图集尺寸不正确")); return; }
        resolve(new PowerupArt(image));
      });
    });
  }
  frame(name: string): SpriteFrame | null { return this.frames.get(name.toLowerCase()) || null; }
  release(): void {
    if (this.released) return; this.released = true;
    for (const frame of this.frames.values()) frame.destroy();
    this.frames.clear(); this.texture.destroy(); this.image.decRef();
  }
}

/** Preallocated sprites: changing a score only swaps shared frames and positions. */
export class BitmapNumber {
  readonly node: Node;
  private readonly glyphs: Sprite[] = [];
  private art: PowerupArt | null = null;
  private text = "";
  private pulse = 0;
  constructor(parent: Node, readonly height: number, capacity = 17) {
    this.node = new Node("CartoonNumber"); this.node.layer = Layers.Enum.UI_2D; this.node.setParent(parent);
    this.node.addComponent(UITransform).setContentSize(height * capacity * .64, height);
    for (let i = 0; i < capacity; i++) {
      const child = new Node("Glyph"); child.layer = Layers.Enum.UI_2D; child.setParent(this.node);
      child.addComponent(UITransform).setContentSize(height * 88 / 120, height);
      const glyph = child.addComponent(Sprite); glyph.sizeMode = Sprite.SizeMode.CUSTOM; glyph.trim = false;
      child.active = false; this.glyphs.push(glyph);
    }
  }
  setArt(art: PowerupArt): void { this.art = art; const text = this.text; this.text = ""; this.setText(text); }
  advance(dt: number): void {
    if (this.pulse <= 0) return;
    this.pulse = Math.max(0, this.pulse - (Number.isFinite(dt) ? Math.max(0, dt) : 0));
    const scale = scorePulseScale(this.pulse); this.node.setScale(scale, scale, 1);
  }
  setText(text: string): void {
    if (this.text === text) return;
    if (this.text && text) this.pulse = .22;
    this.text = text;
    // Creator 3.8.8 assumes spread operands are arrays; string spread becomes
    // [].concat(text). Split explicitly so every lookup is a single atlas glyph.
    const chars = text.split("").filter(char => /[0-9+]/.test(char)).slice(0, this.glyphs.length);
    const advance = this.height * .58;
    for (let i = 0; i < this.glyphs.length; i++) {
      const glyph = this.glyphs[i], visible = !!this.art && i < chars.length;
      glyph.node.active = visible;
      if (visible) { glyph.spriteFrame = this.art!.frame(chars[i]); glyph.node.setPosition((i - (chars.length - 1) / 2) * advance, 0); }
    }
  }
}
