const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const file = path.join(__dirname, '../assets/scripts/game/FixedAppearance.ts');
const api = {};
new Function('exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText)(api);
const { FixedAppearance, APPEARANCE_RESOURCES } = api;
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };

test('default appearance loads thirteen local Bundle resources once and owns their lifetimes', async () => {
  const requests = [], releases = [], progress = [];
  const appearance = new FixedAppearance(async resource => {
    requests.push(resource); return {value: resource, release() {releases.push(resource);}};
  });
  await Promise.all([appearance.load((n, total) => progress.push([n,total])), appearance.load()]);
  assert.equal(requests.length, 13); assert.equal(new Set(requests).size, 13);
  assert.ok(requests.every(resource => resource.startsWith('appearance/garden/') && !resource.includes('://')));
  assert.equal(appearance.assets.size, 13); assert.deepEqual(progress.at(-1), [13,13]);
  appearance.dispose(); appearance.dispose(); assert.equal(releases.length, 13); assert.equal(appearance.assets.size, 0);
});

test('missing artwork cannot commit a partial appearance and a later retry can succeed', async () => {
  let fail = true; const releases = [];
  const appearance = new FixedAppearance(async resource => {
    if (fail && resource.endsWith('fruit-5')) throw Error('missing bundled image');
    return {value: resource, release() { releases.push(resource); }};
  });
  await assert.rejects(appearance.load(), /missing bundled image/);
  assert.equal(appearance.assets.size, 0); assert.equal(releases.length, 12);
  fail = false; await appearance.load(); assert.equal(appearance.assets.size, 13);
  appearance.dispose(); assert.equal(releases.length, 25);
});

test('destroying during loading releases completed and late assets without committing or reporting progress', async () => {
  const late = deferred(), releases = [], progress = [];
  const appearance = new FixedAppearance(resource => resource.endsWith('frame') ? late.promise : Promise.resolve({value:resource, release(){releases.push(resource);}}));
  const pending = appearance.load(n => progress.push(n));
  await Promise.resolve(); appearance.dispose(); const seen = progress.length;
  assert.equal(releases.length, 12);
  late.resolve({value:'late', release(){releases.push('late');}});
  assert.equal(await pending, false); assert.equal(appearance.assets.size, 0);
  assert.equal(releases.length, 13); assert.equal(progress.length, seen);
});

test('the fixed appearance resource index contains every fruit plus background and open-mouth frame', () => {
  assert.deepEqual(APPEARANCE_RESOURCES.map(row=>row.slot), [...Array.from({length:11},(_,i)=>`fruit:${i}`),'background','frame']);
});
