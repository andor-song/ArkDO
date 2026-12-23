import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

// Only the OS HTTP boundary is synthetic; execute the actual relay serialization.
for (const explicitHost of [undefined, 'origin.example.test']) {
  test(`all relay payloads keep their constructor origin (${explicitHost ?? 'default host'})`, async () => {
    const calls = [];
    let destroyed = 0;
    const constants = { HOST: 'linux.do' };
    const registration = { subId: 'synthetic-id', endpoint: 'https://relay.example.test/push', p256dh: 'public-key', auth: 'auth' };
    const f = uiFixture({ AppConstants: constants, Log: { i() {} }, http: {
      RequestMethod: { POST: 'POST' }, HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        async request(url, options) {
          calls.push({ url, options, payload: JSON.parse(options.extraData) });
          return { responseCode: 200, result: JSON.stringify(registration) };
        },
        destroy() { destroyed++; }
      })
    } });
    f.load('services/push/PushRelayClient');
    const Client = f.run('HttpPushRelayClient');
    const client = new Client('https://relay.example.test///', 'synthetic-key', explicitHost);
    constants.HOST = 'changed.example.test';
    const user = { userId: 42, username: 'synthetic-user' };
    assert.deepEqual(JSON.parse(JSON.stringify(await client.ensure('device-token', user, 'old-id'))), registration);
    await client.disable(registration, user);
    await client.sendTest(registration, user, 'device-token');
    const origin = explicitHost ?? 'linux.do';
    assert.deepEqual(calls.map(call => [call.url, call.payload]), [
      ['https://relay.example.test/subscription/ensure', { device_token: 'device-token', user_id: 42,
        username: 'synthetic-user', sub_id: 'old-id', site_host: origin }],
      ['https://relay.example.test/subscription/disable', { sub_id: 'synthetic-id', endpoint: registration.endpoint,
        user_id: 42, username: 'synthetic-user', site_host: origin }],
      ['https://relay.example.test/subscription/test', { device_token: 'device-token', sub_id: 'synthetic-id',
        endpoint: registration.endpoint, user_id: 42, username: 'synthetic-user', site_host: origin }]
    ]);
    for (const { options } of calls) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(JSON.stringify(options.header)), {
        'Content-Type': 'application/json', Accept: 'application/json', 'X-ArkDO-Key': 'synthetic-key'
      });
      assert.equal(options.connectTimeout, 8000);
      assert.equal(options.readTimeout, 8000);
    }
    assert.equal(destroyed, 3);
  });
}
