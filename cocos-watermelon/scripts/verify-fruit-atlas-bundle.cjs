// Verify the delivered independent Bundle, not a second compilation of its TS source.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), ts = require('typescript');
const { decodeRGBA8 } = require('./export-fruit-atlas.cjs');

async function verifyFruitAtlasBundle(root) {
  const source = path.resolve(__dirname, '../assets/resources/appearance/garden/fruits-atlas.png');
  const uuid = JSON.parse(fs.readFileSync(source + '.meta')).uuid;
  const compact = uuid.slice(0, 2) + Buffer.from(uuid.replace(/-/g, '').slice(2), 'hex').toString('base64');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'cc.config.json')));
  const key = Object.keys(config.paths).find(key => {
    const entry = config.paths[key], type = typeof entry[1] === 'number' ? config.types[entry[1]] : entry[1];
    return entry[0] === 'resources/appearance/garden/fruits-atlas' && type === 'cc.ImageAsset';
  });
  assert.notEqual(key, undefined, 'Fruit atlas ImageAsset binding missing');
  assert.ok([uuid, compact].includes(config.uuids?.[Number(key)] ?? key), 'Fruit atlas UUID differs');
  const native = path.join(root, 'native', uuid.slice(0, 2));
  const file = fs.readdirSync(native).find(file => file.startsWith(uuid + '.') && file.endsWith('.png'));
  assert.ok(file, 'Delivered fruit atlas PNG missing');
  assert.deepEqual(fs.readFileSync(path.join(native, file)), fs.readFileSync(source), 'Delivered atlas pixels differ');
  const png = decodeRGBA8(fs.readFileSync(source));
  const code = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  const ast = ts.createSourceFile('index.js', code, ts.ScriptTarget.Latest, true), modules = new Map();
  assert.equal(ast.parseDiagnostics.length, 0);
  const requests = [], textures = [], frames = [], timers = new Map(); let timer = 0;
  class ImageAsset { constructor() { this.width = png.width; this.height = png.height; this.refs = 0; } addRef() { this.refs++; } decRef() { this.refs--; } }
  class Texture2D { static WrapMode = { CLAMP_TO_EDGE: 2 }; constructor() { textures.push(this); } setWrapMode(s, t) { this.wrap = [s, t]; } destroy() { this.destroyed = true; } }
  class SpriteFrame { constructor() { frames.push(this); } destroy() { this.destroyed = true; } }
  class Rect { constructor(x, y, width, height) { Object.assign(this, { x, y, width, height }); } }
  class Size { constructor(width, height) { Object.assign(this, { width, height }); } }
  const cc = { ImageAsset, Texture2D, SpriteFrame, Rect, Size, cclegacy: { _RF: { push() {}, pop() {} } } };
  const context = vm.createContext({ System: { register(id, deps, factory) { modules.set(id, { deps, factory }); } },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); } });
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(ast) === 'System' && node.expression.name.text === 'register' && ts.isStringLiteral(node.arguments[0])) {
      vm.runInContext(node.getText(ast), context, { timeout: 2000 }); return;
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const cache = new Map(), stubs = { cc, './GameResources.ts': { loadGameResource(resource, Type, done) { requests.push({ resource, Type, done }); } } };
  function load(name) {
    if (stubs[name]) return stubs[name];
    const id = 'chunks:///_virtual/' + name.replace(/^\.\//, '');
    assert.ok(/\/(?:CocosAppearance|FruitAtlasLayout)\.ts$/.test(id), 'Unexpected dependency ' + id);
    if (cache.has(id)) return cache.get(id);
    const entry = modules.get(id); assert.ok(entry, 'Missing compiled module ' + id);
    const result = {}; cache.set(id, result);
    const module = entry.factory((key, value) => { if (typeof key === 'object') Object.assign(result, key); else result[key] = value; return value; });
    entry.deps.forEach((dependency, i) => module.setters[i]?.(load(dependency))); module.execute(); return result;
  }
  const loader = load('./CocosAppearance.ts').createAppearanceImageLoader();
  const pending = Array.from({ length: 11 }, (_, level) => loader('appearance/garden/fruit-' + level));
  assert.equal(requests.length, 1); assert.equal(requests[0].resource, 'appearance/garden/fruits-atlas');
  const image = new ImageAsset(); requests[0].done(null, image);
  const leases = await Promise.all(pending);
  assert.equal(textures.length, 1); assert.equal(frames.length, 11); assert.equal(image.refs, 1);
  for (let level = 0; level < leases.length; level++) {
    const frame = leases[level].value, rect = frame.rect;
    assert.equal(frame.texture, textures[0]); assert.deepEqual([rect.x, rect.y, rect.width, rect.height], [level % 4 * 388 + 2, Math.floor(level / 4) * 388 + 2, 384, 384]);
  }
  leases.slice(0, 10).forEach(lease => lease.release()); assert.equal(textures[0].destroyed, undefined);
  leases[10].release(); assert.equal(textures[0].destroyed, true); assert.equal(image.refs, 0); assert.equal(timers.size, 0);
  return { fruitAtlas: `${png.width}x${png.height}`, fruits: 11, textures: 1, compiledLoader: 'passed', deliveredPixels: 'identical', release: 'passed' };
}
module.exports = { verifyFruitAtlasBundle };
if (require.main === module) verifyFruitAtlasBundle(path.resolve(process.argv[2])).then(report => console.log(JSON.stringify(report)), error => { console.error(error); process.exitCode = 1; });
