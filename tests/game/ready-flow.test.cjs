const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const source = fs.readFileSync(path.join(root, 'game/assets/scripts/ReadyFlow.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleOut = { exports: {} };
vm.runInNewContext(compiled, { module: moduleOut, exports: moduleOut.exports });
const { readyFlow } = moduleOut.exports;

const waiting = changes => readyFlow({
    online: true, roomPhase: 'waiting', seat: -1, seats: ['', ''], ready: [false, false],
    connected: true, busy: false, coreReady: true, loading: false, ...changes,
});

for (const phase of [undefined, 'waiting']) {
    assert.equal(waiting({ roomPhase: phase }).showReady, true, `${phase} has no playable table`);
}
for (const phase of ['aim', 'playing', 'placement', 'finished']) {
    const state = waiting({ roomPhase: phase, seat: 0, seats: ['alice', 'bob'], ready: [true, true] });
    assert.equal(state.showReady, false, `${phase} shows the gameplay scene`);
    assert.equal(state.primary, null, 'waiting controls do not leak into gameplay');
    assert.equal(state.secondary, null, 'leave-seat control is waiting-only');
}
assert.equal(waiting({ roomPhase: undefined, seat: 0, seats: ['alice', 'bob'], ready: [true, true] }).primary,
    null, 'a command ACK or old seat does not invent a room phase');

const empty = waiting({});
assert.equal(empty.primary, 'join');
assert.equal(empty.primaryEnabled, true);
assert.equal(empty.secondary, null);
const spectator = waiting({ seats: ['alice', 'bob'] });
assert.equal(spectator.primary, null, 'full room cannot offer join');
assert.match(spectator.status, /观战/);

const alice = { seat: 0, seats: ['alice', 'bob'] };
const bob = { seat: 1, seats: ['alice', 'bob'] };
assert.equal(waiting(alice).primary, 'ready');
assert.equal(waiting(alice).secondary, 'leave');
assert.equal(waiting({ ...alice, ready: [true, false] }).primary, 'cancelReady');
const captain = waiting({ ...alice, ready: [true, true] });
assert.equal(captain.primary, 'start', 'only seat zero starts after both seats are ready');
assert.equal(captain.primaryEnabled, true);
assert.equal(captain.secondaryLabel, '离开座位');
const partner = waiting({ ...bob, ready: [true, true] });
assert.equal(partner.primary, 'cancelReady', 'seat one remains waiting and may cancel');
assert.match(partner.status, /等待队长/);
assert.equal(waiting({ seat: 0, seats: ['alice', ''], ready: [true, true] }).primary,
    'cancelReady', 'missing opponent prevents start despite stale ready bits');

for (const changes of [{ busy: true }, { connected: false }, { coreReady: false, loading: true }]) {
    const state = waiting({ ...alice, ready: [true, true], ...changes });
    assert.equal(state.primary, 'start', 'pending state retains the authoritative action');
    assert.equal(state.primaryEnabled, false);
    assert.equal(state.secondary, 'leave');
    assert.equal(state.secondaryEnabled, false);
}
assert.match(waiting({ ...alice, coreReady: false, loading: true }).status, /加载/);
assert.equal(waiting({ ...alice, busy: true }).status, waiting(alice).status,
    'pending command disables actions without flashing new guidance');

const local = readyFlow({ online: false, roomPhase: 'waiting', seat: -1, seats: ['', ''], ready: [false, false],
    connected: false, busy: false, coreReady: true, loading: false });
assert.equal(local.primary, 'localStart');
assert.equal(local.primaryEnabled, true, 'local match does not require a network connection');
assert.equal(local.secondary, null);

console.log('PASS authority-gated ready view, seating, captain start, loading and command availability');
