const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function harness() {
  const events = [], frames = new Set();
  let handler, detached = 0, ready = 0, released = 0;
  const globals = { cocosGameRuntime: {
    attach(value) { handler = value; return () => { detached++; }; },
    ready() { ready++; }, released() { released++; },
  } };
  class Component {
    constructor() {
      const handlers = new Map();
      this.node = {
        eventsDead: false,
        emit(...event) { assert.equal(this.eventsDead, false); events.push(event); },
        once(type, callback) { handlers.set(type, callback); },
        off(type, callback) { assert.equal(this.eventsDead, false); assert.equal(handlers.get(type), callback); handlers.delete(type); },
        destroy: () => { handlers.get('node-destroyed')?.(); this.node.eventsDead = true; this.onDestroy(); },
      };
    }
  }
  const cc = { Component, Node: {EventType: {NODE_DESTROYED: 'node-destroyed'}},
    isValid: node => !node.eventsDead, _decorator: { ccclass: () => target => target }, Director: { EVENT_AFTER_DRAW: 'draw' },
    director: { once(event, fn) { frames.add(fn); }, off(event, fn) { frames.delete(fn); } } };
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../assets/scripts/Game.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true } }).outputText;
  const api = {};
  new Function('require', 'exports', 'globalThis', code)(id => {
    if (id === './Example') return { createExample: () => ({setPaused() {}, dispose() {}}) };
    assert.equal(id, 'cc'); return cc;
  }, api, globals);
  const game = new api.Game(); game.onLoad();
  return { game, frames, events, send: event => handler(event), counts: () => ({ ready, released, detached }) };
}
test('ready follows a rendered frame; pause/audio reach gameplay; destruction cancels old callbacks', () => {
  const h = harness();
  assert.equal(h.counts().ready, 0);
  [...h.frames][0](); assert.equal(h.counts().ready, 1);
  h.send({ type: 'pause' }); h.send({ type: 'setAudio', enabled: false });
  assert.equal(h.events[0][0], 'sdk-pause'); assert.equal(h.events[1][0], 'sdk-setAudio');
  h.send({ type: 'destroy' }); h.game.onDestroy();
  assert.deepEqual(h.counts(), { ready: 1, released: 1, detached: 1 });
  assert.equal(h.frames.size, 0);
});
test('destroy before first frame never reports ready', () => {
  const h = harness(), late = [...h.frames][0];
  h.send({ type: 'destroy' }); late();
  assert.equal(h.counts().ready, 0); assert.equal(h.counts().released, 1);
});
test('component removal cleans live nodes; node destruction cleans before event processors die', () => {
  const standalone = harness(); standalone.game.onDestroy(); standalone.game.onDestroy();
  assert.deepEqual(standalone.counts(), {ready: 0, released: 1, detached: 1});
  assert.equal(standalone.events.filter(([type]) => type === 'sdk-cleanup').length, 1);
  const recursive = harness(); recursive.send({type: 'destroy'});
  assert.equal(recursive.game.node.eventsDead, true);
  assert.equal(recursive.events.filter(([type]) => type === 'sdk-cleanup').length, 1);
  assert.deepEqual(recursive.counts(), {ready: 0, released: 1, detached: 1});
});
test('visible example counts taps only while alive and active', () => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../assets/scripts/Example.ts'), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
  const exports = {};
  new Function('require', 'exports', code)(() => ({}), exports);
  const state = new exports.SampleState();
  assert.equal(state.tap(), 1);
  state.paused = true; assert.equal(state.tap(), 1);
  state.paused = false; assert.equal(state.tap(), 2);
  state.dispose(); assert.equal(state.tap(), 2);
});
test('visible example keeps UI renderers on separate nodes and provides tap feedback', () => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../assets/scripts/Example.ts'), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
  class UITransform { setContentSize() {} }
  class Graphics { clear() {} roundRect() {} fill() {} }
  class Label {}
  Label.HorizontalAlign = {CENTER: 1}; Label.VerticalAlign = {CENTER: 1};
  class Camera {}
  Camera.ProjectionType = {ORTHO: 1};
  class Canvas {}
  class Color { constructor(...values) { this.values = values; } }
  class Vec3 {}
  class Node {
    constructor(name) { this.name = name; this.children = []; this.components = []; this.events = new Map(); }
    addChild(node) { this.children.push(node); }
    addComponent(Type) {
      if ([Graphics, Label].includes(Type)) {
        assert.equal(this.components.some(value => value instanceof Graphics || value instanceof Label), false,
          'Native RenderEntity cannot be shared by Graphics and Label');
      }
      const result = new Type(); this.components.push(result); return result;
    }
    setPosition() {}
    on(type, callback) { this.events.set(type, callback); }
    off(type, callback) { assert.equal(this.destroyed, undefined); assert.equal(this.events.get(type), callback); this.events.delete(type); }
    destroy() { this.destroyed = true; }
  }
  Node.EventType = {TOUCH_END: 'touch-end'};
  const exports = {};
  const isValid = node => !node.destroyed && !node.destroying;
  new Function('require', 'exports', code)(() => ({Node, isValid, Layers: {Enum: {UI_2D: 1}}, UITransform,
    Vec3, Camera, Color, Canvas, Graphics, Label}), exports);
  const parent = new Node('game'), sample = exports.createExample(parent);
  const card = parent.children[0].children[0], text = card.children[0];
  const graphic = card.components.find(value => value instanceof Graphics);
  const label = text.components.find(value => value instanceof Label);
  assert.ok(label.string.includes('Tap to count: 0'));
  const original = graphic.fillColor.values;
  card.events.get('touch-end')();
  assert.ok(label.string.includes('Tap to count: 1'));
  assert.notDeepEqual(graphic.fillColor.values, original);
  sample.setPaused(true); card.events.get('touch-end')();
  assert.ok(label.string.includes('Tap to count: 1')); assert.ok(label.string.includes('Paused'));
  sample.dispose(); assert.equal(card.events.size, 0); assert.equal(parent.children[1].destroyed, true);
  sample.dispose(); // Idempotent, including after its owned nodes are gone.
  const dying = new Node('destroying parent'), recursive = exports.createExample(dying);
  dying.destroying = true;
  recursive.dispose();
  assert.equal(dying.children.some(node => node.destroyed), false, 'Parent owns child destruction');
  const gone = new Node('dead parent'), late = exports.createExample(gone);
  gone.destroyed = true; gone.children[0].children[0].destroyed = true;
  assert.doesNotThrow(() => late.dispose(), 'Never call off on a destroyed child event processor');
});
