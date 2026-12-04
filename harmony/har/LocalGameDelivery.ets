import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { GPFailure, GPResource, decode, encode } from './PlatformTypes';
import { GPLocalContent, hashContentFile } from './PlatformContent';
import { LOCAL_CATALOG_KEY_ID, LOCAL_CATALOG_PUBLIC_KEY } from './SDKBuildInfo';

interface DevEnvelope { schemaVersion: number; algorithm: string; keyId: string; payloadBase64: string; signatureBase64: string; }
interface DevReceipt { schemaVersion: number; mode: string; workspaceId: string; revision: number; gameId: string; version: string; platform: string; archiveSize: number; archiveSha256: string; }
interface DevMode { mode: string; }
export interface GPLocalDevelopmentCleanupResult { status: string; reason?: string; }
function checkLocal(value: boolean, message: string = 'local_metadata_invalid'): void { if (!value) throw new GPFailure(2013, message, message.indexOf('hash') >= 0 || message.indexOf('signature') >= 0 ? 'resource_hash_mismatch' : 'resource_manifest_mismatch'); }
function exact(value: Object, names: string[]): void { checkLocal(!!value && Object.keys(value).sort().join(',') === names.slice().sort().join(',')); }
function base64(value: string): Uint8Array {
  checkLocal(typeof value === 'string'); const helper = new util.Base64Helper(), bytes = helper.decodeSync(value);
  checkLocal(helper.encodeToStringSync(bytes) === value); return bytes;
}

/** Same strict JSON boundary as Android's Debug adapter: no duplicates or coercions. */
class DevJSON {
  private tokens: string[];
  private index: number = 0;
  private constructor(text: string) {
    this.tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null/g) || [];
  }
  static read(bytes: Uint8Array): Object {
    const text = decode(bytes), result = JSON.parse(text) as Object;
    const reader = new DevJSON(text); reader.value(0); checkLocal(reader.index === reader.tokens.length);
    return result;
  }
  private take(): string { checkLocal(this.index < this.tokens.length); return this.tokens[this.index++]; }
  private value(depth: number): void {
    checkLocal(depth <= 32); const token = this.take();
    if (token === '{') {
      const names = new Set<string>();
      if (this.tokens[this.index] === '}') { this.index++; return; }
      while (true) {
        const key = this.take(); checkLocal(key.startsWith('"'));
        const name = JSON.parse(key) as string; checkLocal(!names.has(name)); names.add(name);
        checkLocal(this.take() === ':'); this.value(depth + 1);
        const end = this.take(); if (end === '}') return; checkLocal(end === ',');
      }
    }
    if (token === '[') {
      if (this.tokens[this.index] === ']') { this.index++; return; }
      while (true) { this.value(depth + 1); const end = this.take(); if (end === ']') return; checkLocal(end === ','); }
    }
    checkLocal(token.startsWith('"') || token === 'true' || token === 'false' || token === 'null' ||
      /^-?(0|[1-9][0-9]*)$/.test(token) && Number.isSafeInteger(Number(token)));
  }
}

