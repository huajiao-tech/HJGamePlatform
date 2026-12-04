const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { available, createCore } = require('../../tests/simulation/client-wasm.cjs');
const load = require('../../tests/simulation/load-ts.cjs')();
const asset = name => load(path.join(__dirname, '../assets/scripts', name));
const { SIMULATION_ID, NATIVE_DEMO_SIMULATION_ID } = asset('SimulationIdentity');

function opening(core) {
    return { versions: { protocol: 2, rules: 1, physics: 5, table: 4, simulationId: SIMULATION_ID },
        stateVersion: '1', phase: 'AIM', balls: core.fullPoses(),
        rules: { turn: 0, group0: 0, group1: 0, breaking: true, winner: -1, foul: 0, outcome: 0 } };
}

test('native demo selects the C++ bridge without loading a WebAssembly asset', async () => {
    const replies = { 17: 2, 28: 1, 21: 4, 29: 3, 31: 1 };
    const previous = [globalThis.billiardsPractice, globalThis.billiardsNativeDemo];
    globalThis.billiardsPractice = (command, ...args) => {
        if (command === 31) assert.deepEqual(args, [4, 3]);
        return replies[command];
    };
    globalThis.billiardsNativeDemo = () => NATIVE_DEMO_SIMULATION_ID;
    try {
        const core = await asset('PracticeCore').loadMatch(() => { throw Error('unexpected Wasm load'); }, true);
        assert.equal(core.practice_step_seconds(), 1 / 240);
        assert.equal(core.simulationId(), NATIVE_DEMO_SIMULATION_ID);
    } finally {
        for (const [i, key] of ['billiardsPractice', 'billiardsNativeDemo'].entries()) {
            if (previous[i] === undefined) delete globalThis[key];
            else globalThis[key] = previous[i];
        }
    }
});

test('Web C++ prediction uses an isolated context and restores settled poses atomically', { skip: !available }, async () => {
    const core = await createCore();
    const before = opening(core);
    assert.equal(core.practice_step_seconds(), .005);
    assert.equal(core.match_ready(0, 1), 1);
    assert.equal(core.match_ready(1, 1), 1);
    const generation = core.predictor.start(before, { dx: .04, dy: 1, power: .75, top: .2, side: -.1 });
    assert.ok(generation);
    const frames = [];
    for (let iteration = 0; iteration < 1000; ++iteration) {
        const batch = core.predictor.poll(generation);
        assert.equal(batch.error, undefined);
        frames.push(...batch.frames);
        if (batch.complete) break;
    }
    assert.equal(frames[0].kind, 'SAMPLE');
    assert.equal(frames[1].kind, 'CUE');
    assert.equal(frames.at(-1).kind, 'SETTLED');
    assert.deepEqual(core.fullPoses(), before.balls);
    for (let pocket = 0; pocket < 6; ++pocket) {
        const bad = structuredClone(before.balls);
        Object.assign(bad[1], { active: false, state: 3, pocket });
        assert.equal(core.restorePoseSettled(bad), false);
    }
    assert.deepEqual(core.fullPoses(), before.balls);
    assert.equal(core.restorePoseSettled(before.balls), true);
    core.predictor.cancel(generation);
    assert.equal(core.predictor.poll(generation).error, 'prediction_cancelled');
});
