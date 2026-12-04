// Ready screen hit regions, viewport scaling and late resource callbacks.
// Graphics is doubled here; device rendering is covered by native verification.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));

class Color { fromHEX(hex) { this.hex = hex; return this; } }
class UITransform { setContentSize(width, height) { this.width = width; this.height = height; } }
class Label { static Overflow = { SHRINK: 2 }; }
class Sprite { static SizeMode = { CUSTOM: 2 }; spriteFrame = null; }
class Mask { static Type = { GRAPHICS_RECT: 0, GRAPHICS_ELLIPSE: 1 }; }
class SpriteFrame { refs = 0; addRef() { this.refs++; } decRef() { this.refs--; } destroy() {} }
class Texture2D { destroy() {} }
class ImageAsset { refs = 0; addRef() { this.refs++; } decRef() { this.refs--; } }
class Graphics {
    circles = []; lines = []; boxes = []; rects = []; clearCount = 0;
    clear() { this.circles = []; this.lines = []; this.boxes = []; this.rects = []; this.clearCount++; }
    rect(...args) { this.rects.push(args); } fill() {} stroke() {}
    roundRect(x, y, width, height) { this.boxes.push({ x, y, width, height, color: this.fillColor?.hex }); }
    circle(x, y, radius) { this.circles.push({ x, y, radius, color: this.fillColor?.hex }); }
    moveTo(x, y) { this.lines.push(['move', x, y]); }
    lineTo(x, y) { this.lines.push(['line', x, y]); }
}
class Node {
    children = []; components = new Map(); active = true;
    constructor(name) { this.name = name; }
    addChild(child) { child.parent = this; this.children.push(child); }
    addComponent(Type) {
        const component = new Type(); component.node = this; this.components.set(Type, component);
        if (Type === Label) this.components.set(UITransform, new UITransform());
        return component;
    }
    getComponent(Type) { return this.components.get(Type); }
    setPosition(x, y) { this.x = x; this.y = y; }
    destroy() { this.active = false; }
}
const pending = new Map(), portraitDownloads = new Map();
const cc = { Color, UITransform, Label, Mask, Sprite, SpriteFrame, Texture2D, ImageAsset, Graphics, Node,
    assetManager: { loadRemote(url, options, callback) { portraitDownloads.set(url, callback); } },
    resources: { load(asset, Type, callback) { assert.equal(Type, SpriteFrame); pending.set(asset, callback); } } };
const portraitsModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/PlayerPortraits.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: portraitsModule, exports: portraitsModule.exports, require: () => cc });
class PlayerPortraits extends portraitsModule.exports.PlayerPortraits {
    calls = [];
    show(...args) { this.calls.push(args); return super.show(...args); }
    destroy() { this.destroyed = true; super.destroy(); }
}
const moduleOut = { exports: {} };
const resourceModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/GameResources.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: resourceModule, exports: resourceModule.exports, require: () => cc });
const source = fs.readFileSync(path.join(root, 'game/assets/scripts/ReadyPresentation.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
vm.runInNewContext(code, { module: moduleOut, exports: moduleOut.exports, require(id) {
    if (id === 'cc') return cc;
    if (id === './PlayerPortraits') return { PlayerPortraits };
    if (id === './GameResources') return resourceModule.exports;
    throw new Error(`unexpected import: ${id}`);
} }, { filename: 'ReadyPresentation.js' });
const { ReadyPresentation } = moduleOut.exports;
const parent = new Node('Canvas');
const ready = new ReadyPresentation(parent);
assert.equal(ready.root.active, false, 'ready screen starts hidden until the owner has a waiting phase');
assert.deepEqual([...pending.keys()], ['ready/diamond-background/spriteFrame', 'ready/billiards-crest/spriteFrame',
    'ready/versus-medallion/spriteFrame']);

for (const [width, height] of [[390, 844], [376, 360], [280, 210]]) {
    ready.setViewport(width, height);
    const scale = Math.min(1, width / 390, height / 540);
    const cover = Math.max(width / 941, height / 1672);
    assert.equal(ready.background.node.getComponent(UITransform).width, 941 * cover,
        'background uses cover sizing instead of stretching across a wide embedded viewport');
    assert.equal(ready.backgroundClip.getComponent(UITransform).width, width);
    assert.equal(ready.hit(83 * scale, -205 * scale), 'primary', 'scaled start button receives touch');
    assert.equal(ready.hit(-83 * scale, -205 * scale), 'secondary', 'scaled leave button receives touch');
    assert.equal(ready.hit(0, 0), '', 'empty center does not start the game');
    const menuX = Math.min(width / 2 / scale - 31, 169);
    assert.equal(ready.hit(menuX * scale, 35 * scale), 'menu');
    assert.equal(ready.hit(83 * scale, -205 * scale), 'close', 'open menu intercepts gameplay action');
    assert.equal(ready.hit(menuX * scale, 35 * scale), 'menu');
    const panelX = Math.min(width / 2 / scale - 92, 95);
    assert.equal(ready.hit(panelX * scale, -64 * scale), 'background');
    assert.equal(ready.hit(panelX * scale, -110 * scale), 'sync', 'scaled menu sync action receives touch');
    ready.closeMenu();
}

ready.setViewport(376, 360);
ready.render({ online: true, compactHost: false, seats: ['alice', ''], ready: [true, false],
    profiles: [{ nickname: '甲', avatarUrl: 'https://example.test/a.png' }, null], seat: 0,
    status: '等待对手', primaryLabel: '取消准备', primaryEnabled: true,
    primaryVisible: true,
    secondaryLabel: '离开座位', secondaryEnabled: true, soundStatus: '音效开启', backgroundStatus: '背景音乐：开' });
assert.equal(ready.names[0].string, '甲');
assert.equal(ready.names[1].string, '等待入座');
assert.equal(ready.root.children.some(child => child.name.startsWith('ReadySeat')), false,
    'ready checks and empty-seat plus replace redundant seat status words');
assert.equal(ready.primary.string, '取消准备');
assert.equal(ready.portraits.calls.at(-1)[5], false, 'empty seat never displays stale portrait');
ready.render({ online: true, compactHost: false, seats: ['alice', ''], ready: [true, false], seat: 0,
    status: '等待对手', primaryLabel: '取消准备', primaryEnabled: true, primaryVisible: false,
    secondaryLabel: '离开座位', secondaryEnabled: true, soundStatus: '音效开启', backgroundStatus: '背景音乐：开' });
assert.equal(ready.primary.node.active, false, 'embedded host can hide its own waiting action');
assert.equal(ready.hit(83 * ready.scale, -205 * ready.scale), '', 'hidden action cannot be touched');
ready.render({ online: true, compactHost: true, seats: ['alice', 'bob'], ready: [false, false], seat: 0,
    status: '点击准备', primaryLabel: '准备', primaryEnabled: true, primaryVisible: true,
    secondaryLabel: '离开座位', secondaryEnabled: true, soundStatus: '音效开启', backgroundStatus: '背景音乐：开' });
assert.equal(ready.hit(83 * ready.scale, -150 * ready.scale), 'primary',
    'Android host places its action above the chat overlay');
assert.equal(ready.hit(83 * ready.scale, -205 * ready.scale), '',
    'Android host no longer accepts the obscured old button area');

// Exercise the real asynchronous portrait loader: completed images must never become
// siblings above the marks, on either the compact Android or inset iOS layout.
for (const compactHost of [false, true]) {
    const state = { online: true, compactHost, seats: ['alice', 'bob'], ready: [true, true],
        profiles: [{ nickname: '甲', avatarUrl: 'https://example.test/a.png' },
                   { nickname: '乙', avatarUrl: 'https://example.test/b.png' }], seat: 0,
        status: '已准备', primaryLabel: '开始对局', primaryEnabled: true, primaryVisible: true,
        secondaryLabel: '离开座位', secondaryEnabled: true, soundStatus: '音效开启', backgroundStatus: '背景音乐：开' };
    ready.render(state);
    const layer = ready.root.children.find(child => child.name === 'ReadyPortraits');
    const markNode = ready.root.children.find(child => child.name === 'ReadyMarks');
    const menu = ready.root.children.find(child => child.name === 'ReadyMenu');
    assert.ok(ready.root.children.indexOf(layer) < ready.root.children.indexOf(markNode));
    const menuX = Math.min(ready.width / 2 / ready.scale - 31, 169) * ready.scale;
    assert.equal(ready.hit(menuX, 35 * ready.scale), 'menu');
    ready.render(state);
    for (const profile of state.profiles) {
        const complete = portraitDownloads.get(profile.avatarUrl);
        if (complete) { portraitDownloads.delete(profile.avatarUrl); complete(null, new ImageAsset()); }
    }
    ready.render(state); // Same state key after downloads: portraits still become visible.
    assert.equal(layer.children.filter(child => child.active).length, 2);
    assert.ok(layer.children.every(child => child.parent === layer));
    assert.ok(ready.root.children.indexOf(markNode) < ready.root.children.indexOf(menu),
        'menu graphics remain above portraits and ready marks after downloads');
    assert.ok(ready.menuRows.every(label => label.node.parent === menu && label.node.active));
    assert.equal(ready.menuInk.boxes.filter(box => box.color === '#26232A').length, 1,
        'opaque menu panel belongs to the same overlay as its text');
    assert.equal(ready.ink.boxes.some(box => box.color === '#26232A'), false);
    const panelX = Math.min(ready.width / 2 / ready.scale - 92, 95) * ready.scale;
    assert.equal(ready.hit(panelX, -18 * ready.scale), 'sound');
    assert.equal(ready.hit(panelX, -64 * ready.scale), 'background');
    assert.equal(ready.hit(panelX, -110 * ready.scale), 'sync');
    const scale = ready.scale, y = (-57 + (compactHost ? 23 : 0)) * scale;
    assert.equal(ready.readyMarks.circles.length, 2);
    ready.readyMarks.circles.forEach((circle, seat) => {
        assert.ok(Math.abs(circle.x - ((seat ? 96 : -96) + 29) * scale) < 1e-8);
        assert.ok(Math.abs(circle.y - (y - 33 * scale)) < 1e-8);
        assert.equal(circle.radius, 13 * scale);
        assert.equal(circle.color, '#69BB3E');
    });
    assert.equal(ready.readyMarks.lineWidth, 2.5 * scale);
    assert.equal(ready.readyMarks.lines.length, 6);
    assert.equal(ready.ink.circles.some(circle => circle.color === '#69BB3E'), false);
    state.ready = [false, true]; ready.render(state);
    assert.equal(ready.readyMarks.circles.length, 1, 'cancel clears only that seat mark');
    state.seats = ['alice', '']; ready.render(state);
    assert.equal(ready.readyMarks.circles.length, 0, 'empty seats cannot retain ready marks');
    assert.equal(layer.children.find(child => child.name === 'SeatPortrait1').active, false);
    state.seats = ['alice', 'charlie']; state.ready = [false, false];
    state.profiles[1] = { nickname: '丙', avatarUrl: 'https://example.test/c.png' };
    ready.render(state);
    portraitDownloads.get(state.profiles[1].avatarUrl)(null, new ImageAsset());
    portraitDownloads.delete(state.profiles[1].avatarUrl);
    ready.render(state);
    assert.equal(ready.readyMarks.circles.length, 0, 'new occupant does not inherit readiness');
    state.ready = [true, true]; ready.render(state);
    const clears = ready.readyMarks.clearCount;
    ready.root.active = false; ready.readyMarks.clear(); ready.menuInk.clear();
    ready.root.active = true; ready.invalidate(); ready.render(state);
    assert.ok(ready.readyMarks.clearCount > clears + 1);
    assert.equal(ready.readyMarks.circles.length, 2, 'reactivation repaints released Graphics data');
    assert.equal(ready.menuInk.boxes.filter(box => box.color === '#26232A').length, 1,
        'reactivation restores the open menu above the downloaded portraits');
    assert.equal(ready.hit(0, 0), 'close'); ready.render(state);
    assert.ok(ready.menuRows.every(label => !label.node.active));
    assert.equal(ready.menuInk.boxes.length, 0, 'closing removes panel artwork as well as labels');
}

// With missing/pending artwork, asymmetric safe areas still have a full-view
// fallback. A size-only update invalidates cached Graphics without changing state.
const backgroundState = { online: true, compactHost: true, seats: ['alice', 'bob'], ready: [false, false], seat: 0,
    status: '点击准备', primaryLabel: '准备', primaryEnabled: true, primaryVisible: true,
    secondaryLabel: '离开座位', secondaryEnabled: true, soundStatus: '音效开启', backgroundStatus: '背景音乐：开' };
ready.setViewport(390, 844);
for (const [width, height, x, y] of [[450, 1100, -17, 68], [1100, 450, 25, -13]]) {
    ready.setBackgroundViewport(width, height, x, y); ready.render(backgroundState);
    assert.deepEqual(ready.base.rects[0], [x - width / 2, y - height / 2, width, height]);
    assert.equal(ready.backgroundClip.x, x); assert.equal(ready.backgroundClip.y, y);
    assert.equal(ready.backgroundClip.getComponent(UITransform).width, width);
    const clears = ready.base.clearCount;
    ready.setBackgroundViewport(width, height, x, y); ready.render(backgroundState);
    assert.equal(ready.base.clearCount, clears, 'stable full-view background preserves rendering cache');
}

const background = new SpriteFrame();
pending.get('ready/diamond-background/spriteFrame')(null, background);
assert.equal(background.refs, 1, 'ready scene holds loaded artwork while alive');
assert.equal(ready.background.spriteFrame, background);
const versusBadge = new SpriteFrame();
pending.get('ready/versus-medallion/spriteFrame')(null, versusBadge);
assert.equal(versusBadge.refs, 1, 'versus medallion is retained while waiting screen lives');
ready.destroy();
assert.equal(background.refs, 0, 'destroy releases loaded SpriteFrame');
assert.equal(versusBadge.refs, 0, 'destroy releases versus medallion SpriteFrame');
assert.equal(ready.background.spriteFrame, null);
assert.equal(ready.versusBadge.spriteFrame, null);
assert.equal(ready.portraits.destroyed, true);
const lateCrest = new SpriteFrame();
pending.get('ready/billiards-crest/spriteFrame')(null, lateCrest);
assert.equal(lateCrest.refs, 0, 'late asset callback cannot revive destroyed scene');
assert.equal(ready.crest.spriteFrame, null);
console.log('PASS ready screen scalable hit regions, menu interception, seat markers, asset ownership and late-load teardown');
