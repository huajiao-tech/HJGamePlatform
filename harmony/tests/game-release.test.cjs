'use strict';
// No Cocos frame is delivered after the host removes its Surface. Exercise the
// real game cleanup before the deferred node destructor can acknowledge it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require('/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript');

function component(relative, name, imports = {}) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true
  } }).outputText;
  const cc = { _decorator: { ccclass: () => value => value }, Component: class {}, Color: class {},
    Node: { EventType: { SIZE_CHANGED: 'size', NODE_DESTROYED: 'destroyed' } },
    Input: { EventType: {} }, Game: { EVENT_HIDE: 'hide', EVENT_SHOW: 'show' },
    Director: { EVENT_AFTER_DRAW: 'draw' }, sys: { isNative: true }, isValid: () => false,
    view: { off() {} }, game: { off() {} }, director: { off() {} }, input: { off() {} } };
  const mod = { exports: {} };
  const defaults = { './PlatformBridge': { PlatformBridge: class {} },
    './Presentation': { TurnCueGate: class {}, EffectAudioGate: class {} } };
  vm.runInNewContext(code, { module: mod, exports: mod.exports,
    require: id => id === 'cc' ? cc : imports[id] || defaults[id] || {}, console });
  return mod.exports[name];
}

function ownedResources(game) {
  const events = [], destructors = [];
  game.node = { destroy() { destructors.push(() => game.onDestroy()); }, off() {} };
  game.isValid = true; // Cocos still considers a deferred node valid until a frame.
  game.clearResults = game.stopOperationSession = game.discardPointer = game.cancelInput = game.unschedule = () => {};
  game.stopSound = game.clearTurnCue = () => {};
  game.network = { destroy() { events.push('socket-closed'); } };
  game.session = { destroy() { events.push('socket-closed'); } };
  game.audio = { destroy() { events.push('audio-stopped'); } };
  game.cocosAudio = { destroy() { events.push('audio-stopped'); } };
  game.portraitFrames = new Map(); game.portraitTargets = new Map(); game.frames = new Map(); game.loadingPortraits = new Map();
  const released = () => { assert.deepEqual(events, ['socket-closed', 'audio-stopped']); events.push('released'); };
  game.dynamicRelease = game.finishHost = released;
  return { events, destructors };
}

for (const [name, file] of [
  ['EmbeddingProbe', 'game/assets/scripts/EmbeddingProbe.ts'],
  ['Gomoku', 'games/gomoku/assets/scripts/Gomoku.ts']
]) test(`${name} closes owned resources and releases without a later rendering frame`, () => {
  const C = component(file, name), game = name === 'Gomoku' ? new C() : Object.create(C.prototype);
  const { events, destructors } = ownedResources(game);
  game.destroyGame();
  assert.equal(destructors.length, 1);
  assert.deepEqual(events, ['socket-closed', 'audio-stopped', 'released']);
  game.onDestroy(); game.onDestroy();
  assert.deepEqual(events, ['socket-closed', 'audio-stopped', 'released'], 'deferred destruction cannot close or acknowledge twice');
});

test('billiards pending Core completion cannot recreate a released game before deferred destruction', async () => {
  let resolve, loads = 0;
  const pending = new Promise(done => { resolve = done; });
  const C = component('game/assets/scripts/EmbeddingProbe.ts', 'EmbeddingProbe', {
    './PracticeCore': { loadMatch() { loads++; return pending; } }
  });
  const game = Object.create(C.prototype), { events } = ownedResources(game);
  game.resetLocalCore = () => assert.fail('late Core completion must not reactivate the game');
  game.loadCore(); game.destroyGame(); resolve({});
  await Promise.resolve(); await Promise.resolve();
  assert.equal(game.core, undefined);
  game.loadCore(); assert.equal(loads, 1);
  assert.deepEqual(events, ['socket-closed', 'audio-stopped', 'released']);
});
