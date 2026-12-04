const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {configure} = require('../../scripts/hjgame/creator-script-policy.js');

function fixture(t, fail = false) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hjgame-script-policy-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const game = {name: 'sample', output: true, scriptDest: path.join(directory, 'index.js')};
    const main = {name: 'main', output: true};
    const options = {debug: false, platform: 'ios', flags: {DEBUG: false, DEV: false, BUILD: true}};
    let closing = false;
    const manager = {taskMap: {}, kill(name) {
        const child = this.taskMap[name]._handleProcess;
        closing = true;
        setImmediate(() => { closing = false; child.emit('close', 0); });
    }};
    const originalKill = manager.kill;
    const observed = [];
    const previous = {debug: false, bundleCommonChunk: false};
    const scripts = {_scriptOptions: previous, async buildBundleScript(bundles) {
        assert.equal(closing, false, 'must wait for the previous compiler close, not a fixed delay');
        observed.push({games: bundles.map(b => b.name), debug: this._scriptOptions.debug});
        assert.deepEqual(options.flags, {DEBUG: false, DEV: false, BUILD: true});
        if (fail && this._scriptOptions.debug) throw new Error('game compile failed');
        fs.writeFileSync(game.scriptDest, this._scriptOptions.debug ? 'const fullName = originalValue;\n' : 'const a=b;');
        manager.taskMap['build-script'] = {_handleProcess: new EventEmitter()};
        manager.kill('build-script');
        return {scriptPackages: this._scriptOptions.debug ? [] : ['../chunks/bundle.js'], importMappings: {cc: 'fixed-cc'}};
    }};
    const receipt = path.join(directory, 'receipt.json');
    configure(options, scripts, manager, {gameId: game.name}, receipt);
    return {options, scripts, manager, previous, originalKill, game, main, observed, receipt};
}

test('only final game compilation skips minification; Release constants and fixed preload stay intact', async t => {
    const f = fixture(t);
    const result = await f.scripts.buildBundleScript([f.main, f.game]);
    assert.deepEqual(f.observed, [{games: ['main', 'sample'], debug: false}, {games: ['sample'], debug: true}]);
    assert.deepEqual(result.scriptPackages, ['../chunks/bundle.js']);
    assert.strictEqual(f.scripts._scriptOptions, f.previous);
    assert.strictEqual(f.manager.kill, f.originalKill);
    assert.equal(f.options.debug, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.receipt)), {schemaVersion: 1, gameId: 'sample', platform: 'ios',
        runtimeDebug: false, gameScriptMinified: false,
        scriptSha256: createHash('sha256').update(fs.readFileSync(f.game.scriptDest)).digest('hex')});
});

test('failed second compilation restores state and never creates a success receipt', async t => {
    const f = fixture(t, true);
    await assert.rejects(f.scripts.buildBundleScript([f.main, f.game]), /game compile failed/);
    assert.strictEqual(f.scripts._scriptOptions, f.previous);
    assert.strictEqual(f.manager.kill, f.originalKill);
    assert.equal(fs.existsSync(f.receipt), false);
});

test('missing/duplicate target, shared chunk or already-Debug compilation fails closed', async t => {
    const f = fixture(t);
    await assert.rejects(f.scripts.buildBundleScript([f.main]), /independent Release/);
    await assert.rejects(f.scripts.buildBundleScript([f.game, f.game]), /independent Release/);
    f.scripts._scriptOptions.bundleCommonChunk = true;
    await assert.rejects(f.scripts.buildBundleScript([f.main, f.game]), /independent Release/);
    f.scripts._scriptOptions.bundleCommonChunk = false;
    f.scripts._scriptOptions.debug = true;
    await assert.rejects(f.scripts.buildBundleScript([f.main, f.game]), /independent Release/);
    assert.equal(f.observed.length, 0);
    assert.equal(fs.existsSync(f.receipt), false);
});

test('unsupported Creator internals or reinstallation is not silently accepted', t => {
    const f = fixture(t);
    assert.throws(() => configure(f.options, f.scripts, f.manager, {gameId: 'sample'}, f.receipt), /Unsupported/);
    assert.throws(() => configure(f.options, {}, f.manager, {gameId: 'sample'}, f.receipt), /Unsupported/);
    assert.throws(() => configure({debug: true}, {buildBundleScript() {}}, f.manager, {gameId: 'sample'}, f.receipt), /Unsupported/);
});
