import assert from 'node:assert/strict';
import test from 'node:test';
import { withSiteBaseUrl } from '../../entry/src/test/LinuxSiteScope.ts';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

test('Local Test URL fields agree with WHATWG within the fixture subset and reject unsupported input', () => {
  const f = uiFixture();
  f.run(readEts('../../mock/NativeUrl.mock').replace('export default url;', ''));
  const parse = f.run('url.URL.parseURL');
  const valid = ['https://example.com/a?b=1#c', 'http://user:pass@A-1.example.org:65535/path',
    'https://name@other.test?next=a@b#part', 'https://CREDIT.LINUX.DO:443/redenvelope/123'];
  for (const [index, address] of valid.entries()) {
    const actual = parse(address), expected = new URL(address);
    for (const key of ['hostname', 'username', 'password']) {
      assert.ok(actual[key] === expected[key], `case ${index}: ${key}`);
    }
  }
  const invalid = ['file://example.com', '//example.com', 'https:///path', 'https://user@@example.com',
    'https://example.com:', 'https://example.com:abc', 'https://example.com:65536', 'https://bad..test',
    'https://-bad.test', 'https://a.test\\other', 'https://a.test/ x', 'https://é.test', 'https://[::1]',
    'https://127.0.0.1', `https://${'a'.repeat(64)}.test`];
  for (const [index, address] of invalid.entries()) {
    assert.throws(() => parse(address), `rejection ${index}`);
  }
});

test('the site scope propagates throws and restores the exact public getter without configuring a forum', () => {
  const f = uiFixture();
  f.load('common/constants/AppConstants');
  f.load('services/site/CurrentSite');
  const site = f.run('CurrentSite');
  const original = Object.getOwnPropertyDescriptor(site, 'baseUrl');
  assert.throws(() => withSiteBaseUrl(site, 'https://linux.do', () => {
    assert.equal(site.isLinuxDo, true);
    assert.equal(site.isConfigured, false);
    throw new Error('body failed');
  }), /body failed/);
  assert.deepEqual(Object.getOwnPropertyDescriptor(site, 'baseUrl'), original);
  assert.equal(site.isLinuxDo, false);
});

test('real CurrentSite.init opens the loaded tag table using only reads of a canonical forum', () => {
  const forum = { id: 'fixture', name: 'Linux.DO', baseUrl: 'https://linux.do' };
  const prefs = { native_forums: JSON.stringify([forum]), active_forum_id: forum.id };
  const storage = new Map();
  const f = uiFixture({
    preferences: { getPreferencesSync: () => ({ getSync: key => prefs[key] }) },
    AppStorage: { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) },
    Log: { i: console.info, e: assert.fail }
  });
  for (const path of ['common/constants/AppConstants', 'common/constants/StorageKeys', 'services/site/SiteUrl',
    'services/site/ForumPrefs', 'services/site/CurrentSite', 'services/site/SiteCapabilities',
    'views/components/TagIconRegistry', 'views/components/TopicBadgeUtils']) f.load(path);
  assert.equal(f.run(`loadTagIconsFromJson('[{"tagName":"nsfw","iconId":"triangle-exclamation","color":"#F7941D"}]')`), 1);
  assert.equal(f.run('getTagIconStyle("NSFW")'), undefined);
  f.run('CurrentSite.init({})');
  assert.equal(f.run('CurrentSite.forum.id'), forum.id);
  assert.equal(f.run('getTagIconStyle("NSFW").iconId'), 'triangle-exclamation');
  assert.equal(f.run('getTagColor("NSFW")'), '#F7941D');
});
