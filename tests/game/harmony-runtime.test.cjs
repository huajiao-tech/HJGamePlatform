// Real game modules with fake rendering/network boundaries. No native/device claim.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));

function setup({ delayed = false, bundle = true } = {}) {
    const nodes = [], requests = [], pending = [], handlers = new Set(), sockets = [];
    let plays = 0, releases = 0, nativeCalls = 0;
    class AudioClip { refs = 0; addRef() { this.refs++; } decRef() { this.refs--; } }
    class AudioSource {
        volume = 1;
        play() { if (!this.loop) plays++; }
        stop() {}
    }
    class Node {
        constructor(name) { this.name = name; nodes.push(this); }
        addComponent(Type) { const value = new Type(); value.node = this; this.source = value; return value; }
        destroy() { this.destroyed = true; }
    }
    class Socket {
        constructor(url) { this.url = url; this.readyState = 0; sockets.push(this); }
        send() {}
        close(code) { this.code = code; this.readyState = 3; }
    }
    const cc = { AudioClip, AudioSource, Node,
        sys: { isNative: true, platform: 'OPENHARMONY', os: 'OpenHarmony' },
        native: { reflection: { callStaticMethod() { nativeCalls++; throw Error('Unexpected Java audio bridge'); } } },
        director: { getScene: () => ({ addChild() {} }) },
        resources: { load() { throw Error('Dynamic audio must not load fixed resources'); } },
    };
    const runtime = { context: () => ({ bundleName: 'billiards', platform: {} }),
        attach(fn) { handlers.add(fn); return () => handlers.delete(fn); },
        released() { releases++; }, ready() {}, event() {},
    };
    const sandbox = vm.createContext({ console, WebSocket: Socket,
        setTimeout: () => 1, clearTimeout() {},
        billiardsHost() { nativeCalls++; throw Error('Unexpected native audio bridge'); },
        billiardsSDKSocket() { throw Error('Unexpected ArkTS socket proxy'); },
        cocosGameRuntime: runtime,
    });
    if (bundle) sandbox.hjGameBundle = { name: 'billiards', load(name, _type, done) {
        requests.push(name);
        const complete = () => done(null, new AudioClip());
        if (delayed) pending.push(complete); else complete();
    } };
    const modules = {};
    function load(name) {
        if (modules[name]) return modules[name];
        const source = fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8');
        const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
        const module = { exports: {} };
        vm.runInContext(`(function(require,module,exports){${code}\n})`, sandbox)(
            id => id === 'cc' ? cc : load(id.replace('../launcher/', '').replace('./', '')), module, module.exports);
        return modules[name] = module.exports;
    }
    return { load, sandbox, nodes, requests, pending, handlers, sockets,
        emit(event) { for (const fn of [...handlers]) fn(event); },
        state: () => ({ plays, releases, nativeCalls }),
    };
}

