'use strict';
// Execute the actual Launcher/Protocol. Cocos asset callbacks and a frame driver
// are controlled boundaries; this does not establish Native reset/device success.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const creator = path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine');
const ts = require(path.join(creator, 'node_modules/typescript'));
const compile = source => ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
} }).outputText;
const protocolModule = { exports: {} };
vm.runInNewContext(compile(fs.readFileSync(path.join(root, 'game/assets/launcher/LauncherProtocol.ts'), 'utf8')),
    { module: protocolModule, exports: protocolModule.exports });
const { LauncherProtocol } = protocolModule.exports;
const launcherCode = compile(fs.readFileSync(path.join(root, 'game/assets/launcher/Launcher.ts'), 'utf8'));
const context = { protocolVersion: 1, gameId: 'probe', launchId: 'probe', sessionId: 'session', seq: 1,
    bundleRoot: '/private/cache/bundle', bundleName: 'probe', entryScene: 'Main', version: '1.0.0', platform: {} };

// Retain the pinned engine's real runScene scheduling as the regression control.
// The replacement must keep that normal END_FRAME boundary while owning its
// callback explicitly, so it can be removed without activating the scene.
const directorSource = fs.readFileSync(path.join(creator, 'cocos/game/director.ts'), 'utf8');
const directorStart = directorSource.indexOf('    public runScene (');
const directorEnd = directorSource.indexOf('\n    /**', directorStart);
assert(directorStart > 0 && directorEnd > directorStart);
class Scene {}
class SceneAsset {}
const directorModule = { exports: {} };
vm.runInNewContext(compile('export class Director {' + directorSource.slice(directorStart, directorEnd) + '}'), {
    module: directorModule, exports: directorModule.exports, Scene, SceneAsset,
    DirectorEvent: { END_FRAME: 'end-frame' }, assertID: value => assert(value), Boolean,
});

function fixture(platform = 'HarmonyOS', activate = () => {}) {
    const frames = new Set(), events = [];
    let bundleCallback, sceneCallback, activations = 0, sceneRequests = 0;
    const director = new directorModule.exports.Director();
    director.addPersistRootNode = () => {};
    director.once = (event, callback) => { assert.equal(event, 'end-frame'); frames.add(callback); };
    director.off = (event, callback) => { assert.equal(event, 'end-frame'); frames.delete(callback); };
    director.runSceneImmediate = (_scene, _before, completed) => { activations++; activate(globals); completed(); };
    const globals = { hjGameRuntimeEpoch: 9, hjGameNativeHost(type, json) { events.push({ type, ...JSON.parse(json) }); } };
    const cc = {
        _decorator: { ccclass: () => value => value }, Component: class { node = {}; },
        Director: { EVENT_END_FRAME: 'end-frame' }, director,
        sys: { os: platform, OS: { IOS: 'iOS' } },
        assetManager: { loadBundle(_location, callback) { bundleCallback = callback; } },
    };
    const module = { exports: {} };
    vm.runInNewContext(launcherCode, { module, exports: module.exports, globalThis: globals,
        require: name => name === 'cc' ? cc : { LauncherProtocol } });
    new module.exports.Launcher().onLoad();
    const command = (type, extra = {}) => globals.hjGameHostJson(JSON.stringify({ type, gameId: context.gameId,
        sessionId: context.sessionId, seq: context.seq, ...extra }));
    return {
        globals, director, frames, events, command,
        start() { command('load', { context }); },
        bundle(error) { bundleCallback(error, error ? undefined : { name: 'probe', loadScene(_name, completed) {
            sceneRequests++; sceneCallback = completed;
        } }); },
        scene(error) { sceneCallback(error, error ? undefined : new Scene()); },
        frame() { const callbacks = [...frames]; frames.clear(); callbacks.forEach(callback => callback()); },
        get activations() { return activations; }, get sceneRequests() { return sceneRequests; },
        count(type) { return events.filter(event => event.type === type).length; },
    };
}

test('pinned Director.runScene requires a later END_FRAME', () => {
    const f = fixture(); let completed = false;
    f.director.runScene(new Scene(), undefined, () => { completed = true; });
    assert.equal(completed, false); assert.equal(f.frames.size, 1);
    f.frame(); assert.equal(completed, true);
});

test('destroy before Bundle completion joins real I/O without activating a scene', () => {
    const f = fixture(); f.start(); f.command('destroy'); f.command('destroy');
    assert.equal(f.count('released'), 0);
    f.bundle(); assert.equal(f.sceneRequests, 0); assert.equal(f.count('released'), 1);
    f.bundle(); assert.equal(f.sceneRequests, 0); assert.equal(f.count('released'), 1);
    assert.equal(f.activations, 0); assert.equal(f.count('ready'), 0);
});

test('destroy before Scene completion joins real I/O without needing a frame', () => {
    const f = fixture(); f.start(); f.bundle(); f.command('destroy');
    assert.equal(f.sceneRequests, 1); assert.equal(f.count('released'), 0);
    f.scene(); assert.equal(f.frames.size, 0); assert.equal(f.count('released'), 1);
    f.scene(); assert.equal(f.count('released'), 1); assert.equal(f.activations, 0);
});

test('destroy cancels owned END_FRAME activation and releases without a future frame', () => {
    const f = fixture(); f.start(); f.bundle(); f.scene();
    assert.equal(f.frames.size, 1); const staleFrame = [...f.frames][0];
    f.command('destroy');
    assert.equal(f.frames.size, 0); assert.equal(f.activations, 0); assert.equal(f.count('released'), 1);
    // An event emitter may already have captured its invocation list.
    staleFrame(); f.scene(); f.command('destroy');
    assert.equal(f.activations, 0); assert.equal(f.count('released'), 1); assert.equal(f.count('ready'), 0);
    f.command('load', { context: { ...context, sessionId: 'another' } });
    assert.equal(f.activations, 0, 'one released VM cannot be reassigned');
});

