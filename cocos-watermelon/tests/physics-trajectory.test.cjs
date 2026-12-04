const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatermelonSimulation } = require('../temp/core-tests/core/WatermelonSimulation');
const { PHYSICS_TRAJECTORY_SEEDS, PhysicsTrajectoryRunner, runPhysicsTrajectory,
  hashPhysicsTrajectoryState, hashPhysicsTrajectoryEvents } = require('../temp/core-tests/core/PhysicsTrajectory');

const DROP_XS = [48, 536, 160, 424, 292, 104, 480, 216, 368, 76, 508, 244, 340];

test('the 44-fruit device replay preserves timed actions, checkpoint recovery, and ordered events', () => {
  const seed = 51;
  let simulation = new WatermelonSimulation(seed);
  let random = seed * 65537;
  for (let tick = 0; tick < 1825; tick++) {
    if (tick % 25 === 0) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      simulation.drop(30 + random % 524);
    }
    simulation.step();
    simulation.drainEvents();
  }
  const fixture = simulation.save();
  assert.equal(fixture.fruits.length, 44);
  assert.equal(hashPhysicsTrajectoryState(fixture), '3dcefdc8');
  const actions = new Map([
    [60, () => simulation.drop(60)],
    [219, () => simulation.drop(530)],
    [380, () => simulation.shake()],
    [570, () => simulation.removeFruit(fixture.fruits[1].id, 'qa-1')],
    [690, () => simulation.drop(200)],
    [990, () => simulation.drop(382)],
  ]);
  const events = [], samples = [];
  simulation = WatermelonSimulation.restore(fixture);
  for (let step = 0; step < 1200; step++) {
    if (actions.has(step)) assert.equal(actions.get(step)(), true);
    simulation.step();
    for (const event of simulation.drainEvents()) events.push({ tick: simulation.ticks, event });
    if ((step + 1) % 300 === 0)
      samples.push([hashPhysicsTrajectoryState(simulation.save()), hashPhysicsTrajectoryEvents(events)]);
    if (step === 700) simulation = WatermelonSimulation.restore(simulation.save());
  }
  assert.deepEqual(samples, [
    ['2f03aba8', 'dc84b253'], ['e4b248f3', '396d2f7a'],
    ['f8dbd250', '675732e2'], ['badf1ab0', '1c4b7910'],
  ]);
});

function reference(seed, maxTicks) {
  const simulation = new WatermelonSimulation(seed), events = [];
  let attempts = 0, accepted = 0;
  const drain = () => events.push(...simulation.drainEvents().map(event => ({ tick: simulation.ticks, event })));
  while (simulation.ticks < maxTicks && simulation.phase === 'playing') {
    if (simulation.ticks % 23 === 0) {
      if (simulation.drop(DROP_XS[attempts % DROP_XS.length])) accepted++;
      attempts++; drain();
    }
    if ([240,720,1200].includes(simulation.ticks)) { simulation.shake(); drain(); }
    if ([420,900,1380].includes(simulation.ticks)) { simulation.removeFruit(simulation.fruits[0]?.id ?? 0, `trajectory-${simulation.seed}-${simulation.ticks}`); drain(); }
    if (simulation.phase === 'playing') { simulation.step(); drain(); }
  }
  return { state: simulation.save(), events, attempts, accepted };
}

test('trajectory short runs match an independent real-step schedule including tick-zero input', () => {
  assert.deepEqual(PHYSICS_TRAJECTORY_SEEDS, [0x5eed, 20261022, 0xc0ffee]);
  for (const maxTicksPerSeed of [1, 23, 24, 60, 61]) {
    const report = runPhysicsTrajectory({ maxTicksPerSeed });
    assert.equal(report.rows.length, 3);
    for (const row of report.rows) {
      const expected = reference(row.seed, maxTicksPerSeed);
      assert.equal(row.actualTicks, expected.state.ticks);
      assert.equal(row.dropAttempts, expected.attempts);
      assert.equal(row.acceptedDrops, expected.accepted);
      assert.equal(row.finalStateHash, hashPhysicsTrajectoryState(expected.state));
      assert.equal(row.finalEventHash, hashPhysicsTrajectoryEvents(expected.events));
      assert.equal(row.eventCount, expected.events.length);
      assert.equal(row.samples[0].tick, 0);
      assert.equal(row.samples[0].fruitCount, 0);
      assert.equal(row.samples[0].eventCount, 0);
      assert.equal(row.samples[0].eventHash, '811c9dc5');
      assert.equal(row.samples.at(-1).tick, row.actualTicks);
      assert.equal(row.samples.at(-1).stateHash, row.finalStateHash);
      assert.equal(row.samples.at(-1).eventHash, row.finalEventHash);
      assert.equal(row.samples.filter(sample => sample.tick === row.actualTicks).length, 1);
      assert.ok(row.samples.slice(1, -1).every(sample => sample.tick % 60 === 0));
      assert.equal(row.terminalReason, 'tick_limit');
      assert.match(row.finalStateHash, /^[a-f0-9]{8}$/);
      assert.match(row.finalEventHash, /^[a-f0-9]{8}$/);
    }
    assert.match(report.scope, /not a bitwise equality proof/);
    assert.equal(report.hashing.quantizationScale, 1000000);
  }
});

