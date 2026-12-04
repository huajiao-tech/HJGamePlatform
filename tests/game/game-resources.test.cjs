const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const code = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/GameResources.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const exportsValue = {}, calls = [], type = class Asset {}, callback = () => {};
const context = { exports: exportsValue, require() { return { resources: { load(...args) { calls.push(['baseline', ...args]); } } }; } };
vm.runInNewContext(code, context);
exportsValue.gameResources.load('table3/art', type, callback);
assert.deepEqual(calls.pop(), ['baseline', 'table3/art', type, callback]);
context.hjGameBundle = { load(...args) { calls.push(['verified-bundle', ...args]); } };
exportsValue.gameResources.load('table3/art', type, callback);
assert.deepEqual(calls.pop(), ['verified-bundle', 'resources/table3/art', type, callback]);
context.hjGameBundle = { load() { throw new Error('bundle failure'); } };
assert.throws(() => exportsValue.gameResources.load('table3/art', type, callback), /bundle failure/);
assert.equal(calls.length, 0, 'dynamic failures must not silently select bundled legacy resources');
console.log('PASS resource root: baseline unchanged; dynamic Bundle pinned; no silent legacy fallback');
