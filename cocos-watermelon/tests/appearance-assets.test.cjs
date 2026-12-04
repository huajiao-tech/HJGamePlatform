const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Exercise the Cocos adapter's I/O boundary without requiring a GPU in Node.
function adapter() {
  const requests = [], timers = new Map(), destroyed = [], xhrs = [];
  let timerId = 0;
  class Asset { constructor() { this.refs = 0; } addRef() { this.refs++; } decRef() { this.refs--; } }
  class ImageAsset extends Asset { constructor(width = 384, height = 384) { super(); this.width = width; this.height = height; } }
  class JsonAsset extends Asset { constructor(json) { super(); this.json = json; } }
  class Texture2D { static WrapMode = {CLAMP_TO_EDGE: 2}; setWrapMode(s,t) { this.wrap = [s,t]; } destroy() { destroyed.push('texture'); } }
  class SpriteFrame { destroy() { destroyed.push('frame'); } }
  class Rect { constructor(x,y,width,height) { Object.assign(this,{x,y,width,height}); } }
  class Size { constructor(width,height) { Object.assign(this,{width,height}); } }
  class XHR {
    constructor() { throw Error('HTTP appearance request forbidden'); }
    open(method, url, async) { this.method = method; this.url = url; this.async = async; }
    send() { this.sent = true; }
  }
  const cc = { Asset, ImageAsset, JsonAsset, Texture2D, SpriteFrame, Rect, Size,
    resources: { load(path, type, done) { requests.push({ kind: 'resource', path, type, done }); } },
    assetManager: { loadRemote() { throw Error('remote appearance request forbidden'); } },
  };
  cc.assetManager.getBundle = name => ({load(path,type,done) {requests.push({kind:'bundle',name,path,type,done});}});
  const resourceApi = {};
  const resourceCode = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../assets/scripts/game/GameResources.ts'), 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  new Function('require', 'exports', resourceCode)(() => cc, resourceApi);
  const file = path.join(__dirname, '../assets/scripts/game/CocosAppearance.ts');
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2015 } }).outputText;
  const api = {};
  const layout = {}, fixed = {};
  for (const [name,target] of [['FruitAtlasLayout',layout],['FixedAppearance',fixed]])
    new Function('exports',ts.transpileModule(fs.readFileSync(path.join(__dirname,`../assets/scripts/game/${name}.ts`),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(target);
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'XMLHttpRequest', code)(
    id => id === 'cc' ? cc : id.includes('GameResources') ? resourceApi : id.includes('FruitAtlasLayout') ? layout : {}, api,
    fn => { timers.set(++timerId, fn); return timerId; }, id => timers.delete(id), XHR,
  );
  return { ...api, ...fixed, layout, cc, requests, timers, destroyed, xhrs };
}

test('bundled images load without remote requests and release exactly their owned resources', async () => {
  const a = adapter();
  const local = a.loadAppearanceImage('appearance/garden/fruit-0');
  const image = new a.cc.ImageAsset(); a.requests[0].done(null, image);
  const lease = await local;
  assert.equal(a.requests[0].path, 'appearance/garden/fruit-0'); assert.equal(image.refs, 1);
  lease.release(); lease.release(); assert.equal(image.refs, 0);
  assert.deepEqual(a.destroyed, ['frame', 'texture']); assert.equal(a.timers.size, 0);

});

test('a Runtime game loads from its own bundle rather than the standalone resources bundle',async()=>{
 global.cocosGameRuntime={context:()=>({bundleName:'watermelon'})};
 try {
  const a=adapter(),pending=a.loadAppearanceImage('appearance/garden/fruit-0');
  assert.equal(a.requests[0].kind,'bundle');assert.equal(a.requests[0].name,'watermelon');
  assert.equal(a.requests[0].path,'resources/appearance/garden/fruit-0');
  const image=new a.cc.ImageAsset();a.requests[0].done(null,image);(await pending).release();assert.equal(image.refs,0);
 } finally {delete global.cocosGameRuntime;}
});

test('image timeout rejects, while a late successful callback releases its reference', async () => {
  const a = adapter(), pending = a.loadAppearanceImage('appearance/garden/late');
  const rejected = assert.rejects(pending, /timed out/);
  [...a.timers.values()][0](); await rejected;
  const late = new a.cc.ImageAsset(); a.requests[0].done(null, late);
  assert.equal(late.refs, 0); assert.equal(a.destroyed.length, 0);
});

test('failed decode and oversized image reject without leaking image references or creating textures', async () => {
  const a = adapter();
  const failed = a.loadAppearanceImage('appearance/garden/missing');
  const rejected = assert.rejects(failed, /decode/); a.requests[0].done(Error('decode'), null); await rejected;
  for (const dimensions of [[0, 256], [2049, 256], [256, 2049]]) {
    const pending = a.loadAppearanceImage('appearance/garden/huge');
    const image = new a.cc.ImageAsset(...dimensions); a.requests.at(-1).done(null, image);
    await assert.rejects(pending, /dimensions/); assert.equal(image.refs, 0);
  }
  assert.equal(a.destroyed.length, 0); assert.equal(a.timers.size, 0);
});

test('all eleven fruit frames share one texture and preserve their exact source rectangles', async () => {
  const a=adapter(),load=a.createAppearanceImageLoader();
  const pending=Array.from({length:11},(_,i)=>load(`appearance/garden/fruit-${i}`));
  assert.equal(a.requests.length,1);assert.equal(a.requests[0].path,a.layout.FRUIT_ATLAS_RESOURCE);
  const image=new a.cc.ImageAsset(a.layout.FRUIT_ATLAS_WIDTH,a.layout.FRUIT_ATLAS_HEIGHT);a.requests[0].done(null,image);
  const leases=await Promise.all(pending),texture=leases[0].value.texture;
  assert.equal(image.refs,1);assert.deepEqual(texture.wrap,[2,2]);
  for(let i=0;i<11;i++) {
    const frame=leases[i].value;assert.equal(frame.texture,texture);
    assert.deepEqual([frame.rect.x,frame.rect.y,frame.rect.width,frame.rect.height],a.layout.FRUIT_ATLAS_RECTS[i]);
    assert.deepEqual([frame.originalSize.width,frame.originalSize.height],[384,384]);
  }
  for(const lease of leases.slice(0,10))lease.release();assert.equal(image.refs,1);assert.equal(a.destroyed.filter(s=>s==='texture').length,0);
  leases[10].release();leases[10].release();assert.equal(image.refs,0);
  assert.equal(a.destroyed.filter(s=>s==='frame').length,11);assert.equal(a.destroyed.filter(s=>s==='texture').length,1);
});

test('separate appearance owners never share late atlas state', async () => {
  const a=adapter(),old=a.createAppearanceImageLoader(),next=a.createAppearanceImageLoader();
  const first=old('appearance/garden/fruit-0'),second=next('appearance/garden/fruit-0');
  assert.equal(a.requests.length,2);
  const image=()=>new a.cc.ImageAsset(a.layout.FRUIT_ATLAS_WIDTH,a.layout.FRUIT_ATLAS_HEIGHT);
  const newer=image();a.requests[1].done(null,newer);const lease2=await second;
  const older=image();a.requests[0].done(null,older);const lease1=await first;
  assert.notEqual(lease1.value.texture,lease2.value.texture);lease1.release();assert.equal(newer.refs,1);lease2.release();assert.equal(newer.refs,0);
});

test('invalid and timed-out atlases fail the complete appearance, release late results, and allow retry', async () => {
  const a=adapter(),load=a.createAppearanceImageLoader();
  const bad=load('appearance/garden/fruit-0'),reject=assert.rejects(bad,/dimensions/),wrong=new a.cc.ImageAsset(384,384);
  a.requests[0].done(null,wrong);await reject;assert.equal(wrong.refs,0);
  const late=load('appearance/garden/fruit-1'),timeout=assert.rejects(late,/timed out/);[...a.timers.values()][0]();await timeout;
  const image=new a.cc.ImageAsset(a.layout.FRUIT_ATLAS_WIDTH,a.layout.FRUIT_ATLAS_HEIGHT);a.requests[1].done(null,image);assert.equal(image.refs,0);
  const retry=load('appearance/garden/fruit-2');assert.equal(a.requests.length,3);a.requests[2].done(null,image);(await retry).release();assert.equal(image.refs,0);
});

test('destroying a complete appearance during atlas loading releases all thirteen slots and three textures', async () => {
  const a=adapter(),appearance=new a.FixedAppearance(a.createAppearanceImageLoader()),pending=appearance.load();
  assert.equal(a.requests.length,3);
  appearance.dispose();
  const images=a.requests.map(request=>new a.cc.ImageAsset(...(request.path===a.layout.FRUIT_ATLAS_RESOURCE?[a.layout.FRUIT_ATLAS_WIDTH,a.layout.FRUIT_ATLAS_HEIGHT]:[720,1280])));
  a.requests.forEach((request,i)=>request.done(null,images[i]));
  assert.equal(await pending,false);assert.equal(appearance.assets.size,0);assert.ok(images.every(image=>image.refs===0));
  assert.equal(a.destroyed.filter(s=>s==='texture').length,3);assert.equal(a.destroyed.filter(s=>s==='frame').length,13);
});

test('a failed background releases the shared atlas before a whole-set retry', async () => {
  const a=adapter(),appearance=new a.FixedAppearance(a.createAppearanceImageLoader());
  const pending=appearance.load(),failed=assert.rejects(pending,/background/);
  a.requests[0].done(null,new a.cc.ImageAsset(a.layout.FRUIT_ATLAS_WIDTH,a.layout.FRUIT_ATLAS_HEIGHT));
  a.requests[1].done(Error('background'),null);a.requests[2].done(null,new a.cc.ImageAsset(650,808));await failed;
  assert.equal(appearance.assets.size,0);assert.equal(a.destroyed.filter(s=>s==='texture').length,2);
  const retry=appearance.load();assert.equal(a.requests.length,6);
  a.requests.slice(3).forEach(request=>request.done(null,new a.cc.ImageAsset(...(request.path===a.layout.FRUIT_ATLAS_RESOURCE?[a.layout.FRUIT_ATLAS_WIDTH,a.layout.FRUIT_ATLAS_HEIGHT]:[720,1280]))));
  assert.equal(await retry,true);assert.equal(appearance.assets.size,13);appearance.dispose();
});
