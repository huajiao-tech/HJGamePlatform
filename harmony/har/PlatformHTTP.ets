import { rcp } from '@kit.RemoteCommunicationKit';
import { GPRequest, GPData, GPFailure, GPReply, decode, encode } from './PlatformTypes';
import { NATIVE_BILLIARDS_DEMO } from './SDKBuildInfo';

/** The private Harmony Demo uses the bundled host CA for its USB loopback. */
export function nativeDemoSecurity(address: string): rcp.SecurityConfiguration | undefined {
  if (!NATIVE_BILLIARDS_DEMO || !/^https:\/\/127\.0\.0\.1:\d{1,5}(?:\/|$)/.test(address)) return undefined;
  return { remoteValidation: { filePath: '/data/storage/el1/bundle/entry/resources/resfile/demo-ca/ca.crt' } };
}

/** API 12+ system transport; app credentials never cross redirects. */
export class PlatformHTTP {
  private pending: Set<rcp.Session> = new Set<rcp.Session>();
  private epoch: number = 0;
  private operations: Set<Promise<void>> = new Set<Promise<void>>();
  cancel(): void { this.epoch++; this.pending.forEach((r: rcp.Session): void => r.close()); this.pending.clear(); }
  async close(): Promise<void> {
    const operations = Array.from(this.operations); this.cancel(); await Promise.all(operations);
  }
  async post(origin: string, path: string, body: GPRequest, ticket: string = ''): Promise<GPData> {
    if (this.pending.size >= 4) throw new GPFailure(2015, 'rate_limited');
    const security = nativeDemoSecurity(origin);
    if (['/v2/sdk/init', '/v2/sdk/session', '/v2/sdk/session/refresh', '/v2/sdk/session/reauthenticate', '/v2/sdk/session/destroy'].indexOf(path) < 0 &&
      !(security && path === '/v2/sdk/session/connection')) throw new GPFailure(2001, 'invalid_path');
    const raw = JSON.stringify(body); if (encode(raw).length > 65536) throw new GPFailure(2001, 'request_too_large');
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    if (ticket) headers['Authorization'] = 'Bearer ' + ticket;
    const session = rcp.createSession({ headers: headers, requestConfiguration: {
      transfer: { autoRedirect: false, timeout: { connectMs: 3000, transferMs: 8000 } },
      security: security
    } });
    this.pending.add(session); const epoch = this.epoch;
    let settled: () => void = (): void => {};
    const operation = new Promise<void>((resolve: () => void): void => { settled = resolve; });
    this.operations.add(operation);
    const parts: Uint8Array[] = []; let size = 0;
    try {
      const response = await session.post(origin + path, raw, (part: ArrayBuffer): void => {
        size += part.byteLength;
        if (size > 262144) { session.cancel(); throw new GPFailure(2103, 'response_too_large'); }
        parts.push(new Uint8Array(part));
      });
      if (this.epoch !== epoch) throw new GPFailure(2102, 'request_cancelled');
      if (response.statusCode >= 300 && response.statusCode < 400) throw new GPFailure(2103, 'redirect_rejected');
      const bytes = new Uint8Array(size); let offset = 0;
      parts.forEach((part: Uint8Array): void => { bytes.set(part, offset); offset += part.length; });
      const reply = JSON.parse(decode(bytes)) as GPReply;
      if (!Number.isInteger(reply.ret_code) || typeof reply.ret_msg !== 'string') throw new GPFailure(2103, 'invalid_response');
      if (reply.ret_code !== 0) throw new GPFailure(reply.ret_code >= 2001 && reply.ret_code <= 2019 ? reply.ret_code : 2103, 'platform_request_failed');
      if (response.statusCode !== 200 || !reply.data) throw new GPFailure(2103, 'invalid_response');
      return reply.data;
    } catch (error) { if (error instanceof GPFailure) throw error; throw new GPFailure(2103, 'transport_error'); }
    finally {
      this.pending.delete(session);
      try { session.close(); } finally { this.operations.delete(operation); settled(); }
    }
  }
}
