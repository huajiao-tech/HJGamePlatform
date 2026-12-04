const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatermelonSimulation: Sim } = require('../temp/core-tests/core/WatermelonSimulation');
const { WORLD } = require('../temp/core-tests/core/config');
const { validPowerupState } = require('../temp/core-tests/network/Presentation');
const step = (sim, count) => { for (let i = 0; i < count; i++) sim.step(); };
const body = (id, level, x = 292, y = 100) => ({ id, level, x, y, vx: 0, vy: 0,
  angle: 0, angularVelocity: 0, bornAt: -10 });
function wave(count, seed = 419) {
  const sim = new Sim(seed);
  for (let pair = 0; pair < count; pair++)
    sim.fruits.push(body(sim.nextId++, 0, 250, 100 + pair * 100), body(sim.nextId++, 0, 289, 100 + pair * 100));
  sim.step();
  const events = sim.drainEvents();
  assert.equal(events.filter(e => e.type === 'merge').length, count);
  assert.equal(events.filter(e => e.type === 'combo_prompt').length, 0);
  // Observe the existing wave without allowing later fruit contacts to extend it.
  sim.fruits.length = 0;
  return sim;
}

test('1-4 merges expire silently; 5+ merges announce once after sixty quiet ticks', () => {
  for (const count of [1, 2, 3, 4, 5, 9, 10, 19]) {
    const sim = wave(count), before = sim.save();
    step(sim, 59); assert.deepEqual(sim.drainEvents(), []); assert.equal(sim.comboCount, count);
    sim.step(); const events = sim.drainEvents();
    assert.equal(events.length, count >= 5 ? 1 : 0);
    if (count >= 5) {
      assert.equal(events[0].type, 'combo_prompt'); assert.equal(events[0].count, count);
      assert.ok((count < 10 ? ['cool', 'sweet'] : ['delicious', 'fantastic']).includes(events[0].effectType));
      assert.deepEqual(Object.keys(events[0]).sort(), ['count', 'effectType', 'type']);
    }
    assert.equal(sim.comboCount, 0); assert.equal(sim.lastMergeTick, -181);
    assert.equal(sim.score, before.score); assert.equal(sim.save().randomState, before.randomState);
    assert.equal(sim.currentLevel, before.currentLevel); assert.equal(sim.nextLevel, before.nextLevel);
    step(sim, 180); assert.deepEqual(sim.drainEvents(), []);
  }
});

test('a new merge postpones praise; a boundary contact settles only the old wave', () => {
  for (const gap of [59, 60]) {
    const sim = wave(5), last = sim.lastMergeTick;
    sim.ticks = last + gap - 1;
    sim.fruits.push(body(sim.nextId++, 0, 250), body(sim.nextId++, 0, 289));
    sim.step(); const events = sim.drainEvents(); sim.fruits.length = 0;
    const prompts = events.filter(e => e.type === 'combo_prompt');
    assert.equal(prompts.length, gap === 60 ? 1 : 0);
    if (gap === 60) assert.equal(prompts[0].count, 5);
    assert.equal(sim.comboCount, gap === 60 ? 1 : 6); assert.equal(sim.lastMergeTick, last + gap);
    step(sim, 59); assert.deepEqual(sim.drainEvents(), []); sim.step();
    assert.deepEqual(sim.drainEvents().filter(e => e.type === 'combo_prompt').map(e => e.count), gap === 60 ? [] : [6]);
  }
});

test('pending praise survives checkpoints exactly once without changing future fruits', () => {
  const a = wave(7); step(a, 39); const b = Sim.restore(JSON.parse(JSON.stringify(a.save())));
  let prompts = 0;
  for (let i = 0; i < 180; i++) {
    a.step(); b.step(); const events = a.drainEvents();
    assert.deepEqual(b.drainEvents(), events); assert.deepEqual(b.save(), a.save());
    prompts += events.filter(e => e.type === 'combo_prompt').length;
  }
  assert.equal(prompts, 1);
  const c = Sim.restore(a.save()); step(c, 120); assert.deepEqual(c.drainEvents(), []);
  const expected = new Sim(419);
  for (let i = 0; i < 10; i++) {
    assert.equal(a.currentLevel, expected.currentLevel); assert.equal(a.nextLevel, expected.nextLevel);
    assert.equal(a.drop(100), true); assert.equal(expected.drop(100), true);
    a.fruits.length = 0; expected.fruits.length = 0;
    step(a, 23); step(expected, 23); a.drainEvents(); expected.drainEvents();
  }
});

test('all four effects are repeatable without fixed score tiers or fruit RNG consumption', () => {
  const effects = new Set();
  for (const count of [5, 10]) for (let seed = 0; seed < 32; seed++) {
    const a = wave(count, seed), b = Sim.restore(a.save()), rng = a.save().randomState;
    a.score += 1000; step(a, 60); step(b, 60);
    const [first] = a.drainEvents(), [restored] = b.drainEvents();
    assert.deepEqual(first, restored); effects.add(first.effectType); assert.equal(a.save().randomState, rng);
  }
  assert.deepEqual([...effects].sort(), ['cool', 'delicious', 'fantastic', 'sweet']);
});

test('capacity and side spill cancel pending praise, including the exact expiry tick', () => {
  const capacity = wave(5);
  for (let i = 0; i < WORLD.maxFruits; i++) capacity.fruits.push(body(capacity.nextId++, 10, 292, 128));
  assert.equal(capacity.drop(292), false); assert.equal(capacity.phase, 'over');
  assert.equal(capacity.comboCount, 0); assert.equal(capacity.lastMergeTick, -181);
  assert.deepEqual(capacity.drainEvents().map(e => e.type), ['over']);
  const restored = Sim.restore(capacity.save()); step(restored, 120); assert.deepEqual(restored.drainEvents(), []);
  const overflow = wave(5); overflow.ticks = 120; overflow.lastMergeTick = 61;
  overflow.fruits.push({ ...body(overflow.nextId++, 0, -45, 600), vy: -50 });
  overflow.step(); assert.equal(overflow.phase, 'over'); assert.equal(overflow.comboCount, 0);
  assert.deepEqual(overflow.drainEvents().map(e => e.type), ['over']);
});

test('presentation rejects expired active waves and requires the explicit cleared sentinel', () => {
  const frame = { ticks: 100, shakeRemaining: 3, removeRemaining: 3, shakeUntilTick: 0, shakeProtected: false, pendingRemoval: null, endReason: null,
    comboCount: 5, lastMergeTick: 41 };
  assert.equal(validPowerupState(frame), true);
  assert.equal(validPowerupState({ ...frame, lastMergeTick: 40 }), false);
  assert.equal(validPowerupState({ ...frame, comboCount: 0 }), false);
  assert.equal(validPowerupState({ ...frame, comboCount: 0, lastMergeTick: -181 }), true);
});
