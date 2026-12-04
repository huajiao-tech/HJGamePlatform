// Launcher state machine and local Bundle routing; not Native renderer/reset acceptance.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const code = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/launcher/LauncherProtocol.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleValue = { exports: {} };
vm.runInNewContext(`(function(exports) { ${code}\n})`, { console })(moduleValue.exports);
const { LauncherProtocol } = moduleValue.exports;
const context = { protocolVersion: 1, gameId: 'smoke', launchId: 'entry', sessionId: 'session', seq: 1,
    bundleRoot: '/private/cache/package/bundle', bundleName: 'smoke', entryScene: 'Smoke', version: '1.0.0',
    platform: {} };
function setup() {
    const sent = []; let api, complete, cancelled, loads = 0;
    const protocol = new LauncherProtocol({
        send(type, value) { sent.push({ type, ...value }); },
        installApi(value) { api = value; },
        load(value, isCancelled, callback) { loads++; complete = callback; cancelled = isCancelled; },
    });
    const command = (type, fields = {}) => protocol.receive(JSON.stringify({ type, gameId: context.gameId, sessionId: context.sessionId, seq: context.seq, ...fields }));
    return { protocol, sent, command, start() { command('load', { context }); }, get api() { return api; }, get loads() { return loads; },
        complete(error) { complete(error); }, cancelled() { return cancelled(); } };
}
{
    const env = setup(); env.start(); env.complete();
    assert.equal(env.loads, 1); assert.equal(env.sent.length, 0, 'load completion is not ready');
    assert.ok(Object.isFrozen(env.api.context())); assert.ok(Object.isFrozen(env.api.context().platform));
    env.api.ready(); env.api.ready(); assert.equal(env.sent.filter(x => x.type === 'ready').length, 1);
    env.api.released(); assert.equal(env.sent.filter(x => x.type === 'released').length, 0, 'game cannot prematurely release Native ownership');
    const received = []; const detach = env.api.attach(event => received.push(event.type));
    env.command('pause', { seq: 0 }); env.command('pause', { gameId: 'other' }); env.command('pause', { sessionId: 'old' });
    env.command('setAudio', { enabled: 'false' }); env.command('platform', { event: '../bad', payload: {} });
    for (const width of [-1, 0, '390', null, 16385]) env.command('viewport', { width, height: 844 });
    assert.deepEqual(received, []);
    env.command('pause'); env.command('resume'); assert.deepEqual(received, ['pause', 'resume']);
    env.command('viewport', { width: 390, height: 844 }); assert.equal(received.at(-1), 'viewport');
    env.command('destroy'); env.command('destroy'); assert.equal(received.filter(x => x === 'destroy').length, 1);
    detach(); env.api.released(); env.api.released(); env.api.event({}); env.api.ready();
    assert.equal(env.sent.filter(x => x.type === 'released').length, 1); assert.equal(env.sent.filter(x => x.type === 'event').length, 0);
    env.start(); assert.equal(env.loads, 1, 'released VM never loads again');
}
{
    const env = setup(); env.start(); env.command('destroy');
    assert.equal(env.cancelled(), true); assert.equal(env.sent.length, 0, 'pending resource callback has not completed');
    env.complete(); assert.equal(env.sent.filter(x => x.type === 'released').length, 1);
}
{
    const env = setup(); env.start();
    env.api.attach(event => { if (event.type === 'destroy') env.api.released(); });
    env.command('destroy'); assert.equal(env.sent.length, 0);
    env.complete(); assert.equal(env.sent.filter(x => x.type === 'released').length, 1, 'early game acknowledgement survives pending scene completion');
}
{
    const env = setup(); env.start(); env.command('load', { context: { ...context, sessionId: 'next' } });
    assert.equal(env.loads, 1); assert.equal(env.sent.at(-1).type, 'error');
    env.complete(new Error('private credential details'));
    assert.ok(!JSON.stringify(env.sent).includes('private credential'));
}
for (const invalid of [null, {}, { ...context, seq: 0 }, { ...context, seq: 1.5 }, { ...context, bundleRoot: '../escape' },
    { ...context, bundleRoot: '/cache/../escape' }, { ...context, platform: [] },
    { ...context, platform: null }]) {
    const env = setup(); env.command('load', { context: invalid }); assert.equal(env.loads, 0); assert.equal(env.sent.at(-1).type, 'error');
}
for (const sdkVersion of [undefined, '0.4.1']) {
    const env = setup();
    env.command('load', {context: {...context, sdkVersion}}); env.complete();
    assert.equal(env.api.context().sdkVersion, sdkVersion, 'optional public SDK version crosses the same Launcher');
}
console.log('PASS shared Launcher: explicit ready/released, pending-load cancellation, exact identity, immutable context and one load per VM');

