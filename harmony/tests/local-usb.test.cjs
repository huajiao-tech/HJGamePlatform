const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'games/gomoku/node_modules/typescript'));
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

function fixture(t, enabled = true) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-usb-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicDER = key.publicKey.export({ type: 'spki', format: 'der' });
  let networks = 0, localWrites = 0;
  class GPFailure extends Error {
    constructor(code, message, source, retryable) { super(message); this.code = code; this.reportSource = source || message; this.sourceRetryable = retryable; }
  }
  const fileIo = {
    OpenMode: { READ_ONLY: 0, READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
    accessSync: p => fs.existsSync(p), lstatSync: p => fs.lstatSync(p), statSync: p => fs.statSync(p),
    mkdirSync: p => fs.mkdirSync(p, { recursive: true }), listFileSync: p => fs.readdirSync(p),
    rmdirSync: p => fs.rmSync(p, { recursive: true }), unlinkSync: p => fs.unlinkSync(p), renameSync: (a, b) => fs.renameSync(a, b),
    listFile: async p => fs.readdirSync(p), rmdir: async p => fs.rmdirSync(p), unlink: async p => fs.unlinkSync(p),
    openSync: (p, flags) => ({ fd: fs.openSync(p, flags, 0o600) }), closeSync: f => fs.closeSync(f.fd),
    readSync: (fd, buffer, options) => fs.readSync(fd, Buffer.from(buffer), 0, options?.length ?? buffer.byteLength, options?.offset ?? null),
    writeSync: (fd, buffer) => fs.writeSync(fd, Buffer.from(buffer)), write: async (fd, buffer) => { localWrites++; return fs.writeSync(fd, Buffer.from(buffer)); },
    copyFile: async (a, b) => fs.copyFileSync(a, b),
    utimes: (p, time) => fs.utimesSync(p, time / 1000, time / 1000)
  };
  const cryptography = {
    createMd: () => { const md = crypto.createHash('sha256'); return { update: async part => md.update(Buffer.from(part.data)), digest: async () => ({ data: new Uint8Array(md.digest()) }) }; },
    createAsyKeyGenerator: () => ({ convertKey: async data => ({ pubKey: crypto.createPublicKey({ key: Buffer.from(data.data), format: 'der', type: 'spki' }) }) }),
    createVerify: () => { let publicKey; return { init: async value => { publicKey = value; }, verify: async (payload, signature) => crypto.verify('sha256', Buffer.from(payload.data), publicKey, Buffer.from(signature.data)) }; }
  };
  const util = { generateRandomUUID: () => crypto.randomUUID(), Base64Helper: class {
    decodeSync(text) { return new Uint8Array(Buffer.from(text, 'base64')); }
    encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
  } };
  const mocks = {
    '@kit.AbilityKit': {}, '@kit.CoreFileKit': { fileIo }, '@kit.CryptoArchitectureKit': { cryptoFramework: cryptography }, '@kit.ArkTS': { util },
    '@kit.BasicServicesKit': { zlib: { decompressFile: async (source, target) => cp.execFileSync('unzip', ['-q', source, '-d', target]) } },
    '@kit.RemoteCommunicationKit': { rcp: { createSession() { networks++; throw new Error('Unexpected network fallback'); } } }
  };
  const cache = new Map();
  function load(name) {
    if (mocks[name]) return mocks[name];
    if (name === './PlatformTypes') return { GPFailure, encode: text => new Uint8Array(Buffer.from(text)), decode: bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    if (name === './SDKBuildInfo') return { SDK_VERSION: '0.4.1', LOCAL_CATALOG_KEY_ID: 'usb-fixture', LOCAL_CATALOG_PUBLIC_KEY: publicDER.toString('base64') };
    const file = path.join(root, 'harmony/har', name.replace('./', '') + '.ets');
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
    vm.runInNewContext(output, { module, exports: module.exports, require: load, console, Uint8Array, ArrayBuffer, DataView, Error, Promise, Map, Set }, { filename: file });
    return module.exports;
  }
  const Local = load('./LocalGameDelivery').LocalGameDelivery;
  const Content = load('./PlatformContent').PlatformContent;
  const ability = { filesDir: directory };
  const usbRoot = path.join(directory, 'game-platform-v2/usb');
  const gameFolder = game => path.join(usbRoot, 'games', game);
  function mode(value) { fs.mkdirSync(usbRoot, { recursive: true }); fs.writeFileSync(path.join(usbRoot, 'mode.json'), JSON.stringify({ mode: value })); }
  function zip(game, version = '1.0.0', minimum) {
    const files = { 'bundle/cc.config.json': '{}', 'bundle/index.js': 'export {};' };
    const manifest = { schemaVersion: minimum === undefined ? 3 : 4, gameId: game, version, runtimeApiVersion: 1, bundleName: game, entryScene: 'Main',
      files: Object.entries(files).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), sha256: hash(data) })) };
    if (minimum === undefined) Object.assign(manifest, { platform: 'harmony', engineBuildId: 'historical-engine', requiredCapabilities: [] });
    else manifest.minSdkVersion = minimum;
    return cp.execFileSync('python3', ['-c', 'import sys,json,io,zipfile; v=json.load(sys.stdin); b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); [z.writestr(k,s) for k,s in v.items()]; z.close(); sys.stdout.buffer.write(b.getvalue())'],
      { input: JSON.stringify({ 'manifest.json': JSON.stringify(manifest), ...files }) });
  }
  function stage(game, bytes, revision = 1, version = '1.0.0', badSignature = false) {
    const folder = gameFolder(game); fs.mkdirSync(path.join(folder, 'incoming'), { recursive: true });
    fs.writeFileSync(path.join(folder, `incoming/${revision}-${hash(bytes)}.zip`), bytes);
    const payload = Buffer.from(JSON.stringify({ schemaVersion: 2, mode: 'hjgame-usb', gameId: game, version, platform: 'harmony', workspaceId: 'a'.repeat(32), revision, archiveSize: bytes.length, archiveSha256: hash(bytes) }));
    const signature = crypto.sign('sha256', payload, key.privateKey); if (badSignature) signature[signature.length - 1] ^= 1;
    fs.writeFileSync(path.join(folder, 'pending.json'), JSON.stringify({ schemaVersion: 1, algorithm: 'ECDSA_P256_SHA256', keyId: 'usb-fixture', payloadBase64: payload.toString('base64'), signatureBase64: signature.toString('base64') }));
  }
  async function prepare(game, bytes) {
    const events = [], content = new Content(ability, event => events.push(event));
    const prepared = await content.prepare({ url: `https://example.test/${game}.zip`, size: bytes.length, sha256: hash(bytes), platform: 'harmony' }, game, 'unrelated-runtime', check => Local.select(game, check));
    return { content, prepared, events };
  }
  return { Local, ability, usbRoot, mode, gameFolder, zip, stage, prepare, enable: async () => { if (enabled) { await Local.enable(ability); mode('usb'); } }, get networks() { return networks; }, get localWrites() { return localWrites; } };
}

