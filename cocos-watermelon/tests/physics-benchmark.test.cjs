const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WatermelonSimulation } = require('../temp/core-tests/core/WatermelonSimulation');
const { PHYSICS_BENCHMARK_COUNTS, PhysicsBenchmarkRunner, makePhysicsBenchmarkFixture,
  runPhysicsBenchmark } = require('../temp/core-tests/core/PhysicsBenchmark');

test('benchmark fixtures are deterministic restorable mature fruit and leave their source untouched', () => {
  for (const count of PHYSICS_BENCHMARK_COUNTS) {
    const fixture = makePhysicsBenchmarkFixture(count), original = structuredClone(fixture);
    const first = WatermelonSimulation.restore(fixture), second = WatermelonSimulation.restore(fixture);
    assert.equal(first.fruits.length, count);
    assert.ok(first.fruits.every(fruit => first.time - fruit.bornAt > .08));
    for (let step = 0; step < 4; step++) {
      first.step(); second.step();
      assert.equal(first.fruits.length, count);
      assert.deepEqual(first.save(), second.save());
    }
    assert.deepEqual(fixture, original);
  }
  for (const count of [0, 1, 159, 161, NaN]) assert.throws(() => makePhysicsBenchmarkFixture(count));
});

test('incremental benchmark always times real steps starting at target N, with restore kept separate', () => {
  let clockValue = 0;
  const runner = new PhysicsBenchmarkRunner({ samplesPerFixture: 7, warmupStepsPerFixture: 3,
    clock: { name: 'controlled-test-clock', now: () => clockValue += .25 } });
  let batches = 0, previousSteps = 0;
  while (!runner.runBatch()) {
    assert.equal(runner.report, null);
    const progress = runner.progress;
    assert.ok(progress.completedSteps > previousSteps);
    assert.ok(progress.completedSteps - previousSteps <= 4);
    previousSteps = progress.completedSteps;
    assert.ok(++batches < 100);
  }
  const report = runner.report;
  assert.deepEqual(report.rows.map(row => row.targetFruitCount), [20, 60, 100, 160]);
  assert.equal(report.clock.minObservedPositiveDeltaMs, .25);
  for (const row of report.rows) {
    assert.equal(row.measuredSteps, 7); assert.equal(row.warmupSteps, 3);
    assert.equal(row.actualFruitCount.beforeMin, row.targetFruitCount);
    assert.equal(row.actualFruitCount.beforeMax, row.targetFruitCount);
    assert.equal(row.actualFruitCount.afterMin, row.targetFruitCount);
    assert.equal(row.actualFruitCount.afterMax, row.targetFruitCount);
    assert.equal(row.measuredBatches, row.targetFruitCount===160?7:2);
    assert.equal(row.resetsAfterPhaseChange,row.targetFruitCount===160?7:0);
    assert.equal(row.stepMs.count, 7);
    assert.equal(row.restoreMs.count, row.measuredBatches);
    for (const summary of [row.stepMs, row.restoreMs]) {
      for (const key of ['p50', 'p95', 'p99', 'min', 'max', 'mean']) assert.equal(summary[key], .25);
      assert.equal(summary.zeroSamples, 0);
    }
  }
  assert.equal(runner.progress.completedSteps, 40);
  assert.equal(runner.progress.totalSteps, 40);
  assert.equal(runner.progress.targetFruitCount, null);
  const finishedClock = clockValue;
  assert.equal(runner.runBatch(), true);
  assert.equal(runner.report, report);
  assert.equal(clockValue, finishedClock);
  assert.match(report.scope, /excludes rendering, GPU, FPS/);
});

test('coarse clocks expose zero samples and unresolved granularity instead of claiming precise speed', () => {
  const report = runPhysicsBenchmark({ samplesPerFixture: 1, warmupStepsPerFixture: 0,
    clock: { name: 'coarse-test-clock', now: () => 1000 } });
  assert.equal(report.clock.minObservedPositiveDeltaMs, null);
  assert.equal(report.clock.zeroProbeDeltas, report.clock.probeReads - 1);
  for (const row of report.rows) {
    assert.equal(row.stepMs.zeroSamples, 1);
    assert.equal(row.restoreMs.zeroSamples, 1);
  }
});

test('invalid benchmark bounds and non-monotonic clocks are rejected', () => {
  for (const options of [{ samplesPerFixture: 0 }, { samplesPerFixture: 10001 },
    { warmupStepsPerFixture: -1 }, { batchSteps: 0 }, { batchSteps: 5 }])
    assert.throws(() => new PhysicsBenchmarkRunner(options));
  let backwards = 0;
  assert.throws(() => new PhysicsBenchmarkRunner({ clock: { name: 'backwards', now: () => --backwards } }), /clock/);
  assert.throws(() => new PhysicsBenchmarkRunner({ clock: { name: 'invalid', now: () => NaN } }), /clock/);
});
