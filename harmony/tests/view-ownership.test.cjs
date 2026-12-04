'use strict';
// Execute the actual View lifecycle/handler methods and pinned WorkerPort event
// ownership. ArkUI rendering and Native callbacks are controlled test boundaries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require('/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript');
const template = process.env.HARMONY_TEMPLATE_ROOT || '/Applications/CocosCreator.app/Contents/Resources/resources/3d/engine/templates/harmonyos-next/entry/src/main/ets';
const compile = source => ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
} }).outputText;
const source = fs.readFileSync(path.join(root, 'harmony/har/BilliardsCocosView.ets'), 'utf8');
const viewCode = compile(source.slice(0, source.indexOf('  @Builder\n'))
  .replace('export struct GamePlatformView', 'export class GamePlatformView') + '\n}');
function hostModels(file, decorator, globals) {
  const input = fs.readFileSync(path.join(root, 'harmony/har', file), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(compile(input.slice(0, input.indexOf(decorator))), {
    module, exports: module.exports, Observed: value => value, ...globals,
  });
  return module.exports;
}

function workerPort() {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    vm.runInNewContext(compile(fs.readFileSync(file, 'utf8')), { module, exports: module.exports, console,
      require(name) {
        if (name.startsWith('@')) return {};
        assert(name.startsWith('.')); return load(path.resolve(path.dirname(file), name + '.ts'));
      } });
    return module.exports;
  }
  return new (load(path.join(template, 'common/WorkerPort.ts')).WorkerPort)();
}

function session(epoch) {
  return {
    bindingEpoch: epoch, owner: '', closing: false, begins: 0, finishes: 0, starts: 0, detaches: 0, viewports: [], events: [],
    layout: { usesProtocol: false, inputChanged: undefined },
    attachView(_ability, owner) { if (this.closing || this.owner && this.owner !== owner) return false; this.owner = owner; return true; },
    authorizeView() { return Promise.resolve(true); },
    ownsView(owner) { return !this.closing && this.owner === owner; },
    beginViewBinding(owner) { if (!this.ownsView(owner)) return false; this.begins++; return true; },
    finishViewBinding() { this.finishes++; },
    engineStarting() { if (this.closing) return false; this.starts++; return true; },
    detachView(owner) { if (this.owner === owner) { this.owner = ''; this.detaches++; } },
    setViewport(...args) { this.viewports.push(args); },
    onNativeEvent(...args) { this.events.push(args); },
  };
}

function fixture() {
  const port = workerPort(), posts = [], bindings = [], listeners = [];
  port.initPort({ postMessage(message) { posts.push(message); } });
  const on = port.on.bind(port);
  port.on = (name, callback, target) => { listeners.push({ name, callback, target }); return on(name, callback, target); };
  let nextId = 0, bind = () => true;
  const native = { getContext: () => ({ registerFunction() {}, onPageShow() {}, onPageHide() {} }),
    bindXComponent(component, epoch, mountToken) { bindings.push({ component, epoch, mountToken }); return bind(component, epoch, mountToken); } };
  const mediaCalls = [];
  class WebviewController {
    loadUrl(address) { mediaCalls.push(['loadUrl', address]); }
    loadData(...args) { mediaCalls.push(['loadData', ...args]); }
    runJavaScript(script) { mediaCalls.push(['script', script]); return Promise.resolve(); }
    accessForward() { return true; }
    accessBackward() { return true; }
  }
  class VideoController {
    start() { mediaCalls.push(['startVideo']); }
    stop() { mediaCalls.push(['stopVideo']); }
    pause() { mediaCalls.push(['pauseVideo']); }
    setCurrentTime(value) { mediaCalls.push(['seek', value]); }
    requestFullscreen(value) { mediaCalls.push(['fullscreen', value]); }
    exitFullscreen() { mediaCalls.push(['fullscreen', false]); }
  }
  const rect = { left: 0, top: 0, width: 0, height: 0 };
  const window = {
    AvoidAreaType: { TYPE_SYSTEM: 0, TYPE_CUTOUT: 1, TYPE_NAVIGATION_INDICATOR: 2 },
    async getLastWindow() {
      return { on() {}, off() {}, getWindowProperties: () => ({ windowRect: rect }),
        getWindowAvoidArea: () => ({ leftRect: rect, rightRect: rect, topRect: rect, bottomRect: rect }) };
    },
  };
  const text = hostModels('HostTextInput.ets', '@CustomDialog', {
    EnterKeyType: { Done: 0, Send: 1, Search: 2, Go: 3, Next: 4 },
    InputType: { Normal: 0, Password: 1, Email: 2, Number: 3, NUMBER_DECIMAL: 4, PhoneNumber: 5 },
    TextAlign: { Start: 0, Center: 1, End: 2 },
  });
  const media = hostModels('HostMediaOverlays.ets', '@Component', {
    require: () => ({ default: { WebviewController } }), VideoController, SeekMode: { Accurate: 0 },
  });
  const module = { exports: {} }, decorator = () => {};
  vm.runInNewContext(viewCode, {
    module, exports: module.exports, console, Map, Number, getContext: () => ({}),
    Component: value => value, ObjectLink: decorator, State: decorator,
    Watch: () => decorator, Prop: decorator,
    PanDirection: { Up: 1, Down: 2 }, PanGestureOptions: class {}, SourceType: { Mouse: 1, TouchScreen: 2 },
    CustomDialogController: class { constructor(options) { this.options = options; } open() {} close() {} },
    DialogAlignment: { Bottom: 0 }, px2vp: value => value / 2, $rawfile: path => path,
    require(name) {
      if (name === 'libcocos.so') return { default: native };
      if (name === '@kit.ArkTS') return { util: { generateRandomUUID: () => 'view-' + ++nextId } };
      if (name === '../common/WorkerPort') return { WorkerPort: { getInstance: () => port } };
      if (name === '../HostTextInput') return { ...text, HostTextInput: options => options };
      if (name === '../HostMediaOverlays') return media;
      if (name === '@ohos.window') return { default: window };
      if (name === '../common/Constants') return { ContextType: {} };
      return {};
    },
  });
  return { port, posts, bindings, listeners, mediaCalls, setBind(value) { bind = value; },
    emit(name, ...args) { return listeners.findLast(item => item.name === name).callback(...args); },
    view(runtime, model = { session: runtime, visible: true }) {
      const view = new module.exports.GamePlatformView(); view.model = model; view.aboutToAppear(); return view;
    },
  };
}

