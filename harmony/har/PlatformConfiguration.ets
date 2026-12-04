import { common } from '@kit.AbilityKit';
import { url } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { GPServiceConfig, GPManifest, GPFailure, decode } from './PlatformTypes';
import { SDK_VERSION, RUNTIME_BUILD_ID } from './SDKBuildInfo';

export class PlatformConfiguration {
  environment: string = '';
  readonly origin: string;
  readonly endpoint: string;
  readonly engineBuildId: string;
  private constructor(origin: string, endpoint: string, engineBuildId: string) {
    this.origin = origin; this.endpoint = endpoint; this.engineBuildId = engineBuildId;
  }
  static async read(ability: common.UIAbilityContext, service: GPServiceConfig): Promise<PlatformConfiguration> {
    let origin: string;
    try {
      if (!service || typeof service.baseUrl !== 'string' || !/^https:\/\/[^/?#@\s]+\/?$/.test(service.baseUrl)) throw new Error('address');
      const https = new url.URL(service.baseUrl);
      if (!https.hostname || https.port && (Number(https.port) < 1 || Number(https.port) > 65535)) throw new Error('port');
      origin = https.origin;
    } catch (_) { throw new GPFailure(2001, 'invalid_service_config'); }
    try {
      const metaRaw = ability.resourceManager.getRawFileContentSync('Resources/sdk-manifest.json');
      const launcher = ability.resourceManager.getRawFileContentSync('Resources/assets/main/index.js');
      if (metaRaw.length > 65536 || launcher.length > 32 * 1024 * 1024) throw new Error('size');
      const meta = JSON.parse(decode(metaRaw)) as GPManifest;
      if (meta.schema !== 3 || meta.hostContract !== 2 || meta.minimumAPI !== 14 ||
        meta.compileOnly !== false || meta.sdkVersion !== SDK_VERSION || meta.engineBuildId !== RUNTIME_BUILD_ID ||
        RUNTIME_BUILD_ID === 'unbuilt' || await PlatformConfiguration.hash(launcher) !== meta.launcherSHA256) throw new Error('manifest');
      return new PlatformConfiguration(origin, origin.replace(/^https:/, 'wss:') + '/v2/ws', meta.engineBuildId);
    } catch (_) { throw new GPFailure(2013, 'configuration_or_resources_unavailable'); }
  }
  static async hash(bytes: Uint8Array): Promise<string> {
    const md = cryptoFramework.createMd('SHA256'); await md.update({ data: bytes });
    const value = await md.digest(); let result = '';
    value.data.forEach((v: number): void => { result += v.toString(16).padStart(2, '0'); }); return result;
  }
}
