const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatermelonSimulation: Simulation } = require('../temp/core-tests/core/WatermelonSimulation');
const { FRUITS, RULES_VERSION } = require('../temp/core-tests/core/config');

function fruit(id, level, x, y) {
  return { id, level, x, y, vx: 0, vy: 0, angle: 0, angularVelocity: 0, bornAt: -10 };
}
function fixture(...fruits) {
  const sim = new Simulation(42);
  sim.nextId = 100;
  sim.fruits.push(...fruits);
  return sim;
}
const advance = (sim, count) => { for (let i = 0; i < count; i++) sim.step(); };

test('off-center fruit rolls off both sides of a larger fruit within two seconds', () => {
  for (const baseLevel of [8, 10]) for (const level of [0, 2, 4]) for (const offset of [-30, 30]) {
    const rb = FRUITS[baseLevel].radius, rt = FRUITS[level].radius;
    const base = fruit(1, baseLevel, 292, rb);
    const top = fruit(2, level, 292 + offset, rb + Math.sqrt((rb + rt) ** 2 - offset ** 2));
    const sim = fixture(base, top);
    let landed = false, maxSpin = 0;
    for (let tick = 0; tick < 120; tick++) {
      sim.step();
      landed ||= top.y < rt + 0.5;
      maxSpin = Math.max(maxSpin, Math.abs(top.angularVelocity));
    }
    assert.ok(landed, `level ${level} on ${baseLevel}, offset ${offset} remained stuck`);
    assert.ok(maxSpin > 1, 'contact friction should transfer motion into rotation');
  }
});

test('a shallow off-center contact accelerates instead of creeping in place', () => {
  for (const offset of [-15, 15]) {
    const top = fruit(2, 2, 292 + offset, 128 + Math.sqrt(163 ** 2 - offset ** 2));
    const sim = fixture(fruit(1, 10, 292, 128), top);
    advance(sim, 60);
    assert.ok(top.y < 275, 'fruit should visibly descend during its first second');
    assert.ok(Math.sign(offset) * top.vx > 100, 'slope should accelerate the fruit away from the top');
    advance(sim, 60);
    assert.ok(top.y < 36);
  }
});

test('floor friction produces rolling, then rolling resistance brings the fruit to rest', () => {
  const body = fruit(1, 2, 180, 35);
  body.vx = 120;
  const sim = fixture(body);
  advance(sim, 30);
  assert.ok(body.x > 210 && body.vx > 40, 'floor contact must not repeatedly erase horizontal momentum');
  assert.ok(body.angularVelocity < -1 && body.angle < -0.1, 'rightward rolling spins clockwise');
  assert.ok(Math.abs(body.vx + body.angularVelocity * 35) < 1, 'contact point should have little slip');
  advance(sim, 270);
  assert.ok(Math.abs(body.vx) < 0.1 && Math.abs(body.angularVelocity) < 0.01);
});

test('additional resting-contact solver passes do not repeatedly damp floor motion', () => {
  const once = fruit(1, 2, 200, 34), repeated = fruit(1, 2, 200, 34);
  once.vx = repeated.vx = 100;
  once.vy = repeated.vy = -50;
  const sim = fixture();
  sim.resolveWalls(once);
  for (let i = 0; i < 8; i++) sim.resolveWalls(repeated);
  assert.deepEqual(repeated, once);
});

test('frictional impact conserves linear momentum and cannot add kinetic energy', () => {
  const a = fruit(1, 0, 200, 200), b = fruit(2, 1, 246, 200);
  Object.assign(a, { vx: 100, vy: 30, angularVelocity: 4 });
  Object.assign(b, { vx: -50, vy: -20, angularVelocity: -2 });
  const mass = body => FRUITS[body.level].radius ** 2;
  const energy = body => 0.5 * mass(body) * (body.vx ** 2 + body.vy ** 2)
    + 0.25 * mass(body) ** 2 * body.angularVelocity ** 2;
  const before = { x: mass(a) * a.vx + mass(b) * b.vx, y: mass(a) * a.vy + mass(b) * b.vy, energy: energy(a) + energy(b) };
  fixture().resolvePair(a, b);
  assert.ok(Math.abs(mass(a) * a.vx + mass(b) * b.vx - before.x) < 1e-6);
  assert.ok(Math.abs(mass(a) * a.vy + mass(b) * b.vy - before.y) < 1e-6);
  assert.ok(energy(a) + energy(b) <= before.energy + 1e-6);
});

test('stronger fruit bounce uses restitution 0.38 only above the unchanged 100-unit threshold',()=>{
  for(const incoming of [99,100,101,350]){
    const a=fruit(1,0,200,300),b=fruit(2,1,246,300);a.vx=incoming;
    fixture().resolvePair(a,b);
    assert.ok(Math.abs((b.vx-a.vx)-(incoming>100?.38*incoming:0))<1e-9);
  }
  for(const [axis,expected] of [['wall',.16],['floor',.18]]){
    const body=fruit(1,0,axis==='wall'?19:200,axis==='floor'?19:200);
    if(axis==='wall')body.vx=-200;else body.vy=-200;
    fixture().resolveWalls(body);assert.ok(Math.abs((axis==='wall'?body.vx:body.vy)-expected*200)<1e-9);
  }
});

test('a fruit supported in a stable hollow settles without ongoing positional jitter', () => {
  const left = fruit(1, 10, 128, 128), right = fruit(2, 9, 473, 111);
  const dx = right.x - left.x, dy = right.y - left.y, distance = Math.hypot(dx, dy);
  const ra = 128 + 63, rb = 111 + 63;
  const along = (ra * ra - rb * rb + distance * distance) / (2 * distance);
  const height = Math.sqrt(ra * ra - along * along);
  const top = fruit(3, 5, left.x + along * dx / distance - height * dy / distance,
    left.y + along * dy / distance + height * dx / distance);
  const sim = fixture(left, right, top);
  advance(sim, 480);
  const settled = { x: top.x, y: top.y };
  assert.ok(top.y > 160, 'the supported fruit should remain above the floor');
  for (let tick = 0; tick < 120; tick++) {
    sim.step();
    assert.ok(Math.hypot(top.x - settled.x, top.y - settled.y) < 0.05);
    assert.ok(Math.hypot(top.vx, top.vy) < 0.3 && Math.abs(top.angularVelocity) < 0.01);
  }
});

test('a falling merge preserves center velocity and reports the changed physics rules version', () => {
  const a = fruit(1, 0, 250, 400), b = fruit(2, 0, 289, 400);
  for (const body of [a, b]) Object.assign(body, { vx: 80, vy: -450, angularVelocity: 2 });
  const sim = fixture(a, b);
  sim.step();
  assert.equal(sim.fruits.length, 1);
  const merged = sim.fruits[0];
  assert.ok(Math.abs(merged.vx - 80) < 1);
  assert.ok(merged.vy < -450, 'merging must not cap a fast fall at 150 units/s');
  assert.ok(merged.angularVelocity > 1 && Number.isFinite(merged.angle));
  assert.equal(sim.result().rulesVersion, RULES_VERSION);
  assert.equal(RULES_VERSION, 5);
});