test('Surface creation identity captures the Builder Session epoch and the actual View owner before onLoad', () => {
  const identity = source.match(/private CocosSurface\(session: BilliardsSession, mountToken: string\)\s*\{\s*XComponent\(\{ id: (.*?), type: 'surface'/);
  assert(identity, 'the XComponent must declare its identity inside the captured Session Builder');
  const expression = new Function('session', 'mountToken', 'return ' + identity[1]);
  const id = function(runtime) { return expression(runtime, this.ownerId); };
  const f = fixture(), old = session(11), next = session(12), view = f.view(old);
  view.model.session = next;
  assert.equal(id.call(view, old), 'hjgame-11-' + view.ownerId);
  assert.equal(id.call(view, next), 'hjgame-12-' + view.ownerId);
  const other = f.view(session(11));
  assert.notEqual(id.call(view, old), id.call(other, old));
  const longest = id.call({ ownerId: '01234567-89ab-cdef-0123-456789abcdef' }, session(Number.MAX_SAFE_INTEGER));
  assert(longest.length < 128);
});

test('cleared model makes queued View load, area, viewport and dialog callbacks inert', () => {
  const f = fixture(), runtime = session(1), view = f.view(runtime);
  f.emit('showEditBox', 'room');
  const dialog = view.textDialog.options;
  view.model.session = undefined;
  view.onSurfaceLoad(runtime, {}); view.onSurfaceAreaChanged(runtime, { width: 100, height: 200 }); view.applyViewport();
  dialog.cancel();
  assert.equal(f.bindings.length, 0); assert.equal(f.posts.length, 0); assert.equal(runtime.begins, 0);
  assert.equal(runtime.viewports.length, 0); assert.equal(view.surfaceWidth, 0);
});

test('text input keeps the Worker payload, submits once and ignores a closed dialog', () => {
  const f = fixture(), view = f.view(session(1));
  f.emit('showEditBox', 'initial', 'done', 'number', 6);
  const dialog = view.textDialog.options;
  assert.equal(dialog.builder.request.limit, 6);
  dialog.builder.onInput('123456');
  dialog.builder.onFinish(true);
  dialog.cancel();
  dialog.builder.onInput('stale');
  assert.deepEqual(f.posts.map(message => [message.data.name, message.data.param]), [
    ['onTextInput', '123456'], ['onConfirm', '123456'], ['onComplete', '123456'],
  ]);
});

test('web commands use the original tag after a different overlay is removed', () => {
  const f = fixture(), view = f.view(session(1));
  f.emit('createWebView', 1);
  f.emit('createWebView', 2);
  assert.equal(f.emit('canGoBack', 2), false);
  f.emit('removeWebView', 1);
  f.emit('loadUrl', 2, 'https://example.test/');
  f.emit('loadHTMLString', 2, '<p>Game</p>', 'https://example.test/');
  f.emit('evaluateJS', 2, 'document.title');
  f.emit('setWebViewRect', 2, 20, 30, 100, 120);
  const item = view.web(2);
  item.connect();
  assert.equal(item.frame.width, 50);
  assert.equal(f.emit('canGoBack', 2), true);
  view.reportWeb(item, 'onPageEnd', 'https://example.test/');
  f.emit('removeWebView', 2);
  view.reportWeb(item, 'onPageEnd', 'https://example.test/stale');
  assert.deepEqual(f.mediaCalls, [
    ['loadData', '<p>Game</p>', 'text/html', 'UTF-8', 'https://example.test/'],
    ['script', 'document.title'],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts.map(message => message.data.param))),
    [{ viewTag: 2, url: 'https://example.test/' }]);
});

test('video preserves the rawfile path, deferred playback and numeric Worker replies', () => {
  const f = fixture(), view = f.view(session(1));
  f.emit('createVideo', 7);
  f.emit('setVideoUrl', 7, 1, 'movies/intro.mp4');
  f.emit('startVideo', 7);
  const item = view.video(7);
  assert.equal(item.source, 'Resources/movies/intro.mp4');
  assert.deepEqual(f.mediaCalls, []);
  item.prepare(18);
  item.time = 3;
  assert.equal(f.emit('getVideoDuration', 7), 18);
  assert.equal(f.emit('currentTime', 7), 3);
  view.reportVideo(item, 6, 18);
  f.emit('seekVideoTo', 7, 8);
  view.aboutToDisappear();
  view.reportVideo(item, 7, 8);
  assert.deepEqual(f.mediaCalls, [['startVideo'], ['seek', 8]]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts.map(message => message.data.param))),
    [{ videoTag: 7, videoEvent: 6, args: 18 }]);
});

