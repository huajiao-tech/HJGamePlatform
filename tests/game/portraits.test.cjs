const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const callbacks = new Map();
class UITransform { setContentSize() {} }
class Node {
    children = []; components = new Map(); active = true; destroyed = false;
    addChild(n) { this.children.push(n); }
    addComponent(T) { const c = new T(); c.node = this; this.components.set(T, c); return c; }
    getComponent(T) { return this.components.get(T); }
    setPosition() {}
    destroy() { this.destroyed = true; }
}
class Mask { static Type = { GRAPHICS_ELLIPSE: 1 }; }
class Sprite { static SizeMode = { CUSTOM: 1 }; }
class SpriteFrame { destroy() { this.destroyed = true; } }
class Texture2D { destroy() { this.destroyed = true; } }
class ImageAsset { refs = 0; addRef() { ++this.refs; } decRef() { --this.refs; } }
const cc = { Node, UITransform, Mask, Sprite, SpriteFrame, Texture2D, ImageAsset,
    assetManager: { loadRemote: (url, options, callback) => callbacks.set(url, callback) } };
const moduleValue = {exports:{}};
const js = ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts/PlayerPortraits.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
vm.runInNewContext(js,{module:moduleValue,exports:moduleValue.exports,require:()=>cc});
const parent=new Node(), portraits=new moduleValue.exports.PlayerPortraits(parent);
const show=(i,url)=>portraits.show(i,url,0,0,40,true);
show(0,'https://a'); show(0,'https://b');
const oldImage=new ImageAsset(); callbacks.get('https://a')(null,oldImage);
assert.equal(oldImage.refs,0); assert.equal(parent.children.length,0,'old occupant download must not create an avatar');
const image=new ImageAsset(); callbacks.get('https://b')(null,image);
assert.equal(show(0,'https://b'),true); assert.equal(image.refs,1);
assert.equal(show(0,''),false); assert.equal(image.refs,0,'leaving seat releases image ownership');
show(1,'https://c'); portraits.destroy();
const lateImage=new ImageAsset(); callbacks.get('https://c')(null,lateImage);
assert.equal(lateImage.refs,0); assert.equal(parent.children.length,1,'destroyed scene must reject late avatar creation');
assert.ok(parent.children[0].destroyed);
console.log('PASS portrait occupant changes, seat release and late-download teardown');