test('missing and network modes ignore malformed local receipts; invalid mode fails explicitly', async t => {
  const f = fixture(t); await f.enable();
  fs.mkdirSync(f.gameFolder('probe'), { recursive: true }); fs.writeFileSync(path.join(f.gameFolder('probe'), 'pending.json'), '{}');
  fs.unlinkSync(path.join(f.usbRoot, 'mode.json')); assert.equal(await f.Local.select('probe'), undefined);
  f.mode('network'); assert.equal(await f.Local.select('probe'), undefined);
  fs.writeFileSync(path.join(f.usbRoot, 'mode.json'), '{"mode":true}'); assert.throws(() => f.Local.usbMode());
});

test('busy cleanup disables USB, and released cleanup removes only USB plus legacy cache', async t => {
  const f = fixture(t); await f.enable(); const bytes = f.zip('probe'); f.stage('probe', bytes);
  const active = await f.prepare('probe', bytes);
  const network = path.join(f.ability.filesDir, 'game-platform-v2/content/keep'); fs.mkdirSync(path.dirname(network), { recursive: true }); fs.writeFileSync(network, 'keep');
  const legacy = path.join(f.ability.filesDir, 'game-platform-v2/content-local'); fs.mkdirSync(legacy);
  const previousUsb = path.join(f.ability.filesDir, 'hjgame-dev/usb/cache'); fs.mkdirSync(previousUsb, { recursive: true });
  assert.equal((await f.Local.clear(f.ability, true)).status, 'busy'); assert.equal(f.Local.usbMode(), false);
  assert.equal(fs.existsSync(active.prepared.root), true); await active.content.close();
  assert.equal((await f.Local.clear(f.ability, false)).status, 'cleared');
  assert.equal(fs.existsSync(f.usbRoot), false); assert.equal(fs.existsSync(legacy), false); assert.equal(fs.readFileSync(network, 'utf8'), 'keep');
  assert.equal(fs.existsSync(previousUsb), false);
  assert.equal((await f.Local.clear(f.ability, false)).status, 'cleared'); assert.equal(fs.existsSync(f.usbRoot), false);
});

