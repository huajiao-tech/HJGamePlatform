const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatermelonSimulation: Sim } = require('../temp/core-tests/core/WatermelonSimulation');
const { FRUITS, PHYSICS, POWERUPS, RULES_VERSION, WORLD } = require('../temp/core-tests/core/config');

const body = (id, level, x, y, patch = {}) => ({ id, level, x, y,
  vx: 0, vy: 0, angle: 0, angularVelocity: 0, bornAt: 0, ...patch });
function fixture(...fruits) {
  const sim = new Sim(719); sim.ticks = 120;
  sim.fruits.push(...fruits); sim.nextId = Math.max(0, ...fruits.map(fruit => fruit.id)) + 1;
  return sim;
}
function step(sim, count) { const events = []; for (let i = 0; i < count; i++) {
  sim.step(); events.push(...sim.drainEvents());
} return events; }

test('rules 5 has a strict schema-3 open-box checkpoint with explicit protection and pending actions', () => {
  const state = new Sim(719).save();
  assert.equal(RULES_VERSION, 5); assert.equal(state.schema, 3);
  assert.equal(WORLD.rimY, 620); assert.equal(WORLD.width, 584); assert.equal(WORLD.spawnY, 706);
  assert.equal(state.shakeProtected, false); assert.equal(state.pendingRemoval, null); assert.equal(state.endReason, null);
  assert.equal('dangerY' in WORLD, false); assert.equal('dangerTime' in state, false);
  assert.deepEqual(Sim.restore(state).save(), state);
});

test('an actual fruit above the open rim stays alive without an invisible height deadline', () => {
  const sim = fixture(body(1, 10, 292, WORLD.rimY + 100));
  // Exercise a suspended real body rather than a preview. Cancelling gravity
  // between steps isolates the obsolete height/deadline check from falling.
  for (let i = 0; i < 240; i++) {
    sim.fruits[0].y = WORLD.rimY + 100; sim.fruits[0].vy = 0; sim.step(); sim.drainEvents();
    assert.equal(sim.phase, 'playing');
  }
});

test('finite side walls contain below the rim but allow a fruit above the mouth to travel outside', () => {
  const radius = FRUITS[0].radius;
  const inside = fixture(body(1, 0, radius - .5, 200, { vx: -250 }));
  inside.step(); assert.ok(inside.fruits[0].x >= radius - .02);
  const above = fixture(body(1, 0, 1, WORLD.rimY + radius + 40, { vx: -250 }));
  above.step(); assert.ok(above.fruits[0].x < 1, 'no infinite side wall above the mouth');
  assert.equal(above.phase, 'playing');
});

test('a descending side spill ends once while normal drops and an upward excursion do not', () => {
  for (const x of [-45, WORLD.width + 45]) {
    const sim = fixture(body(1, 0, x, WORLD.rimY - 2, { vy: -50 }));
    const events = step(sim, 1);
    assert.equal(sim.phase, 'over'); assert.equal(sim.endReason, 'spill');
    assert.deepEqual(events.filter(event => event.type === 'over'), [{ type: 'over', score: 0, reason: 'spill' }]);
    assert.deepEqual(step(sim, 30), []);
  }
  const rising = fixture(body(1, 0, -45, WORLD.rimY + 35, { vy: 250 }));
  rising.step(); assert.equal(rising.phase, 'playing');
  const dropping = new Sim(719); assert.equal(dropping.drop(30), true);
  step(dropping, 60); assert.equal(dropping.phase, 'playing');
});

test('the box floor is finite instead of catching a fallen outside fruit', () => {
  const sim = fixture(body(1, 0, -60, -10, { vy: -200 }));
  sim.resolveWalls(sim.fruits[0]);
  assert.equal(sim.fruits[0].y, -10); assert.equal(sim.fruits[0].vy, -200);
});