// Exercise the actual Launcher component and Creator's pinned native loader.
// iOS caches are outside Cocos' writable path; Android USB is its sibling of network cache.
const componentCode = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/launcher/Launcher.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true },
}).outputText;
function bundleLocation(os, bundleRoot) {
    let location;
    const globals = { hjGameNativeHost() {}, hjGameRuntimeEpoch: 1 };
    const cc = {
        _decorator: { ccclass: () => value => value }, Component: class { node = {}; },
        assetManager: { loadBundle(value) { location = value; } },
        sys: { os, OS: { IOS: 'iOS' } }, director: { addPersistRootNode() {} }, game: {},
    };
    const module = { exports: {} };
    vm.runInNewContext(componentCode, { exports: module.exports, module, globalThis: globals,
        require: name => name === 'cc' ? cc : { LauncherProtocol } });
    new module.exports.Launcher().onLoad();
    globals.hjGameHostJson(JSON.stringify({ type: 'load', context: { ...context, bundleRoot } }));
    return location;
}
const iosRoot = '/var/mobile/Containers/Data/Application/APP/Library/Application Support/hjgame-runtime/packages/smoke/1.0.0/HASH/content/bundle';
const androidRoot = '/data/user/0/example.host/files/hjgame-runtime/packages/smoke/1.0.0/HASH/content/bundle';
const androidUsbRoot = '/data/user/0/example.host/files/hjgame-runtime/usb/cache/packages/smoke/1.0.0/HASH/content/bundle';
assert.equal(bundleLocation('iOS', iosRoot), 'file://' + iosRoot, 'iOS must explicitly identify its verified local Bundle');
assert.equal(bundleLocation('Android', androidRoot), androidRoot, 'existing Android routing stays unchanged');
assert.equal(bundleLocation('Android', androidUsbRoot), androidUsbRoot, 'USB also uses the original absolute-path loader');
assert.equal(bundleLocation('iOS', '/cache/../escape'), undefined, 'invalid contexts remain rejected before URL conversion');
const nativeLoader = fs.readFileSync(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/platforms/native/engine/jsb-loader.js'), 'utf8');
function nativeFunction(name) {
    const start = nativeLoader.indexOf('function ' + name + ' (');
    assert(start >= 0, 'Pinned Cocos loader method changed');
    const next = nativeLoader.indexOf('\nfunction ', start + 1);
    assert(next > start, 'Pinned Cocos loader boundary changed');
    return nativeLoader.slice(start, next);
}
function resolvedConfig(location, writable) {
    let resolved;
    const scope = { cc: { path: { basename: path.posix.basename } }, REGEX: /^\w+:\/\/.*/,
        getUserDataPath: () => writable, downloader: { bundleVers: {}, remoteBundles: [] },
        cacheManager: { makeBundleFolder() {}, getCache() {} },
        downloadJson(url, options) { resolved = scope.transformUrl(url, options); } };
    vm.createContext(scope);
    vm.runInContext(nativeFunction('transformUrl') + nativeFunction('downloadBundle'), scope);
    scope.downloadBundle(location, {}, () => {});
    return resolved;
}
const iosConfig = resolvedConfig(bundleLocation('iOS', iosRoot), '/var/mobile/Containers/Data/Application/APP/Documents/');
assert.equal(iosConfig.url, iosRoot + '/cc.config.json');
assert.equal(iosConfig.inLocal, true, 'verified iOS files must not be sent to the network/cache downloader');
assert(!iosConfig.url.includes('%20'), 'Cocos file:// decoding preserves real filesystem spaces, not URL-encoded paths');
assert.equal(resolvedConfig(iosRoot, '/var/mobile/Containers/Data/Application/APP/Documents/').url, 'assets/bundle/cc.config.json', 'reproduce the old iOS misrouting');
assert.equal(resolvedConfig(bundleLocation('Android', androidRoot), '/data/user/0/example.host/files/').url, androidRoot + '/cc.config.json');
const usbConfig = resolvedConfig(bundleLocation('Android', androidUsbRoot), '/data/user/0/example.host/files/hjgame-runtime/');
assert.equal(usbConfig.url, androidUsbRoot + '/cc.config.json');
assert.equal(usbConfig.inLocal, true, 'USB must not use the network/cache downloader');
console.log('PASS actual Launcher + pinned Cocos loader: iOS Application Support, original Android path for network and sibling USB, invalid context rejected');
