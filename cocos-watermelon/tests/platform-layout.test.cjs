const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');

function fixture(t) {
  class Component {}
  class Canvas {}
  class UITransform {}
  class Graphics {}
  class ScrollView {}
  class Vec3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } }
  class Color { static fromHEX(value) { return value; } }
  const frames = new Set(), resolutions = [], sent = [], lifecycle = [], cc = {
    _decorator: { ccclass: () => value => value }, Component, Canvas, UITransform, Graphics, ScrollView, Vec3, Color,
    Director: { EVENT_AFTER_DRAW: 'draw' }, director: {
      once(_event, callback) { frames.add(callback); }, off(_event, callback) { frames.delete(callback); },
    }, isValid: value => !value.dead, ResolutionPolicy: { EXACT_FIT: 'exact' },
    view: { setDesignResolutionSize(...args) { resolutions.push(args); } },
    Input: { EventType: { TOUCH_START: 'start', TOUCH_MOVE: 'move', TOUCH_END: 'end', TOUCH_CANCEL: 'cancel' } },
    input: { off(event) { lifecycle.push('input:' + event); } },
    Game: { EVENT_HIDE: 'hide', EVENT_SHOW: 'show' }, game: { off(event) { lifecycle.push('game:' + event); } },
    Node: { EventType: {} },
  };
  const modules = new Map();
  function load(filename) {
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} }; modules.set(filename, module);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true },
    }).outputText;
    const localRequire = id => id === 'cc' ? cc : id.startsWith('.') ? load(path.resolve(path.dirname(filename), id + '.ts')) : require(id);
    new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
    return module.exports;
  }
  const { WatermelonGame } = load(path.join(__dirname, '../assets/scripts/game/WatermelonGame.ts'));
  const { PlatformHost } = load(path.join(__dirname, '../assets/scripts/platform/PlatformHost.ts'));
  function node() {
    const transform = { setContentSize(width, height) { this.size = { width, height }; } };
    return { children: [], position: { x: 0, y: 0 }, transform, active: true,
      getComponent() { return transform; }, setPosition(x, y) { this.position = { x, y }; },
      setScale(scale) { this.scale = scale; }, setSiblingIndex() {} };
  }
  const game = Object.create(WatermelonGame.prototype), root = node(), content = node(), blocker = node(), background = node();
  const camera = { screenToWorld: point => new Vec3(point.x + game.offsetX, point.y + game.offsetY), orthoHeight: 0 };
  root.getComponent = type => type === Canvas ? { cameraComponent: camera } : root.transform;
  content.transform.convertToNodeSpaceAR = world => new Vec3(world.x - content.position.x, world.y - content.position.y, world.z);
  Object.assign(game, { node: root, contentRoot: content, inputBlocker: blocker, pageArt: background,
    scoreEntries: new Map(),
    heldTouches: new Set(), pointer: null, layoutGeneration: 0, offsetX: 0, offsetY: 0,
    clearToolIntent() {}, drawModalVeil() {}, begins: [], moves: [], ends: [],
    begin(point, id) { this.pointer = id; this.begins.push({ point, id }); },
    move(point, id) { this.moves.push({ point, id }); },
    end(point, id) { this.pointer = null; this.ends.push({ point, id }); },
    entryScreen: { root: { active: false }, applyLayout(...args) { this.geometry = args; } },
    updateEntryScreen() {},
  });
  const previous = global.cocosGameRuntime; let receive;
  global.cocosGameRuntime = { context: () => ({ platform: {} }), attach(callback) { receive = callback; return () => {}; }, event(value) { sent.push(value); }, ready() { lifecycle.push('ready'); }, error(message) { lifecycle.push('error:' + message); }, released() { lifecycle.push('released'); } };
  const network = { hostContract: 2, environment: 'test', appId: 'live', mgId: '20000003', module: 'watermelon',
    endpoint: 'wss://game.example/v2/ws', roomId: 'instance', sessionId: 'session', token: 'ticket',
    expectedUserId: 'viewer', clientId: 'client', generation: 1 };
  game.platformHost = new PlatformHost(network, { ticket() {}, command() {}, sync() {}, audio() {}, destroy() { game.destroyGame(); },
    viewport: (width, height) => game.applyViewport(width, height), layout: value => game.applyLayout(value),
    cancelInput: () => game.cancelLayoutGesture() });
  t.after(() => { game.platformHost.release(); global.cocosGameRuntime = previous; });
  const request = (patch = {}) => ({ version: 1, revision: 1, surface: 1, viewSize: { width: 390, height: 844 },
    safeInsets: { left: 18, top: 110, right: 18, bottom: 260 }, autoScale: 1, inputEnabled: true, ...patch });
  const send = value => receive({ type: 'platform', event: 'game-view-layout', payload: value });
  const draw = () => { const callbacks = [...frames]; frames.clear(); callbacks.forEach(callback => callback()); };
  const touch = (id, x, y) => ({ getID: () => id, getLocation: () => ({ x, y }), getUILocation: () => ({ x: 99999, y: 99999 }) });
  return { game, blocker, background, resolutions, sent, frames, send, request, draw, touch, camera, lifecycle, receive: value => receive(value) };
}