test('box rim endpoints reject overlap without stopping a fruit that clears their radius', () => {
  const radius = FRUITS[0].radius;
  for (const [wallX, direction] of [[0, 1], [WORLD.width, -1]]) {
    const sim = fixture(body(1, 0, wallX + direction * 5, WORLD.rimY + 5, { vy: -100 }));
    sim.resolveWalls(sim.fruits[0]);
    assert.ok(Math.hypot(sim.fruits[0].x - wallX, sim.fruits[0].y - WORLD.rimY) >= radius - .03);
    const clear = body(2, 0, wallX - direction * (radius + 1), WORLD.rimY + radius + 1);
    const before = { ...clear }; sim.resolveWalls(clear); assert.deepEqual(clear, before);
  }
});

test('shake lasts 132 ticks and protection survives the action, invalid drops and a checkpoint', () => {
  const sim = fixture(body(1, 4, 292, FRUITS[4].radius)), rng = sim.save().randomState;
  assert.equal(sim.shake(), true); assert.equal(POWERUPS.shakeTicks, 132);
  assert.equal(sim.shakeProtected, true); assert.equal(sim.shakeRemaining, 2);
  assert.equal(sim.drop(100), false); step(sim, 132);
  assert.equal(sim.isShaking, false); assert.equal(sim.shakeProtected, true);
  assert.equal(sim.drop(NaN), false); assert.equal(sim.shakeProtected, true);
  const restored = Sim.restore(JSON.parse(JSON.stringify(sim.save())));
  assert.equal(restored.shakeProtected, true);
  assert.equal(restored.drop(100), true); assert.equal(restored.shakeProtected, false);
  assert.equal(sim.save().randomState, rng);
});

test('protected full-box excursions stay contained and do not end before the next accepted drop', () => {
  const sim = fixture(body(1, 0, 20, WORLD.rimY + 35, { vx: -400 }), body(2, 3, 500, 43));
  assert.equal(sim.shake(), true); sim.drainEvents();
  step(sim, 240); assert.equal(sim.phase, 'playing'); assert.equal(sim.shakeProtected, true);
  assert.ok(sim.fruits.every(fruit => fruit.x >= FRUITS[fruit.level].radius - .03 && fruit.x <= WORLD.width - FRUITS[fruit.level].radius + .03));
  assert.equal(sim.drop(292), true); assert.equal(sim.shakeProtected, false);
  sim.fruits.push(body(sim.nextId++, 0, -45, WORLD.rimY - 5, { vy: -50 }));
  step(sim, 1); assert.equal(sim.phase, 'over'); assert.equal(sim.endReason, 'spill');
});

test('remove reserves once, leaves the fruit until tick 48 and then produces its linked impact', () => {
  const sim = fixture(body(1, 10, 292, 128)); const startedTick = sim.ticks;
  const before = sim.save(); assert.equal(sim.removeFruit(1, 'hammer-1'), true);
  assert.equal(sim.fruits.length, 1); assert.equal(sim.removeRemaining, 2);
  assert.deepEqual(sim.pendingRemoval, { id: 1, operationId: 'hammer-1', startedTick, impactTick: startedTick + 48 });
  assert.deepEqual(sim.drainEvents(), [{ type: 'remove_start', id: 1, operationId: 'hammer-1', startedTick, impactTick: startedTick + 48 }]);
  assert.equal(sim.drop(100), false); assert.equal(sim.shake(), false); assert.equal(sim.removeFruit(1, 'hammer-2'), false);
  const early = step(sim, 47); assert.equal(sim.fruits.length, 1); assert.equal(early.filter(event => event.type === 'remove').length, 0);
  const events = step(sim, 1); assert.equal(sim.fruits.length, 0); assert.equal(sim.pendingRemoval, null);
  assert.equal(sim.removeRemaining, 2);
  assert.deepEqual(events.filter(event => event.type === 'remove'), [{ type: 'remove', id: 1, x: 292, y: 128, level: 10, operationId: 'hammer-1' }]);
  assert.equal(sim.score, before.score); assert.equal(sim.drops, before.drops); assert.equal(sim.save().randomState, before.randomState);
});

