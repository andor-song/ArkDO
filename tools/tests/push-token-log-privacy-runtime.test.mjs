import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { readEts } from './helpers/arkui-vm.mjs';

test('debug push-token diagnostics record length without exposing token fragments', () => {
  const token = 'DEVICE_PUSH_TOKEN_SECRET_0123456789';
  const source = readEts('services/push/PushTokenDebugLog')
    .replace(/^import\s+.*$/gm, '')
    .replace(/^export /gm, '');
  const context = vm.createContext({ BuildProfile: { BUILD_MODE_NAME: 'debug', DEBUG: true } });
  vm.runInContext(`${stripTypeScriptTypes(source, { mode: 'transform' })}\n` +
    'globalThis.PushTokenDiagnostics = { maskPushToken, buildPushTokenDebugLogLine, shouldLogPushTokenDiagnostics };', context);

  const line = context.PushTokenDiagnostics.buildPushTokenDebugLogLine('[test]', token, true);
  assert.equal(context.PushTokenDiagnostics.shouldLogPushTokenDiagnostics(), true);
  assert.equal(line.includes(token), false);
  assert.equal(line.includes(token.slice(0, 6)), false);
  assert.equal(line.includes(token.slice(-6)), false);
  assert.match(line, new RegExp(`token=<len=${token.length}>`));
});
