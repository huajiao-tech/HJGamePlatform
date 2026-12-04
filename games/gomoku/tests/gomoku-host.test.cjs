const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'node_modules/typescript'));
for (const os of ['Android', 'iOS', 'Web', 'Harmony']) test(`${os}: standard WebSocket owns the session; sound uses the platform adapter`, () => {
    const calls = [], modules = {}, sockets = [], timers = new Map();
    let released = 0, detached = 0, sequence = 0;
    class WebSocket {
        constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.closed = true; this.readyState = 3; }
    }
    const config = { hostContract: 2, module: 'gomoku', endpoint: 'ws://127.0.0.1:8788/v2/ws', roomId: 'room', token: 'memory-only',
        environment: 'test', appId: 'app', mgId: '20000002', sessionId: 'session', clientId: 'client', generation: 1, expectedUserId: 'user' };
    const context = vm.createContext({ console, Date, Math, Uint8Array, WebSocket,
        setTimeout: (fn, delay) => { timers.set(++sequence, { fn, delay }); return sequence; }, clearTimeout: id => timers.delete(id),
        setInterval: () => ++sequence, clearInterval() {},
        cocosGameRuntime: { attach() { return () => detached++; }, released() { released++; }, context() { return { platform: os === 'Harmony' ? { network: config, soundEnabled: false } : config }; } } });
    function load(name) {
        if (modules[name]) return modules[name].exports;
        const mod = modules[name] = { exports: {} };
        const code = ts.transpileModule(fs.readFileSync(path.join(root, 'assets/scripts', name + '.ts'), 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
        context.require = id => id === 'cc' ? { sys: { isNative: os !== 'Web', os, platform: os === 'Harmony' ? 'OPENHARMONY' : os }, native: { reflection: {
            callStaticMethod(_class, _method, _signature, method) { calls.push(method); return 'null'; } } } } : load(id.slice(2));
        vm.runInContext('(function(require,module,exports){' + code + '\n})', context)(context.require, mod, mod.exports); return mod.exports;
    }
    const host = load('Host'), { Session } = load('Session'), finish = host.bindHost(() => {}), events = [];
    let session;
    if (os === 'Harmony') {
        assert.equal(host.launchConfig().module, undefined, 'Harmony waits for the authenticated Runtime load');
        assert.equal(host.initialSoundEnabled(), false);
        const { PlatformBridge } = load('PlatformBridge');
        const bridge = new PlatformBridge({ load: c => session = new Session(c, e => events.push(e)) });
        const context = { generation: config.generation, environment: config.environment, appId: config.appId, mgId: config.mgId,
            roomId: config.roomId, userId: config.expectedUserId, sessionId: config.sessionId };
        assert.equal(bridge.dispatch({ schema: 2, type: 'load', context, payload: config }), true);
        assert.equal(host.usesCocosAudio(), true);
    } else {
        assert.equal(host.usesCocosAudio(), os !== 'Web');
        session = new Session(host.launchConfig(), e => events.push(e));
    }
    session.start(); assert.equal(sockets.length, 1); const first = sockets[0];
    assert.equal(first.url, config.endpoint); first.readyState = 1; first.onopen();
    assert.equal(first.sent[0].type, 'auth'); assert.equal(first.sent[0].token, 'memory-only');
    const oldMessage = first.onmessage, oldOpen = first.onopen;
    first.onerror(); assert(first.closed); assert.equal(first.onmessage, null);
    const retry = [...timers.values()].find(t => t.delay === 1000); assert(retry); retry.fn();
    assert.equal(sockets.length, 2, 'reconnect also uses the standard transport');
    const second = sockets[1]; second.readyState = 1; second.onopen();
    const lateClose = second.onclose;
    session.destroy(); finish(); finish();
    const count = events.length; oldMessage({ data: '{}' }); oldOpen(); lateClose();
    assert.equal(events.length, count, 'late transport callbacks are fenced after destroy');
    assert.equal(second.onmessage, null); assert(second.closed);
    assert.equal(released, 1); assert.equal(detached, 1);
    assert.equal(context.gomokuSocketEvent, undefined, 'no per-game global network receiver');
    assert.deepEqual(calls, [], 'Public builds do not invoke a native host sound or network bridge');
});
test('cleanup closes the session before host release', () => {
    const code = fs.readFileSync(path.join(root, 'assets/scripts/Gomoku.ts'), 'utf8');
    assert(code.includes('Node.EventType.NODE_DESTROYED, this.cleanup'));
    assert(code.includes('director.off(Director.EVENT_AFTER_DRAW, this.renderedReady)'));
    assert(code.includes('if (this.cleaned) return;'));
    assert(code.indexOf('this.session?.destroy(); this.stopSound()') < code.indexOf('this.finishHost?.();'));
    assert(!code.includes('pollNative'));
});
