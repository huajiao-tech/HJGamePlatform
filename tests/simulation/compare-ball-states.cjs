const assert = require('node:assert/strict');

function compareBalls(expected, actual, label, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length, label + ' ball count');
  let maximum = 0;
  for (let i = 0; i < expected.length; ++i) {
    const a = expected[i], b = actual[i];
    assert.equal(b.id, a.id, label + ' id');
    for (const key of ['pos', 'vel', 'rvel', 'rot']) for (const component of Object.keys(a[key])) {
      const error = Math.abs(a[key][component] - b[key][component]);
      maximum = Math.max(maximum, error);
      assert.ok(Number.isFinite(error) && error <= tolerance, `${label} ball ${a.id} ${key}.${component} error ${error}`);
    }
    for (const key of ['state', 'pocket', 'pocketPathIdx']) assert.equal(b[key], a[key], `${label} ${a.id}.${key}`);
  }
  return maximum;
}

module.exports = compareBalls;
