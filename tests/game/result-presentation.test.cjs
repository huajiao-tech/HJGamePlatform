// Real presentation/portrait and component input methods; no device-rendering claim.
const assert = require('node:assert/strict'), { test } = require('node:test');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Color { fromHEX(hex) { this.hex = hex; return this; } }
class UITransform { setContentSize(width, height) { Object.assign(this, { width, height }); } }
class Label { static Overflow = { SHRINK: 2 }; }
class Sprite { static SizeMode = { CUSTOM: 2 }; }
class Mask { static Type = { GRAPHICS_ELLIPSE: 1 }; }
class SpriteFrame { destroy() {} }
class Texture2D { destroy() {} }
class ImageAsset { refs = 0; addRef() { this.refs++; } decRef() { this.refs--; } }
class Graphics { clears = 0; clear() { this.clears++; } rect(...rect) { this.rectangles ??= []; this.rectangles.push(rect); } roundRect() {} circle() {} moveTo() {} lineTo() {} close() {} fill() {} }
class Node {
    children = []; components = new Map(); active = true;
    constructor(name) { this.name = name; }
    addChild(child) { child.parent = this; this.children.push(child); }
    addComponent(Type) { const c = new Type(); c.node = this; this.components.set(Type, c); if (Type === Label) this.components.set(UITransform, new UITransform()); return c; }
    getComponent(Type) { return this.components.get(Type); }
    setPosition(x, y) { Object.assign(this, { x, y }); }
    destroy() { this.active = false; }
}
const downloads = [], cc = { Color, UITransform, Label, Sprite, Mask, SpriteFrame, Texture2D, ImageAsset, Graphics, Node,
    Component: class {}, _decorator: { ccclass: () => c => c }, sys: { isNative: true, os: 'Android' },
    KeyCode: { ESCAPE: 1, ENTER: 2, SPACE: 3 }, assetManager: { loadRemote(url, options, callback) { downloads.push({ url, callback }); } } };