test('runBatch performs at most four real steps across seed transitions and completed calls are inert', () => {
  const step = WatermelonSimulation.prototype.step;
  let actualSteps = 0;
  WatermelonSimulation.prototype.step = function () { actualSteps++; return step.call(this); };
  try {
    for (const batchSteps of [1, 2, 4]) {
      const runner = new PhysicsTrajectoryRunner({ maxTicksPerSeed: 5, batchSteps });
      assert.equal(runner.report, null);
      assert.deepEqual(runner.progress, { seedIndex: 1, seedCount: 3, tick: 0, maxTicks: 5, completedTicks: 0, maxTotalTicks: 15 });
      let completed = false;
      while (!completed) {
        const before = actualSteps;
        completed = runner.runBatch();
        assert.ok(actualSteps - before >= 1);
        assert.ok(actualSteps - before <= batchSteps);
        assert.ok(runner.progress.tick <= 5);
        assert.ok(runner.progress.seedIndex >= 1 && runner.progress.seedIndex <= 3);
      }
      const report = runner.report, before = actualSteps;
      assert.equal(runner.progress.completedTicks, 15);
      assert.equal(runner.runBatch(), true);
      assert.equal(runner.report, report);
      assert.equal(actualSteps, before);
    }
  } finally { WatermelonSimulation.prototype.step = step; }
});

test('state digest includes RNG, cooldown, counters and every fruit field while preserving array order', () => {
  const simulation = new WatermelonSimulation(0x5eed);
  simulation.drop(100); for (let tick = 0; tick < 6; tick++) simulation.step();
  const state = simulation.save(), original = structuredClone(state), baseline = hashPhysicsTrajectoryState(state);
  for (const field of ['schema', 'rulesVersion', 'seed', 'score', 'highestLevel', 'drops', 'ticks',
    'watermelons', 'currentLevel', 'nextLevel', 'randomState', 'nextId', 'nextDropTick',
    'shakeRemaining', 'removeRemaining', 'shakeUntilTick', 'comboCount', 'lastMergeTick']) {
    const changed = structuredClone(state); changed[field]++;
    assert.notEqual(hashPhysicsTrajectoryState(changed), baseline, field);
  }
  const paused = structuredClone(state); paused.phase = 'paused';
  assert.notEqual(hashPhysicsTrajectoryState(paused), baseline);
  for(const [field,value] of [['shakeProtected',true],['endReason','spill'],['pendingRemoval',{id:1,operationId:'one',startedTick:3,impactTick:51}]]){
    const changed=structuredClone(state);changed[field]=value;assert.notEqual(hashPhysicsTrajectoryState(changed),baseline,field);
  }
  const pending=structuredClone(state);pending.pendingRemoval={id:1,operationId:'one',startedTick:3,impactTick:51};
  for(const [field,value] of [['id',2],['operationId','two'],['startedTick',4],['impactTick',52]]){
    const changed=structuredClone(pending);changed.pendingRemoval[field]=value;assert.notEqual(hashPhysicsTrajectoryState(changed),hashPhysicsTrajectoryState(pending),field);
  }
  for (const field of ['id', 'level']) {
    const changed = structuredClone(state); changed.fruits[0][field]++;
    assert.notEqual(hashPhysicsTrajectoryState(changed), baseline, field);
  }
  for (const field of ['x', 'y', 'vx', 'vy', 'angle', 'angularVelocity', 'bornAt']) {
    const changed = structuredClone(state); changed.fruits[0][field] += .000002;
    assert.notEqual(hashPhysicsTrajectoryState(changed), baseline, field);
  }
  const pair = structuredClone(state);
  pair.fruits.push({ ...pair.fruits[0], id: pair.nextId++ });
  const ordered = hashPhysicsTrajectoryState(pair); pair.fruits.reverse();
  assert.notEqual(hashPhysicsTrajectoryState(pair), ordered);
  assert.deepEqual(state, original);
});

