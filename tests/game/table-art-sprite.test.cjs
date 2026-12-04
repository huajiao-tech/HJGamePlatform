const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'game/node_modules/typescript'));
let completed, loads = 0, backgrounds = 0, tables = 0;
const resource = {gameResources: {load(p, type, cb) { assert.equal(p, 'table3/table3-art/spriteFrame'); loads++; completed = cb; }}};
const art = {drawTableBackground() { backgrounds++; }, drawTable() { tables++; }};
const cc = {_decorator: {ccclass: () => c => c}, Component: class {}, Vec3: class {}, Color: class {}, UITransform: class {}, SpriteFrame: class {}, sys: {isNative: false}};
const noop = () => {};
Object.assign(cc, {view: {off: noop}, Node: {EventType: {}}, game: {off: noop}, Game: {}, input: {off: noop}, Input: {EventType: {}}});
const layoutModule = {exports: {}};
const transpile = name => ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'), {compilerOptions: {target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true}}).outputText;
vm.runInNewContext(transpile('GameLayout'), {module: layoutModule, exports: layoutModule.exports});
const artworkModule = {exports: {}};
vm.runInNewContext(transpile('TableArtworkGeometry'), {module: artworkModule, exports: artworkModule.exports});
const m = {exports: {}};
vm.runInNewContext(transpile('EmbeddingProbe'), {module: m, exports: m.exports, console, require: id => id === 'cc' ? cc : id === './GameLayout' ? layoutModule.exports : id === './TableArtworkGeometry' ? artworkModule.exports : id === './TableArt' ? art : id === './GameResources' ? resource : {}});
const proto = m.exports.EmbeddingProbe.prototype;
let size;
const sprite = {node: {setPosition() {}, active: false, getComponent: () => ({setContentSize(w, h) { size = [w, h]; }})}};
const c = Object.assign(Object.create(proto), {isValid: true, cleaned: false, tableArtSprite: sprite, tableGeometry: new Float64Array([3]), backdrop: {}, backdropKey: ''});
const draw = (w = 290) => c.drawBackdrop(w, w * 2, 8.7, 390, 844, true, -72, 13);
draw(); assert.equal(tables, 1); assert.equal(sprite.node.active, false);
c.loadTableArtwork(); assert.equal(loads, 1);
completed(new Error('missing'), undefined); draw(); assert.equal(tables, 1, 'failed load preserves the existing geometry drawing');
c.loadTableArtwork(); let refs = 0;
const frame = {addRef() { refs++; }, decRef() { refs--; }};
completed(null, frame); assert.equal(refs, 1); assert.equal(sprite.spriteFrame, frame);
draw(); assert.equal(backgrounds, 1, 'loaded table paints only the surrounding room behind the image'); assert.equal(sprite.node.active, true);
assert.deepEqual(size, [362, 652]); draw(); assert.equal(backgrounds, 1, 'unchanged redraw uses cache');
for (const w of [145, 216, 250, 290]) {
 draw(w);
 const scale = size[0] / 1448;
 assert(Math.abs(size[1] / 2608 - scale) < 1e-12, 'uniform scale');
 assert(Math.abs(1160 * scale - w) < 1e-10, 'cloth pixel rectangle matches physics width');
 assert(Math.abs(144 * scale - (size[0] - w) / 2) < 1e-10, 'rail inset remains centered');
}
c.tableGeometry[0] = 2; draw(); assert.equal(sprite.node.active, false); assert.equal(tables, 2);
c.tableGeometry[0] = 4; draw(); assert.equal(sprite.node.active, true, 'table 4 uses the shared artwork');
draw(250); assert(Math.abs(size[0] / 1448 - size[1] / 2608) < 1e-12);
c.tableGeometry[0] = 3; draw(); assert.equal(sprite.node.active, true);
c.loadTableArtwork();
Object.assign(c, {
 discovery: {cancel: noop}, clearResults: noop, stopOperationSession: noop,
 node: {off: noop}, audio: {destroy: noop}, discardPointer: noop, unschedule: noop, cancelInput: noop,
});
cc.sys.isNative = true;
c.cleanup();
assert.equal(sprite.spriteFrame, null, 'destroy detaches the displayed frame');
assert.equal(refs, 0, 'destroy releases the retained frame');
assert.equal(c.tableArtFrame, undefined);
c.cleanup(); assert.equal(refs, 0, 'cleanup is idempotent');
completed(null, frame); assert.equal(refs, 0, 'late completion after destroy cannot retain an asset');
const png = fs.readFileSync(path.join(root, 'game/assets/resources/table3/table3-art.png'));
assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1448, 2608]); assert.equal(png[25], 6, 'RGBA PNG');
const meta = JSON.parse(fs.readFileSync(path.join(root, 'game/assets/resources/table3/table3-art.png.meta')));
assert.equal(meta.uuid, '987654be-1684-4c02-a0b5-386485cb9052');
const u = meta.subMetas.f9941.userData;
assert.equal(u.trimType, 'none'); assert.equal(u.packable, false);
assert.deepEqual([u.width, u.height, u.rawWidth, u.rawHeight], [1448, 2608, 1448, 2608]);
// Independent screenshot-regression points in the actual PNG, not circles
// generated from the physics constants. All six black centres must now drop.
const zlib = require('node:zlib'), chunks = [];
for (let at = 8; at < png.length;) {
 const size = png.readUInt32BE(at);
 if (png.toString('ascii', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + size));
 at += size + 12;
}
const raw = zlib.inflateSync(Buffer.concat(chunks)), stride = 1448 * 4;
let previous = Buffer.alloc(stride), at = 0;
const points = new Map([[154, [[154,4],[1294,5]]], [1304, [[132,2],[1316,3]]], [2454, [[154,0],[1294,1]]]]);
for (let y = 0; y <= 2454; y++) {
 const filter = raw[at++], row = Buffer.from(raw.subarray(at, at + stride)); at += stride;
 for (let x = 0; x < stride; x++) {
  const a = x < 4 ? 0 : row[x - 4], b = previous[x], c = x < 4 ? 0 : previous[x - 4], p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  const delta = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a+b)/2) : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  row[x] = (row[x] + delta) & 255;
 }
 for (const [x] of points.get(y) ?? []) {
  assert(Math.max(...row.subarray(x * 4, x * 4 + 3)) < 40, `PNG point ${x},${y} is visibly black`);
 }
 previous = row;
}
console.log('PASS table artwork: load/failure/late completion, redraw cache, table selection, uniform cloth mapping, PNG and preserved UUID');
