'use strict';
// The real Worker control module routes commands. Native admission and GPU/VM
// completion are boundaries; no command return is modeled as a completion ACK.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'harmony/har/RuntimeControl.ets'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
function fixture() {
  const handlers = new Map(), calls = []; let init = () => true;
  const render = { nativeEngineInit(...args) { calls.push(['init', ...args]); return init(...args); }, nativeEngineStart() { calls.push(['start']); } };
  const wheel = { onMouseWheel(...args) { calls.push(['wheel', ...args]); return false; } };
  const native = { getContext: type => type === 2 ? wheel : render, authorizeMount(...args) { calls.push(['authorize', ...args]); return false; },
    armPresent(...args) { calls.push(['arm', ...args]); return true; }, requestRuntimeReset(...args) { calls.push(['reset', ...args]); return true; },
    evalString() { assert.fail('Worker reset control must not evaluate a possibly absent JSVM'); } };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require(name) {
    if (name === 'libcocos.so') return { default: native };
    if (name === './common/Constants') return { ContextType: { NATIVE_RENDER_API: 1, MOUSE_WHEEL_NAPI: 2 } };
    return {};
  } });
  module.exports.installRuntimeControl({ on: (name, handler) => handlers.set(name, handler) });
  return { calls, emit(name, ...args) { handlers.get(name)(...args); }, initialize(value) { init = value; } };
}
test('reset reaches Native before VM startup without initializing a revoked mount or evaluating JS', () => {
  const f = fixture(); f.emit('gamePlatformReset', 7, 0, 3);
  assert.deepEqual(f.calls, [['reset', 7, 3, 0]]);
});
test('mount authorization and present arm preserve complete request identities without synthetic ACKs', () => {
  const f = fixture(); f.emit('gamePlatformAuthorizeMount', 3, 'mount'); f.emit('gamePlatformArmPresent', 9, 3, 2, 'mount');
  assert.deepEqual(f.calls, [['authorize', 3, 'mount'], ['arm', 9, 3, 2, 'mount']]);
});
test('every onLoad validates its mount, while Native engine start happens once', () => {
  const f = fixture(); f.initialize((_generation, mount) => mount !== 'revoked');
  f.emit('onXCLoad', 3, 'revoked'); f.emit('onXCLoad', 3, 'new'); f.emit('onXCLoad', 3, 'replacement');
  assert.deepEqual(f.calls, [['init', 3, 'revoked'], ['init', 3, 'new'], ['start'], ['init', 3, 'replacement']]);
});
test('wheel forwarding keeps the captured mount and generation without inferring admission from current Worker state', () => {
  const f = fixture();
  f.emit('gamePlatformMouseWheel', 'actionStart', 0, 3, 'old');
  f.emit('gamePlatformAuthorizeMount', 4, 'new');
  f.emit('gamePlatformMouseWheel', 'actionUpdate', -24.5, 3, 'old');
  f.emit('gamePlatformMouseWheel', 'actionEnd', -24.5, 4, 'new');
  assert.deepEqual(f.calls, [['wheel', 'actionStart', 0, 3, 'old'], ['authorize', 4, 'new'],
    ['wheel', 'actionUpdate', -24.5, 3, 'old'], ['wheel', 'actionEnd', -24.5, 4, 'new']]);
});
test('wheel messages with missing, malformed or non-finite identities and values never reach Native', () => {
  const f = fixture();
  const cases = [
    ['actionUpdate', 1], ['unexpected', 1, 3, 'mount'], ['actionUpdate', NaN, 3, 'mount'],
    ['actionUpdate', Infinity, 3, 'mount'], ['actionUpdate', '1', 3, 'mount'],
    ['actionUpdate', 1, 0, 'mount'], ['actionUpdate', 1, -1, 'mount'],
    ['actionUpdate', 1, 1.5, 'mount'], ['actionUpdate', 1, Number.MAX_SAFE_INTEGER + 1, 'mount'],
    ['actionUpdate', 1, 3, ''], ['actionUpdate', 1, 3, undefined], ['actionUpdate', 1, 3, 9],
  ];
  for (const args of cases) f.emit('gamePlatformMouseWheel', ...args);
  assert.deepEqual(f.calls, []);
});