{
    const env = setup();
    const finish = env.load('DynamicGameHost').bindDynamicGame(() => {});
    const audio = new (env.load('GameAudio').GameAudio)();
    audio.resetForSession();
    assert.deepEqual(env.requests, [...Object.keys(env.load('GameAudio').EFFECTS).map(name => `resources/audio/${name}`), 'resources/audio/background']);
    assert.equal(audio.backgroundSource.loop, true, 'background is separate from short effect playback');
    assert.equal(audio.backgroundClip.refs, 1, 'loaded background is retained by this session');
    audio.authority([{ kind: 'CUE' }]);
    assert.equal(env.state().plays, 1);
    env.emit({ type: 'platform', event: 'set-audio', payload: { volume: .25 } });
    audio.authority([{ kind: 'CUE' }]);
    assert.equal(env.nodes[0].source.volume, .025);
    env.emit({ type: 'setAudio', enabled: false });
    audio.authority([{ kind: 'CUE' }]);
    assert.equal(env.state().plays, 2, 'host mute gates Cocos playback');
    env.emit({ type: 'setAudio', enabled: true });
    env.emit({ type: 'pause' });
    audio.authority([{ kind: 'CUE' }]);
    assert.equal(env.state().plays, 2);
    env.emit({ type: 'resume' });
    audio.authority([{ kind: 'CUE' }]);
    assert.equal(env.state().plays, 3);
    env.emit({ type: 'destroy' });
    audio.authority([{ kind: 'CUE' }]);
    audio.destroy(); finish(); finish();
    assert.equal(audio.backgroundClip, undefined, 'destroy releases the retained background');
    assert.equal(env.state().plays, 3);
    assert.equal(env.state().nativeCalls, 0, 'Harmony never invokes per-game native audio');
    assert.equal(env.state().releases, 1);
    assert.equal(env.handlers.size, 0);
    assert(env.nodes.every(node => node.destroyed));
}
{
    const env = setup({ delayed: true });
    const audio = new (env.load('GameAudio').GameAudio)();
    audio.resetForSession(); audio.destroy();
    env.pending.forEach(complete => complete());
    audio.authority([{ kind: 'CUE' }]);
    assert.equal(env.state().plays, 0, 'late loading cannot play after destroy');
    assert.equal(Object.keys(audio.cocosClips).length, 0);
}
{
    const env = setup({ bundle: false });
    const audio = new (env.load('GameAudio').GameAudio)();
    audio.resetForSession();
    assert.equal(audio.status(), '音效不可用', 'missing authorized bundle cannot fall back to fixed audio');
    audio.destroy();
}
{
    const env = setup();
    const { NetworkSession } = env.load('NetworkSession');
    const session = new NetworkSession({ hostContract: 2, environment: 'test', appId: 'app-a', mgId: '1001',
        module: 'billiards', sessionId: 'session-a', clientId: 'client-a', generation: 1,
        expectedUserId: 'alice', endpoint: 'wss://example.invalid/v2/ws', roomId: 'room-a', token: 'fixture' }, () => {});
    assert.equal(env.sockets.length, 1, 'default factory opens Cocos WebSocket');
    assert.equal(env.sockets[0].url, 'wss://example.invalid/v2/ws');
    session.destroy();
}
// Execute the actual scene connection method to check per-platform factory selection.
{
    const text = fs.readFileSync(path.join(root, 'game/assets/scripts/EmbeddingProbe.ts'), 'utf8');
    const file = ts.createSourceFile('EmbeddingProbe.ts', text, ts.ScriptTarget.Latest, true);
    const cls = file.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'EmbeddingProbe');
    const body = cls.members.find(node => node.name?.getText(file) === 'connectNetwork').body.getText(file);
    const code = ts.transpileModule(`exports.connect = function() ${body}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    for (const platform of ['OPENHARMONY', 'IOS', 'ANDROID']) for (const dynamic of [true, false]) {
        let selected;
        const proxy = () => {};
        const scope = { exports: {}, sys: { platform }, billiardsSDKSocket: proxy, identity: () => ({}),
            NetworkSession: class { constructor(_config, _events, factory) { selected = factory; } } };
        if (dynamic) scope.cocosGameRuntime = {};
        const hostExports = {};
        const hostCode = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/DynamicGameHost.ts'), 'utf8'),
            { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
        scope.exports = hostExports; vm.runInNewContext(hostCode, scope);
        scope.gameSocketFactory = hostExports.gameSocketFactory; scope.exports = {};
        vm.runInNewContext(code, scope);
        const owner = { embeddedSDK: true, networkConfig: {}, rotations: [], meta: new Float64Array(20), pockets: { reset() {} },
            core: { practice_physics_version: () => 4, practice_table_version: () => 3, simulationId: () => 'fixture' },
            clearResults() {}, cancelInput() {}, resetLocalCore() {}, readState() {}, networkEvent() {}, operationLog() {}, inform() {},
            audio: { stop() {} } };
        scope.exports.connect.call(owner);
        assert.equal(selected, dynamic || platform === 'OPENHARMONY' ? undefined : proxy);
    }
}
console.log('PASS three-platform dynamic Cocos WebSocket selection; legacy standalone factories retained');

// Execute the actual dynamic scene callback to verify explicit exit closes the Cocos socket as host-exit.
{
    const text = fs.readFileSync(path.join(root, 'game/assets/scripts/EmbeddingProbe.ts'), 'utf8');
    const file = ts.createSourceFile('EmbeddingProbe.ts', text, ts.ScriptTarget.Latest, true);
    let callback;
    function visit(node) {
        if (ts.isCallExpression(node) && node.expression.getText(file) === 'bindDynamicGame') callback = node.arguments[0];
        ts.forEachChild(node, visit);
    }
    visit(file); assert(callback);
    const code = ts.transpileModule(`exports.callback = function() { return ${callback.getText(file)}; }`,
        { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    const scope = { exports: {} }; vm.runInNewContext(code, scope);
    const closed = [], owner = { network: { destroy(exit) { closed.push(exit); } } };
    const handler = scope.exports.callback.call(owner);
    handler({ type: 'platform', event: 'exit' });
    assert.deepEqual(closed, [true]);
}
