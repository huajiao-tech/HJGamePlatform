import { GPFailure, decode } from './PlatformTypes';

export interface GPZipEntry { path: string; size: number; packedSize: number; localOffset: number; }
const MAX_CONTENT: number = 64 * 1024 * 1024;
const FORBIDDEN: string[] = ['so', 'dex', 'jar', 'apk', 'class', 'wasm', 'dylib', 'framework', 'a', 'o'];
export function safeContentPath(path: string): boolean {
  if (!path || path.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(path)) return false;
  return path.split('/').every((part: string): boolean => !!part && part !== '.' && part !== '..' &&
    FORBIDDEN.indexOf(part.substring(part.lastIndexOf('.') + 1).toLowerCase()) < 0);
}
/** Inspect the complete central directory before the system decompressor writes anything. */
export function inspectContentZip(bytes: Uint8Array): GPZipEntry[] {
  const invalid = (): never => { throw new GPFailure(2013, 'invalid_resource_archive'); };
  if (bytes.length < 22 || bytes.length > MAX_CONTENT) invalid();
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
    if (data.getUint32(offset, true) === 0x06054b50 && offset + 22 + data.getUint16(offset + 20, true) === bytes.length) { end = offset; break; }
  }
  if (end < 0 || data.getUint16(end + 4, true) !== 0 || data.getUint16(end + 6, true) !== 0) invalid();
  const count = data.getUint16(end + 10, true), centralSize = data.getUint32(end + 12, true);
  let offset = data.getUint32(end + 16, true);
  if (!count || count > 1024 || data.getUint16(end + 8, true) !== count || offset + centralSize !== end) invalid();
  const entries: GPZipEntry[] = [], names = new Set<string>(); let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || data.getUint32(offset, true) !== 0x02014b50) invalid();
    const flags = data.getUint16(offset + 8, true), method = data.getUint16(offset + 10, true);
    const packedSize = data.getUint32(offset + 20, true), size = data.getUint32(offset + 24, true);
    const length = data.getUint16(offset + 28, true), extra = data.getUint16(offset + 30, true), comment = data.getUint16(offset + 32, true);
    const attributes = data.getUint32(offset + 38, true), local = data.getUint32(offset + 42, true);
    if (offset + 46 + length + extra + comment > end || !length || length > 1024 || flags & 9 ||
      method !== 0 && method !== 8 || size > 16 * 1024 * 1024 || packedSize > MAX_CONTENT ||
      data.getUint16(offset + 34, true) !== 0 || ((attributes >>> 16) & 0xf000) !== 0 && ((attributes >>> 16) & 0xf000) !== 0x8000) invalid();
    const name = decode(bytes.slice(offset + 46, offset + 46 + length));
    const canonical = name.normalize('NFC').toLowerCase();
    if (!safeContentPath(name) || names.has(canonical) || name !== 'manifest.json' && !name.startsWith('bundle/')) invalid();
    names.add(canonical); total += size; if (total > MAX_CONTENT) invalid();
    if (local + 30 > data.getUint32(end + 16, true) || data.getUint32(local, true) !== 0x04034b50 ||
      data.getUint16(local + 6, true) !== flags || data.getUint16(local + 8, true) !== method) invalid();
    const localLength = data.getUint16(local + 26, true), localExtra = data.getUint16(local + 28, true);
    if (local + 30 + localLength + localExtra + packedSize > data.getUint32(end + 16, true) ||
      decode(bytes.slice(local + 30, local + 30 + localLength)) !== name) invalid();
    entries.push({ path: name, size: size, packedSize: packedSize, localOffset: local });
    offset += 46 + length + extra + comment;
  }
  if (offset !== end || !names.has('manifest.json')) invalid();
  const spans = entries.slice().sort((a: GPZipEntry, b: GPZipEntry): number => a.localOffset - b.localOffset);
  for (let i = 1; i < spans.length; i++) {
    const previous = spans[i - 1];
    const finish = previous.localOffset + 30 + data.getUint16(previous.localOffset + 26, true) + data.getUint16(previous.localOffset + 28, true) + previous.packedSize;
    if (finish > spans[i].localOffset) invalid();
  }
  return entries;
}