test('removal dimmer covers the full view and follows its center instead of cutting fruit at y=400',t=>{
 const f=fixture(t),rects=[];
 const geometry={setContentSize(width,height){this.width=width;this.height=height}},ink={clear(){}};
 f.game.selectionShade={getComponent(Type){return Type.name==='Graphics'?ink:geometry},setPosition(x,y){this.position={x,y}}};
 Object.assign(f.game,{fullWidth:900,fullHeight:1700,offsetX:45,offsetY:-30,motion:{x:12,y:-8,angle:0},pickPoint:{x:0,y:0},round(_ink,...args){rects.push(args)}});
 f.game.drawSelectionShade();
 assert.deepEqual(rects[0].slice(0,4),[-450,-850,900,1700]);
 assert.equal(geometry.height,1700);
 assert.deepEqual(f.game.selectionShade.position,{x:-57,y:38});
 assert.equal(Math.abs(f.game.selectionShade.angle),0);
});

test('Runtime layout separates full View artwork from 720×1280 content and acknowledges its drawn frame', t => {
  const f = fixture(t); assert.equal(f.sent[0].type, 'game-view-layout-capabilities');
  f.send(f.request()); const result = f.game.layout;
  assert.equal(result.status, 'applied'); assert.equal(result.contentRect.height, 474);
  assert.equal(result.contentRect.y, 110); assert.ok(result.contentRect.x >= 18);
  assert.equal(f.sent.filter(value => value.type === 'game-view-layout').length, 0);
  assert.ok(f.background.scale >= f.game.fullWidth / 720 && f.background.scale >= f.game.fullHeight / 1280);
  assert.equal(f.game.entryScreen.geometry[2], f.game.offsetX);
  assert.equal(f.game.entryScreen.geometry[3], f.game.offsetY);
  assert.equal(f.resolutions.at(-1)[2], 'exact'); assert.equal(f.camera.orthoHeight, f.game.fullHeight / 2);
  const position = { ...f.game.contentRoot.position }; f.send(f.request({ revision: 2 }));
  assert.deepEqual(f.game.contentRoot.position, position, 'repeat layout recomputes from design dimensions');
  f.draw(); assert.equal(f.sent.at(-1).payload.revision, 2); assert.equal(f.sent.at(-1).payload.surface, 1);
});

test('camera conversion governs touches; layout changes cancel the old gesture and insufficient space disables input', t => {
  const f = fixture(t); f.send(f.request());
  f.game.onTouchStart(f.touch(9, 10, 20)); assert.equal(f.game.begins.length, 1);
  assert.equal(f.game.begins[0].point.x, 10); assert.equal(f.game.begins[0].point.y, 20);
  f.send(f.request({ revision: 2, inputEnabled: false }));
  assert.equal(f.blocker.active, true); f.game.onTouchEnd(f.touch(9, 10, 20)); assert.equal(f.game.ends.length, 0);
  f.game.onTouchStart(f.touch(10, 10, 20)); assert.equal(f.game.begins.length, 1);
  f.send(f.request({ revision: 3, autoScale: 0 })); assert.equal(f.game.layout.status, 'insufficient_space');
  assert.deepEqual(f.game.layout.inputRegions, []); assert.equal(f.blocker.active, true);
  f.send(f.request({ revision: 4 })); assert.equal(f.blocker.active, false);
});