test('a target merging during the windup cancels and refunds exactly once without following its child', () => {
  const sim = fixture(body(1, 0, 250, 20), body(2, 0, 289, 20));
  assert.equal(sim.removeFruit(1, 'merged-target'), true); sim.drainEvents();
  const events = step(sim, 1); assert.equal(sim.pendingRemoval, null); assert.equal(sim.removeRemaining, 3);
  assert.equal(sim.fruits.length, 1); assert.equal(sim.fruits[0].level, 1);
  assert.deepEqual(events.filter(event => event.type === 'remove_cancel'), [{ type: 'remove_cancel', id: 1, operationId: 'merged-target', reason: 'target_changed' }]);
  assert.equal(step(sim, 120).filter(event => event.type === 'remove' || event.type === 'remove_cancel').length, 0);
  assert.equal(sim.removeRemaining, 3);
});

test('external termination cancels a windup and clears protection without playing a later hit', () => {
  const sim = fixture(body(1, 10, 292, 128)); sim.shakeProtected = true;
  assert.equal(sim.removeFruit(1, 'ended-target'), true); sim.drainEvents();
  sim.finish('idle'); assert.equal(sim.phase, 'over'); assert.equal(sim.endReason, 'idle');
  assert.equal(sim.shakeProtected, false); assert.equal(sim.pendingRemoval, null); assert.equal(sim.removeRemaining, 3);
  assert.deepEqual(sim.drainEvents(), [
    { type: 'remove_cancel', id: 1, operationId: 'ended-target', reason: 'round_over' },
    { type: 'over', score: 0, reason: 'idle' },
  ]);
  sim.finish('left'); assert.deepEqual(step(sim, 120), []); assert.equal(sim.endReason, 'idle');
});

test('windup restore matches continuous execution at every future tick and keeps one linked outcome', () => {
  const a = fixture(body(1, 10, 292, 128)); a.removeFruit(1, 'restore-hit'); a.drainEvents();
  step(a, 19); const b = Sim.restore(JSON.parse(JSON.stringify(a.save()))); let outcomes = 0;
  for (let tick = 0; tick < 120; tick++) {
    a.step(); b.step(); const events = a.drainEvents(); assert.deepEqual(b.drainEvents(), events);
    assert.deepEqual(b.save(), a.save()); outcomes += events.filter(event => event.type === 'remove').length;
  }
  assert.equal(outcomes, 1); assert.equal(a.removeRemaining, 2);
});

test('seven perfectly aligned fruit naturally break a column while seeded replay and recovery agree', () => {
  const levels = [0, 2, 1, 2, 0, 3, 2]; let y = 0, previousRadius = 0;
  const fruits = levels.map((level, index) => { const radius = FRUITS[level].radius;
    y += previousRadius + radius; previousRadius = radius; return body(index + 1, level, 292, y); });
  const a = fixture(...fruits), b = Sim.restore(a.save()), rng = a.save().randomState;
  for (let i = 0; i < 60; i++) { a.step(); b.step(); assert.deepEqual(b.save(), a.save()); a.drainEvents(); b.drainEvents(); }
  assert.ok(Math.max(...a.fruits.map(fruit => Math.abs(fruit.x - 292))) > 1, 'column must start tipping within one second');
  const restored = Sim.restore(a.save());
  for (let i = 0; i < 240; i++) { a.step(); restored.step(); assert.deepEqual(restored.save(), a.save()); a.drainEvents(); restored.drainEvents(); }
  assert.ok(Math.max(...a.fruits.map(fruit => fruit.y)) < 150, 'column must be broken after five seconds');
  assert.equal(a.save().randomState, rng);
});