test('two real resource pipelines accept old and neutral manifests and reopen A from its own cache', async t => {
  const f = fixture(t); await f.enable(); const a = f.zip('billiards'), b = f.zip('gomoku', '1.0.0', '0.4.1');
  f.stage('billiards', a); f.stage('gomoku', b);
  const first = await f.prepare('billiards', a); await first.content.close();
  const second = await f.prepare('gomoku', b); await second.content.close();
  const again = await f.prepare('billiards', a); assert.equal(again.content.source, 'usb'); assert.equal(again.content.cacheHit, true); await again.content.close();
  for (const [game, bytes] of [['billiards', a], ['gomoku', b]]) {
    assert.deepEqual(fs.readFileSync(path.join(f.gameFolder(game), 'game.zip')), bytes);
    assert.equal(fs.existsSync(path.join(f.gameFolder(game), 'pending.json')), false);
  }
  assert.equal(f.networks, 0);
});
test('updating B leaves A installed content and its fixed ZIP unchanged', async t => {
  const f = fixture(t); await f.enable(); const a = f.zip('billiards'); f.stage('billiards', a); const first = await f.prepare('billiards', a);
  const b = f.zip('gomoku'); f.stage('gomoku', b); const old = await f.prepare('gomoku', b); await old.content.close();
  const next = f.zip('gomoku', '1.0.1', '0.4.1'); f.stage('gomoku', next, 2, '1.0.1'); const result = await f.prepare('gomoku', next);
  assert.equal(result.prepared.manifest.version, '1.0.1'); assert.equal(first.prepared.manifest.version, '1.0.0');
  assert.equal(fs.existsSync(first.prepared.root + '/index.js'), true); assert.deepEqual(fs.readFileSync(path.join(f.gameFolder('billiards'), 'game.zip')), a);
  await result.content.close(); await first.content.close();
});
test('a game missing at startup becomes selectable after a later push without restart', async t => {
  const f = fixture(t); await f.enable(); assert.equal(await f.Local.select('gomoku'), undefined);
  const bytes = f.zip('gomoku'); f.stage('gomoku', bytes); assert.ok(await f.Local.select('gomoku'));
});
test('bad signatures and corrupt pending ZIPs fail without network or replacing an accepted ZIP', async t => {
  const f = fixture(t); await f.enable(); const old = f.zip('probe'); f.stage('probe', old); const first = await f.prepare('probe', old); await first.content.close();
  const next = f.zip('probe', '1.0.1', '0.4.1'); f.stage('probe', next, 2, '1.0.1', true);
  await assert.rejects(() => f.prepare('probe', next));
  f.stage('probe', next, 2, '1.0.1'); fs.writeFileSync(path.join(f.gameFolder('probe'), `incoming/2-${hash(next)}.zip`), Buffer.alloc(next.length));
  await assert.rejects(() => f.prepare('probe', next)); assert.deepEqual(fs.readFileSync(path.join(f.gameFolder('probe'), 'game.zip')), old); assert.equal(f.networks, 0);
});
test('an insufficient minimum never commits pending; retry does not download the same incompatible resource', async t => {
  const f = fixture(t); await f.enable(); const old = f.zip('probe'); f.stage('probe', old); const first = await f.prepare('probe', old); await first.content.close();
  const next = f.zip('probe', '1.0.1', '0.4.2'); f.stage('probe', next, 2, '1.0.1');
  await assert.rejects(() => f.prepare('probe', next), error => error.code === 2014);
  const copied = f.localWrites; assert.ok(copied > 0);
  await assert.rejects(() => f.prepare('probe', next), error => error.code === 2014);
  assert.equal(f.localWrites, copied, 'cached incompatibility must prevent a second local archive copy');
  assert.deepEqual(fs.readFileSync(path.join(f.gameFolder('probe'), 'game.zip')), old); assert.equal(fs.existsSync(path.join(f.gameFolder('probe'), 'pending.json')), true); assert.equal(f.networks, 0);
});
test('pending receipt recovers a crash between ZIP rename and receipt acceptance', async t => {
  const f = fixture(t); await f.enable(); const bytes = f.zip('probe', '1.0.0', '0.4.1'); f.stage('probe', bytes);
  fs.renameSync(path.join(f.gameFolder('probe'), `incoming/1-${hash(bytes)}.zip`), path.join(f.gameFolder('probe'), 'game.zip'));
  const result = await f.prepare('probe', bytes); await result.content.close();
  assert.equal(fs.existsSync(path.join(f.gameFolder('probe'), 'current.json')), true); assert.equal(fs.existsSync(path.join(f.gameFolder('probe'), 'pending.json')), false);
});
test('rollback is per game and a rejected B does not block an accepted A', async t => {
  const f = fixture(t); await f.enable(); const a = f.zip('billiards'); f.stage('billiards', a); const first = await f.prepare('billiards', a); await first.content.close();
  const b = f.zip('gomoku'); f.stage('gomoku', b, 2); const second = await f.prepare('gomoku', b); await second.content.close();
  f.stage('gomoku', f.zip('gomoku', '1.0.1'), 1, '1.0.1'); await assert.rejects(() => f.Local.select('gomoku'));
  const again = await f.prepare('billiards', a); assert.equal(again.content.source, 'usb'); await again.content.close();
});
test('normal hosts do not inspect local files without explicit startup opt-in', async t => {
  const f = fixture(t, false); f.stage('probe', f.zip('probe'), 1, '1.0.0', true);
  assert.equal(await f.Local.select('probe'), undefined);
});

test('unchanged production Harmony ZIPs pass the actual local prepare/cache path', {
  skip: !process.env.HJGAME_PRODUCTION_RESOURCE_RECORDS
}, async t => {
  const rows = JSON.parse(fs.readFileSync(process.env.HJGAME_PRODUCTION_RESOURCE_RECORDS, 'utf8')).records.filter(row => row.platform === 'harmony');
  assert.equal(rows.length, 2, 'Both frozen games are required');
  const f = fixture(t); await f.enable();
  for (const row of rows) {
    const bytes = fs.readFileSync(row.package); assert.equal(hash(bytes), row.archiveSha256);
    f.stage(row.gameId, bytes, 1, row.version);
    const first = await f.prepare(row.gameId, bytes);
    assert.equal(first.prepared.manifest.version, row.version);
    assert.equal(first.prepared.manifest.minSdkVersion, undefined);
    await first.content.close();
    const cached = await f.prepare(row.gameId, bytes); assert.equal(cached.content.cacheHit, true); await cached.content.close();
    assert.deepEqual(fs.readFileSync(row.package), bytes, 'The baseline ZIP must remain unchanged');
  }
  assert.equal(f.networks, 0);
});
