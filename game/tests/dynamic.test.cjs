const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
test('billiards binds the SDK Native interface without capability admission, releases once and reports real scene readiness', () => {
  let handler, ready = 0, released = 0, detached = 0;
  const calls = [], globals = {};
  const api = { context: () => ({platform: {}}),
    attach: fn => { handler = fn; return () => detached++; }, ready: () => ready++, released: () => released++ };
  globals.cocosGameRuntime = api;
  const cc = { sys: {os: 'Android'}, native: {reflection: {callStaticMethod: (...args) => calls.push(args)}} };
  const raw = fs.readFileSync(path.join(__dirname, '../assets/scripts/DynamicGameHost.ts'), 'utf8');
  const code = ts.transpileModule(raw, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
  const exports = {};
  new Function('require', 'exports', 'globalThis', code)(id => {assert.equal(id, 'cc'); return cc;}, exports, globals);
  const events = [], close = exports.bindDynamicGame(e => events.push(e));
  assert.equal(ready, 0);
  exports.callDynamicHost('sceneReady', '()V'); assert.equal(ready, 1);
  handler({type: 'pause'}); assert.equal(events[0].type, 'pause');
  close(); close(); assert.equal(released, 1); assert.equal(detached, 1);
  const next = exports.bindDynamicGame(() => {});
  next(); assert.equal(released, 2);
});
