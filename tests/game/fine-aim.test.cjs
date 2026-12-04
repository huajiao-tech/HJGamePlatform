// Shared native fine-aim control: actual component methods with isolated Cocos/network doubles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Vec3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } }
class Color { constructor(r, g, b, a) { Object.assign(this, { r, g, b, a }); } fromHEX() { return this; } }
const cc = { _decorator: { ccclass: () => cls => cls }, Component: class {}, Color, Vec3,
    sys: { isNative: true, os: 'iOS' } };
const modules = {};
function load(name) {
    if (modules[name]) return modules[name];
    const source = fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true
    } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, console,
        require: id => id === 'cc' ? cc : id === './CuePlacement' ? load('CuePlacement') : id === './GameLayout' ? load('GameLayout') : id === './TargetGuide' ? load('TargetGuide') : {} });
    return modules[name] = module.exports;
}
const { embeddedViewport, LIVE_ROOM_LAYOUT, STANDARD_LAYOUT } = load('GameLayout');
const proto = load('EmbeddingProbe').EmbeddingProbe.prototype;
const close = (a, b, message) => assert(Math.abs(a - b) < 1e-9, `${message}: ${a} != ${b}`);
const at = (id, x, y) => ({ id, source: 'touch', p: new Vec3(x, y) });
function fixture(layout = embeddedViewport(376, 360).layout, embedded = true) {
    const shots = [], sounds = [], c = Object.create(proto);
    c.resultFlow = new (load('ResultFlow').ResultFlow)();
    Object.assign(c, { layout, embeddedSDK: embedded, sdkViewportWidth: 376, sdkViewportHeight: 360,
        readyScene: { root: { active: false } }, panel: '', unsupported: '',
        sdkConfig: {},
        pressedPointer: null, fineAimPointer: null, fineAimScroll: 0,
        touchId: null, chargeSource: '', charging: false, power: 0, angle: 0, topSpin: 0, sideSpin: 0,
        meta: new Float64Array(20), core: {}, audio: { gesture() {}, playEffect(name) { sounds.push(name); }, aimWheel(delta) { sounds.push(['wheel', delta]); } }, held: new Set(),
        releasedBeforeReuse: new Set(), queueRedraw() { this.redraws = (this.redraws || 0) + 1; },
        network: { command(kind, payload) { shots.push({ kind, payload }); return Promise.resolve(); } },
        isValid: true, ready: () => true });
    c.meta[8] = 3;
    return { c, shots, sounds, l: layout };
}
{
    const { c, l, shots } = fixture();
    c.receiveDown(at(1, l.fineAimX, l.fineAimY));
    assert.equal(c.fineAimPointer.id, 1);
    c.moveAt(at(1, l.fineAimX, l.fineAimY + 10));
    close(c.angle, Math.PI / 720, '10 upward design units turn 0.25 degree CCW');
    close(c.fineAimScroll, 4, 'roller teeth slide by finger distance');
    assert(c.redraws > 0, 'drag requests immediate visual update');
    c.moveAt(at(1, l.fineAimX, l.fineAimY + 20));
    close(c.angle, Math.PI / 360, '20 upward design units turn 0.5 degree CCW');
    c.moveAt(at(1, l.fineAimX, l.fineAimY));
    close(c.angle, 0, 'reverse drag restores direction');
    c.receiveUp(at(1, l.fineAimX, l.fineAimY));
    assert.equal(shots.length, 0, 'wheel release never fires');
    assert.equal(c.fineAimPointer, null);
    const angle = c.angle; c.moveAt(at(1, l.fineAimX, l.fineAimY + 10));
    close(c.angle, angle, 'released wheel has no inertia');
}
for (const order of ['slider-first', 'wheel-first']) {
    const { c, l, shots } = fixture(order === 'slider-first' ? LIVE_ROOM_LAYOUT : embeddedViewport(376, 360).layout,
        order !== 'slider-first');
    cc.sys.os = order === 'slider-first' ? 'Android' : 'iOS';
    const slider = at(2, l.cueX, l.cueY + 30), wheel = at(3, l.fineAimX, l.fineAimY);
    if (order === 'slider-first') c.receiveDown(slider);
    c.receiveDown(wheel);
    if (order === 'wheel-first') c.receiveDown(slider);
    assert.equal(c.chargeSource, 'slider', `${order}: left slider owns power`);
    assert.equal(c.fineAimPointer.id, 3, `${order}: right wheel owns direction`);
    c.moveAt(at(2, l.cueX, slider.p.y - 70));
    c.moveAt(at(3, l.fineAimX, l.fineAimY + 20));
    close(c.angle, Math.PI / 360, `${order}: concurrent wheel turns 0.5 degree`);
    if (order === 'slider-first') {
        c.receiveUp(at(3, l.fineAimX, l.fineAimY + 20));
        assert.equal(shots.length, 0, 'releasing wheel while charging does not shoot');
    }
    c.receiveUp(at(2, l.cueX, slider.p.y - 70));
    assert.equal(shots.length, 1, `${order}: exactly one slider-release shot`);
    assert.equal(shots[0].kind, 'shot');
    close(shots[0].payload.shot.dx, Math.cos(Math.PI / 360), 'shot uses final fine-aim X');
    close(shots[0].payload.shot.dy, Math.sin(Math.PI / 360), 'shot uses final fine-aim Y');
    assert.equal(c.fineAimPointer, null, 'shot ends wheel ownership');
    const angle = c.angle; c.moveAt(at(3, l.fineAimX, l.fineAimY + 30));
    close(c.angle, angle, 'old wheel pointer cannot steer after shot');
}
for (const os of ['Android', 'iOS', 'OPENHARMONY']) {
    cc.sys.os = os;
    const layout = os === 'Android' ? LIVE_ROOM_LAYOUT : embeddedViewport(376, 360).layout;
    // These tips lie in the newly enlarged surface: Android grows upward,
    // while the clipped embedded layout has space below the spin control.
    const tipY = layout.fineAimY + (os === 'Android' ? 1 : -1) * (layout.fineAimHeight / 2 - 2);
    const { c, shots } = fixture(layout, os !== 'Android');
    c.receiveDown(at(21, layout.fineAimX, tipY));
    assert.equal(c.fineAimPointer?.id, 21, `${os}: enlarged roller tip captures touch`);
    c.moveAt(at(21, layout.fineAimX, tipY + 1));
    assert(c.angle > 0, `${os}: touch at the extended tip still adjusts direction`);
    c.receiveUp(at(21, layout.fineAimX, tipY + 1));
    assert.equal(shots.length, 0, `${os}: extended roller release does not shoot`);
}
{
    const { c, l } = fixture();
    c.receiveDown(at(4, l.fineAimX, l.fineAimY));
    c.meta[8]++;
    c.moveAt(at(4, l.fineAimX, l.fineAimY + 10));
    assert.equal(c.fineAimPointer, null, 'turn revision invalidates wheel');
    close(c.angle, 0, 'stale turn cannot alter direction');
    c.receiveDown(at(5, l.fineAimX, l.fineAimY));
    c.panel = 'menu'; c.moveAt(at(5, l.fineAimX, l.fineAimY + 10));
    assert.equal(c.fineAimPointer, null, 'modal cancels wheel');
    c.panel = ''; c.ready = () => false;
    c.receiveDown(at(6, l.fineAimX, l.fineAimY));
    assert.equal(c.fineAimPointer, null, 'non-active player cannot capture wheel');
    c.receiveUp(at(6, l.fineAimX, l.fineAimY));
    c.ready = () => true; c.receiveDown(at(7, l.fineAimX, l.fineAimY));
    c.resizeSDKViewport(0, 0);
    assert.equal(c.fineAimPointer, null, 'zero or hidden embedded viewport cancels wheel');
}
{
    const { c, l } = fixture();
    const shapes = [];
    const pen = { roundRect(...v) { shapes.push(v); }, rect() {}, circle() { throw new Error('roller must not render a rotary dial'); },
        moveTo() {}, lineTo() {}, fill() {}, stroke() {} };
    c.drawFineAimWheel(pen);
    const before = shapes.filter(v => v[2] === 16).map(v => v[1]);
    assert(before.length >= 8, 'reference-style roller has a vertical row of teeth');
    shapes.length = 0;
    c.receiveDown(at(8, l.fineAimX, l.fineAimY));
    c.moveAt(at(8, l.fineAimX, l.fineAimY + 1));
    c.drawFineAimWheel(pen);
    const after = shapes.filter(v => v[2] === 16).map(v => v[1]);
    assert.notDeepEqual(after, before, 'roller teeth visibly travel with the finger');
    c.receiveUp(at(8, l.fineAimX, l.fineAimY + 1));
    cc.sys.isNative = false; c.layout = STANDARD_LAYOUT;
    assert.equal(c.fineAimAvailable(), false, 'H5 remains unchanged');
    c.receiveDown(at(9, l.fineAimX, l.fineAimY));
    assert.equal(c.fineAimPointer, null, 'H5 cannot capture native wheel');
}
console.log('PASS vertical toothed roller, visual movement, 0.25-degree sensitivity, dual-touch orders, shot direction, cancellation, H5 isolation');