const cache = {};
function load(name) {
    if (cache[name]) return cache[name];
    const module = { exports: {} };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'),
        { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true } }).outputText,
        { module, exports: module.exports, console, require: id => id === 'cc' ? cc : load(path.posix.normalize(path.posix.join(path.posix.dirname(name), id))) });
    return cache[name] = module.exports;
}
const { ResultPresentation } = load('ResultPresentation'), { ResultFlow } = load('ResultFlow');
const card = { matchId: 'm1', outcome: 'win', winner: 0, names: ['甲', '乙'], profiles: [{ avatarUrl: 'https://a/0.png' }, { avatarUrl: 'https://a/1.png' }] };
test('scalable win/loss/spectator layouts, no points row, fixed crowns above delayed avatars', () => {
    const scene = new ResultPresentation(new Node('Canvas'));
    for (const [w, h] of [[390, 844], [376, 360], [280, 210], [390, 610]]) {
        for (const [outcome, title] of [['win', '你赢了！'], ['loss', '你输了！'], ['spectator', '甲获胜']]) {
            scene.render({ ...card, outcome }, 7, w, h, outcome !== 'spectator');
            const s = Math.min(1, w / 390, h / 390);
            assert.equal(scene.title.string, title);
            assert.equal(scene.close.string, '关闭（7）');
            assert.equal(scene.hit((outcome === 'spectator' ? 0 : -79) * s, -101 * s), 'close');
            assert.equal(scene.hit(79 * s, -101 * s), outcome === 'spectator' ? '' : 'ready');
            assert.equal(scene.hit(0, 150 * s), '', 'mask does not dismiss');
            assert.equal(scene.names[0].string, '甲'); assert.equal(scene.names[1].string, '乙');
        }
    }
    const images = downloads.splice(0).map(d => { const image = new ImageAsset(); d.callback(null, image); return image; });
    scene.render(card, 6, 390, 844, true);
    const layer = scene.root.children.find(n => n.name === 'ResultPortraits');
    assert.equal(layer.children.length, 2);
    assert.ok(scene.root.children.indexOf(layer) < scene.root.children.indexOf(scene.crown.node));
    assert.equal(scene.root.children.some(n => /score|trophy|rank/i.test(n.name)), false);
    const clears = scene.ink.clears; scene.hide(); scene.render(card, 6, 390, 844, true);
    assert.equal(scene.ink.clears, clears + 1, 'reactivated Graphics are redrawn');
    scene.render({ ...card, profiles: [{ avatarUrl: 'https://a/new.png' }, null] }, 5, 390, 844, true);
    scene.destroy();
    const late = new ImageAsset(); downloads.pop().callback(null, late);
    assert.equal(late.refs, 0); assert.ok(images.every(i => i.refs === 0));
});
test('modal consumes pointer, fine aim and keyboard; ready checks stay false during finished transition', () => {
    const proto = load('EmbeddingProbe').EmbeddingProbe.prototype, c = Object.create(proto);
    const commands = [], f = new ResultFlow();
    const room = { id: 'room', matchId: 'm1', phase: 'finished', seats: ['a', 'b'], participants: ['a', 'b'], ready: [true, true],
        result: { matchId: 'm1', winner: 'a', loser: 'b', reason: 'resign' } };
    f.observe(room, 'b', 1, 1);
    Object.assign(c, { resultFlow: f, resultScene: new ResultPresentation(new Node('Canvas')), embeddedSDK: false, layout: { dragPower: true },
        meta: new Float64Array(20), held: new Set(), releasedBeforeReuse: new Set(), audio: { gesture() {}, playEffect() {}, aimWheel() {} },
        network: { room, seat: 1, connection: 'connected', busy: false, command(kind) { commands.push(kind); return Promise.resolve(); } },
        panel: '', readyScene: { root: { active: true }, hit() { throw new Error('input leaked'); } }, queueRedraw() {} });
    c.resultScene.render(f.card, 10, 390, 844, true);
    c.downAt({ p: { x: 0, y: 0 } }); assert.ok(f.card, 'mask consumed');
    c.moveAt({ p: { x: 80, y: 20 } }); assert.equal(c.fineAimAvailable(), false);
    c.keyDown({ keyCode: 100 }); assert.ok(f.card);
    c.downAt({ p: { x: 79, y: -101 } }); assert.equal(f.card, undefined); assert.equal(f.transition.pendingReady, true);
    assert.deepEqual(commands, [], 'noncaptain cannot rematch and cannot ready in finished');
    assert.equal(c.held.size, 0);
});
test('empty-room return button submits only an explicit join and waits for authoritative waiting', async () => {
    const c = Object.create(load('EmbeddingProbe').EmbeddingProbe.prototype), f = new ResultFlow(), commands = [];
    const room = { id: 'room', matchId: 'm1', phase: 'finished', seats: ['', ''], participants: ['a', 'b'], ready: [false, false],
        result: { matchId: 'm1', winner: 'a', loser: 'b', reason: 'resign' } };
    f.observe(room, 'viewer', -1, 1);
    const network = { room, seat: -1, connection: 'connected', busy: false, command(kind) {
        commands.push(kind); this.busy = true; return Promise.resolve();
    } };
    Object.assign(c, { resultFlow: f, network, embeddedSDK: false, sdkConfig: {}, core: { practice_fault: () => 0 },
        meta: new Float64Array(20), held: new Set(), releasedBeforeReuse: new Set(), audio: { gesture() {}, playEffect() {}, aimWheel() {} },
        readyScene: { root: { active: true }, hit: () => 'primary' }, queueRedraw() {} });
    c.closeResult(false);
    assert.deepEqual(commands, [], 'closing is local-only');
    assert.equal(c.readyState().primaryLabel, '加入新一局');
    c.downAt({ p: { x: 0, y: 0 } });
    c.downAt({ p: { x: 0, y: 0 } });
    assert.deepEqual(commands, ['join'], 'pending join blocks repeated input');
    await Promise.resolve(); network.busy = false;
    assert.equal(network.room.phase, 'finished', 'ACK cannot manufacture a waiting room');
    network.room = { ...room, matchId: 'm2', phase: 'waiting', seats: ['viewer', ''], participants: ['', ''], result: undefined };
    network.seat = 0; f.observe(network.room, 'viewer', 0, 2); c.pumpResults();
    assert.equal(c.readyState().primary, 'ready');
    assert.deepEqual(commands, ['join'], 'new occupant remains unready until their own action');
});

test('result veil covers the host while buttons keep the content transform', () => {
 const scene = new ResultPresentation(new Node('Canvas'));
 scene.setBackgroundViewport(440, 960, -17, 68);
 scene.render(card, 7, 320, 540, true);
 assert.deepEqual(scene.ink.rectangles.at(-1), [-237, -412, 440, 960]);
 const s=320/390;
 assert.equal(scene.hit(-79*s,-101*s),'close');
 assert.equal(scene.hit(79*s,-101*s),'ready');
 scene.setBackgroundViewport(960,440,25,-13);
 scene.render(card,7,320,540,true);
 assert.deepEqual(scene.ink.rectangles.at(-1),[-455,-233,960,440]);
 assert.equal(scene.hit(79*s,-101*s),'ready','resizing the veil does not move the button');
});
