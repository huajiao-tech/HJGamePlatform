const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatermelonSimulation: Simulation } = require('../temp/core-tests/core/WatermelonSimulation');
const { FRUITS, WORLD } = require('../temp/core-tests/core/config');
const { LocalGameHost } = require('../temp/core-tests/platform/GameHost');
const advance = (sim, count) => { for (let i = 0; i < count; i++) sim.step(); };
const fruit = (id, level, x, y, bornAt = -10) => ({ id, level, x, y, vx: 0, vy: 0,
  angle: 0, angularVelocity: 0, bornAt });
function fixture() { const sim = new Simulation(42); sim.nextId = 100; return sim; }

test('drop clamps both edges, rejects non-finite coordinates and respects cooldown', () => {
  const sim = new Simulation(123);
  assert.equal(sim.drop(NaN), false);
  assert.equal(sim.drop(Infinity), false);
  const level = sim.currentLevel;
  assert.equal(sim.drop(-1000), true);
  assert.equal(sim.fruits[0].x, FRUITS[level].radius);
  assert.equal(sim.drop(100), false);
  advance(sim, Math.ceil(WORLD.dropCooldown / WORLD.fixedStep));
  const next = sim.currentLevel;
  assert.equal(sim.drop(1e5), true);
  assert.equal(sim.fruits.at(-1).x, WORLD.width - FRUITS[next].radius);
});

test('gravity lands a fruit on the floor and wall collisions stay bounded', () => {
  const sim = fixture();
  sim.fruits.push(fruit(1, 3, 70, 500)); sim.fruits[0].vx = -900;
  advance(sim, 600);
  const body = sim.fruits[0];
  assert.ok(Math.abs(body.y - FRUITS[3].radius) < 0.1);
  assert.ok(Math.abs(body.vy) < 0.1);
  assert.ok(body.x >= FRUITS[3].radius && body.x <= WORLD.width - FRUITS[3].radius);
});

test('equal fruits merge once and score the new level, different levels do not', () => {
  const sim = fixture();
  sim.fruits.push(fruit(1, 0, 160, 100), fruit(2, 0, 199, 100), fruit(3, 2, 390, 100));
  sim.step();
  assert.deepEqual(sim.fruits.map(b => b.level).sort(), [1, 2]);
  assert.equal(sim.score, 1);
  assert.equal(sim.drainEvents().filter(e => e.type === 'merge').length, 1);
  const mismatch = fixture();
  mismatch.fruits.push(fruit(1, 0, 200, 100), fruit(2, 1, 239, 100));
  mismatch.step(); assert.equal(mismatch.fruits.length, 2); assert.equal(mismatch.score, 0);
});

test('three simultaneous contacts consume each fruit only once; four form two pairs', () => {
  for (const count of [3, 4]) {
    const sim = fixture();
    for (let i = 0; i < count; i++) sim.fruits.push(fruit(i + 1, 0, 180 + i * 9, 120));
    sim.step();
    assert.equal(sim.fruits.filter(b => b.level === 1).length, Math.floor(count / 2));
    assert.equal(sim.fruits.filter(b => b.level === 0).length, count % 2);
    assert.equal(sim.score, Math.floor(count / 2));
  }
});

test('a chain merge waits for its creation grace and awards both levels', () => {
  const sim = fixture();
  sim.fruits.push(fruit(1, 0, 200, 60), fruit(2, 0, 239, 60), fruit(3, 1, 260, 60));
  sim.step(); assert.equal(sim.score, 1);
  advance(sim, 30);
  assert.equal(sim.fruits.length, 1);
  assert.equal(sim.fruits[0].level, 2);
  assert.equal(sim.score, 4);
});

test('two melons make one watermelon and emit a milestone; maximum fruit persists', () => {
  const sim = fixture();
  sim.fruits.push(fruit(1, 9, 180, 220), fruit(2, 9, 390, 220));
  sim.step();
  assert.equal(sim.watermelons, 1); assert.equal(sim.score, 66);
  assert.equal(sim.drainEvents().filter(e => e.type === 'watermelon').length, 1);
  const maximum = fixture();
  maximum.fruits.push(fruit(1, 10, 150, 180), fruit(2, 10, 390, 180));
  advance(maximum, 120);
  assert.equal(maximum.fruits.length, 2); assert.equal(maximum.score, 0);
});

