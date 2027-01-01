import assert from 'node:assert/strict';
import { connectFixture, connectSettle } from './native-connect-network.mjs';
import { nativeConnectPage, settleConnect } from './native-connect-ui.mjs';

// Join the real page/lifecycle to the real Access/Session/Client/TaskPool parser
// and vault. Replace the inherited application-policy double with the real
// DohProfiles and non-SDK dependencies; only SDK preferences/I/O and ArkUI are
// doubles. The visible-login child is an explicit UI boundary: its supplied
// manual callback is not a browser login or an authenticated live session.
export async function nativeConnectFlow({ persisted = new Map(), ...options } = {}) {
  const native = await connectFixture();
  const ui = nativeConnectPage({ ...options, account: false });
  const loggingSdk = new Proxy({}, { get: (_, name) => {
    assert.fail(`unexpected logging SDK access: ${String(name)}`);
  } });
  Object.assign(ui.context, {
    fs: loggingSdk, hilog: loggingSdk,
    preferences: { getPreferencesSync(context, { name }) {
      assert.equal(context, ui.page.getUIContext().getHostContext(), 'preferences use the page host context');
      assert.equal(name, 'app_settings');
      return { getSync: (key, fallback) => persisted.has(key) ? persisted.get(key) : fallback };
    } }
  });
  // FileLogger stays in its real disabled/uninitialized state. Unexpected SDK
  // logging fails fast instead of touching the host filesystem or platform.
  for (const path of ['services/logging/FileLogger', 'services/logging/Log',
    'services/network/PublicDnsPolicy', 'services/network/DohProfiles']) ui.load(path);
  Object.assign(ui.context, ui.run('({ DohProfiles, Log, FileLogger })'));
  ui.context.NativeAccountContext = native.Context;
  ui.context.NativeConnectAccess = class {
    constructor(dns, readable, onRevoked) {
      Object.defineProperties(native.control, {
        dns: { configurable: true, get: dns },
        readable: { configurable: true, get: readable }
      });
      return native.makeAccess(onRevoked);
    }
  };
  if (options.account !== false) native.Context.publish(104, 'Alice', () => true);
  return { ...ui, native, Context: native.Context };
}

export async function settleConnectFlow() {
  await connectSettle();
  await settleConnect();
  await connectSettle();
}
