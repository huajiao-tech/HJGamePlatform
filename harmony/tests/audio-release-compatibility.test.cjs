const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const ts = require(process.env.HARMONY_TYPESCRIPT || '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'harmony/har/AudioReleaseCompatibility.ets'), 'utf8');
const output = ts.transpileModule(source, {compilerOptions:{module: ts.ModuleKind.CommonJS}}).outputText;
const api={}; new Function('exports', output)(api);
const records=JSON.parse(fs.readFileSync(path.join(root, 'config/gp035-harmony-legacy-resources.json'), 'utf8')).records;
test('only the two frozen production Harmony archives admit their original build identity', () => {
 assert.equal(records.length, 2);
 for(const r of records) assert.equal(api.isFrozenAudioPackage(r.platform,r.gameId,r.archiveSHA256,r.engineBuildId),true);
});
test('a changed platform, game, ZIP digest or build identity cannot use the audio compatibility record', () => {
 for(const r of records) {
  for(const index of [0,1,2,3]) {
   const values=[r.platform,r.gameId,r.archiveSHA256,r.engineBuildId]; values[index]='unregistered';
   assert.equal(api.isFrozenAudioPackage(...values),false);
  }
 }
});