test('floating-point quantization is explicit, normalizes negative zero and rejects unsafe values', () => {
  const state = new WatermelonSimulation(0x5eed); state.drop(100);
  const original = state.save(); original.fruits[0].vx = 0;
  const subQuantum = structuredClone(original); subQuantum.fruits[0].vx = .0000001;
  assert.equal(hashPhysicsTrajectoryState(subQuantum), hashPhysicsTrajectoryState(original));
  subQuantum.fruits[0].vx = .0000006;
  assert.notEqual(hashPhysicsTrajectoryState(subQuantum), hashPhysicsTrajectoryState(original));
  subQuantum.fruits[0].vx = -0;
  assert.equal(hashPhysicsTrajectoryState(subQuantum), hashPhysicsTrajectoryState(original));
  for (const value of [NaN, Infinity, -Infinity, Number.MAX_VALUE]) {
    subQuantum.fruits[0].vx = value;
    assert.throws(() => hashPhysicsTrajectoryState(subQuantum));
  }
});

test('event digest covers occurrence tick and all union fields and is sensitive to event order', () => {
  const events = [
    { tick: 0, event: { type: 'drop', id: 1 } },
    { tick: 2, event: { type: 'merge', x: 100.25, y: 30.5, level: 2, points: 3 } },
    { tick: 3, event: { type: 'watermelon' } },
    { tick: 5, event: { type: 'over', score: 3, reason: 'spill' } },
    { tick: 6, event: { type: 'shake', untilTick: 54 } },
    { tick: 8, event: { type: 'remove', id: 3, x: 70.25, y: 80.5, level: 10, operationId: 'hit-1' } },
    { tick: 10, event: { type: 'combo', count: 3, x: 85.25, y: 90.5 } },
    { tick: 70, event: { type: 'combo_prompt', count: 5, effectType: 'sweet' } },
    { tick: 71, event: { type: 'remove_start', id: 3, operationId: 'hit-2', startedTick: 71, impactTick: 119 } },
    { tick: 72, event: { type: 'remove_cancel', id: 3, operationId: 'hit-2', reason: 'target_changed' } },
    { tick: 73, event: { type: 'impact', id: 3, nx: .6, ny: .8, strength: .7 } },
  ];
  const baseline = hashPhysicsTrajectoryEvents(events), original = structuredClone(events);
  const reversed = [...events].reverse();
  assert.notEqual(hashPhysicsTrajectoryEvents(reversed), baseline);
  for (const [index, field, value] of [[0, 'id', 2], [1, 'x', 100.250002], [1, 'y', 30.500002],
    [1, 'level', 3], [1, 'points', 4], [3, 'score', 4], [3, 'reason', 'capacity'],
    [4, 'untilTick', 55], [5, 'id', 4], [5, 'x', 70.250002], [5, 'y', 80.500002], [5, 'level', 9],
    [5,'operationId','hit-3'],[6, 'count', 4], [6, 'x', 85.250002], [6, 'y', 90.500002], [7, 'count', 6], [7, 'effectType', 'cool'],
    [8,'id',4],[8,'operationId','different'],[8,'startedTick',70],[8,'impactTick',120],
    [9,'id',4],[9,'operationId','different'],[9,'reason','round_over'],
    [10,'id',4],[10,'nx',.600002],[10,'ny',.800002],[10,'strength',.700002]]) {
    const changed = structuredClone(events); changed[index].event[field] = value;
    assert.notEqual(hashPhysicsTrajectoryEvents(changed), baseline, field);
  }
  for (let index = 0; index < events.length; index++) {
    const changed = structuredClone(events); changed[index].tick++;
    assert.notEqual(hashPhysicsTrajectoryEvents(changed), baseline, `event ${index} tick`);
  }
  assert.equal(hashPhysicsTrajectoryEvents([]), '811c9dc5');
  assert.deepEqual(events, original);
});

test('event hash matches an independent unsigned FNV-1a implementation over the declared ASCII record', () => {
  const canonical = 'event-v3|tick=0|type=drop|id=1\n';
  let expected = 0x811c9dc5n;
  for (const byte of Buffer.from(canonical, 'ascii')) expected = ((expected ^ BigInt(byte)) * 0x01000193n) & 0xffffffffn;
  assert.equal(hashPhysicsTrajectoryEvents([{ tick: 0, event: { type: 'drop', id: 1 } }]), expected.toString(16).padStart(8, '0'));
});