test('the rendered menu center and edges hit through the real camera input path at full size and asymmetric safe insets',t=>{
 const f=fixture(t),opened=[],methods=Object.getPrototypeOf(f.game);
 const {MORE_BUTTON}=require('../temp/core-tests/game/GamePresentation');
 Object.assign(f.game,{
  modal:'none',pressScope:{},powerups:{action:()=>null},removeSelection:{active:false},
  network:{ready:true,connectionGeneration:1,config:{userId:'me'},room:{id:'room',matchId:'match'}},
  begin:methods.begin,end:methods.end,move:methods.move,play(){},openModal:modal=>opened.push(modal),
 });
 let id=100;
 for(const [index,geometry]of [
  {viewSize:{width:720,height:1280},safeInsets:{left:0,top:0,right:0,bottom:0}},
  {viewSize:{width:390,height:844},safeInsets:{left:18,top:110,right:6,bottom:260}},
  {viewSize:{width:844,height:390},safeInsets:{left:70,top:5,right:20,bottom:30}},
 ].entries()){
  f.send(f.request({...geometry,revision:index+1}));const layout=f.game.layout;
  f.camera.screenToWorld=p=>({x:(p.x-layout.viewSize.width/2)/layout.scale,y:(p.y-layout.viewSize.height/2)/layout.scale,z:0});
  const event=(dx,dy)=>f.touch(id,
   (MORE_BUTTON.x+dx+f.game.offsetX)*layout.scale+layout.viewSize.width/2,
   (MORE_BUTTON.y+dy+f.game.offsetY)*layout.scale+layout.viewSize.height/2);
  for(const dx of [-47,0,47])for(const dy of [-47,0,47]){
   const before=opened.length,touch=event(dx,dy);id++;
   f.game.onTouchStart(touch);f.game.onTouchEnd(touch);
   assert.equal(opened.length,before+1,`${geometry.viewSize.width}x${geometry.viewSize.height} menu ${dx},${dy}`);
   assert.equal(f.game.pointer,null);
  }
  const before=opened.length;
  const start=event(0,0),outside=event(-60,0);id++;
  f.game.onTouchStart(start);f.game.onTouchMove(outside);f.game.onTouchEnd(outside);
  assert.equal(opened.length,before,'dragging out cancels');
  const cancelled=event(0,0);id++;
  f.game.onTouchStart(cancelled);f.game.onTouchCancel(cancelled);f.game.onTouchEnd(cancelled);
  assert.equal(opened.length,before,'cancelled touch cannot open the menu');
 }
});

test('extra fingers cannot move or release the active gesture; a cancelled gesture cannot revive', t => {
  const f = fixture(t); f.send(f.request());
  f.game.onTouchStart(f.touch(1, 10, 20));
  f.game.onTouchStart(f.touch(2, 40, 50));
  f.game.onTouchMove(f.touch(2, 80, 90)); f.game.onTouchEnd(f.touch(2, 80, 90));
  assert.equal(f.game.pointer, 1); assert.equal(f.game.begins.length, 1);
  assert.equal(f.game.moves.length, 0); assert.equal(f.game.ends.length, 0);
  f.game.onTouchMove(f.touch(1, 15, 25));
  assert.deepEqual(f.game.moves.map(value => [value.point.x, value.point.y]), [[15, 25]]);
  assert.deepEqual([f.game.begins[0].point.x, f.game.begins[0].point.y], [10, 20]);
  f.send(f.request({ revision: 2 }));
  f.game.onTouchEnd(f.touch(1, 15, 25)); assert.equal(f.game.ends.length, 0);
  f.game.onTouchStart(f.touch(3, 20, 30)); f.game.onTouchEnd(f.touch(3, 22, 32));
  assert.deepEqual(f.game.ends.map(value => [value.id, value.point.x, value.point.y]), [[3, 22, 32]]);
});

// Model the Creator UI dispatcher ahead of global Input: even an avatar
// callback that returns immediately claims its rectangle and stops dispatch.
function portraitInput(f) {
  const scroll = { enabled: true }, cards = [];
  const eventNode = () => ({ enabled: true, children: [],
    pauseSystemEvents(recursive) { this.setEnabled(false, recursive); },
    resumeSystemEvents(recursive) { this.setEnabled(true, recursive); },
    setEnabled(value, recursive) {
      if (this.enabled === value) return;
      this.enabled = value;
      if (recursive) for (const child of this.children) child.setEnabled(value, true);
    },
  });
  const root = eventNode(); root.getComponent = () => scroll;
  f.game.scoreboard = root;
  function add(id, x) {
    const card = eventNode(); Object.assign(card, { x, y: -312 });
    cards.push(card); root.children.push(card); f.game.scoreEntries.set(id, { root: card });
    return card;
  }
  add('owner', 178); add('second', 270);
  function tap(id, x, y) {
    const claimed = cards.some(c => c.enabled && Math.abs(x - c.x) <= 44 && Math.abs(y - c.y) <= 56);
    if (!claimed) { f.game.onTouchStart(f.touch(id, x, y)); f.game.onTouchEnd(f.touch(id, x, y)); }
    return !claimed;
  }
  return { root, scroll, add, tap };
}

test('covered avatar UI dispatch cannot swallow any part of entry or result buttons', t => {
  const f = fixture(t), ui = portraitInput(f);
  f.game.openModal('waiting');
  for (const x of [25, 145, 265]) for (const y of [-325, -350, -375]) {
    assert.equal(ui.tap(f.game.begins.length + 20, x, y), true, `button at ${x},${y} must reach global Input`);
  }
  assert.equal(f.game.begins.length, 9); assert.equal(f.game.ends.length, 9);
  assert.equal(ui.scroll.enabled, false);
  // Results and menus keep the background visible, but its card listeners must
  // stay paused through viewport changes as well.
  for (const modal of ['pause', 'rules', 'over']) {
    f.game.modal = modal; f.game.resizeFullView(720, 1280);
    assert.equal(ui.tap(50, 145, -325), true, modal);
  }
  f.game.openModal('none');
  assert.equal(ui.scroll.enabled, true); assert.equal(ui.tap(60, 145, -325), false, 'visible portrait receives its own touch again');
});

