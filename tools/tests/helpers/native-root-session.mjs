import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { readEts } from './arkui-vm.mjs';

export const nativeRootSessionMethods = ['adoptNativeAccountReads', 'publishNativeAccountContext', 'clearPrivateRoutes', 'revokeNativeAccountContext',
  'bindNativeRealtime', 'resetNativeAccountReads'];

// Legacy Root integration fixtures do not grant a new native login. Keep the
// production session/validation code, with only the OS asset and cookie boundary
// synthetic. Native transport handoff is exercised by native-account-read-route.
export function installNativeRootSession(context) {
  const util = {
    TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } },
    TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) }
  };
  const asset = {
    Tag: { ALIAS: 'alias', RETURN_TYPE: 'return', SECRET: 'secret' },
    ReturnType: { ALL: 'all' },
    async query() { return []; }
  };
  function load(path, names, args = {}) {
    const source = readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^export /gm, '');
    const factory = vm.runInContext(stripTypeScriptTypes(`(${Object.keys(args).join(', ')}) => {
      ${source}
      return { ${names.join(', ')} };
    }`, { mode: 'transform' }), context);
    Object.assign(context, factory(...Object.values(args)));
  }
  load('services/network/NativeRcpClient', ['NativeRcpClient', 'nativeForumCredentialValid'], { util });
  load('services/session/NativeCredentialVault', ['NativeCredentialVault'], { util, asset });
  load('services/session/NativeForumSession', ['NativeForumSession']);
  load('services/session/NativeAccountContext', ['NativeAccountContext']);
  context.WebSessionManager ??= {};
  context.WebSessionManager.fetchCookieHeader ??= () => undefined;
  context.DohProfiles ??= { publicReadDns: () => undefined };
}
