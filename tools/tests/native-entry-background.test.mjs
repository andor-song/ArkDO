import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

// Break caught: backgrounding after explicit visible Web use flushes the shared
// browser Cookie jar. Native credentials must be persisted at native rotation,
// not by waking or consulting Web on Ability lifecycle transitions.
for (const ready of [false, true]) {
  test(`Ability background preserves native lifecycle without Web access (engine ready=${ready})`, () => {
    const events = [], operations = [], saves = [];
    let engineQueries = 0;
    const f = uiFixture({
      Log: { i() {} }, hilog: { info() {} }, DOMAIN: 0,
      ThemeManager: { applyConfiguration(config) { operations.push(['theme', config]); } },
      HoldingHandManager: { pause() { operations.push('pause'); }, resume() { operations.push('resume'); } },
      FileLogger: { flush() { operations.push('flush'); } },
      DohManager: { isWebEngineReady() { engineQueries++; return ready; } },
      WebSessionManager: { saveCookies(reason) { saves.push(reason); } }
    });
    f.load('services/session/AppStateEventBus');
    const bus = f.run('AppStateEventBus');
    bus.subscribe(value => { events.push(value); operations.push(value ? 'foreground' : 'background'); });
    const Type = f.run(`class NativeAbility {
      ${['onBackground', 'onForeground'].map(name => method(readEts('entryability/EntryAbility'), name)).join('\n')}
    }; NativeAbility`);
    const ability = new Type();
    ability.context = { config: { colorMode: 1 } };
    ability.onBackground();
    assert.equal(bus.isForeground(), false);
    assert.deepEqual(events, [false]);
    assert.deepEqual(operations, ['background', 'pause', 'flush']);
    assert.deepEqual(saves, [], 'backgrounding must not flush the shared Web Cookie jar');
    assert.equal(engineQueries, 0, 'native Ability lifecycle does not consult the Web engine');

    ability.onForeground();
    assert.equal(bus.isForeground(), true);
    assert.deepEqual(events, [false, true]);
    assert.deepEqual(operations, ['background', 'pause', 'flush', ['theme', { colorMode: 1 }], 'foreground', 'resume']);
    assert.deepEqual(saves, []);
    assert.equal(engineQueries, 0);
  });
}
