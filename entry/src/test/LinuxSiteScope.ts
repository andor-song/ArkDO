// Local Test has no Ability startup. Scope only the input to the real site gate
// for a synchronous assertion block, without initializing or switching forums.
export function withSiteBaseUrl(site: object, baseUrl: string, body: () => void): void {
  const original = Object.getOwnPropertyDescriptor(site, 'baseUrl');
  if (!original?.configurable || !original.get || original.set) {
    throw new Error('Expected a configurable read-only baseUrl getter');
  }
  Object.defineProperty(site, 'baseUrl', { get: () => baseUrl });
  try {
    body();
  } finally {
    Object.defineProperty(site, 'baseUrl', original);
  }
}
