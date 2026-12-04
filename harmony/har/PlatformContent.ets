import { SDK_VERSION } from './SDKBuildInfo';
import { ErrorCatalogGenerated, GPErrorReport } from './ErrorCatalogGenerated';
import { validSdkVersion, compareSdkVersions } from './SdkVersion';
import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { zlib, BusinessError } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { rcp } from '@kit.RemoteCommunicationKit';
import { util } from '@kit.ArkTS';
import { GPResource, GPPreparedContent, GPContentManifest, GPContentFile, GPLoading, GPFailure, decode, encode } from './PlatformTypes';
import { safeContentPath, inspectContentZip } from './PlatformZip';
import { nativeDemoSecurity } from './PlatformHTTP';

const MAX_ARCHIVE: number = 64 * 1024 * 1024;
const HASH: RegExp = /^[a-f0-9]{64}$/;
function hex(data: Uint8Array): string { let value = ''; data.forEach((b: number): void => { value += b.toString(16).padStart(2, '0'); }); return value; }
function mkdir(path: string): void { if (!fs.accessSync(path)) fs.mkdirSync(path, true); }
function remove(path: string): void { if (fs.accessSync(path)) { if (fs.lstatSync(path).isDirectory()) fs.rmdirSync(path); else fs.unlinkSync(path); } }
interface GPIncompatibleContent { formatVersion: number; gameId: string; platform: string; sha256: string; size: number; minSdkVersion: string; }
export interface GPLocalContent { resource: GPResource; path: string; version?: string; accept?: () => Promise<void>; }
export async function hashContentFile(path: string, expectedSize: number, check: () => void = (): void => {}): Promise<string> {
  const stat = fs.lstatSync(path); if (!stat.isFile() || stat.size !== expectedSize) throw new GPFailure(2013, 'resource_size_mismatch');
  const file = fs.openSync(path, fs.OpenMode.READ_ONLY), md = cryptoFramework.createMd('SHA256');
  try {
    let offset = 0;
    while (offset < expectedSize) {
      check(); const size = Math.min(65536, expectedSize - offset), part = new ArrayBuffer(size);
      if (fs.readSync(file.fd, part, { offset: offset, length: size }) !== size) throw new GPFailure(2013, 'resource_truncated');
      await md.update({ data: new Uint8Array(part) }); offset += size;
    }
    return hex((await md.digest()).data);
  } finally { fs.closeSync(file); }
}
export function validResource(resource: GPResource | undefined): boolean {
  return !!resource && typeof resource.url === 'string' && resource.url.length <= 2048 &&
    /^https:\/\/[^/?#@\s]+(?:\/[^#\s]*)?$/.test(resource.url) && Number.isSafeInteger(resource.size) &&
    resource.size > 0 && resource.size <= MAX_ARCHIVE && HASH.test(resource.sha256) && resource.platform === 'harmony';
}
/** A private authorization-bound cache. Only the session-selected SHA may be reused. */
export class PlatformContent {
  private localRoot: string;
  private static leases: Set<string> = new Set<string>();
  private lease: string = '';
  private cancelled: boolean = false;
  private transfer?: rcp.Session;
  private operation?: Promise<GPPreparedContent>;
  private temporary: string = '';
  private listener: (state: GPLoading) => void;
  private root: string;
  private selectedSize: number = 0;
  private selectedSource: string = 'preparing';
  private resourceSHA: string = '';
  get selectedSHA(): string { return this.resourceSHA; }
  private preparedArchive: string = '';
  get archivePath(): string { return this.preparedArchive; }
  private reusedCache: boolean = false;
  get source(): string { return this.selectedSource; }
  get cacheHit(): boolean { return this.reusedCache; }
  private phase: string = 'checking';
  get totalBytes(): number { return this.selectedSize; }
  constructor(ability: common.UIAbilityContext, listener: (state: GPLoading) => void) {
    this.root = ability.filesDir + '/game-platform-v2/content'; this.localRoot = ability.filesDir + '/game-platform-v2/usb/cache'; this.listener = listener;
  }
  private check(): void { if (this.cancelled) throw new GPFailure(2102, 'resource_cancelled'); }
  private state(stage: string, completedBytes: number = 0, totalBytes: number = 0, report?: GPErrorReport): void {
    if (stage !== 'retryable_error' && stage !== 'fatal_error') this.phase = stage;
    const state: GPLoading = { stage: stage, completedBytes: completedBytes, totalBytes: totalBytes, retryable: stage === 'retryable_error' };
    if (report) state.error_report = report;
    if (!this.cancelled) this.listener(state);
  }
  prepare(resource: GPResource, gameId: string, engineBuildId: string,
    selectLocal?: (check: () => void) => Promise<GPLocalContent | undefined>): Promise<GPPreparedContent> {
    if (this.operation || !validResource(resource) || !/^[a-z][a-z0-9-]{0,63}$/.test(gameId)) return Promise.reject(new GPFailure(2013, 'invalid_resource'));
    // Selection is part of the operation joined by close(), including USB hashing/import.
    this.operation = this.prepareSelected(resource, gameId, engineBuildId, selectLocal); return this.operation;
  }
  private async prepareSelected(remote: GPResource, gameId: string, engine: string,
    selectLocal?: (check: () => void) => Promise<GPLocalContent | undefined>): Promise<GPPreparedContent> {
    const local = selectLocal ? await selectLocal((): void => this.check()) : undefined; this.check();
    this.selectedSource = local ? 'usb' : 'network';
    const resource = local ? local.resource : remote;
    if (local) this.root = this.localRoot;
    this.selectedSize = resource.size; this.resourceSHA = resource.sha256; this.lease = resource.sha256; PlatformContent.leases.add(this.lease);
    const prepared = await this.prepareContent(resource, gameId, engine, local?.path); this.check();
    if (local?.version !== undefined && local.version !== prepared.manifest.version) throw new GPFailure(2013, 'local_resource_version_mismatch', 'resource_manifest_mismatch');
    if (local?.accept) await local.accept(); this.check();
    this.preparedArchive = this.root + '/' + resource.sha256 + '.zip';
    return prepared;
  }
  private digestFile(path: string, size: number): Promise<string> { return hashContentFile(path, size, (): void => this.check()); }
  private read(path: string, maximum: number): Uint8Array {
    const stat = fs.lstatSync(path); if (!stat.isFile() || stat.size > maximum) throw new GPFailure(2013, 'resource_file_invalid');
    const value = new ArrayBuffer(stat.size), file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try { if (fs.readSync(file.fd, value) !== stat.size) throw new GPFailure(2013, 'resource_truncated'); return new Uint8Array(value); }
    finally { fs.closeSync(file); }
  }
  private async verify(folder: string, archive: string, resource: GPResource, gameId: string, engine: string): Promise<GPPreparedContent> {
    this.state('verifying', 0, resource.size);
    if (await this.digestFile(archive, resource.size) !== resource.sha256) throw new GPFailure(2013, 'resource_hash_mismatch');
    const entries = inspectContentZip(this.read(archive, MAX_ARCHIVE));
    const manifest = JSON.parse(decode(this.read(folder + '/manifest.json', 512 * 1024))) as GPContentManifest;
    if (!manifest || (manifest.schemaVersion !== 3 && manifest.schemaVersion !== 4) || ((manifest.schemaVersion === 3 || Object.keys(manifest).indexOf('platform') >= 0) && manifest.platform !== 'harmony') || manifest.gameId !== gameId ||
      manifest.bundleName !== gameId || !Number.isSafeInteger(manifest.runtimeApiVersion) || manifest.runtimeApiVersion < 1 ||
      (manifest.schemaVersion === 3 && (typeof manifest.engineBuildId !== 'string' || manifest.engineBuildId.length === 0 || manifest.engineBuildId.length > 256)) ||
      typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
      typeof manifest.entryScene !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(manifest.entryScene) ||
      !Array.isArray(manifest.files) || manifest.files.length + 1 !== entries.length) throw new GPFailure(2013, 'resource_manifest_mismatch');
    if (manifest.schemaVersion === 4) {
      const fields = ['schemaVersion', 'gameId', 'version', 'platform', 'runtimeApiVersion', 'bundleName', 'entryScene', 'files', 'minSdkVersion'];
      if (Object.keys(manifest).some((key: string): boolean => fields.indexOf(key) < 0))
        throw new GPFailure(2013, 'resource_manifest_fields_invalid');
    }
    // Absence is a legacy compatibility case; an explicitly invalid field is not.
    if (Object.keys(manifest).indexOf('minSdkVersion') >= 0 && !validSdkVersion(manifest.minSdkVersion!))
      throw new GPFailure(2013, 'resource_min_sdk_invalid');
    if (manifest.requiredCapabilities !== undefined && (!Array.isArray(manifest.requiredCapabilities) || manifest.requiredCapabilities.some((cap): boolean =>
      !cap || typeof cap.id !== 'string' || !Number.isSafeInteger(cap.apiVersion) || cap.apiVersion < 1)))
      throw new GPFailure(2013, 'resource_capabilities_invalid');
    const names = new Set<string>();
    for (const item of manifest.files) {
      this.check();
      if (!item || !safeContentPath(item.path) || !item.path.startsWith('bundle/') || names.has(item.path) ||
        !Number.isSafeInteger(item.size) || item.size < 0 || item.size > 16 * 1024 * 1024 || !HASH.test(item.sha256) ||
        !entries.some((entry): boolean => entry.path === item.path && entry.size === item.size)) throw new GPFailure(2013, 'resource_inventory_invalid');
      names.add(item.path);
      const file = folder + '/' + item.path;
      if (await this.digestFile(file, item.size) !== item.sha256) throw new GPFailure(2013, 'resource_file_hash_mismatch');
      const prefix = this.readPrefix(file);
      if (['7f454c46', '0061736d', 'feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca'].indexOf(prefix) >= 0) throw new GPFailure(2013, 'native_resource_forbidden');
    }
    if (!names.has('bundle/index.js') || !names.has('bundle/cc.config.json')) throw new GPFailure(2013, 'resource_entry_missing');
    this.verifyTree(folder, '', new Set<string>(['manifest.json', ...Array.from(names)]));
    return { root: folder + '/bundle', manifest: manifest };
  }
  private readPrefix(path: string): string {
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY); const part = new ArrayBuffer(4);
    try { return fs.readSync(file.fd, part, { length: 4 }) === 4 ? hex(new Uint8Array(part)) : ''; } finally { fs.closeSync(file); }
  }
  private verifyTree(root: string, relative: string, names: Set<string>): void {
    fs.listFileSync(relative ? root + '/' + relative : root).forEach((name: string): void => {
      const item = relative ? relative + '/' + name : name, file = root + '/' + item, info = fs.lstatSync(file);
      if (info.isDirectory()) this.verifyTree(root, item, names);
      else if (!info.isFile() || !names.has(item)) throw new GPFailure(2013, 'unexpected_resource_file');
    });
  }
  private folderSize(path: string): number {
    const info = fs.lstatSync(path);
    if (info.isFile()) return info.size;
    if (!info.isDirectory()) throw new GPFailure(2013, 'unexpected_cache_entry');
    let size = 0; fs.listFileSync(path).forEach((name: string): void => { size += this.folderSize(path + '/' + name); }); return size;
  }
  private evict(required: number): void {
    const candidates = fs.listFileSync(this.root).filter((name: string): boolean => /^[a-f0-9]{64}\.zip$/.test(name));
    candidates.sort((a: string, b: string): number => fs.statSync(this.root + '/' + a).mtime - fs.statSync(this.root + '/' + b).mtime);
    let used = 0;
    candidates.forEach((name: string): void => {
      const zip = this.root + '/' + name, folder = zip.substring(0, zip.length - 4);
      used += fs.lstatSync(zip).size + (fs.accessSync(folder) ? this.folderSize(folder) : 0);
    });
    for (const name of candidates) {
      if (used + required <= 256 * 1024 * 1024) break;
      const sha = name.substring(0, 64); if (PlatformContent.leases.has(sha)) continue;
      const zip = this.root + '/' + name, folder = this.root + '/' + sha;
      const bytes = fs.lstatSync(zip).size + (fs.accessSync(folder) ? this.folderSize(folder) : 0);
      remove(folder); remove(zip); used -= bytes;
    }
    if (used + required > 256 * 1024 * 1024) throw new GPFailure(2103, 'content_cache_full');
  }
  private async copyLocal(source: string, target: string, size: number): Promise<void> {
    const info = fs.lstatSync(source);
    if (!info.isFile() || info.size !== size) throw new GPFailure(2013, 'local_resource_size_mismatch');
    const input = fs.openSync(source, fs.OpenMode.READ_ONLY);
    try {
      const output = fs.openSync(target, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        let offset = 0;
        while (offset < size) {
          this.check(); const length = Math.min(65536, size - offset), part = new ArrayBuffer(length);
          if (fs.readSync(input.fd, part, { offset: offset, length: length }) !== length || await fs.write(output.fd, part) !== length)
            throw new GPFailure(2013, 'local_resource_copy_failed');
          offset += length; this.state('downloading', offset, size);
        }
      } finally { fs.closeSync(output); }
    } finally { fs.closeSync(input); }
  }
  private rememberIncompatible(resource: GPResource, gameId: string, minimum: string): void {
    // A rejection receipt is bound to the authorized SHA, not a ready/cache marker.
    const path = this.root + '/' + gameId + '.incompatible.json', pending = path + '.tmp';
    const record: GPIncompatibleContent = { formatVersion: 2, gameId: gameId, platform: resource.platform,
      sha256: resource.sha256, size: resource.size, minSdkVersion: minimum };
    try {
      const raw = encode(JSON.stringify(record));
      const file = fs.openSync(pending, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try { if (fs.writeSync(file.fd, raw.buffer) !== raw.byteLength) return; } finally { fs.closeSync(file); }
      fs.renameSync(pending, path);
    } catch (_) { /* Failure to retain a rejection must not replace the upgrade error. */ }
    finally { try { remove(pending); } catch (_) { /* Best-effort receipt cleanup. */ } }
  }
  private incompatibleMinimum(resource: GPResource, gameId: string): string | undefined {
    const path = this.root + '/' + gameId + '.incompatible.json';
    try {
      if (!fs.accessSync(path)) return undefined;
      const record = JSON.parse(decode(this.read(path, 1024))) as GPIncompatibleContent;
      if (record && record.formatVersion === 2 && record.gameId === gameId && record.platform === resource.platform &&
        record.sha256 === resource.sha256 && record.size === resource.size && validSdkVersion(record.minSdkVersion) &&
        validSdkVersion(SDK_VERSION) && compareSdkVersions(SDK_VERSION, record.minSdkVersion) < 0) return record.minSdkVersion;
    } catch (_) { /* Reverify the archive if this optional rejection receipt is damaged. */ }
    return undefined;
  }
  /** Capability checks never turn mutable extracted metadata into a trusted receipt. */
  private incompatibleManifest(manifest: GPContentManifest): string | undefined {
    if (!validSdkVersion(SDK_VERSION)) throw new GPFailure(2014, 'invalid_embedded_sdk_version');
    return manifest.minSdkVersion !== undefined && compareSdkVersions(SDK_VERSION, manifest.minSdkVersion) < 0 ? manifest.minSdkVersion : undefined;
  }
  private networkFailure(error: BusinessError): GPFailure {
    if ([1007900006, 1007900007, 1007900028, 1007900052, 1007900055, 1007900056].indexOf(error.code) >= 0)
      return new GPFailure(2103, 'resource_download_failed', 'resource_download_failed', true);
    if (error.code === 1007900018) return new GPFailure(2103, 'resource_download_failed', 'resource_download_incomplete', false);
    if ([1007900023, 1007900026, 1007900070].indexOf(error.code) >= 0)
      return new GPFailure(2103, 'resource_write_failed', 'resource_write_failed', false);
    return new GPFailure(2103, 'resource_prepare_failed');
  }
  private async download(resource: GPResource, target: string): Promise<void> {
    let output: fs.File;
    try { output = fs.openSync(target, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC); }
    catch (_) { throw new GPFailure(2103, 'resource_write_failed', 'resource_write_failed', false); }
    let bytes = 0;
    let callbackFailure: GPFailure | undefined;
    let session: rcp.Session | undefined;
    try {
      session = rcp.createSession({ requestConfiguration: {
        transfer: { autoRedirect: false, timeout: { connectMs: 10000, transferMs: 120000 } },
        security: nativeDemoSecurity(resource.url)
      } });
      const active = session; this.transfer = active;
      const response = await active.get(resource.url, (part: ArrayBuffer): void => {
        try {
          this.check();
          if (bytes + part.byteLength > resource.size) throw new GPFailure(2013, 'resource_size_mismatch');
          try { if (fs.writeSync(output.fd, part) !== part.byteLength) throw new Error('short_write'); }
          catch (_) { throw new GPFailure(2103, 'resource_write_failed', 'resource_write_failed', false); }
          bytes += part.byteLength; this.state('downloading', bytes, resource.size);
        } catch (error) {
          callbackFailure = error instanceof GPFailure ? error : new GPFailure(2103, 'resource_prepare_failed');
          active.cancel(); throw callbackFailure;
        }
      });
      this.check();
      if (callbackFailure) throw callbackFailure;
      if (response.statusCode !== 200) {
        const retryable = response.statusCode === 408 || response.statusCode === 429 || (response.statusCode >= 500 && response.statusCode <= 599);
        throw new GPFailure(2103, 'resource_download_failed', 'resource_download_failed', retryable);
      }
      if (bytes !== resource.size) throw new GPFailure(2103, 'resource_download_failed', 'resource_download_incomplete', false);
    } catch (error) {
      this.check();
      if (callbackFailure) throw callbackFailure;
      if (error instanceof GPFailure) throw error;
      throw this.networkFailure(error as BusinessError);
    } finally {
      // RCP may replace a stream callback exception with its own generic error.
      // Keep the captured write/cancel/integrity cause, and always drain this transfer.
      try { fs.closeSync(output); } finally { session?.close(); this.transfer = undefined; }
    }
  }
  private async prepareContent(resource: GPResource, gameId: string, engine: string, localPath?: string): Promise<GPPreparedContent> {
    mkdir(this.root); this.check();
    const minimum = this.incompatibleMinimum(resource, gameId);
    if (minimum !== undefined) {
      this.state('fatal_error', 0, 0, ErrorCatalogGenerated.report('content', 'resource_sdk_incompatible', 2014, this.phase, false));
      throw new GPFailure(2014, 'SDK upgrade required: installed ' + SDK_VERSION + ', required ' + minimum, 'resource_sdk_incompatible');
    }
    const cache = this.root + '/' + resource.sha256, archive = cache + '.zip';
    let reuseArchive = false;
    if (fs.accessSync(cache) && fs.accessSync(archive)) {
      try {
        const prepared = await this.verify(cache, archive, resource, gameId, engine); this.check();
        if (this.incompatibleManifest(prepared.manifest) === undefined) { this.reusedCache = true; fs.utimes(archive, Date.now()); return prepared; }
        // verify() has already checked this authorized ZIP, but not the provenance of
        // the extracted manifest. Re-extract before deciding compatibility.
        reuseArchive = true;
      } catch (error) {
        this.check();
        if (error instanceof GPFailure && error.code === 2014) {
          this.state('fatal_error', 0, 0, ErrorCatalogGenerated.report('content', error.reportSource, error.code, this.phase, false)); throw error;
        }
        remove(cache); remove(archive);
      }
    } else if (fs.accessSync(archive)) {
      // A previous repair may have stopped between replacing the extracted directory
      // and mounting it. The retained authorized ZIP is sufficient to resume locally.
      try { reuseArchive = await this.digestFile(archive, resource.size) === resource.sha256; } catch (_) { this.check(); }
      if (!reuseArchive) remove(archive);
    }
    this.temporary = this.root + '/staging-' + util.generateRandomUUID(true); mkdir(this.temporary);
    const download = reuseArchive ? archive : this.temporary + '/resource.zip', installed = this.temporary + '/content';
    try {
      if (!reuseArchive) {
        this.state('downloading', 0, resource.size);
        if (localPath) await this.copyLocal(localPath, download, resource.size);
        else await this.download(resource, download);
      }
      if (await this.digestFile(download, resource.size) !== resource.sha256) throw new GPFailure(2013, 'resource_hash_mismatch');
      inspectContentZip(this.read(download, MAX_ARCHIVE)); this.check(); this.state('installing', resource.size, resource.size);
      mkdir(installed); await zlib.decompressFile(download, installed); this.check();
      const staged = await this.verify(installed, download, resource, gameId, engine); this.check();
      const required = this.incompatibleManifest(staged.manifest);
      if (required !== undefined) {
        // Only a complete verification of the actual authorized ZIP may write v2.
        this.rememberIncompatible(resource, gameId, required);
        throw new GPFailure(2014, 'SDK upgrade required: installed ' + SDK_VERSION + ', required ' + required, 'resource_sdk_incompatible');
      }
      this.evict((reuseArchive ? 0 : resource.size) + this.folderSize(installed)); this.check();
      remove(cache);
      if (!reuseArchive) { remove(archive); fs.renameSync(download, archive); }
      fs.renameSync(installed, cache);
      const prepared = await this.verify(cache, archive, resource, gameId, engine); this.check(); this.reusedCache = reuseArchive; return prepared;
    } catch (error) {
      const e = error instanceof GPFailure ? error : new GPFailure(2103, 'resource_prepare_failed');
      const stage = e.code === 2013 || e.code === 2014 ? 'fatal_error' : 'retryable_error';
      if (!this.cancelled) this.state(stage, 0, 0, ErrorCatalogGenerated.report('content', e.reportSource, e.code, this.phase, e.sourceRetryable ?? (e.code === 2013 || e.code === 2014 ? false : undefined)));
      throw e;
    } finally { remove(this.temporary); this.temporary = ''; }
  }
  async close(): Promise<void> {
    this.cancelled = true; this.transfer?.cancel(); this.transfer?.close();
    try { if (this.operation) await this.operation; } catch (_) { /* Join cancellation and decompression before releasing the Runtime slot. */ }
    if (this.temporary) { remove(this.temporary); this.temporary = ''; }
    if (this.lease) { PlatformContent.leases.delete(this.lease); this.lease = ''; }
  }
}
