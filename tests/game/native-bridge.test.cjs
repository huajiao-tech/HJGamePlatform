// Restore boundary regression for the complete TS backend: no positional Native call.
const assert = require('node:assert/strict'), path = require('node:path');
const load = require('../simulation/load-ts.cjs')();
const root = path.resolve(__dirname, '../..');
(async () => {
    const {loadMatch} = load(path.join(root, 'game/assets/scripts/PracticeCore'));
    for (const [physics, table] of [[3, 2], [4, 3]]) {
        const core = await loadMatch();
        core.match_reset_config(physics, table);
        const balls = new Float64Array(core.memory.buffer, core.practice_state(), 80).slice();
        assert.equal(core.restoreSettled(physics, table, balls), true);
        const before = new Float64Array(core.memory.buffer, core.practice_state(), 80).slice();
        assert.equal(core.restoreSettled(physics, table, new Float64Array(79)), false);
        const moving = before.slice(); moving[2] = 1;
        assert.equal(core.restoreSettled(physics, table, moving), false);
        assert.deepEqual(new Float64Array(core.memory.buffer, core.practice_state(), 80), before);
    }
    console.log('PASS TS restore accepts complete settled state and atomically rejects wrong sizes or moving snapshots');
})().catch(error => { console.error(error); process.exitCode = 1; });
