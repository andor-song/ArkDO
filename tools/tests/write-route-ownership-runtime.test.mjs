import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, method, lower, uiFixture } from './helpers/arkui-vm.mjs';
function fixture(route) {
  const f = uiFixture(); f.load('navigation/AppRoutes');
  f.context.ProfileEditPage = f.component('ProfileEditPage'); f.context.PrivateMessageComposePage = f.component('PrivateMessageComposePage');
  const source = readEts('views/pages/RootTabPage');
  const names = ['NavDestinationBuilder', 'popNavigation', 'isTopRouteParam', 'popOwnedRoute'].filter(n => new RegExp(`^  (?:private )?(?:async )?${n}\\(`, 'm').test(source));
  const Root = f.run(`class Root {${names.map(n => lower(method(source, n))).join('\n')}}; Root`);
  const name = f.run(`AppRouteName.${route}`), build = f.run(route === 'PROFILE_EDIT' ? 'buildProfileEditRouteParam' : 'buildPmComposeRouteParam');
  const param = build('alice'), stack = [{ name: 'parent', param: {} }, { name, param }]; let pops = 0, bumps = 0;
  const page = Object.assign(new Root(), { activeRoot: true, bridge: {}, currentUser: { id: 42, username: 'alice' },
    bumpSessionForProfileEdit: () => bumps++, navPathStack: { size: () => stack.length,
      getParamByIndex: n => stack[n]?.param, pop: () => { pops++; return stack.pop(); } } });
  page.NavDestinationBuilder(name, param);
  const props = f.nodes.find(n => n.name === (route === 'PROFILE_EDIT' ? 'ProfileEditPage' : 'PrivateMessageComposePage')).args[0];
  return { ...f, page, props, stack, build, name, param, pops: () => pops, bumps: () => bumps };
}
for (const route of ['PROFILE_EDIT', 'PM_COMPOSE']) {
  test(`${route}: while search covers the main stack even the original top cannot finish`, () => {
    const f = fixture(route); f.page.searchFlowMounted = true; f.page.showSearchFlow = true;
    assert.equal(f.props.isRouteActive(), false); (f.props.onSaved ?? f.props.onBack)();
    assert.equal(f.pops(), 0); assert.equal(f.bumps(), 0);
    f.page.showSearchFlow = false; assert.equal(f.props.isRouteActive(), false, 'during fade-out');
    f.page.searchFlowMounted = false; assert.equal(f.props.isRouteActive(), true);
  });
  for (const action of ['system-pop-before-disappear', 'push-cover', 'new-same-name-instance']) {
    test(`${route}: ${action} makes the original callback powerless`, () => {
      const f = fixture(route);
      if (action !== 'push-cover') f.stack.pop();
      if (action !== 'system-pop-before-disappear') f.stack.push({ name: action === 'push-cover' ? 'topic' : f.name, param: f.build('alice') });
      const expected = f.stack.slice(); (f.props.onSaved ?? f.props.onBack)();
      assert.deepEqual(f.stack, expected); assert.equal(f.pops(), 0); assert.equal(f.bumps(), 0);
      assert.equal(f.props.isRouteActive(), false);
    });
  }
  test(`${route}: the current owning instance can finish exactly once`, () => {
    const f = fixture(route); assert.equal(f.props.isRouteActive(), true);
    const finish = f.props.onSaved ?? f.props.onBack; finish(); finish();
    assert.equal(f.pops(), 1); assert.equal(f.stack.length, 1); assert.equal(f.bumps(), route === 'PROFILE_EDIT' ? 1 : 0);
  });
}