test('wrong-scope destroy cannot cancel pending scene activation', () => {
    const f = fixture(); f.start(); f.bundle(); f.scene();
    for (const wrong of [{ sessionId: 'old' }, { seq: 2 }, { gameId: 'other' }]) f.command('destroy', wrong);
    assert.equal(f.frames.size, 1); assert.equal(f.count('released'), 0);
    f.command('destroy'); assert.equal(f.frames.size, 0); assert.equal(f.count('released'), 1);
});

test('canceling queued scene activation does not replace an attached game handler cleanup', () => {
    const f = fixture(), lifecycle = [];
    f.start();
    f.globals.cocosGameRuntime.attach(event => { if (event.type === 'destroy') lifecycle.push('cleanup-requested'); });
    f.bundle(); f.scene(); f.command('destroy');
    assert.equal(f.frames.size, 0); assert.equal(f.activations, 0);
    assert.deepEqual(lifecycle, ['cleanup-requested']); assert.equal(f.count('released'), 0);
    f.globals.cocosGameRuntime.released(); assert.equal(f.count('released'), 1);
});

for (const platform of ['Android', 'iOS', 'HarmonyOS']) test(`${platform} keeps normal frame-bound launch and explicit game cleanup`, () => {
    const lifecycle = [];
    const f = fixture(platform, globals => globals.cocosGameRuntime.attach(event => {
        if (event.type === 'destroy') lifecycle.push('destroy-requested');
    }));
    f.start(); f.bundle(); f.scene();
    assert.equal(f.activations, 0); assert.equal(f.count('ready'), 0);
    f.frame(); assert.equal(f.activations, 1); assert.equal(f.count('ready'), 0);
    f.globals.cocosGameRuntime.ready(); assert.equal(f.count('ready'), 1);
    f.command('destroy'); f.command('destroy');
    assert.deepEqual(lifecycle, ['destroy-requested']); assert.equal(f.count('released'), 0);
    lifecycle.push('owned-resources-cleaned'); f.globals.cocosGameRuntime.released();
    assert.equal(f.count('released'), 1); assert.equal(f.frames.size, 0);
});

test('destroy during scene activation waits for both game cleanup and activation completion', () => {
    let f;
    f = fixture('HarmonyOS', globals => {
        globals.cocosGameRuntime.attach(event => { if (event.type === 'destroy') globals.cocosGameRuntime.released(); });
        f.command('destroy');
        assert.equal(f.count('released'), 0, 'the activation call is still in progress');
    });
    f.start(); f.bundle(); f.scene(); f.frame();
    assert.equal(f.activations, 1); assert.equal(f.count('released'), 1);
});

test('a game ready request during activation is published only after Director activation completes', () => {
    let f;
    f = fixture('HarmonyOS', globals => {
        globals.cocosGameRuntime.ready();
        assert.equal(f.count('ready'), 0, 'component onLoad cannot publish an incomplete scene');
    });
    f.start(); f.bundle(); f.scene(); f.frame();
    assert.equal(f.count('ready'), 1);
});

test('early game ready cannot bless a failed scene load', () => {
    const f = fixture(); f.start(); f.globals.cocosGameRuntime.ready();
    f.bundle(Error('load failed')); f.globals.cocosGameRuntime.ready();
    assert.equal(f.count('ready'), 0); assert.equal(f.count('error'), 1);
});

test('a synchronous destroy before load returns its cancellation handle still cancels exactly once', () => {
    const sent = []; let protocol, cancellations = 0;
    protocol = new LauncherProtocol({ send(type) { sent.push(type); }, installApi() {}, load(_context, _cancelled, completed) {
        protocol.receive(JSON.stringify({ type: 'destroy', gameId: context.gameId, sessionId: context.sessionId, seq: context.seq }));
        return () => { cancellations++; completed(); };
    } });
    protocol.receive(JSON.stringify({ type: 'load', context }));
    assert.equal(cancellations, 1); assert.deepEqual(sent, ['released']);
});

test('synchronous completion retires its cancellation handle and ignores duplicate completion', () => {
    const sent = []; let cancellations = 0, complete;
    const protocol = new LauncherProtocol({ send(type) { sent.push(type); }, installApi() {}, load(_context, _cancelled, completed) {
        complete = completed; completed(); return () => { cancellations++; };
    } });
    protocol.receive(JSON.stringify({ type: 'load', context }));
    protocol.receive(JSON.stringify({ type: 'destroy', gameId: context.gameId, sessionId: context.sessionId, seq: context.seq }));
    complete(Error('late callback'));
    assert.equal(cancellations, 0); assert.deepEqual(sent, ['released']);
});

test('cancellation errors cannot manufacture release before the pending I/O completes', () => {
    const sent = []; let complete;
    const protocol = new LauncherProtocol({ send(type) { sent.push(type); }, installApi() {}, load(_context, _cancelled, completed) {
        complete = completed; return () => { throw Error('private error'); };
    } });
    protocol.receive(JSON.stringify({ type: 'load', context }));
    protocol.receive(JSON.stringify({ type: 'destroy', gameId: context.gameId, sessionId: context.sessionId, seq: context.seq }));
    assert.deepEqual(sent, ['error']); complete(); assert.deepEqual(sent, ['error', 'released']);
});
