// Actual native pointer handlers with Cocos/network doubles; no physics simulation.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Vec3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, {x, y, z}); } }
const cc = {_decorator: {ccclass: () => cls => cls}, Component: class {}, Vec3,
    sys: {isNative: true, os: 'iOS'}};
const modules = {};
function load(name) {
    if (modules[name]) return modules[name];
    const module = {exports: {}};
    const source = fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8');
    const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020, experimentalDecorators: true}}).outputText;
    vm.runInNewContext(code, {module, exports: module.exports, console,
        require: id => id === 'cc' ? cc : id.startsWith('./') && ['CuePlacement', 'GameLayout', 'ResultFlow'].includes(id.slice(2)) ? load(id.slice(2)) : {}});
    return modules[name] = module.exports;
}
const proto = load('EmbeddingProbe').EmbeddingProbe.prototype;
const {embeddedViewport, LIVE_ROOM_LAYOUT, STANDARD_LAYOUT} = load('GameLayout');
const close = (a, b, label) => assert(Math.abs(a - b) < 1e-9, `${label}: ${a} != ${b}`);
const pointer = (id, x, y) => ({id, source: 'touch', p: new Vec3(x, y)});
function fixture(os = 'iOS', height = 360) {
    cc.sys.isNative = true; cc.sys.os = os;
    const c = Object.create(proto), commands = [];
    const room = {id: 'test', matchId: 'match', turnId: 1, phase: 'aim', deadlineMs: 10000, ready: [true, true], seats: ['alice', 'bob'],
        snapshot: {stateVersion: '3', rules: {turn: 0}}};
    const layout = os === 'iOS' ? embeddedViewport(376, height).layout : LIVE_ROOM_LAYOUT;
    Object.assign(c, {layout, embeddedSDK: os === 'iOS', sdkViewportWidth: 376, sdkViewportHeight: height,
        sdkViewport: os === 'iOS' ? {offsetX: 17, offsetY: -29} : undefined,
        node: {getComponent: () => ({convertToNodeSpaceAR: p => new Vec3(p.x - 200, p.y - 400)})},
        scale: layout.tableWidth / 1.27, halfH: layout.tableWidth, core: {practice_fault: () => 0},
        state: new Float64Array(80), meta: new Float64Array(20),
        readyScene: {root: {active: false}}, resultFlow: new (load('ResultFlow').ResultFlow)(),
        sdkConfig: {}, unsupported: '', panel: '', angle: .7, power: .8, charging: false,
        pressedPointer: null, fineAimPointer: null, touchId: null, chargeSource: '',
        autoAimKey: JSON.stringify([room.id, room.matchId, room.turnId, room.snapshot.stateVersion, 0]),
        holdAnchor: new Vec3(), held: new Set(), releasedBeforeReuse: new Set(),
        audio: {gesture() {}}, queueRedraw() { this.redraws = (this.redraws || 0) + 1; },
        networkGeometryReady: true, network: {room, seat: 0, connection: 'connected', busy: false,
            serverNow: () => 1000, command(kind, payload) {commands.push({kind, payload}); return Promise.resolve();}}});
    c.state[0] = .7; c.state[1] = 1.36; c.state[4] = 1; c.meta[0] = 1; c.meta[8] = 3;
    const atWorld = (id, x, y) => pointer(id, (x - .635) * c.scale, (y - 1.27) * c.scale + c.tableY);
    const event = p => ({getID: () => p.id, getUILocation: () => ({
        x: p.p.x + 200 + (c.sdkViewport?.offsetX ?? 0),
        y: p.p.y + 400 + (c.sdkViewport?.offsetY ?? 0)})});
    return {c, commands, atWorld, event};
}
for (const [os, height] of [['Android', 844], ['iOS', 360], ['iOS', 570]]) {
    const {c, commands, atWorld, event} = fixture(os, height);
    for (const [x, y] of [[.2, .4], [1.15, .4], [.2, 2.1], [1.15, 2.1]]) {
        const p = atWorld(1, x, y), before = c.angle;
        c.pointerDown(event(p));
        close(c.angle, before, `${os}: down does not aim`);
        assert.equal(c.charging, false); assert.equal(commands.length, 0);
        c.pointerMove(event(pointer(1, p.p.x + 2, p.p.y + 2)));
        close(c.angle, before, 'small jitter does not aim before release');
        c.pointerUp(event(pointer(1, p.p.x + 5, p.p.y + 3)));
        const expected = Math.atan2(y + 3 / c.scale - 1.36, x + 5 / c.scale - .7);
        close(c.angle, expected, 'release snaps to the actual release point');
        assert(c.redraws > 0, 'release requests redraw');
        close(c.power, .8, 'tap preserves retained power');
        assert.equal(commands.length, 0, 'tap never fires');
        c.autoAim(); close(c.angle, expected, 'same-stage auto aim preserves tap direction');
    }
    const saved = c.angle, center = atWorld(2, .7, 1.36);
    c.receiveDown(center); c.receiveUp(center);
    close(c.angle, saved, 'tap at cue center retains a finite direction');
    const start = pointer(3, (c.state[0] - .635) * c.scale + 60, (c.state[1] - 1.27) * c.scale + c.tableY);
    c.receiveDown(start); close(c.angle, saved, 'drag starts without snapping');
    c.moveAt(pointer(3, start.p.x, start.p.y + 12));
    close(c.angle, saved + Math.atan2(12, 60), 'drag retains relative rotation');
    c.moveAt(start); close(c.angle, saved, 'returning to start restores relative direction');
    c.receiveUp(start); close(c.angle, saved, 'a returned drag must not become a tap');
    c.receiveDown(start); c.receiveUp(pointer(3, start.p.x, start.p.y + 30));
    close(c.angle, saved, 'large displacement on UP without MOVE is not a tap');
    c.receiveDown(atWorld(4, .25, 1.9)); const owned = c.angle;
    c.receiveDown(atWorld(5, 1.1, .5)); c.receiveUp(atWorld(5, 1.1, .5));
    close(c.angle, owned, 'second pointer cannot complete a tap');
    c.pointerCancel({getID: () => 4}); c.receiveUp(atWorld(4, .25, 1.9));
    close(c.angle, owned, 'cancelled release does not aim');
    // A release just outside the cloth is rejected even within the tap tolerance.
    const edge = atWorld(6, 1.27 - 1 / c.scale, 1.36);
    c.receiveDown(edge); c.receiveUp(pointer(6, edge.p.x + 2, edge.p.y));
    close(c.angle, owned, 'out-of-bounds release is not a tap');
    assert.equal(commands.length, 0);
}
for (const kind of ['opponent', 'spectator', 'moving', 'placement', 'busy', 'disconnected', 'expired', 'zero', 'outside', 'panel']) {
    const {c, commands, atWorld} = fixture(); const p = atWorld(1, .25, 1.9), angle = c.angle;
    if (kind === 'opponent') c.network.seat = 1;
    if (kind === 'spectator') c.network.seat = -1;
    if (kind === 'moving') c.meta[0] = 2;
    if (kind === 'placement') { c.meta[0] = 3; c.networkGeometryReady = false; }
    if (kind === 'busy') c.network.busy = true;
    if (kind === 'disconnected') c.network.connection = 'reconnecting';
    if (kind === 'expired') c.network.serverNow = () => 10000;
    if (kind === 'zero') c.sdkViewportWidth = 0;
    if (kind === 'outside') p.p.x = 500;
    if (kind === 'panel') c.panel = 'help';
    c.receiveDown(p); c.receiveUp(p);
    close(c.angle, angle, `${kind}: cannot change aim`); assert.equal(commands.length, 0);
}
{
    const {c, atWorld, commands} = fixture();
    const p = atWorld(1, .25, 1.9); c.receiveDown(p); const angle = c.angle;
    c.meta[8]++; c.receiveUp(p);
    close(c.angle, angle, 'turn change cancels steering'); assert.equal(commands.length, 0);
    c.discardPointer(); c.receiveDown(p); const next = c.angle;
    c.resizeSDKViewport(0, 0); c.receiveUp(p);
    close(c.angle, next, 'zero-size transition cancels steering');
}
for (const kind of ['opponent', 'spectator', 'moving', 'busy', 'disconnected', 'expired', 'panel', 'result', 'readyScene']) {
    const {c, atWorld, commands} = fixture(); const p = atWorld(1, .25, 1.9), before = c.angle;
    c.receiveDown(p);
    if (kind === 'opponent') c.network.seat = 1;
    if (kind === 'spectator') c.network.seat = -1;
    if (kind === 'moving') c.meta[0] = 2;
    if (kind === 'busy') c.network.busy = true;
    if (kind === 'disconnected') c.network.connection = 'reconnecting';
    if (kind === 'expired') c.network.serverNow = () => 10000;
    if (kind === 'panel') c.panel = 'help';
    if (kind === 'result') c.resultFlow = {card: {}};
    if (kind === 'readyScene') c.readyScene.root.active = true;
    c.receiveUp(p); close(c.angle, before, `${kind}: invalidated tap cannot aim on UP`);
    assert.equal(commands.length, 0);
}
{
    const {c, atWorld} = fixture('Android'); cc.sys.isNative = false; c.layout = STANDARD_LAYOUT;
    const p = atWorld(1, .25, 1.9); c.receiveDown(p);
    close(c.angle, Math.atan2(1.9 - 1.36, .25 - .7), 'H5 keeps its existing contact aim');
    const move = atWorld(1, 1.1, .5); c.moveAt(move);
    close(c.angle, Math.atan2(.5 - 1.36, 1.1 - .7), 'H5 retains absolute continuous aiming');
    c.receiveUp(move);
}
console.log('PASS release tap aim: transformed native viewports, down/jitter, release, relative drag, no-MOVE end, ownership, permissions, cancellation and H5 isolation');