test('a high real body stays legal, an actual side spill ends once and freezes the terminal round', () => {
  const sim = fixture();
  const body = fruit(1, 0, 200, 650, 0); sim.fruits.push(body);
  const pinStep = () => { body.y = 650; body.vy = 0; sim.step(); };
  for (let i = 0; i < 60; i++) pinStep();
  assert.equal(sim.phase, 'playing');
  for (let i = 0; i < 240; i++) pinStep();
  assert.equal(sim.phase, 'playing');assert.equal('dangerTime' in body,false);
  body.x=-50;body.y=600;body.vy=-50;sim.step();
  assert.equal(sim.phase, 'over');
  assert.equal(sim.drainEvents().filter(e => e.type === 'over').length, 1);
  const tick = sim.ticks; advance(sim, 60); assert.equal(sim.ticks, tick);
  assert.equal(sim.drop(200), false); sim.resume(); assert.equal(sim.phase, 'over');
});

test('core pause freezes simulation and cooldown; resume continues without catch-up', () => {
  const sim = new Simulation(77); sim.drop(200); sim.pause();
  const before = JSON.stringify({ fruits: sim.fruits, ticks: sim.ticks, next: sim.nextLevel });
  advance(sim, 600);
  assert.equal(JSON.stringify({ fruits: sim.fruits, ticks: sim.ticks, next: sim.nextLevel }), before);
  assert.equal(sim.drop(300), false); sim.resume(); sim.step(); assert.equal(sim.ticks, 1);
});

test('same seed and timed inputs reproduce the round, only levels 0–4 are spawned', () => {
  const a = new Simulation(98765), b = new Simulation(98765);
  for (let tick = 0; tick < 7200; tick++) {
    if (tick % 42 === 0) {
      const x = 40 + ((tick * 17) % 500);
      assert.ok(a.currentLevel >= 0 && a.currentLevel <= 4);
      assert.equal(a.drop(x), b.drop(x));
    }
    a.step(); b.step();
  }
  assert.deepEqual(a.fruits, b.fruits); assert.deepEqual(a.result(), b.result());
});

test('crowded circles remain finite under sustained dropping until a real side spill', () => {
  const sim = new Simulation(20261015);
  for (let tick = 0; tick < 9000 && sim.phase !== 'over'; tick++) {
    if (tick % 30 === 0) sim.drop(50 + ((tick * 31) % 480));
    sim.step();
    for (const b of sim.fruits) {
      const r = FRUITS[b.level].radius;
      assert.ok([b.x, b.y, b.vx, b.vy, b.angle, b.angularVelocity].every(Number.isFinite));
      // The finite open rim allows bodies above its ends to leave the box.
      if(b.y<WORLD.rimY-r&&b.x>=0&&b.x<=WORLD.width)assert.ok(b.x>=r-.1&&b.x<=WORLD.width-r+.1);
      if(b.x>=r&&b.x<=WORLD.width-r)assert.ok(b.y>=r-.1);
    }
  }
  assert.ok(sim.drops > 25); assert.ok(sim.score > 10);
});

test('capacity protection ends the round and cannot silently accept more fruit', () => {
  const sim = fixture();
  for (let i = 0; i < WORLD.maxFruits; i++) sim.fruits.push(fruit(i + 1, 0, 100, 100));
  assert.equal(sim.drop(200), false); assert.equal(sim.phase, 'over');
  assert.equal(sim.drainEvents()[0].reason, 'capacity');
});

test('local record is monotonic, survives new hosts, rejects corruption, tolerates denied storage', () => {
  const values = new Map();
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) };
  const host = new LocalGameHost(storage);
  host.writeBestScore(42); host.writeBestScore(12); host.writeBestScore(NaN);
  host.writeSoundEnabled(false);
  const restored = new LocalGameHost(storage);
  assert.equal(restored.readBestScore(), 42); assert.equal(restored.readSoundEnabled(), false);
  values.set('watermelon.v1.best', '-123'); assert.equal(new LocalGameHost(storage).readBestScore(), 0);
  const denied = new LocalGameHost({ getItem() { throw Error(); }, setItem() { throw Error(); } });
  denied.writeBestScore(99); assert.equal(denied.readBestScore(), 99);
});