test('impact effects are bounded and strong contacts are distinct from quiet floor support', () => {
  assert.equal(PHYSICS.fruitRestitution, .38);
  const sim = fixture(...Array.from({ length: 30 }, (_, index) => body(index + 1, index % 2, 30 + (index % 10) * 55, 18 + Math.floor(index / 10) * 50, { vy: -500 })));
  const events = step(sim, 1).filter(event => event.type === 'impact');
  assert.ok(events.length > 0); assert.ok(events.length <= PHYSICS.maxImpactEventsPerTick);
  assert.equal(new Set(events.map(event => event.id)).size, events.length);
  for (const event of events) { assert.ok(Number.isFinite(event.strength) && event.strength > 0); assert.ok(Math.abs(Math.hypot(event.nx, event.ny) - 1) < 1e-6); }
  const quiet = fixture(body(1, 10, 292, 128));
  assert.equal(step(quiet, 120).filter(event => event.type === 'impact').length, 0);
});

test('schema-3 strict recovery rejects malformed reservations and obsolete shape fields', () => {
  const good = new Sim(719).save();
  for (const patch of [{ schema: 2 }, { rulesVersion: 4 }, { shakeProtected: undefined }, { shakeProtected: 1 },
    { pendingRemoval: undefined }, { pendingRemoval: {} }, { pendingRemoval: { id: 1, operationId: 'x', startedTick: 0, impactTick: 48 } },
    { endReason: 'spill' }, { endReason: undefined }]) assert.throws(() => Sim.restore({ ...good, ...patch }), /checkpoint/);
  const sim = fixture(body(1, 10, 292, 128)); sim.removeFruit(1, 'pending'); const pending = sim.save();
  for (const patch of [{ impactTick: pending.ticks }, { startedTick: pending.ticks + 1 }, { operationId: '' }, { operationId: 'invalid space' }, { id: 999 }])
    assert.throws(() => Sim.restore({ ...pending, pendingRemoval: { ...pending.pendingRemoval, ...patch } }), /checkpoint/);
});

test('the capacity safety ceiling settles through a tick without requiring another rejected drop',()=>{
  const sim=fixture(...Array.from({length:WORLD.maxFruits},(_,index)=>body(index+1,index%2,
    100+(index%8)*50,100+Math.floor(index/8)*70,{bornAt:2})));
  sim.step();assert.equal(sim.phase,'over');assert.equal(sim.endReason,'capacity');
  assert.equal(sim.drainEvents().filter(event=>event.type==='over').length,1);
  const restored=Sim.restore(sim.save());assert.deepEqual(restored.save(),sim.save());
});

test('a legal wall-side merge cannot eject an inner fruit through a finite side wall',()=>{
  // All original circles are non-overlapping and fully inside the box. The
  // vertical melon merge grows into the cherry, so contact correction must
  // retain the cherry on the interior side instead of reporting a false spill.
  const sim=fixture(body(1,0,20,222),body(2,9,145,111),body(3,9,145,333));
  sim.step();assert.equal(sim.phase,'playing');assert.equal(sim.endReason,null);
  assert.ok(sim.fruits[0].x>=FRUITS[0].radius-.02);
  assert.equal(sim.drainEvents().filter(event=>event.type==='merge').length,1);
});

test('a legal floor-side merge cannot push an inner fruit through the finite floor',()=>{
  const sim=fixture(body(1,0,292,20),body(2,9,181,145),body(3,9,403,145));
  sim.step();assert.equal(sim.phase,'playing');
  assert.ok(sim.fruits.every(fruit=>fruit.y>=FRUITS[fruit.level].radius-.02));
  step(sim,60);assert.equal(sim.phase,'playing');
  assert.ok(sim.fruits.every(fruit=>fruit.y>=FRUITS[fruit.level].radius-.02));
});

test('a fruit clearing the finite mouth still falls down the outside after boundary corrections',()=>{
  const sim=fixture(body(1,0,5,WORLD.rimY+45,{vx:-300,vy:0}));
  const events=step(sim,60);assert.equal(sim.phase,'over');assert.equal(sim.endReason,'spill');
  assert.ok(sim.fruits[0].x<0&&sim.fruits[0].y<WORLD.rimY);
  assert.equal(events.filter(event=>event.type==='over').length,1);
});