test('a newly added avatar stays paused even when its parent was already paused', t => {
  const f = fixture(t), ui = portraitInput(f);
  f.game.openModal('waiting');
  const late = ui.add('new-player', 100);
  assert.equal(late.enabled, true);
  f.game.updateScoreboardInput();
  assert.equal(late.enabled, false); assert.equal(ui.tap(80, 100, -325), true);
  f.game.openModal('none'); assert.equal(late.enabled, true);
  f.send(f.request({ inputEnabled: false })); assert.equal(late.enabled, false);
});

test('older revisions and surfaces cannot replace layout; an obsolete or destroyed frame cannot acknowledge it', t => {
  const f = fixture(t); f.send(f.request({ revision: 5, surface: 2 })); const obsolete = [...f.frames][0];
  f.send(f.request({ revision: 4, surface: 2 })); assert.equal(f.game.layout.revision, 5);
  f.send(f.request({ revision: 100, surface: 1 })); assert.equal(f.game.layout.surface, 2);
  f.send(f.request({ revision: 6, surface: 2 })); obsolete();
  assert.equal(f.sent.filter(value => value.type === 'game-view-layout').length, 0);
  f.game.dead = true; f.draw(); assert.equal(f.sent.filter(value => value.type === 'game-view-layout').length, 0);
});


test('Runtime destroy releases owned resources before acknowledging without a later Cocos frame', async t => {
  const f = fixture(t), log = f.lifecycle;
  f.send(f.request());
  const lateFrame = [...f.frames][0];
  Object.assign(f.game, {
    benchmarkRows: [], fruitArt: new Map(), gameAudio: { dispose() { log.push('audio'); } },
    network: { dispose() { log.push('network'); }, error: '' },
    appearance: { dispose() { log.push('appearance'); } }, uiArt: { release() { log.push('atlas'); } },
  });
  f.game.node.destroy = () => log.push('deferred-node-destroy');
  f.receive({ type: 'destroy' });
  assert.equal(f.frames.size, 0);
  for (const resource of ['audio', 'network', 'appearance', 'atlas', 'input:start', 'input:move', 'input:end', 'input:cancel', 'game:hide', 'game:show']) {
    assert.ok(log.indexOf(resource) >= 0 && log.indexOf(resource) < log.indexOf('released'), resource);
  }
  assert.ok(log.indexOf('released') < log.indexOf('deferred-node-destroy'));
  lateFrame(); f.game.onDestroy(); f.receive({ type: 'destroy' });
  assert.equal(log.filter(value => value === 'released').length, 1);
  assert.equal(log.filter(value => value === 'network').length, 1);
  assert.equal(f.game.sceneAlive(), false, 'deferred Cocos destruction must not leave the component live');
});

test('initial resource failure reports Runtime error; a successful load reports ready', async t => {
  for (const fail of [true, false]) {
    const f = fixture(t);
    Object.assign(f.game, { uiArt: {}, network: { error: '' },
      updateEntryScreen() {}, networkChanged() {},
      appearance: { async load() { if (fail) throw Error('missing bundled image'); return true; } },
      commitAppearance() {},
    });
    await f.game.loadInitialAppearance();
    assert.deepEqual(f.lifecycle, [fail ? 'error:watermelon_startup_failed' : 'ready']);
    f.game.platformHost.release(); f.game.platformHost.startupFailed();
    assert.equal(f.lifecycle.filter(value => value.startsWith('error:')).length, fail ? 1 : 0);
  }
});

test('a pending resource failure after Runtime destroy cannot signal ready or startup error', async t => {
  const f = fixture(t); let reject;
  Object.assign(f.game, { uiArt: {}, network: { error: '', dispose() {} }, appearance: { dispose() {}, load() { return new Promise((_, no) => { reject = no; }); } },
    benchmarkRows: [], fruitArt: new Map(), audioSources: {}, updateEntryScreen() {}, networkChanged() {},
  });
  f.game.uiArt = { release() {} }; f.game.node.destroy = () => {};
  const pending = f.game.loadInitialAppearance();
  f.receive({ type: 'destroy' }); reject(Error('late timeout')); await pending;
  assert.equal(f.lifecycle.filter(value => value === 'ready' || value.startsWith('error:')).length, 0);
});
