const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const moduleOut = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/GameplayNotice.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { module: moduleOut, exports: moduleOut.exports });
const { foulReason, operationMessage } = moduleOut.exports;

assert.equal(foulReason(1), '未碰到目标球');
assert.equal(foulReason(5), '开球不合法');
assert.equal(foulReason(6), '出杆超时');
assert.equal(foulReason(99), '犯规');
assert.match(operationMessage('invalid_placement'), /此处不能放白球/);
assert.match(operationMessage('unsupported_game_version'), /版本.*不兼容/);
assert.match(operationMessage('stale_state'), /回合已更新/);
assert.ok(!operationMessage('unknown_code').includes('unknown_code'));
console.log('PASS persistent status copy for rulings and actionable errors');
