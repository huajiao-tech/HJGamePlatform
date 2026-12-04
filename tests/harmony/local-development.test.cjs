// Run the actual Harmony V2 USB verifier with a fresh local signing key.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { test } = require('node:test');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'game/node_modules/typescript'));
const run = promisify(execFile);
const signing = path.join(root, 'scripts/catalog_signing.py');
const producer = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1] + '/scripts')
import catalog_signing
catalog_signing.CONFIG = Path(sys.argv[2])
print(json.dumps(catalog_signing.sign(sys.stdin.buffer.read())))
`;

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-usb-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const key = path.join(temp, 'local.pem');
  const configFile = path.join(temp, 'catalog-signing.json');
  const config = execFileSync('python3', [signing, '--generate-dev-key', key]);
  fs.writeFileSync(configFile, config);
  const trust = JSON.parse(config);
  const files = path.join(temp, 'files'); fs.mkdirSync(files);
  const cache = new Map(); let networkCalls = 0;
  const fileIo = {
    OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4, READ_ONLY: 8 },
    accessSync: fs.existsSync, mkdirSync: (p, recursive) => fs.mkdirSync(p, { recursive: !!recursive }),
    lstatSync: fs.lstatSync, statSync: fs.statSync, listFileSync: fs.readdirSync,
    openSync: (p, flags) => ({ fd: fs.openSync(p, flags & 1 ? 'w+' : 'r') }),
    readSync: (fd, buffer, options = {}) => fs.readSync(fd, new Uint8Array(buffer), 0, options.length ?? buffer.byteLength, options.offset ?? null),
    writeSync: (fd, data) => fs.writeSync(fd, new Uint8Array(data)),
    write: async (fd, data) => fs.writeSync(fd, new Uint8Array(data)),
    closeSync: file => fs.closeSync(typeof file === 'number' ? file : file.fd),
    renameSync: fs.renameSync, unlinkSync: fs.unlinkSync,
    rmdirSync: p => fs.rmSync(p, { recursive: true }),
    utimes: async p => fs.utimesSync(p, new Date(), new Date())
  };
  const cryptoFramework = {
    createMd: () => { const h = crypto.createHash('sha256'); return {
      update: async b => { h.update(b.data); }, digest: async () => ({ data: h.digest() })
    }; },
    createAsyKeyGenerator: () => ({ convertKey: async b => ({ pubKey: crypto.createPublicKey({ key: Buffer.from(b.data), format: 'der', type: 'spki' }) }) }),
    createVerify: () => { let key; return { init: async k => { key = k; }, verify: async (b, s) => crypto.verify('sha256', b.data, key, s.data) }; }
  };
  const util = {
    generateRandomUUID: () => crypto.randomUUID(),
    TextDecoder: { create: () => ({ decodeToString: b => new TextDecoder('utf-8', { fatal: true }).decode(b) }) },
    TextEncoder: class { encodeInto(s) { return new TextEncoder().encode(s); } },
    Base64Helper: class { decodeSync(s) { return new Uint8Array(Buffer.from(s, 'base64')); } encodeToStringSync(b) { return Buffer.from(b).toString('base64'); } }
  };
  const builtins = {
    '@kit.CoreFileKit': { fileIo }, '@kit.CryptoArchitectureKit': { cryptoFramework }, '@kit.ArkTS': { util },
    '@kit.RemoteCommunicationKit': { rcp: { createSession() { networkCalls++; throw Error('unexpected remote download'); } } },
    '@kit.BasicServicesKit': { zlib: { decompressFile: (zip, target) => run('unzip', ['-qq', zip, '-d', target]) } },
    '@ohos.process': { default: { tid: 1, pid: 1 } },
    './SDKBuildInfo': { RUNTIME_BUILD_ID: 'fixture-engine', SDK_VERSION: '0.3.0', LOCAL_CATALOG_KEY_ID: trust.keyId, LOCAL_CATALOG_PUBLIC_KEY: trust.publicKey }
  };
  function load(name) {
    if (builtins[name]) return builtins[name];
    name = path.basename(name); if (cache.has(name)) return cache.get(name);
    const module = { exports: {} }; cache.set(name, module.exports);
    const source = fs.readFileSync(path.join(root, 'harmony/har', name + '.ets'), 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    vm.runInNewContext(js, { module, exports: module.exports, require: load, console, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder }, { filename: name });
    return module.exports;
  }
  const delivery = load('LocalGameDelivery').LocalGameDelivery;

  const game = path.join(files, 'game-platform-v2/usb/games/billiards');
  function publish(payload, { foreign = false, corrupt = false } = {}) {
    fs.mkdirSync(game, { recursive: true });
    fs.writeFileSync(path.resolve(game, '../../mode.json'), '{"mode":"usb"}');
    const data = Buffer.from(payload);
    const digest = crypto.createHash('sha256').update(data).digest('hex');
    const receipt = { schemaVersion: 2, mode: 'hjgame-usb', workspaceId: 'a'.repeat(32),
      revision: 1, gameId: 'billiards', version: '1.0.0', platform: 'harmony',
      archiveSize: data.length, archiveSha256: digest };
    let signer = key;
    let identity = configFile;
    if (foreign) {
      signer = path.join(temp, 'foreign.pem');
      identity = path.join(temp, 'foreign.json');
      fs.writeFileSync(identity, execFileSync('python3', [signing, '--generate-dev-key', signer]));
    }
    const signed = execFileSync('python3', ['-c', producer, root, identity], {
      env: { ...process.env, CONTENT_KEY_FILE: signer },
      input: JSON.stringify(receipt)
    });
    fs.writeFileSync(path.join(game, 'pending.json'), signed);
    fs.writeFileSync(path.join(game, 'game.zip'), corrupt ? Buffer.alloc(data.length) : data);
    return digest;
  }
  return { delivery, publish, game, load, files, network: () => networkCalls,
    enable: () => delivery.enable({ filesDir: files }) };
}

test('V2 USB trusts only the local development key and commits a verified receipt', async t => {
  const f = fixture(t);
  const sha256 = f.publish('local data');
  assert.equal(await f.delivery.select('billiards'), undefined);
  await f.enable();
  const selected = await f.delivery.select('billiards');
  assert.equal(selected.resource.sha256, sha256);
  assert.equal(await f.delivery.select('gomoku'), undefined);
  await selected.accept();
  assert.equal(fs.existsSync(path.join(f.game, 'pending.json')), false);
  assert.equal(fs.existsSync(path.join(f.game, 'current.json')), true);
  assert.equal(f.network(), 0);
});

test('V2 USB rejects a foreign key and an incorrect archive hash', async t => {
  for (const [options, message] of [
    [{ foreign: true }, /local_signing_identity_mismatch/],
    [{ corrupt: true }, /local_archive_hash_mismatch/]
  ]) {
    const f = fixture(t);
    f.publish('local data', options);
    await f.enable();
    await assert.rejects(f.delivery.select('billiards'), message);
    assert.equal(fs.existsSync(path.join(f.game, 'current.json')), false);
    assert.equal(f.network(), 0);
  }
});

test('destroy joins pending USB selection before releasing content', async t => {
  const f = fixture(t); let finish;
  const content = new (f.load('PlatformContent').PlatformContent)({ filesDir: f.files }, () => {});
  const remote = { url: 'https://remote.invalid/old.zip', size: 1, sha256: '0'.repeat(64), platform: 'harmony' };
  const loading = content.prepare(remote, 'billiards', 'fixture-engine', () => new Promise(resolve => { finish = resolve; }));
  const rejected = assert.rejects(loading, /resource_cancelled/);
  let closed = false; const closing = content.close().then(() => { closed = true; });
  await Promise.resolve(); assert.equal(closed, false);
  finish(undefined); await Promise.all([closing, rejected]); assert.equal(f.network(), 0);
});