{
    const { c, sounds } = fixture();
    c.state = new Float64Array(80); c.scale = 100; Object.defineProperty(c, 'tableY', {value: 0});
    c.state[9] = 1; c.state[5] = .3; c.state[6] = .8;
    c.targetTap(new Vec3((.3 - 1.27 / 2) * 100, (.8 - 2.54 / 2) * 100, 0));
    assert.deepEqual(sounds, ['click_target_ball']);
    c.autoAim(); assert.deepEqual(sounds, ['click_target_ball'], 'automatic aim is silent');
    c.state[44] = 1; c.state[40] = .7; c.state[41] = .8;
    c.targetTap(new Vec3((.7 - 1.27 / 2) * 100, (.8 - 2.54 / 2) * 100, 0));
    assert.deepEqual(sounds, ['click_target_ball'], 'open-table eight is not a selectable legal target');
    c.ready = () => false; c.targetTap(new Vec3(-33.5, -47, 0));
    assert.deepEqual(sounds, ['click_target_ball'], 'spectator/opponent input remains silent');
}
{
    const { c, sounds, l } = fixture();
    c.receiveDown(at(91, l.cueX, l.cueY));
    c.moveAt(at(91, l.cueX + 80, l.cueY));c.receiveUp(at(91, l.cueX + 80, l.cueY));
    assert.deepEqual(sounds, [], 'cancelled power drag produces no click or cue sound');
}
console.log('PASS sound input integration: valid manual target only, auto-aim/illegal target/disabled input silent, cancelled power drag silent');
