// Frozen production ZIP identities for the 0.3.5 audio-only candidate. No generic engine fallback.
export function isFrozenAudioPackage(platform: string, gameId: string, archiveSHA256: string, engineBuildId: string): boolean {
  return platform === 'harmony' && (
    (gameId === 'billiards' && archiveSHA256 === '726140e674c21c8ca34b4cc4bb42eb7ee641cb94791df80869d538d04327c788' && engineBuildId === 'cocos-3.8.8-6759cba36c756be7-harmony-sdk6.0.1.112-compile21-min14-arm64-v8a-release') ||
    (gameId === 'gomoku' && archiveSHA256 === '80654e8a804bf9ebf523487db3fdb709e691021bd4edcd76410200f24a6be38f' && engineBuildId === 'cocos-3.8.8-6759cba36c756be7-harmony-sdk6.0.1.112-compile21-min14-arm64-v8a-release'));
}
