import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = readFileSync(new URL('views/pages/NexusSitePage.ets', root), 'utf8');
const context = vm.createContext({});
for (const [file, exports] of [
  ['ReadingFontSizePrefs', ['clampReadingFontSize', 'readingBodyLineHeight', 'readingHeadingFontSize', 'readingHeadingLineHeight', 'readingInlineCodeFontSize']],
  ['TopicListStylePrefs', ['clampTitleFontSize', 'normalizeTitleFontWeight', 'titleLineHeight', 'secondaryFontSize', 'clampRowPadding', 'clampAvatarSize']]
]) {
  const module = readFileSync(new URL(`common/theme/${file}.ets`, root), 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  Object.assign(context, vm.runInContext(stripTypeScriptTypes(`(() => { ${module}; return { ${exports.join(',')} }; })()`, { mode: 'transform' }), context));
}
function method(name) {
  const start = source.indexOf(`  private ${name}(`);
  return start < 0 ? '' : source.slice(start, source.indexOf('\n  }', start) + 4);
}
const Component = vm.runInContext(stripTypeScriptTypes(`class ReaderStyle {
  ${method('readingMetrics')}
  ${method('listMetrics')}
}; ReaderStyle`, { mode: 'transform' }), context);

test('native body, quotes, links and code follow the existing reading preferences', () => {
  const page = Object.assign(new Component(), { readingBodySize: 19, readingLineRatio: 2 });
  for (const type of ['text', 'quote', 'listItem', 'link', 'webLink']) {
    assert.deepEqual(JSON.parse(JSON.stringify(page.readingMetrics(type))), { fontSize: 19, lineHeight: 38 });
  }
  assert.deepEqual(JSON.parse(JSON.stringify(page.readingMetrics('code'))), { fontSize: 18, lineHeight: 38 });
  assert.deepEqual(JSON.parse(JSON.stringify(page.readingMetrics('heading'))), { fontSize: 22, lineHeight: 30 });
  page.readingBodySize = NaN; page.readingLineRatio = Infinity;
  assert.deepEqual(JSON.parse(JSON.stringify(page.readingMetrics('text'))), { fontSize: 15, lineHeight: 22 });
});

test('native lists scale titles, summaries and spacing together and clamp corrupt preferences', () => {
  const page = Object.assign(new Component(), { listTitleSize: 21, listTitleWeight: 600, listLineRatio: 1.9, listRowPadding: 20, listAvatarSize: 56 });
  assert.deepEqual(JSON.parse(JSON.stringify(page.listMetrics())), {
    fontSize: 21, lineHeight: 40, secondarySize: 17, fontWeight: 600, padding: 20, iconSize: 56
  });
  page.listTitleSize = 999; page.listTitleWeight = 700; page.listLineRatio = NaN;
  page.listRowPadding = -1; page.listAvatarSize = Infinity;
  assert.deepEqual(JSON.parse(JSON.stringify(page.listMetrics())), {
    fontSize: 21, lineHeight: 28, secondarySize: 17, fontWeight: 400, padding: 4, iconSize: 40
  });
});
