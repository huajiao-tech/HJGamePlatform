/** Canonical SDK capability version, never a Pod candidate or resource version. */
export function validSdkVersion(value: string): boolean {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  return parts.length === 3 && parts.every((part: string): boolean =>
    /^(0|[1-9][0-9]{0,2})$/.test(part) && String(Number(part)) === part);
}
export function compareSdkVersions(actual: string, minimum: string): number {
  if (!validSdkVersion(actual) || !validSdkVersion(minimum)) throw new Error('Invalid SDK capability version');
  const a = actual.split('.').map((part: string): number => Number(part));
  const b = minimum.split('.').map((part: string): number => Number(part));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}