/** Each authorized game owns exactly one accepted USB ZIP and receipt. */
export class LocalGameDelivery {
  private static root: string = '';
  static get enabled(): boolean { return LocalGameDelivery.root.length > 0; }
  static async enable(ability: common.UIAbilityContext): Promise<void> {
    const base = ability.filesDir + '/game-platform-v2';
    if (!fs.accessSync(base)) fs.mkdirSync(base, true);
    LocalGameDelivery.directory(base);
    LocalGameDelivery.root = base + '/usb';
  }
  static usbMode(): boolean {
    if (!LocalGameDelivery.enabled || !fs.accessSync(LocalGameDelivery.root + '/mode.json')) return false;
    LocalGameDelivery.directory(LocalGameDelivery.root);
    const value = DevJSON.read(LocalGameDelivery.bounded(LocalGameDelivery.root + '/mode.json', 65536)) as DevMode;
    exact(value, ['mode']); checkLocal(value.mode === 'usb' || value.mode === 'network', 'invalid_local_mode');
    return value.mode === 'usb';
  }
  private static cleanupTargets(ability: common.UIAbilityContext): string[] {
    const base = ability.filesDir + '/hjgame-dev';
    return [ability.filesDir + '/game-platform-v2/usb', base + '/usb', base + '/games', base + '/games.json', ability.filesDir + '/game-platform-v2/content-local'];
  }
  static hasCleanupData(ability: common.UIAbilityContext): boolean {
    return LocalGameDelivery.cleanupTargets(ability).some((path: string): boolean => fs.accessSync(path));
  }
  static async clear(ability: common.UIAbilityContext, busy: boolean): Promise<GPLocalDevelopmentCleanupResult> {
    if (!LocalGameDelivery.hasCleanupData(ability)) return { status: 'cleared' };
    const targets = LocalGameDelivery.cleanupTargets(ability);
    try {
      const base = ability.filesDir + '/game-platform-v2';
      if (!fs.accessSync(base)) fs.mkdirSync(base); LocalGameDelivery.directory(base);
      if (!fs.accessSync(targets[0])) fs.mkdirSync(targets[0]); LocalGameDelivery.directory(targets[0]);
      LocalGameDelivery.atomic(targets[0] + '/mode.json', encode('{"mode":"network"}'));
    } catch (_) { return { status: 'failed', reason: 'mode_write_failed' }; }
    if (busy) return { status: 'busy' };
    try {
      for (const path of targets) await LocalGameDelivery.removeTree(path);
      return { status: 'cleared' };
    } catch (_) { return { status: 'failed', reason: 'delete_failed' }; }
  }
  private static async removeTree(path: string): Promise<void> {
    if (!fs.accessSync(path)) return;
    const stat = fs.lstatSync(path);
    if (stat.isDirectory()) {
      const names = await fs.listFile(path);
      for (const name of names) await LocalGameDelivery.removeTree(path + '/' + name);
      await fs.rmdir(path);
    } else { checkLocal(stat.isFile(), 'local_cleanup_path_invalid'); await fs.unlink(path); }
  }
  static packagePath(gameId: string): string {
    return LocalGameDelivery.enabled && /^[a-z][a-z0-9-]{0,63}$/.test(gameId) ? LocalGameDelivery.root + '/games/' + gameId + '/game.zip' : '';
  }
  static async select(gameId: string, check: () => void = (): void => {}, requested: boolean = LocalGameDelivery.usbMode()): Promise<GPLocalContent | undefined> {
    if (!requested) return undefined;
    checkLocal(/^[a-z][a-z0-9-]{0,63}$/.test(gameId)); check();
    const directory = LocalGameDelivery.root + '/games/' + gameId;
    if (!fs.accessSync(directory)) return undefined;
    LocalGameDelivery.directory(LocalGameDelivery.root); LocalGameDelivery.directory(LocalGameDelivery.root + '/games'); LocalGameDelivery.directory(directory);
    const pending = directory + '/pending.json', current = directory + '/current.json';
    const hasPending = fs.accessSync(pending);
    if (!hasPending && !fs.accessSync(current)) return undefined;
    const raw = LocalGameDelivery.bounded(hasPending ? pending : current, 65536);
    const receipt = await LocalGameDelivery.receipt(raw, gameId); check();
    if (hasPending && fs.accessSync(current)) {
      const old = await LocalGameDelivery.receipt(LocalGameDelivery.bounded(current, 65536), gameId); check();
      checkLocal(old.workspaceId === receipt.workspaceId && receipt.revision >= old.revision &&
        (receipt.revision !== old.revision || receipt.archiveSha256 === old.archiveSha256), 'local_revision_or_owner_mismatch');
    }
    const fixed = directory + '/game.zip', staging = directory + '/incoming';
    const incoming = staging + '/' + receipt.revision + '-' + receipt.archiveSha256 + '.zip';
    const candidate = hasPending && fs.accessSync(incoming) ? incoming : fixed;
    if (candidate === incoming) LocalGameDelivery.directory(staging);
    checkLocal(await hashContentFile(candidate, receipt.archiveSize, check) === receipt.archiveSha256, 'local_archive_hash_mismatch'); check();
    const resource: GPResource = { url: 'https://hjgame-usb.invalid/' + gameId + '/' + receipt.archiveSha256 + '.zip',
      size: receipt.archiveSize, sha256: receipt.archiveSha256, platform: 'harmony' };
    return { resource: resource, path: candidate, version: receipt.version,
      accept: async (): Promise<void> => {
        check();
        if (!hasPending || !fs.accessSync(pending) || decode(LocalGameDelivery.bounded(pending, 65536)) !== decode(raw)) return;
        checkLocal(await hashContentFile(candidate, receipt.archiveSize, check) === receipt.archiveSha256, 'local_archive_hash_mismatch'); check();
        // Recheck after awaited hashing, before the synchronous commit sequence.
        if (!fs.accessSync(pending) || decode(LocalGameDelivery.bounded(pending, 65536)) !== decode(raw)) return;
        if (candidate !== fixed) fs.renameSync(candidate, fixed);
        LocalGameDelivery.atomic(current, raw);
        if (fs.accessSync(pending) && decode(LocalGameDelivery.bounded(pending, 65536)) === decode(raw)) fs.unlinkSync(pending);
        if (fs.accessSync(staging)) {
          LocalGameDelivery.directory(staging);
          fs.listFileSync(staging).forEach((name: string): void => {
            if (/^[0-9]+-[a-f0-9]{64}\.zip$/.test(name) && Number(name.split('-')[0]) <= receipt.revision) {
              const path = staging + '/' + name;
              checkLocal(fs.lstatSync(path).isFile()); fs.unlinkSync(path);
            }
          });
        }
      } };
  }
  private static directory(path: string): void { checkLocal(fs.lstatSync(path).isDirectory(), 'local_directory_invalid'); }
  private static bounded(path: string, maximum: number): Uint8Array {
    const stat = fs.lstatSync(path); checkLocal(stat.isFile() && stat.size > 0 && stat.size <= maximum);
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY), data = new ArrayBuffer(stat.size);
    try { checkLocal(fs.readSync(file.fd, data) === stat.size); return new Uint8Array(data); } finally { fs.closeSync(file); }
  }
  private static atomic(path: string, raw: Uint8Array): void {
    const temporary = path + '.tmp-' + util.generateRandomUUID(true);
    const file = fs.openSync(temporary, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    try { checkLocal(fs.writeSync(file.fd, raw.buffer) === raw.byteLength); } finally { fs.closeSync(file); }
    fs.renameSync(temporary, path);
  }
  private static async receipt(raw: Uint8Array, gameId: string): Promise<DevReceipt> {
    const envelope = DevJSON.read(raw) as DevEnvelope;
    exact(envelope, ['schemaVersion', 'algorithm', 'keyId', 'payloadBase64', 'signatureBase64']);
    checkLocal(envelope.schemaVersion === 1 && envelope.algorithm === 'ECDSA_P256_SHA256' && envelope.keyId === LOCAL_CATALOG_KEY_ID, 'local_signing_identity_mismatch');
    const payload = base64(envelope.payloadBase64), signature = base64(envelope.signatureBase64);
    const key = await cryptoFramework.createAsyKeyGenerator('ECC256').convertKey({ data: base64(LOCAL_CATALOG_PUBLIC_KEY) }, null);
    const verifier = cryptoFramework.createVerify('ECC256|SHA256'); await verifier.init(key.pubKey);
    checkLocal(await verifier.verify({ data: payload }, { data: signature }), 'local_signature_mismatch');
    const value = DevJSON.read(payload) as DevReceipt;
    exact(value, ['schemaVersion', 'mode', 'workspaceId', 'revision', 'gameId', 'version', 'platform', 'archiveSize', 'archiveSha256']);
    checkLocal(value.schemaVersion === 2 && value.mode === 'hjgame-usb' && value.gameId === gameId && value.platform === 'harmony' &&
      typeof value.workspaceId === 'string' && /^[a-f0-9]{32}$/.test(value.workspaceId) && Number.isSafeInteger(value.revision) && value.revision > 0 &&
      typeof value.version === 'string' && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value.version) &&
      Number.isSafeInteger(value.archiveSize) && value.archiveSize > 0 && value.archiveSize <= 64 * 1024 * 1024 &&
      typeof value.archiveSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.archiveSha256), 'local_resource_identity_invalid');
    return value;
  }
}