test('replacement model cannot receive old Surface load/area callbacks even after this View is rebound', () => {
  const f = fixture(), old = session(1), next = session(2), view = f.view(old);
  const staleEvent = f.listeners.find(value => value.name === 'exitGame').callback;
  view.model = { session: next, visible: true }; view.attachRuntime();
  view.onSurfaceLoad(old, {}); view.onSurfaceAreaChanged(old, { width: 999, height: 999 }); staleEvent();
  assert.equal(f.bindings.length, 0); assert.equal(next.viewports.length, 0); assert.equal(next.events.length, 0);
  assert.equal(old.detaches, 1); assert.equal(view.boundSession, next);
  view.onSurfaceLoad(next, { id: 'new' }); view.onSurfaceAreaChanged(next, { width: 100, height: 200 });
  assert.equal(f.bindings.length, 1); assert.equal(f.bindings[0].epoch, 2);
  assert.equal(next.begins, 1); assert.equal(next.finishes, 1); assert.equal(next.starts, 1); assert.equal(next.viewports.length, 1);
  assert.equal(f.posts.length, 1); assert.equal(f.posts[0].data.name, 'onXCLoad');
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts[0].data.param)), [2, view.ownerId]);
  assert.equal(f.bindings[0].mountToken, view.ownerId);
});

test('Builder admission waits for Native authorization and a late ACK cannot authorize a replaced mount', async () => {
  const f = fixture(), runtime = session(13), authorizations = [];
  runtime.authorizeView = () => new Promise(resolve => { authorizations.push(resolve); });
  const view = f.view(runtime), oldToken = view.ownerId;
  assert.equal(view.resourceReady, false); assert.equal(f.bindings.length, 0);
  view.aboutToDisappear(); view.aboutToAppear();
  const nextToken = view.ownerId; assert.notEqual(oldToken, nextToken);
  view.onSurfaceLoad(runtime, {}, oldToken); assert.equal(f.bindings.length, 0);
  authorizations[0](true); await Promise.resolve(); assert.equal(view.resourceReady, false);
  authorizations[1](true); await Promise.resolve();
  assert.equal(view.resourceReady, true);
});

test('Native authorization received after View removal cannot create an XComponent', async () => {
  const f = fixture(), runtime = session(14); let authorize;
  runtime.authorizeView = () => new Promise(resolve => { authorize = resolve; });
  const view = f.view(runtime);
  view.aboutToDisappear(); authorize(true); await Promise.resolve();
  assert.equal(view.resourceReady, false); assert.equal(f.bindings.length, 0);
});

test('late disappearance of an old View cannot detach a new owner or remove its WorkerPort listeners', () => {
  const f = fixture(), runtime = session(7), old = f.view(runtime);
  runtime.detachView(old.ownerId);
  const current = f.view(runtime);
  old.onSurfaceLoad(runtime, {}); old.onSurfaceAreaChanged(runtime, { width: 999, height: 999 }); old.aboutToDisappear();
  assert.equal(runtime.owner, current.ownerId); assert.equal(runtime.detaches, 1); assert.equal(f.bindings.length, 0);
  f.port.emit('exitGame');
  assert.deepEqual(runtime.events, [['sdkError', 'game_exit_requested']]);
  current.aboutToDisappear(); f.port.emit('exitGame'); assert.equal(runtime.events.length, 1);
});