test('full fixed-seed trajectories are deterministic across scheduling batch sizes and include terminal samples', () => {
  const single = runPhysicsTrajectory({ batchSteps: 1 }), batched = runPhysicsTrajectory({ batchSteps: 4 });
  assert.equal(single.maxTicksPerSeed, 1800);
  assert.deepEqual(single.shakeAtTicks,[240,720,1200]);assert.deepEqual(single.removeAtTicks,[420,900,1380]);
  assert.equal(single.restoreAtTick,900);
  assert.deepEqual(single.rows, batched.rows);
  for (const row of single.rows) {
    const expected = reference(row.seed, 1800);
    assert.equal(row.finalStateHash, hashPhysicsTrajectoryState(expected.state));
    assert.equal(row.finalEventHash, hashPhysicsTrajectoryEvents(expected.events));
    assert.equal(row.actualTicks, expected.state.ticks);
    assert.ok(row.actualTicks <= 1800);
    assert.equal(row.samples.at(-1).phase, row.finalPhase);
    assert.equal(row.samples.at(-1).score, row.finalScore);
    assert.equal(row.acceptedDrops, expected.accepted);
    assert.equal(row.dropAttempts, expected.attempts);
    assert.ok(row.acceptedShakes>=1);assert.ok(row.acceptedRemoves>=1);
    assert.equal(row.checkpointRestores,row.actualTicks>single.restoreAtTick?1:0);
    if (row.finalPhase === 'over') assert.match(row.terminalReason, /^(spill|capacity)$/);
    else { assert.equal(row.actualTicks, 1800); assert.equal(row.terminalReason, 'tick_limit'); }
  }
});

test('trajectory half-time recovery includes an active shake and remains identical to continuous execution',()=>{
  const restore=WatermelonSimulation.restore,restored=[];
  WatermelonSimulation.restore=function(state){restored.push(structuredClone(state));return restore.call(this,state);};
  try {
    const report=runPhysicsTrajectory({maxTicksPerSeed:528});
    assert.equal(restored.length,3);assert.ok(restored.every(state=>state.ticks===264&&state.shakeUntilTick===372&&state.shakeProtected));
    for(const row of report.rows){
      const expected=reference(row.seed,528);assert.equal(row.checkpointRestores,1);
      assert.equal(row.finalStateHash,hashPhysicsTrajectoryState(expected.state));
      assert.equal(row.finalEventHash,hashPhysicsTrajectoryEvents(expected.events));
    }
  }finally{WatermelonSimulation.restore=restore;}
});

test('natural side spill stops a seed before the tick limit and records its final over event', () => {
  const runner = new PhysicsTrajectoryRunner({ maxTicksPerSeed: 7200 });
  while (!runner.runBatch()) { /* real fixed-step physics until natural completion */ }
  const ended = runner.report.rows.filter(row => row.finalPhase === 'over');
  assert.ok(ended.length > 0);
  for (const row of ended) {
    const expected = reference(row.seed, 7200), last = row.samples.at(-1);
    assert.ok(row.actualTicks < 7200);
    assert.equal(last.tick, row.actualTicks);
    assert.equal(last.phase, 'over');
    assert.equal(last.eventCount, row.eventCount);
    assert.equal(row.samples.filter(sample => sample.tick === last.tick).length, 1);
    assert.equal(expected.events.at(-1).event.type, 'over');
    assert.equal(row.terminalReason, expected.events.at(-1).event.reason);
    assert.equal(row.finalStateHash, hashPhysicsTrajectoryState(expected.state));
    assert.equal(row.finalEventHash, hashPhysicsTrajectoryEvents(expected.events));
  }
  assert.equal(runner.progress.completedTicks, runner.report.rows.reduce((sum, row) => sum + row.actualTicks, 0));
  assert.equal(runner.progress.maxTotalTicks, 21600);
});

test('invalid trajectory limits are rejected before any stepping', () => {
  for (const maxTicksPerSeed of [0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])
    assert.throws(() => new PhysicsTrajectoryRunner({ maxTicksPerSeed }));
  for (const batchSteps of [0, -1, 1.5, 5, NaN, Infinity])
    assert.throws(() => new PhysicsTrajectoryRunner({ batchSteps }));
});
