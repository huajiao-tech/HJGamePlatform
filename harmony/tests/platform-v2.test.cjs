'use strict';
// Execute the real ArkTS sources. Only OS, filesystem and engine boundaries are faked.
// These checks do not establish HAR build, device behavior or TEST deployment readiness.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const ts = require(process.env.HARMONY_TYPESCRIPT || '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript');
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function clock() {
  const timers = new Map(); let sequence = 0;
  return { timers, setTimeout(fn, delay) { const id = ++sequence; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, fire(delay) {
      for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.fn(); }
    } };
}
const base = {
  '@ohos.process': { default: { pid: 7, tid: 7 } },
  '@kit.ArkTS': { url: { URL }, util: { generateRandomUUID: () => 'test-uuid', TextDecoder: {
    create: () => ({ decodeToString: bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes) })
  }, TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } } } },
  '@kit.AbilityKit': {}, '@kit.CoreFileKit': { fileIo: {} }, '@kit.BasicServicesKit': { zlib: {} },
  '@kit.RemoteCommunicationKit': { rcp: {} },
  '@kit.CryptoArchitectureKit': { cryptoFramework: { createMd() {
    const hash = crypto.createHash('sha256');
    return { async update({ data }) { hash.update(data); }, async digest() { return { data: new Uint8Array(hash.digest()) }; } };
  } } }
};
function loader(stubs = {}, timer = clock(), sourceRoot = path.join(root, 'harmony/har')) {
  const cache = {};
  function load(name) {
    if (Object.hasOwn(stubs, name)) return stubs[name];
    if (Object.hasOwn(base, name)) return base[name];
    if (cache[name]) return cache[name].exports;
    const file = path.join(sourceRoot, name.replace(/^\.\//, '') + '.ets');
    const module = { exports: {} }; cache[name] = module;
    const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true
    } }).outputText;
    vm.runInNewContext(output, { module, exports: module.exports, require: load, ...timer,
      vp2px: value => value * 2.625,
      Promise, Map, Set, Error, Uint8Array, ArrayBuffer, DataView, Observed: value => value,
      encodeURIComponent, console }, { filename: file });
    return module.exports;
  }
  return load;
}
function harmonyPorts() {
  const template = process.env.HARMONY_TEMPLATE_ROOT || '/Applications/CocosCreator.app/Contents/Resources/resources/3d/engine/templates/harmonyos-next/entry/src/main/ets';
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS
    } }).outputText;
    vm.runInNewContext(source, { module, exports: module.exports, console, require(name) {
      if (name === '@ohos.worker' || name === '@kit.ArkTS') return {};
      assert(name.startsWith('.'), `Unexpected port import: ${name}`);
      return load(path.resolve(path.dirname(file), name + '.ts'));
    } }, { filename: file });
    return module.exports;
  }
  const { WorkerPort } = load(path.join(template, 'common/WorkerPort.ts'));
  const { UiPort } = load(path.join(template, 'workers/ui_port.ts'));
  const port = WorkerPort.getInstance(), ui = UiPort.getInstance();
  const uiSocket = { postMessage(message) { workerSocket.onmessage({ data: structuredClone(message) }); } };
  const workerSocket = { postMessage(message) { uiSocket.onmessage({ data: structuredClone(message) }); } };
  ui.initPort(uiSocket); port.initPort(workerSocket);
  return { port, ui, WorkerPort, workerSocket };
}
function viewLoad(binding) {
  const source = fs.readFileSync(path.join(root, 'harmony/har/BilliardsCocosView.ets'), 'utf8');
  const start = source.indexOf('  private onSurfaceLoad('), end = source.indexOf('  private panOption:', start);
  const method = source.slice(start, end).replace('private onSurfaceLoad', 'onSurfaceLoad');
  const code = ts.transpileModule('exports.View = class {' + method + '};', { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS
  } }).outputText;
  const sandbox = { exports: {}, nativerender: { bindXComponent: binding } };
  vm.runInNewContext(code, sandbox);
  return function(component) { return sandbox.exports.View.prototype.onSurfaceLoad.call(this, this.boundSession, component); };
}
function resetStarted(rt, epoch = 1) {
  rt.onNativeEvent('resetStarted', JSON.stringify({ protocolVersion: 1, runtimeEpoch: epoch, requestId: rt.resetRequest }));
}
function viewOwner(rt, posts) {
  return { ownerId: 'view', boundSession: rt, model: { session: rt },
    currentSession(expected) { return expected === rt && this.model.session === rt && rt.ownsView('view') ? rt : undefined; },
    workPort: { postMessage(...args) { posts.push(args); } } };
}
const mg = '9223372036854775807', uid = 'user/一', room = 'room/👨‍👩‍👧‍👦';
const resource = { url: 'https://cdn.example/game.zip', size: 128, sha256: 'a'.repeat(64), platform: 'harmony' };
const gameInfo = { mg_id: mg, name: 'new game', module: 'lobby-probe', module_version: '2.0.0', content_game_id: 'new-probe', sdk_version: '0.3.0', resource };
function session(overrides = {}) {
  return { session_id: 'session', ticket: 'ticket', expire_date: Date.now() + 60000, refresh_after_ms: 40000,
    room_id: room, mg_id: mg, user_info: { uid }, game: structuredClone(gameInfo), ...overrides };
}
function fixture(options = {}) {
  const timer = clock(), requests = [], runtimes = [], dispatches = [], downloads = [], callbacks = [];
  let response = options.response || session(); let finishDownload, finishDestroy;
  class HTTP {
    cancel() {}
    async close() {}
    async post(origin, route, body, ticket) {
      requests.push({ origin, route, body, ticket });
      if (route === '/v2/sdk/init') return options.initResponse || { host_contract: 2, environment: 'test', mg_info_list: [] };
      if (route.endsWith('/destroy')) return {};
      if (options.post) return options.post(route, body, ticket);
      return structuredClone(response);
    }
  }
  class Runtime {
    constructor(scope, network, listener) { this.scope = scope; this.network = network; this.listener = listener; runtimes.push(this); }
    loadingAnimation = { update() {}, complete() {} };
    prepare(value) { this.prepared = value; }
    dispatch(kind, payload) { dispatches.push({ kind, payload }); return Promise.resolve(true); }
    visibility() {}
    destroy() { return options.waitDestroy ? new Promise(resolve => { finishDestroy = resolve; }) : Promise.resolve(true); }
  }
  class Content {
    prepare(...args) {
      downloads.push(args);
      if (options.waitDownload) return new Promise(resolve => { finishDownload = resolve; });
      return Promise.resolve({ root: '/content/bundle', manifest: {} });
    }
    async close() { this.closed = true; }
  }
  const load = loader({ './PlatformHTTP': { PlatformHTTP: HTTP }, './PlatformConfiguration': { PlatformConfiguration: {
    read: async () => ({ origin: 'https://platform.example', endpoint: 'wss://platform.example/v2/ws', engineBuildId: 'engine' })
  } }, './PlatformContent': { PlatformContent: Content, validResource: loader()('./PlatformContent').validResource },
    './BilliardsSession': { BilliardsSession: Runtime, GPGameViewModel: class { visible = false; } } }, timer);
  const types = load('./PlatformTypes'), api = load('./GamePlatformV2');
  const sdk = new api.GamePlatformV2({ applicationInfo: { name: 'dev.gameplatform.test' }, filesDir: '/files' });
  const listener = { onGameStarted() { callbacks.push(['started']); }, onGameDestroyed() { callbacks.push(['destroyed']); },
    onExpireCode() { callbacks.push(['expire']); }, onError(...args) { callbacks.push(['error', ...args]); },
    onGameStateChange(...args) { callbacks.push(['state', ...args]); }, onPlayerStateChange(...args) { callbacks.push(['player', ...args]); } };
  const params = new types.GPLoadParams(uid, room, 'code', mg);
  return { timer, requests, runtimes, downloads, dispatches, callbacks, sdk, listener, params, types,
    setResponse(value) { response = value; }, finishDownload() { finishDownload({ root: '/content/bundle', manifest: {} }); },
    finishDestroy() { finishDestroy(true); },
    async initialize() {
      let result; sdk.initSDK(new types.GPInitParams('app', 'public-key', uid, new types.GPServiceConfig('https://platform.example')), code => { result = code; });
      await tick(); assert.equal(result, 0); return this;
    }, async load() { const controller = sdk.loadMG(params, listener); timer.fire(0); await tick(); return controller; },
    ready() {
      const runtime = runtimes.at(-1);
      runtime.listener('sceneReady', '');
      runtime.listener('windowPresented', JSON.stringify({ renderReady: true, sessionGeneration: runtime.scope.generation, mountToken: 'mounted' }));
      const emit = (value, overrides = {}) => runtime.listener('networkChanged', JSON.stringify({ schema: 2, ...runtime.scope, ...value, ...overrides }));
      emit({ type: 'connection', state: 'connected' }); emit({ type: 'state', room: { id: room, revision: 1 } }); return emit;
    }
  };
}
test('opaque IDs retain strings and enforce UTF-8/int64 boundaries', () => {
  const t = loader()('./PlatformTypes');
  assert(t.opaque('user/👨‍👩‍👧‍👦', 200)); assert(t.opaque('中'.repeat(42), 128));
  assert(!t.opaque('中'.repeat(43), 128)); assert(!t.opaque('\ud800', 128)); assert(!t.opaque('a\u0000', 128));
  assert(t.gameID(mg)); for (const id of ['9223372036854775808', '01', '0', 1001]) assert(!t.gameID(id));
});
test('a game published after init is authorized from session, without a local catalog whitelist', async () => {
  const f = await fixture().initialize(); assert.equal(f.sdk.getMGList().length, 0);
  await f.load(); assert.equal(f.runtimes.length, 1); assert.equal(f.downloads[0][1], 'new-probe');
  assert.equal(f.requests[0].body.platform, 'harmony'); assert.equal(f.requests[1].body.mg_id, mg);
  assert.equal(f.runtimes[0].network.expectedUserId, uid);
});
test('first session rejects absent, wrong-platform or invalid resource before launching', async () => {
  for (const invalid of [undefined, { ...resource, platform: 'ios' }, { ...resource, url: 'http://cdn.example/x' }, { ...resource, sha256: 'x' }]) {
    const value = session(); value.game.resource = invalid;
    const f = await fixture({ response: value }).initialize(); await f.load();
    assert.equal(f.runtimes.length, 0); assert(f.callbacks.some(x => x[0] === 'error'));
  }
});
test('started requires scene, authenticated authoritative state and current Window presentation', async () => {
  const f = await fixture().initialize(); await f.load(); const rt = f.runtimes[0];
  rt.listener('sceneReady', ''); await tick();
  const emit = (data, override = {}) => rt.listener('networkChanged', JSON.stringify({ schema: 2, ...rt.scope, ...data, ...override }));
  emit({ type: 'connection', state: 'connected' });
  emit({ type: 'state', room: { id: room, revision: 1 } }, { generation: 999 });
  assert.equal(f.callbacks.filter(x => x[0] === 'started').length, 0);
  emit({ type: 'state', room: { id: room, revision: 1 } });
  assert.equal(f.callbacks.filter(x => x[0] === 'started').length, 0, 'CPU scene and network do not prove Window present');
  rt.listener('windowPresented', JSON.stringify({ renderReady: true, sessionGeneration: 999, mountToken: 'old' }));
  assert.equal(f.callbacks.filter(x => x[0] === 'started').length, 0);
  rt.listener('windowPresented', JSON.stringify({ renderReady: true, sessionGeneration: rt.scope.generation, mountToken: 'new' }));
  emit({ type: 'state', room: { id: room, revision: 2 } });
  rt.listener('windowUnavailable', JSON.stringify({ renderReady: false, sessionGeneration: rt.scope.generation, mountToken: 'new' }));
  rt.listener('windowPresented', JSON.stringify({ renderReady: true, sessionGeneration: rt.scope.generation, mountToken: 'remount' }));
  assert.equal(f.callbacks.filter(x => x[0] === 'started').length, 1, 'a new mount does not start a second Session');
  assert.equal(f.dispatches[0].kind, 'load');
});
test('expired authentication and synchronous ready-state destroy cannot report started', async () => {
  const f = await fixture().initialize(); const c = await f.load();
  c.expires = Date.now() - 1; f.ready();
  assert.equal(f.callbacks.filter(x => x[0] === 'started').length, 0);
  c.destroyMG(); await tick();
  const second = await fixture().initialize(); const next = await second.load();
  const original = second.listener.onGameStateChange;
  second.listener.onGameStateChange = (key, json) => {
    original(key, json); if (key === 'gp_loading' && JSON.parse(json).stage === 'ready') next.destroyMG();
  };
  second.ready(); await next.releaseTask;
  assert.equal(second.callbacks.filter(x => x[0] === 'started').length, 0);
  assert.equal(second.callbacks.filter(x => x[0] === 'destroyed').length, 1);
});
test('game_closed fences ticket renewal and retries while preserving release ownership', async () => {
  const f = await fixture({ waitDestroy: true }).initialize(); const controller = await f.load();
  const emit = f.ready(); await tick();
  emit({ type: 'error', code: 'game_closed' });
  assert.deepEqual(JSON.parse(controller.getGameState('gp_session')), { state: 'terminated', reason: 'game_closed', retryable: false });
  assert(!f.callbacks.some(x => x[0] === 'error'), 'authority attribution belongs to host, no generic retryable failure');
  const requests = f.requests.length;
  emit({ type: 'credential-required' }); emit({ type: 'connection', state: 'connected' });
  controller.updateCode('new-code'); controller.playMG(); f.timer.fire(40000); await tick();
  assert.equal(f.requests.length, requests, 'the terminated connection cannot reuse its ticket or reauthenticate');
  assert.equal(JSON.parse(controller.getGameState('gp_session')).state, 'terminated');
  let rejected; await controller.notifyStateChange('join', '{}', code => { rejected = code; }); assert.equal(rejected, 2102);
  controller.destroyMG(); await tick();
  f.sdk.loadMG(f.params, f.listener); f.timer.fire(0); await tick();
  assert(f.callbacks.some(x => x[0] === 'error' && x[1] === 2101), 'closed projection does not release Native ownership');
  f.finishDestroy(); await tick(); assert.equal(f.callbacks.filter(x => x[0] === 'destroyed').length, 1);
});
test('loading progress uses measured bytes and never fabricates completion from elapsed time', () => {
  const { BilliardsLoadingAnimation } = loader()('./BilliardsLoadingAnimation');
  const loading = new BilliardsLoadingAnimation(); loading.start(0);
  assert.equal(loading.sample(60000).percent, -1); assert(loading.sample(60000).visible);
  loading.update('downloading', 512, 1024); assert.equal(loading.sample(60000).percent, 50);
  loading.update('verifying', 1024, 1024); assert.equal(loading.sample(60000).percent, -1);
  loading.complete(60000); assert.equal(loading.sample(60180).visible, false);
});
test('renewal during download retains immutable content and launches with the newest ticket', async () => {
  const f = await fixture({ waitDownload: true }).initialize(); const c = await f.load();
  f.setResponse(session({ ticket: 'renewed' })); c.updateCode('new-code'); await tick();
  assert.equal(f.downloads.length, 1); assert.equal(f.runtimes[0].network.token, 'renewed');
  f.finishDownload(); await tick(); f.ready(); await tick();
  assert.equal(f.dispatches.find(x => x.kind === 'load').payload.token, 'renewed');
  assert.equal(f.runtimes[0].prepared.root, '/content/bundle');
});
test('renewal rejects changing resource or session identity', async () => {
  for (const change of [data => { data.game.resource.sha256 = 'b'.repeat(64); }, data => { data.session_id = 'other'; }]) {
    const f = await fixture().initialize(); const c = await f.load(); f.ready(); await tick();
    const value = session({ ticket: 'wrong' }); change(value); f.setResponse(value); c.updateCode('new'); await tick();
    assert.equal(c.ticket, 'ticket'); assert.equal(f.downloads.length, 1);
    assert(!f.dispatches.some(x => x.kind === 'ticket' && x.payload.token === 'wrong'));
  }
});
test('destroy keeps global ownership until native release, and fences late callbacks', async () => {
  const f = await fixture({ waitDestroy: true }).initialize(); const c = await f.load(); const emit = f.ready(); await tick();
  c.destroyMG(); f.timer.fire(0); await tick();
  f.sdk.loadMG(f.params, f.listener); f.timer.fire(0); await tick();
  assert(f.callbacks.some(x => x[0] === 'error' && x[1] === 2101));
  assert(!f.callbacks.some(x => x[0] === 'destroyed'));
  f.timer.fire(8000); assert(f.callbacks.some(x => x[2] === 'destroy_not_confirmed'));
  f.finishDestroy(); await tick(); assert.equal(f.callbacks.filter(x => x[0] === 'destroyed').length, 1);
  emit({ type: 'connection', state: 'connected' });
  assert.equal(f.callbacks.filter(x => x[0] === 'started').length, 1);
  await f.load(); assert.equal(f.runtimes.length, 2);
});
test('destroy during download cannot prepare late content', async () => {
  const f = await fixture({ waitDownload: true }).initialize(); const c = await f.load();
  c.destroyMG(); f.timer.fire(0); await tick(); f.finishDownload(); await tick();
  assert.equal(f.runtimes[0].prepared, undefined); assert(f.callbacks.some(x => x[0] === 'destroyed'));
});
test('code deadline survives submission and synchronous host callbacks cannot fire stale expiry', async () => {
  let resolveRequest;
  const f = await fixture({ post: () => new Promise(resolve => { resolveRequest = resolve; }) }).initialize(); const c = await f.load();
  f.listener.onGameStateChange = (key, raw) => { if (key === 'gp_session' && JSON.parse(raw).state === 'needs_auth') c.updateCode('replacement'); };
  c.needCode(); await tick(); assert.equal(c.waitingCode, true);
  assert(!f.callbacks.some(x => x[0] === 'expire')); f.timer.fire(30000);
  assert(f.callbacks.some(x => x[0] === 'error' && x[1] === 2018));
  resolveRequest(session()); await tick(); assert.equal(f.runtimes.length, 0);
});
test('Cocos bootstrap only dispatches lifecycle and sanitizes exceptions', () => {
  const acks = [], context = { hjGameNativeHost: (kind, raw) => acks.push([kind, JSON.parse(raw)]) };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'harmony/har/bootstrap.js'), 'utf8'), context);
  context.hjGameHostJson = () => {}; context.hjGameDispatch(1, '{}'); assert.equal(acks.at(-1)[1].accepted, true);
  context.hjGameHostJson = () => { throw new Error('private-ticket'); }; context.hjGameDispatch(2, '{}');
  assert.equal(acks.at(-1)[1].accepted, false); assert(!JSON.stringify(acks).includes('private-ticket'));
  assert.equal(context.billiardsSDKSocket, undefined); assert.equal(context.billiardsPrepareAudio, undefined);
});
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) { value ^= byte; for (let bit=0; bit<8; bit++) value=(value>>>1)^((value&1)?0xedb88320:0); }
  return (value ^ 0xffffffff) >>> 0;
}
function zip(items) {
  const files = [], central = []; let offset = 0;
  for (const [name, attrs = 0, content = '{}'] of items) {
    const filename = Buffer.from(name), body = Buffer.from(content), local = Buffer.alloc(30), directory = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(filename.length, 26);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt32LE(body.length, 20); directory.writeUInt32LE(body.length, 24); directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(attrs >>> 0, 38); directory.writeUInt32LE(offset, 42);
    local.writeUInt32LE(crc32(body), 14); directory.writeUInt32LE(crc32(body), 16);
    files.push(local, filename, body); central.push(directory, filename); offset += local.length + filename.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(items.length, 8); end.writeUInt16LE(items.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...files, directory, end]));
}
test('archive preflight accepts resource inventory and rejects traversal, links, code injection and name collisions', () => {
  const { inspectContentZip } = loader()('./PlatformZip');
  assert.equal(inspectContentZip(zip([['manifest.json'], ['bundle/index.js']])).length, 2);
  for (const entries of [
    [['manifest.json'], ['bundle/../evil.js']], [['manifest.json'], ['bundle/link', 0xa000 << 16]],
    [['manifest.json'], ['bundle/code.so']], [['manifest.json'], ['bundle/X.js'], ['bundle/x.js']],
    [['manifest.json'], ['bundle/é.js'], ['bundle/e\u0301.js']], [['manifest.json'], ['other/index.js']]
  ]) assert.throws(() => inspectContentZip(zip(entries)), /invalid_resource_archive/);
  const mismatched = zip([['manifest.json']]); mismatched[30] = 120;
  assert.throws(() => inspectContentZip(mismatched), /invalid_resource_archive/);
});
function configuration(metaChanges = {}) {
  const launcher = Buffer.from('launcher');
  const meta = { schema: 3, hostContract: 2, sdkVersion: '0.3.0', engineBuildId: 'engine', minimumAPI: 14,
    compileOnly: false, launcherSHA256: crypto.createHash('sha256').update(launcher).digest('hex'), ...metaChanges };
  const ability = { resourceManager: { getRawFileContentSync(name) {
    if (name === 'Resources/sdk-manifest.json') return Buffer.from(JSON.stringify(meta));
    assert.equal(name, 'Resources/assets/main/index.js', 'SDK must not read an environment table'); return launcher;
  } } };
  const load = loader({ './SDKBuildInfo': { SDK_VERSION: '0.3.0', RUNTIME_BUILD_ID: 'engine' } });
  return { ability, api: load('./PlatformConfiguration').PlatformConfiguration, service: value => new (load('./PlatformTypes').GPServiceConfig)(value) };
}
const serviceVectors = JSON.parse(fs.readFileSync(path.join(root, 'contracts/game-platform-v2/service-config-vectors.json'), 'utf8'));
test('host service roots use shared vectors while SDK integrity remains checked', async () => {
  const f = configuration();
  for (const expected of serviceVectors.validServices) {
    const config = await f.api.read(f.ability, f.service(expected.baseUrl));
    assert.equal(config.origin, expected.origin); assert.equal(config.endpoint, expected.endpoint); assert.equal(config.engineBuildId, 'engine');
  }
  for (const baseUrl of serviceVectors.invalidServices) {
    await assert.rejects(f.api.read(f.ability, f.service(baseUrl)), e => e.code === 2001 && e.message === 'invalid_service_config');
  }
  for (const changes of [{ schema: 2 }, { minimumAPI: 15 }, { launcherSHA256: '0'.repeat(64) }, { engineBuildId: 'other' }, { sdkVersion: 'other' }, { compileOnly: true }]) {
    const bad = configuration(changes);
    await assert.rejects(bad.api.read(bad.ability, bad.service('https://platform.example')), e => e.code === 2013 && e.message === 'configuration_or_resources_unavailable');
  }
});
test('SDK requests omit environment and server environment reaches runtime unchanged', async () => {
  for (const environment of serviceVectors.validEnvironments) {
    const f = await fixture({ initResponse: { host_contract: 2, environment, mg_info_list: [] } }).initialize();
    const controller = await f.load();
    assert(f.requests.length >= 2);
    for (const request of f.requests.slice(0, 2)) {
      assert.equal(Object.hasOwn(request.body, 'environment'), false); assert.equal(request.origin, 'https://platform.example');
      assert.equal(Object.hasOwn(request.body, 'service'), false); assert.equal(Object.hasOwn(request.body, 'baseUrl'), false);
    }
    assert.equal(f.runtimes[0].scope.environment, environment); assert.equal(f.runtimes[0].network.environment, environment);
    await controller.destroyMG();
  }
});
test('missing or invalid init environment is 2013 and cannot load a runtime', async () => {
  for (const value of [undefined, ...serviceVectors.invalidEnvironments]) {
    const response = { host_contract: 2, mg_info_list: [] }; if (value !== undefined) response.environment = value;
    const f = fixture({ initResponse: response }); let code, message;
    f.sdk.initSDK(new f.types.GPInitParams('app', 'key', uid, new f.types.GPServiceConfig('https://platform.example')), (c, m) => { code = c; message = m; });
    await tick(); assert.equal(code, 2013); assert.equal(message, 'invalid_runtime_context'); assert.equal(f.runtimes.length, 0);
    await f.sdk.uninitSDKAndWait();
  }
});
test('pre-controller release joins both configuration and canceled init HTTP tasks', async () => {
  for (const phase of ['configuration', 'http']) {
    let completeConfig, completeHTTP, callbacks = 0, closed = 0;
    const config = { origin: 'https://platform.example', endpoint: 'wss://platform.example/v2/ws' };
    const load = loader({ './BilliardsSession': { BilliardsSession: class {}, GPGameViewModel: class {} }, './PlatformConfiguration': { PlatformConfiguration: { read() {
      return phase === 'configuration' ? new Promise(resolve => { completeConfig = resolve; }) : Promise.resolve(config);
    } } }, '@kit.RemoteCommunicationKit': { rcp: { createSession() {
      return { close() { closed++; }, post() { return new Promise(resolve => { completeHTTP = resolve; }); } };
    } } } });
    const { GamePlatformV2 } = load('./GamePlatformV2'), { GPInitParams, GPServiceConfig } = load('./PlatformTypes');
    const sdk = new GamePlatformV2({ applicationInfo: { name: 'dev.gameplatform.test' } });
    sdk.initSDK(new GPInitParams('app', 'key', uid, new GPServiceConfig('https://platform.example')), () => { callbacks++; }); await tick();
    let released = false; const release = sdk.uninitSDKAndWait().then(() => { released = true; }); await tick();
    assert.equal(released, false, `${phase} cancellation does not settle the real task`);
    if (phase === 'configuration') completeConfig(config); else { assert(closed > 0); completeHTTP({ statusCode: 200 }); }
    await release; assert(released); assert.equal(callbacks, 0, 'canceled initialization cannot call the old owner');
  }
});
test('HTTP refuses redirects, bounds streamed bytes and uses cancellation epochs', async () => {
  let settings, mode = 'ok', resolvePending, closed = 0, cancelled = 0;
  const load = loader({ '@kit.RemoteCommunicationKit': { rcp: { createSession(options) {
    settings = options; return { close() { closed++; }, cancel() { cancelled++; }, async post(_url, _raw, onData) {
      if (mode === 'pending') return new Promise(resolve => { resolvePending = resolve; });
      if (mode === 'large') { onData(new Uint8Array(262145).buffer); return { statusCode: 200 }; }
      const raw = Buffer.from(JSON.stringify({ ret_code: 0, ret_msg: '', data: { session_id: 's' } }));
      onData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)); return { statusCode: mode === 'redirect' ? 302 : 200 };
    } };
  } } } });
  const http = new (load('./PlatformHTTP').PlatformHTTP)();
  assert.equal((await http.post('https://example', '/v2/sdk/session', {}, 'ticket')).session_id, 's');
  assert.equal(settings.requestConfiguration.transfer.autoRedirect, false); assert.equal(settings.headers.Authorization, 'Bearer ticket');
  mode = 'redirect'; await assert.rejects(http.post('https://example', '/v2/sdk/session', {}), /redirect_rejected/);
  mode = 'large'; await assert.rejects(http.post('https://example', '/v2/sdk/session', {}), /response_too_large/); assert.equal(cancelled, 1);
  mode = 'pending'; const pending = http.post('https://example', '/v2/sdk/session', {});
  let drained = false; const drain = http.close().then(() => { drained = true; }); await tick();
  assert.equal(drained, false, 'transport close cannot substitute for pending operation settlement');
  resolvePending({ statusCode: 200 });
  await assert.rejects(pending, /request_cancelled/); await drain; assert(drained); assert(closed >= 4);
});
test('Harmony adapter emits the existing game PlatformBridge envelope and standard Cocos audio events', async () => {
  const timer = clock(), commands = [], evaluated = []; let rt;
  const engine = { sealSurfaceBinding() { return true; }, evalString(source) {
    evaluated.push(source);
    vm.runInNewContext(source, { globalThis: { hjGameConfigureRuntime() {}, hjGameResetRuntime() {}, hjGameDispatch(request, json) {
      commands.push(JSON.parse(json)); rt.onNativeEvent('dispatchAck', JSON.stringify({ request, accepted: true }));
    } } });
  } };
  let releases = 0;
  const modules = loader({ 'libcocos.so': { default: engine },
    './BilliardsRuntime': { BilliardsRuntime: { attach() {}, authorizeMount() {}, revokeMount() {}, armPresent() {}, release() { releases++; }, resetting() {}, requestReset() {} } },
    './BilliardsLoadingAnimation': { BilliardsLoadingAnimation: class { start() {} complete() {} cancel() {} } } }, timer);
  const scope = { generation: 3, environment: 'test', appId: 'app', mgId: mg, roomId: room, userId: uid, sessionId: 'session' };
  const network = { ...scope, hostContract: 2, expectedUserId: uid, endpoint: 'wss://platform.example/v2/ws', token: 'ticket', clientId: 'client', module: 'lobby-probe' };
  delete network.userId;
  rt = new (modules('./BilliardsSession').BilliardsSession)(scope, network, () => {});
  rt.attachView({}, 'view'); rt.onNativeEvent('launcherReady', JSON.stringify({ protocolVersion: 1, runtimeEpoch: 1 }));
  await authorizeSession(rt); registerSurface(rt, 1); readyTarget(rt, 1); rt.prepare({ root: '/content/bundle', manifest: { gameId: 'new-probe', bundleName: 'new-probe', entryScene: 'Main', version: '1.0.0' } }); await tick();
  assert(await rt.dispatch('load', network));
  const command = commands.at(-1); assert.equal(command.event, 'platform'); assert.equal(command.payload.schema, 2);
  const platformModule = { exports: {} }, loads = [], userCommands = [];
  const platformSource = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/PlatformBridge.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(platformSource, { module: platformModule, exports: platformModule.exports, require: () => ({ validateNetworkConfig() {} }) });
  const bridge = new platformModule.exports.PlatformBridge({ load(config) { loads.push(config); }, ticket() {}, command(...args) { userCommands.push(args); }, sync() {}, destroy() {} });
  assert.equal(bridge.dispatch(command.payload), true); assert.equal(loads[0].token, 'ticket');
  await rt.dispatch('command', { name: 'app_common_self_in', payload: { isIn: true } });
  assert.equal(bridge.dispatch(commands.at(-1).payload), true); assert.equal(userCommands[0][0], 'join');
  await rt.dispatch('set-audio', { enabled: false, volume: 0.25 });
  assert.equal(commands.at(-2).type, 'setAudio'); assert.equal(commands.at(-2).enabled, false);
  assert.equal(commands.at(-1).event, 'set-audio'); assert.equal(commands.at(-1).payload.volume, 0.25);
  rt.setViewport(400, 800, { x: 0, y: 100, width: 400, height: 500 }, true);
  assert.equal(commands.at(-1).event, 'sdk'); assert.equal(commands.at(-1).payload.method, 'Viewport');
  assert.deepEqual(commands.at(-1).payload.args, [400, 800, 0, 100, 400, 500, true]);
  const destroying = rt.destroy();
  rt.onNativeEvent('released', JSON.stringify({ protocolVersion: 1, runtimeEpoch: 1, gameId: 'new-probe', sessionId: 'session', seq: 3 }));
  completeNativeReset(rt); destroySurface(rt, 1); drainMount(rt); await destroying;
  assert.equal(releases, 1);
});
test('Facade preserves generic game commands and normalizes host volume for Cocos', async () => {
  const f = await fixture().initialize(); const c = await f.load(); f.ready(); await tick();
  let result;
  await c.notifyStateChange('app_new_game_action', '{"custom":42}', code => { result = code; });
  assert.equal(result, 0); assert.equal(f.dispatches.at(-1).payload.name, 'app_new_game_action'); assert.equal(f.dispatches.at(-1).payload.payload.custom, 42);
  await c.notifyStateChange('app_common_game_sound_volume', '{"volume":25}', code => { result = code; });
  assert.equal(result, 0); assert.equal(f.dispatches.at(-1).kind, 'set-audio'); assert.equal(f.dispatches.at(-1).payload.volume, 0.25);
  await c.notifyStateChange('app_common_open_sound', '{"isOpen":false}', code => { result = code; });
  assert.equal(result, 0); assert.equal(f.dispatches.at(-1).payload.enabled, false);
  await c.notifyStateChange('app_common_game_sound_volume', '{"volume":101}', code => { result = code; }); assert.equal(result, 2001);
});
test('real content pipeline verifies Bundle/cache and optional SDK minimum across both formats', async () => {
  const os = require('node:os'), temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-content-test-'));
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  let transportCode = 0, httpStatus = 200, shortBody = false, writeFailure = false, interruptExtract = false;
  const nodeIO = {
    OpenMode: { READ_ONLY: 0, CREATE: fs.constants.O_CREAT, READ_WRITE: fs.constants.O_RDWR, TRUNC: fs.constants.O_TRUNC },
    accessSync(name) { return fs.existsSync(name); }, mkdirSync(name, recursive) { fs.mkdirSync(name, { recursive }); },
    lstatSync: fs.lstatSync, statSync: fs.statSync, listFileSync: fs.readdirSync, unlinkSync: fs.unlinkSync,
    rmdirSync(name) { fs.rmSync(name, { recursive: true }); }, renameSync: fs.renameSync,
    utimes(name, milliseconds) { fs.utimesSync(name, new Date(), new Date(milliseconds)); return Promise.resolve(); },
    openSync(name, flags) { return { fd: fs.openSync(name, flags) }; }, closeSync(file) { fs.closeSync(file.fd); },
    readSync(fd, buffer, options = {}) { return fs.readSync(fd, Buffer.from(buffer), 0, options.length ?? buffer.byteLength, options.offset ?? null); },
    writeSync(fd, buffer) { if (writeFailure) throw new Error('disk_full'); return fs.writeSync(fd, Buffer.from(buffer)); }
  };
  const files = { 'bundle/index.js': 'module code', 'bundle/cc.config.json': '{}' };
  function archive(overrides = {}) {
    const manifest = { schemaVersion: 3, gameId: 'new-probe', version: '1.0.0', platform: 'harmony', engineBuildId: 'engine', runtimeApiVersion: 1,
      bundleName: 'new-probe', entryScene: 'Main', requiredCapabilities: [{ id: 'cocos.audio', apiVersion: 1 }],
      files: Object.entries(files).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), sha256: sha(data) })), ...overrides };
    return { manifest, bytes: zip([['manifest.json', 0, JSON.stringify(manifest)], ...Object.entries(files).map(([name, data]) => [name, 0, data])]) };
  }
  let current = archive(), transfers = 0, extracts = 0;
  const buildInfo = { SDK_VERSION: '0.4.1' };
  const osStubs = { './SDKBuildInfo': buildInfo, '@kit.CoreFileKit': { fileIo: nodeIO },
    '@kit.RemoteCommunicationKit': { rcp: { createSession(options) {
      assert.equal(options.requestConfiguration.transfer.autoRedirect, false);
      assert.equal(options.headers, undefined);
      return { close() {}, cancel() {}, async get(_url, listener) {
        transfers++;
        if (transportCode) throw Object.assign(new Error('transport'), {code:transportCode});
        try { listener(current.bytes.buffer.slice(current.bytes.byteOffset, current.bytes.byteOffset + current.bytes.byteLength - (shortBody ? 1 : 0))); }
        catch (_) { throw Object.assign(new Error('callback_wrapped'), {code:1007900042}); }
        return { statusCode: httpStatus };
      } };
    } } },  '@kit.BasicServicesKit': { zlib: { async decompressFile(archivePath, destination) {
      extracts++;
      if (interruptExtract) throw new Error('interrupted_repair');
      // Real ZIP extraction: never use a mutable manifest fixture as a substitute
      // for what is actually contained in the selected archive.
      require('node:child_process').execFileSync('python3', ['-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', archivePath, destination]);
    } } } };
  const load = loader(osStubs);
  const { PlatformContent } = load('./PlatformContent'), stages = [], reports = [];
  const make = () => new PlatformContent({ filesDir: temporary }, state => { stages.push(state.stage); if(state.error_report) reports.push(state.error_report); });
  const selected = () => ({ url: 'https://cdn.example/resource.zip', size: current.bytes.length, sha256: sha(current.bytes), platform: 'harmony' });
  try {
    let content = make(); const first = await content.prepare(selected(), 'new-probe', 'engine'); await content.close();
    assert.equal(first.manifest.gameId, 'new-probe'); assert.equal(transfers, 1); assert(stages.includes('verifying'));
    content = make(); await content.prepare(selected(), 'new-probe', 'engine'); await content.close(); assert.equal(transfers, 1);
    const cacheRoot = path.dirname(path.dirname(first.root)), receipt = path.join(cacheRoot, 'new-probe.incompatible.json');
    const cachedManifest = path.join(path.dirname(first.root), 'manifest.json');
    const originalSha = sha(current.bytes);
    fs.writeFileSync(cachedManifest, JSON.stringify({...current.manifest, minSdkVersion:'0.4.2'}));
    content = make(); const repaired = await content.prepare(selected(), 'new-probe', 'engine'); await content.close();
    assert.equal(repaired.manifest.minSdkVersion, undefined);
    assert.equal(transfers, 1, 'mutable cache minimum is repaired from the unchanged local ZIP');
    assert.equal(sha(current.bytes), originalSha); assert.equal(fs.existsSync(receipt), false);
    for (const oldRecord of [{sha256:originalSha,minSdkVersion:'9.0.0'}, {formatVersion:2,gameId:'other',platform:'harmony',sha256:originalSha,size:current.bytes.length,minSdkVersion:'9.0.0'}, 'broken']) {
      fs.writeFileSync(receipt, typeof oldRecord === 'string' ? oldRecord : JSON.stringify(oldRecord));
      content=make(); await content.prepare(selected(),'new-probe','engine'); await content.close();
      assert.equal(transfers,1,'old/damaged/wrong-identity receipts cannot reject a compatible authorized archive');
    }
    fs.unlinkSync(receipt);
    fs.writeFileSync(cachedManifest, JSON.stringify({...current.manifest,minSdkVersion:'0.4.2'}));
    interruptExtract=true; content=make(); await assert.rejects(content.prepare(selected(),'new-probe','engine')); await content.close();
    assert(fs.existsSync(path.join(cacheRoot,originalSha+'.zip')),'interrupted repair retains the valid authorized ZIP');
    interruptExtract=false;
    fs.rmSync(path.dirname(first.root),{recursive:true});
    content=make(); await content.prepare(selected(),'new-probe','engine'); await content.close(); assert.equal(transfers,1,'missing extracted folder resumes locally');
    buildInfo.SDK_VERSION='bad'; content=make(); await assert.rejects(content.prepare(selected(),'new-probe','engine'),/invalid_embedded_sdk_version/); await content.close();
    assert.equal(fs.existsSync(receipt),false,'invalid SDK identity never writes a resource incompatibility receipt'); buildInfo.SDK_VERSION='0.4.1';
    fs.writeFileSync(path.join(first.root, 'index.js'), 'corrupt cache');
    content = make(); await content.prepare(selected(), 'new-probe', 'engine'); await content.close(); assert.equal(transfers, 2);
    let caseId=0;
    for (const code of [1007900006,1007900007,1007900028,1007900052,1007900055,1007900056,1007900018,1007900023,1007900026,1007900070,1007900060,1007900992]) {
      transportCode=code; const observed=[];
      content=new PlatformContent({filesDir:path.join(temporary,'failure-'+caseId++)},s=>{if(s.error_report)observed.push(s.error_report);});
      await assert.rejects(content.prepare(selected(),'new-probe','engine')); await content.close();
      const r=observed.at(-1), network=[1007900006,1007900007,1007900028,1007900052,1007900055,1007900056].includes(code);
      assert.equal(r.key,network?'RESOURCE_NETWORK':code===1007900018?'RESOURCE_INTEGRITY':[1007900023,1007900026,1007900070].includes(code)?'RESOURCE_STORAGE':'UNKNOWN');
      assert.equal(r.sourceRetryable,network?true:[1007900018,1007900023,1007900026,1007900070].includes(code)?false:undefined);
    }
    transportCode=0;
    for (const status of [408,429,500,599,302,401,404]) {
      httpStatus=status; const observed=[];
      content=new PlatformContent({filesDir:path.join(temporary,'failure-'+caseId++)},s=>{if(s.error_report)observed.push(s.error_report);});
      await assert.rejects(content.prepare(selected(),'new-probe','engine')); await content.close();
      assert.equal(observed.at(-1).key,'RESOURCE_NETWORK'); assert.equal(observed.at(-1).sourceRetryable,status===408||status===429||status>=500);
    }
    httpStatus=200;
    for (const write of [false,true]) {
      shortBody=!write; writeFailure=write; const observed=[];
      content=new PlatformContent({filesDir:path.join(temporary,'failure-'+caseId++)},s=>{if(s.error_report)observed.push(s.error_report);});
      await assert.rejects(content.prepare(selected(),'new-probe','engine')); await content.close();
      assert.equal(observed.at(-1).key,write?'RESOURCE_STORAGE':'RESOURCE_INTEGRITY');
      assert.equal(observed.at(-1).sourceRetryable,false,'RCP callback wrapping cannot convert storage or a short body into a retryable network error');
    }
    shortBody=false; writeFailure=false;
    current = archive({ engineBuildId: 'other-engine' }); content = make();
    await content.prepare(selected(), 'new-probe', 'engine'); await content.close();
    current = archive({ requiredCapabilities: [{ id: 'game.new.native', apiVersion: 1 }] }); content = make();
    await content.prepare(selected(), 'new-probe', 'engine'); await content.close();
    // A high minimum in an invalid ZIP must not create a persistent version refusal.
    const receiptPath=path.join(temporary,'game-platform-v2/content/new-probe.incompatible.json');
    if(fs.existsSync(receiptPath))fs.unlinkSync(receiptPath);
    current=archive({minSdkVersion:'9.0.0',files:current.manifest.files.map((item,index)=>index===0?{...item,sha256:'0'.repeat(64)}:item)});
    content=make();await assert.rejects(content.prepare(selected(),'new-probe','engine'),/resource_file_hash_mismatch/);await content.close();
    assert.equal(fs.existsSync(receiptPath),false,'full inventory verification precedes trusted refusal creation');
    for (const schemaVersion of [3, 4]) {
      const shape = schemaVersion === 4 ? { schemaVersion, engineBuildId: undefined, requiredCapabilities: undefined } : { schemaVersion };
      for (const minSdkVersion of [undefined, '0.4.0', '0.4.1']) {
        current = archive({ ...shape, minSdkVersion, runtimeApiVersion: 2 }); content = make();
        await content.prepare(selected(), 'new-probe', 'different-runtime'); await content.close();
      }
      current = archive({ ...shape, minSdkVersion: '0.4.2' }); content = make();
      await assert.rejects(content.prepare(selected(), 'new-probe', 'engine'), /SDK upgrade required/); await content.close();
      assert.equal(stages.at(-1), 'fatal_error');
      assert.equal(reports.at(-1).key, 'RUNTIME_INCOMPATIBLE'); assert.equal(reports.at(-1).sourceRetryable, false);
      const trustedReceipt=JSON.parse(fs.readFileSync(receipt,'utf8'));
      assert.deepEqual(trustedReceipt,{formatVersion:2,gameId:'new-probe',platform:'harmony',sha256:sha(current.bytes),size:current.bytes.length,minSdkVersion:'0.4.2'});
      const rejectedTransfers = transfers;
      content = make();
      await assert.rejects(content.prepare(selected(), 'new-probe', 'engine'), /SDK upgrade required/); await content.close();
      assert.equal(transfers, rejectedTransfers, 'the same authorized incompatible ZIP is not downloaded again');
      assert.equal(reports.at(-1).key, 'RUNTIME_INCOMPATIBLE');
      buildInfo.SDK_VERSION = '0.4.2'; content = make();
      await content.prepare(selected(), 'new-probe', 'engine'); await content.close();
      const installedArchive = path.join(temporary, 'game-platform-v2/content', sha(current.bytes) + '.zip');
      buildInfo.SDK_VERSION = '0.4.1'; content = make();
      await assert.rejects(content.prepare(selected(), 'new-probe', 'engine'), /SDK upgrade required/); await content.close();
      assert(fs.existsSync(installedArchive), 'version rejection preserves a valid cache');
      assert.equal(reports.at(-1).key, 'RUNTIME_INCOMPATIBLE');
      for (const minSdkVersion of [null, '', true, 3, '00.3.0', '0.3.0-1', '0.3.0\n']) {
        current = archive({ ...shape, minSdkVersion }); content = make();
        await assert.rejects(content.prepare(selected(), 'new-probe', 'engine'), /resource_min_sdk_invalid/); await content.close();
      }
    }
    for (const inputName of ['HJGAME_LOCAL_RESOURCE_RECORDS', 'HJGAME_PRODUCTION_RESOURCE_RECORDS']) {
      if (!process.env[inputName]) continue;
      const records = JSON.parse(fs.readFileSync(process.env[inputName], 'utf8')).records.filter(row => row.platform === 'harmony');
      assert.equal(records.length, 2);
      const oldStubs = {...osStubs}; delete oldStubs['./SDKBuildInfo'];
      const oldLoad = loader(oldStubs, clock(), path.join(root, 'build/gp041/legacy-harmony-source'));
      const OldContent = oldLoad('./PlatformContent').PlatformContent, oldRuntime = oldLoad('./SDKBuildInfo').RUNTIME_BUILD_ID;
      for (const record of records) {
        const manifest = JSON.parse(require('node:child_process').execFileSync('python3', ['-c', 'import zipfile,sys; print(zipfile.ZipFile(sys.argv[1]).read("manifest.json").decode())', record.package], {encoding:'utf8'}));
        current = {manifest, bytes:fs.readFileSync(record.package), diskArchive:record.package};
        assert.equal(sha(current.bytes), record.archiveSha256);
        for (const Content of [PlatformContent, OldContent]) {
          const before = transfers;
          content = new Content({filesDir:path.join(temporary, Content === OldContent ? 'published-old' : 'new-sdk')}, () => {});
          const runtime = Content === OldContent ? oldRuntime : 'gp041-current-runtime';
          const first = await content.prepare(selected(), record.gameId, runtime); await content.close();
          assert.equal(first.manifest.version, record.version);
          content = new Content({filesDir:path.join(temporary, Content === OldContent ? 'published-old' : 'new-sdk')}, () => {});
          await content.prepare(selected(), record.gameId, runtime); await content.close();
          assert.equal(transfers, before + 1, 'the actual package reopens from verified cache');
        }
      }
      console.log(inputName === 'HJGAME_LOCAL_RESOURCE_RECORDS' ? 'Validated both actual Harmony game ZIPs on the published old HAR reader and new SDK reader' : 'Validated both unchanged production Harmony ZIPs on the published old HAR reader and new SDK reader');
    }
    current = archive(); content = make(); const before = extracts;
    await assert.rejects(content.prepare({ ...selected(), sha256: '0'.repeat(64) }, 'new-probe', 'engine'), /resource_hash_mismatch/); await content.close();
    assert.equal(extracts, before);
    assert.equal(fs.readdirSync(path.join(temporary, 'game-platform-v2/content')).filter(name => name.startsWith('staging-')).length, 0);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

// These are SDK protocol boundary tests; ACKs are explicit Native evidence models,
// not a substitute for the real GPU/ACE integration suite.
function lifecycle(rt, type, value) { rt.onNativeEvent(type, JSON.stringify(value)); }
function mountEvent(rt, token = 'view', extra = {}) { return { sessionGeneration: rt.bindingEpoch, mountToken: token, ...extra }; }
async function authorizeSession(rt, token = 'view') {
  const pending = rt.authorizeView(token); await tick();
  lifecycle(rt, 'mountAuthorized', mountEvent(rt, token, { accepted: true })); return pending;
}
function registerSurface(rt, id, token = 'view') { lifecycle(rt, 'surfaceRegistered', mountEvent(rt, token, { surfaceId: id })); }
function destroySurface(rt, id, token = 'view') { lifecycle(rt, 'surfaceDestroyed', mountEvent(rt, token, { surfaceId: id })); }
function targetKey(rt, id = 1, token = 'view', extra = {}) {
  return mountEvent(rt, token, { surfaceId: id, runtimeEpoch: 1, deviceEpoch: 1, targetGeneration: id,
    targetKind: 'window', width: 320, height: 640, queueSequence: 1, ...extra });
}
function readyTarget(rt, id = 1, token = 'view', extra = {}) { lifecycle(rt, 'targetReady', targetKey(rt, id, token, extra)); }
function drainMount(rt, token = 'view', extra = {}) {
  lifecycle(rt, 'mountDrained', mountEvent(rt, token, { drainGeneration: 1, leaseCount: 0, targetCount: 0, ...extra }));
}
function completeNativeReset(rt, extra = {}) {
  const oldEpoch = rt.runtimeEpoch;
  lifecycle(rt, 'resetStarted', { protocolVersion: 1, requestId: rt.resetRequest, sessionGeneration: rt.bindingEpoch, runtimeEpoch: oldEpoch });
  lifecycle(rt, 'launcherReady', { protocolVersion: 1, runtimeEpoch: oldEpoch + 1 });
  lifecycle(rt, 'resetCompleted', { requestId: rt.resetRequest, sessionGeneration: rt.bindingEpoch,
    oldRuntimeEpoch: oldEpoch, runtimeEpoch: oldEpoch + 1, deviceEpoch: 2, targetGeneration: 1, targetKind: 'control', unstarted: false, ...extra });
}
function releaseFixture(options = {}) {
  const timer = clock(), commands = [], evaluated = [], authorizations = [], revoked = [], arms = [], events = []; let rt, released = 0;
  const scope = { generation: 3, environment: 'test', appId: 'app', mgId: mg, roomId: room, userId: uid, sessionId: 'session' };
  const modules = loader({ 'libcocos.so': { default: { sealSurfaceBinding() { return true; }, evalString(source) {
    evaluated.push(source);
    vm.runInNewContext(source, { globalThis: { hjGameConfigureRuntime() {}, hjGameDispatch(request, raw) {
      const command = JSON.parse(raw); commands.push({ request, ...command });
      if (command.type !== 'destroy' || !options.holdDestroyAck) lifecycle(rt, 'dispatchAck', { request, accepted: true });
    } } });
  } } }, './BilliardsRuntime': { BilliardsRuntime: { attach() {}, resetting() {},
    authorizeMount(...args) { authorizations.push(args); }, revokeMount(...args) { revoked.push(args); },
    armPresent(...args) { arms.push(args); }, requestReset() { evaluated.push('native-reset-request'); }, release() { released++; } } },
    './BilliardsLoadingAnimation': { BilliardsLoadingAnimation: class { start() {} complete() { assert.fail('Session cannot dismiss loading before the facade readiness gate'); } cancel() {} } } }, timer);
  rt = new (modules('./BilliardsSession').BilliardsSession)(scope, {}, (name, payload) => events.push([name, payload]));
  const f = { rt, timer, commands, evaluated, authorizations, revoked, arms, events, get releases() { return released; },
    epoch(value) { lifecycle(rt, 'launcherReady', { protocolVersion: 1, runtimeEpoch: value }); },
    gameReleased(extra = {}) { lifecycle(rt, 'released', { protocolVersion: 1, runtimeEpoch: 1, gameId: 'new-probe', sessionId: 'session', seq: 3, ...extra }); },
    gameReady() { lifecycle(rt, 'ready', { protocolVersion: 1, runtimeEpoch: 1, gameId: 'new-probe', sessionId: 'session', seq: 3 }); },
    present(extra = {}) { lifecycle(rt, 'targetPresented', targetKey(rt, 1, 'view', { requestId: rt.presentRequest, frameSequence: 11, presentSequence: 9, ...extra })); },
    prepare() { rt.prepare({ root: '/content/bundle', manifest: { gameId: 'new-probe', bundleName: 'new-probe', entryScene: 'Main', version: '1.0.0' } }); },
    async mount(token = 'view') { assert(rt.attachView({}, token)); await authorizeSession(rt, token); return this; },
    async loaded() { await this.mount(); rt.engineStarting(); this.epoch(1); registerSurface(rt, 1); readyTarget(rt); this.prepare(); await tick(); return this; }
  }; return f;
}

test('current mount render failures reach the facade with no completed reset request', async () => {
  const f = await releaseFixture().mount();
  const failure = mountEvent(f.rt, 'view', { protocolVersion: 1, requestId: 0,
    stage: 'target_bind', reason: 'egl_window_surface_failed' });
  for (const stale of [{ ...failure, requestId: 21 }, { ...failure, sessionGeneration: 2 },
    { ...failure, mountToken: 'old-view' }]) lifecycle(f.rt, 'lifecycleFailed', stale);
  assert.equal(f.events.filter(([type]) => type === 'sdkError').length, 0);
  lifecycle(f.rt, 'lifecycleFailed', failure);
  assert.deepEqual(f.events.map(([type]) => type), ['windowUnavailable', 'sdkError']);
  assert.equal(f.releases, 0, 'reporting a bind failure cannot claim Runtime release');
});

test('mount ACK admits binding, revocation is synchronous and a late grant cannot reactivate a mount', async () => {
  const f = releaseFixture(); assert(f.rt.attachView({}, 'first'));
  const authorized = f.rt.authorizeView('first'); await tick(); assert.equal(f.rt.beginViewBinding('first'), false);
  const detached = f.rt.detachPresentation(); assert.deepEqual(f.revoked, [[3, 'first']]); assert.equal(await authorized, false);
  lifecycle(f.rt, 'mountAuthorized', mountEvent(f.rt, 'first', { accepted: true }));
  assert.equal(f.rt.beginViewBinding('first'), false);
  let drained = false; detached.then(() => { drained = true; }); await tick(); assert.equal(drained, false);
  drainMount(f.rt, 'first'); await detached;
});

test('same Session transfer waits for old Native drain and uses an unreusable mount token', async () => {
  const f = await releaseFixture().mount('old'); registerSurface(f.rt, 1, 'old'); readyTarget(f.rt, 1, 'old');
  const drained = f.rt.detachPresentation(); assert(f.rt.attachView({}, 'new'));
  const authorization = f.rt.authorizeView('new'); await tick(); assert.equal(f.authorizations.length, 1);
  destroySurface(f.rt, 1, 'old'); drainMount(f.rt, 'old'); await drained; await tick();
  assert.deepEqual(f.authorizations[1], [3, 'new']);
  lifecycle(f.rt, 'mountAuthorized', mountEvent(f.rt, 'new', { accepted: true })); await authorization;
  registerSurface(f.rt, 2, 'new'); readyTarget(f.rt, 2, 'new');
  registerSurface(f.rt, 3, 'old'); readyTarget(f.rt, 3, 'old'); destroySurface(f.rt, 3, 'old');
  assert.equal(f.rt.target.mountToken, 'new'); assert.equal(f.rt.ownsView('new'), true);
});

test('Launcher and registered leases cannot load content before a matching Window target ACK', async () => {
  const f = await releaseFixture().mount(); f.epoch(1); registerSurface(f.rt, 1); f.prepare(); await tick();
  assert.equal(f.rt.loaded, false); assert.equal(f.commands.length, 0);
  readyTarget(f.rt, 1, 'wrong'); readyTarget(f.rt, 1, 'view', { targetKind: 'control' });
  assert.equal(f.rt.loaded, false);
  readyTarget(f.rt); await tick(); assert.equal(f.commands.filter(command => command.type === 'load').length, 1);
});

test('game ready arms a future successful present and checks the complete current target identity', async () => {
  const f = await releaseFixture().loaded(); f.present(); assert.equal(f.arms.length, 0);
  f.gameReady(); assert.equal(f.arms.length, 1); assert(f.rt.presentRequest > 0);
  for (const extra of [{ requestId: f.rt.presentRequest - 1 }, { deviceEpoch: 2 }, { targetGeneration: 2 },
    { runtimeEpoch: 2 }, { sessionGeneration: 2 }, { targetKind: 'control' }, { frameSequence: 0 }]) f.present(extra);
  assert.equal(f.events.filter(([type]) => type === 'windowPresented').length, 0);
  f.present(); f.present(); assert.equal(f.events.filter(([type]) => type === 'windowPresented').length, 1);
  assert.deepEqual(JSON.parse(f.events.find(([type]) => type === 'windowPresented')[1]), { renderReady: true, sessionGeneration: 3, mountToken: 'view' });
  f.rt.detachPresentation(); assert.equal(f.rt.presentationReady, false); f.present();
  assert.equal(f.events.filter(([type]) => type === 'windowPresented').length, 1);
});

test('retiring the current target never resurrects an older generation or a remaining unready lease', async () => {
  const f = await releaseFixture().loaded(); registerSurface(f.rt, 2); destroySurface(f.rt, 2);
  f.gameReady(); f.present(); assert.equal(f.rt.presentationReady, true, 'a later unready lease does not invalidate the live target');
  lifecycle(f.rt, 'targetRetired', targetKey(f.rt)); assert.equal(f.rt.surfacePresent, false);
  readyTarget(f.rt); assert.equal(f.rt.surfacePresent, false, 'retired target generation is not reusable');
  registerSurface(f.rt, 3); readyTarget(f.rt, 3); assert.equal(f.rt.target.surfaceId, 3);
  lifecycle(f.rt, 'targetRetired', targetKey(f.rt)); assert.equal(f.rt.target.surfaceId, 3);
});

test('one release Promise joins logical cleanup, reset proof, fresh Launcher, all windows and mount drain', async () => {
  const f = await releaseFixture({ holdDestroyAck: true }).loaded(); registerSurface(f.rt, 2);
  const pending = f.rt.destroy(); assert.equal(f.rt.destroy(), pending); let done = false; pending.then(() => { done = true; });
  f.timer.fire(5000); await tick(); assert.equal(done, false);
  f.gameReleased({ seq: 2 }); assert(!f.evaluated.includes('native-reset-request'));
  f.gameReleased(); assert.equal(f.evaluated.filter(value => value === 'native-reset-request').length, 1);
  const proof = { requestId: f.rt.resetRequest, sessionGeneration: 3, oldRuntimeEpoch: 1,
    runtimeEpoch: 2, deviceEpoch: 2, targetGeneration: 1, targetKind: 'control', unstarted: false };
  lifecycle(f.rt, 'resetCompleted', { ...proof, requestId: proof.requestId + 1 }); f.epoch(2); assert.equal(f.rt.resetCompleted, false);
  lifecycle(f.rt, 'resetCompleted', proof); assert.equal(f.rt.resetCompleted, true);
  destroySurface(f.rt, 2); destroySurface(f.rt, 1); await tick(); assert.equal(done, false);
  drainMount(f.rt, 'view', { sessionGeneration: 4 }); await tick(); assert.equal(done, false);
  drainMount(f.rt); assert.equal(await pending, true); assert.equal(f.releases, 1);
  drainMount(f.rt); f.gameReleased(); assert.equal(f.rt.destroy(), pending); assert.equal(f.releases, 1);
});

test('a fresh Launcher alone cannot declare Native reset completion', async () => {
  const f = await releaseFixture().loaded(), pending = f.rt.destroy(); f.gameReleased();
  f.epoch(2); destroySurface(f.rt, 1); drainMount(f.rt); let done = false; pending.then(() => { done = true; }); await tick();
  assert.equal(done, false); completeNativeReset(f.rt); assert.equal(await pending, true);
});

test('destroy before VM startup requires the same request unstarted proof and actual empty mount drain', async () => {
  const f = await releaseFixture().mount(), pending = f.rt.destroy();
  const proof = { requestId: f.rt.resetRequest, sessionGeneration: 3, oldRuntimeEpoch: 0,
    runtimeEpoch: 0, deviceEpoch: 0, targetGeneration: 0, targetKind: 'none', unstarted: true };
  lifecycle(f.rt, 'resetCompleted', { ...proof, requestId: proof.requestId + 1 });
  drainMount(f.rt); let done = false; pending.then(() => { done = true; }); await tick(); assert.equal(done, false);
  lifecycle(f.rt, 'resetCompleted', proof); assert.equal(await pending, true); assert.equal(f.evaluated.includes('native-reset-request'), true);
});

test('a never-mounted Session releases without creating an Engine or mount', async () => {
  const f = releaseFixture(); assert.equal(await f.rt.destroy(), true); assert.equal(f.releases, 1); assert.equal(f.evaluated.length, 0);
});

test('Runtime control requests cross real Creator ports with exact session, mount and epoch identities', () => {
  const ports = harmonyPorts(), received = [];
  for (const name of ['gamePlatformReset', 'gamePlatformAuthorizeMount', 'gamePlatformArmPresent']) ports.ui.on(name, (...args) => received.push([name, ...args.filter(value => value !== undefined)]));
  const modules = loader({ 'libcocos.so': { default: {} }, './common/Constants': { ContextType: {} },
    './common/WorkerPort': { WorkerPort: ports.WorkerPort }, './cocos/WorkerManager': {} });
  const runtime = modules('./BilliardsRuntime').BilliardsRuntime;
  runtime.requestReset(7, 2, 3); runtime.authorizeMount(3, 'mount'); runtime.armPresent(8, 3, 2, 'mount');
  assert.deepEqual(received, [['gamePlatformReset', 7, 2, 3], ['gamePlatformAuthorizeMount', 3, 'mount'], ['gamePlatformArmPresent', 8, 3, 2, 'mount']]);
});

test('Runtime forwards the owning Ability background and foreground to Cocos once per process', () => {
  const ports = harmonyPorts(), calls = [], callbacks = [];
  const app = { onCreate() { calls.push('create'); }, onShow() { calls.push('show'); }, onHide() { calls.push('hide'); } };
  const engine = { resourceManagerInit() {}, writablePathInit() {} };
  const application = { on(type, callback) { assert.equal(type, 'abilityLifecycle'); callbacks.push(callback); return 1; } };
  const ability = { resourceManager: {}, filesDir: '/private', getApplicationContext: () => application };
  const modules = loader({ 'libcocos.so': { default: { getContext: type => type === 0 ? app : engine } },
    './common/Constants': { ContextType: { APP_LIFECYCLE: 0, ENGINE_UTILS: 1 } },
    './common/WorkerPort': { WorkerPort: ports.WorkerPort },
    './cocos/WorkerManager': { WorkerManager: { getInstance: () => ({ getWorker: () => ports.workerSocket }) } } });
  const runtime = modules('./BilliardsRuntime').BilliardsRuntime;
  runtime.attach(ability, () => {}); runtime.attach(ability, () => {});
  assert.equal(callbacks.length, 1); assert.deepEqual(calls, ['create', 'show']);
  callbacks[0].onAbilityWillBackground({ context: {} }); assert.deepEqual(calls, ['create', 'show']);
  callbacks[0].onAbilityWillBackground({ context: ability });
  callbacks[0].onAbilityBackground({ context: ability }); assert.deepEqual(calls, ['create', 'show', 'hide']);
  callbacks[0].onAbilityForeground({ context: {} }); assert.deepEqual(calls, ['create', 'show', 'hide']);
  callbacks[0].onAbilityForeground({ context: ability }); assert.deepEqual(calls, ['create', 'show', 'hide', 'show']);
  const nextAbility = { ...ability }; runtime.attach(nextAbility, () => {});
  callbacks[0].onAbilityWillBackground({ context: ability }); assert.equal(calls.length, 4);
  callbacks[0].onAbilityWillBackground({ context: nextAbility }); assert.equal(calls.at(-1), 'hide');
  assert.equal(callbacks.length, 1);
});

function layoutReply(request, overrides = {}) {
  const size = request.viewSize, rect = { x: 0, y: 0, width: size.width, height: size.height };
  return { ...request, status: 'applied', reason: '', scale: 1, safeRect: rect, contentRect: rect,
    inputRegions: [rect], ...overrides };
}
test('layout is optional: unknown, unsupported and unconfigured games retain original input', () => {
  const { GPLayoutState }=loader()('./GameViewLayout');
  const old=new GPLayoutState(), requests=[]; old.send=request=>requests.push(request);
  old.update({autoScale:1,inputEnabled:false}); old.measure(390,844,{left:0,top:0,right:0,bottom:0});
  assert(old.accepts(100,100)); assert.equal(requests.length,0); old.sceneReady();
  assert.equal(JSON.parse(old.snapshot()).status,'unsupported'); assert(!old.usesProtocol); assert(old.accepts(100,100));
  old.capability(1); assert(!old.usesProtocol,'Late metadata cannot switch a completed old-package negotiation');
  const passive=new GPLayoutState(); passive.capability(1); passive.sceneReady(); assert(passive.accepts(100,100)); assert(!passive.usesProtocol);
});
test('layout validates current replies, ignores old Surface replies and accepts diagnostic insufficient-space geometry', () => {
  const { GPLayoutState }=loader()('./GameViewLayout'); const state=new GPLayoutState(), requests=[];
  state.send=request=>requests.push(request); state.measure(390,844,{left:0,top:0,right:0,bottom:0});
  state.update({autoScale:1}); state.capability(1); state.sceneReady(); assert.equal(requests.length,1);
  assert(!state.accepts(100,100)); const first=layoutReply(requests.at(-1)); state.acknowledge(first); assert(state.accepts(100,100));
  state.sceneReady(); assert.equal(requests.length,1,'Repeated measurement cannot replace an applied reply with pending');
  const previous=state.snapshot(); let rejected; state.update({safeInsets:null},value=>rejected=JSON.parse(value));
  assert.equal(rejected.reason,'invalid_argument'); assert.equal(state.snapshot(),previous);
  state.visibility(false); assert(!state.accepts(100,100)); state.visibility(true);
  state.acknowledge(first); assert.equal(JSON.parse(state.snapshot()).status,'pending');
  for(const patch of [{scale:'1'},{viewSize:{width:'390',height:844}},{inputRegions:[{x:-10,y:0,width:100,height:100}]},{inputEnabled:'true'}]) {
    state.update({autoScale:1}); state.acknowledge(layoutReply(requests.at(-1),patch));
    assert.equal(JSON.parse(state.snapshot()).reason,'invalid_layout_result'); assert(!state.accepts(100,100));
  }
  state.update({autoScale:1,inputEnabled:false}); state.acknowledge(layoutReply(requests.at(-1),{inputEnabled:true}));
  assert.equal(JSON.parse(state.snapshot()).reason,'invalid_layout_result');
  state.update({autoScale:0}); state.acknowledge(layoutReply(requests.at(-1),{status:'insufficient_space',inputEnabled:false,inputRegions:[],contentRect:{x:0,y:-75,width:390,height:844}}));
  assert.equal(JSON.parse(state.snapshot()).status,'insufficient_space'); assert(!state.accepts(100,100));
});
test('Harmony default live-room viewport survives unsupported ZIP; protocol 1 activates only the new path', async () => {
  for(const capable of [false,true]) {
    const f=await releaseFixture().loaded(), rt=f.rt;
    rt.layout.update({autoScale:1}); rt.setViewport(400,800,undefined,true);
    assert.equal(rt.legacyLayoutActive,false,'Default presentation is a fallback, not an explicit playable-region conflict');
    const envelope={protocolVersion:1,runtimeEpoch:1,gameId:'new-probe',sessionId:'session',seq:3};
    if(capable) lifecycle(rt,'event',{...envelope,payload:{type:'game-view-layout-capabilities',payload:{version:1}}});
    f.gameReady(); await tick();
    if(!capable) {
      assert.equal(JSON.parse(rt.layout.snapshot()).status,'unsupported');
      const viewport=f.commands.filter(command=>command.event==='sdk').at(-1);
      assert.deepEqual(viewport.payload.args,[400,800,0,0,400,800,true]); assert(rt.layout.accepts(10,10));
    } else {
      assert(rt.layout.usesProtocol); const after=f.commands.length; rt.refreshLayout();
      assert.equal(f.commands.length,after,'No second layout source or duplicate request');
      const request=f.commands.filter(command=>command.event==='game-view-layout').at(-1).payload;
      lifecycle(rt,'event',{...envelope,payload:{type:'game-view-layout',payload:layoutReply(request)}});
      assert.equal(JSON.parse(rt.layout.snapshot()).status,'pending','Cocos draw alone cannot prove Harmony present');
      f.present(); assert.equal(JSON.parse(rt.layout.snapshot()).status,'applied');
      rt.setViewport(400,800,{x:10,y:10,width:300,height:600},true);
      assert.equal(rt.legacyLayoutActive,false,'Conflicting explicit region does not replace active configuration');
    }
    const closing=rt.destroy(); f.gameReleased(); completeNativeReset(rt); destroySurface(rt,1); drainMount(rt); await closing;
  }
});

test('invalid host layout does not re-send legacy viewport or create resource work', async () => {
  const f=await fixture().initialize(), controller=await f.load(), runtime=f.runtimes[0];
  let refreshed=0; runtime.refreshLayout=()=>refreshed++;
  const before=controller.getGameViewLayout(), requests=f.requests.length, downloads=f.downloads.length;
  let rejected; controller.updateGameViewLayout({autoScale:true}, value=>rejected=JSON.parse(value));
  assert.equal(rejected.reason,'invalid_argument'); assert.equal(controller.getGameViewLayout(),before);
  assert.equal(refreshed,0); assert.equal(f.requests.length,requests); assert.equal(f.downloads.length,downloads);
});