test('synchronous destroy inside Native binding cannot start the engine and always finishes binding scope', () => {
  const f = fixture(), runtime = session(3), view = f.view(runtime);
  f.setBind(() => { runtime.closing = true; view.model.session = undefined; return true; });
  view.onSurfaceLoad(runtime, {});
  assert.equal(runtime.begins, 1); assert.equal(runtime.finishes, 1); assert.equal(runtime.starts, 0);
  assert.equal(f.posts.length, 0); assert.equal(runtime.events.length, 0);
});

for (const throws of [false, true]) test(`Native binding ${throws ? 'exception' : 'failure'} never marks engine startup`, () => {
  const f = fixture(), runtime = session(3), view = f.view(runtime);
  f.setBind(() => { if (throws) throw Error('private native details'); return false; });
  view.onSurfaceLoad(runtime, {});
  assert.equal(runtime.begins, 1); assert.equal(runtime.finishes, 1); assert.equal(runtime.starts, 0); assert.equal(f.posts.length, 0);
  assert.deepEqual(runtime.events, [['sdkError', 'xcomponent_binding_failed']]);
});

test('Native binding reentry into a replacement model cannot start either wrong Session', () => {
  const f = fixture(), runtime = session(4), replacement = session(5), view = f.view(runtime);
  f.setBind(() => { view.model.session = replacement; return true; });
  view.onSurfaceLoad(runtime, {});
  assert.equal(runtime.finishes, 1); assert.equal(runtime.starts, 0); assert.equal(replacement.starts, 0); assert.equal(f.posts.length, 0);
});

test('missing component, closing or foreign-owned Session is rejected before calling Native bind', () => {
  for (const state of ['missing-component', 'closing', 'foreign-owner']) {
    const f = fixture(), runtime = session(9), view = f.view(runtime);
    if (state === 'closing') runtime.closing = true;
    else if (state === 'foreign-owner') runtime.owner = 'another-view';
    view.onSurfaceLoad(runtime, state === 'missing-component' ? undefined : {});
    if (state !== 'missing-component') view.onSurfaceAreaChanged(runtime, { width: 100, height: 200 });
    assert.equal(f.bindings.length, 0); assert.equal(runtime.begins, 0); assert.equal(runtime.viewports.length, 0);
  }
});

test('wheel messages capture the exact Session and View identity before Worker enqueue', () => {
  const f = fixture(), runtime = session(7), view = f.view(runtime), oldToken = view.ownerId;
  view.onMouseWheel(runtime, 'actionStart', { source: 1, offsetY: 0 }, oldToken);
  view.onMouseWheel(runtime, 'actionUpdate', { source: 1, offsetY: -32.5 }, oldToken);
  view.aboutToDisappear(); view.aboutToAppear();
  const currentToken = view.ownerId; assert.notEqual(currentToken, oldToken);
  view.onMouseWheel(runtime, 'actionEnd', { source: 1, offsetY: -32.5 }, oldToken);
  view.onMouseWheel(runtime, 'actionEnd', { source: 1, offsetY: 18 }, currentToken);
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts)), [
    { type: 'async', data: { name: 'gamePlatformMouseWheel', param: ['actionStart', 0, 7, oldToken] } },
    { type: 'async', data: { name: 'gamePlatformMouseWheel', param: ['actionUpdate', -32.5, 7, oldToken] } },
    { type: 'async', data: { name: 'gamePlatformMouseWheel', param: ['actionEnd', 18, 7, currentToken] } },
  ]);
  assert(!source.includes('mouseWheelNapi'), 'wheel must use the identity-bearing Worker route');
});

test('wheel callbacks from cleared/replaced models, revoked owners or non-mouse sources are inert', () => {
  for (const state of ['cleared', 'replaced', 'revoked', 'closing', 'non-mouse']) {
    const f = fixture(), runtime = session(9), view = f.view(runtime), token = view.ownerId;
    if (state === 'cleared') view.model.session = undefined;
    if (state === 'replaced') { view.model.session = session(10); view.attachRuntime(); }
    if (state === 'revoked') runtime.owner = 'other-view';
    if (state === 'closing') runtime.closing = true;
    view.onMouseWheel(runtime, 'actionUpdate', { source: state === 'non-mouse' ? 2 : 1, offsetY: 12 }, token);
    assert.equal(f.posts.length, 0, state);
  }
});
