import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { readEts } from './helpers/arkui-vm.mjs';

const main = new URL('../../entry/src/main/', import.meta.url);
const compile = async (tex, block = false, scale = 2) => {
  const engine = await import(new URL('ets/services/content/math/Compiler.js', main));
  return JSON.parse(engine.compileMath(tex, block, scale));
};

test('formula rendering has no browser, page, script bridge or base64 dependency', () => {
  const src = readEts('services/content/MathRenderService');
  assert.doesNotMatch(src, /Webview|@ohos.web|ArkWeb|base64|runJavaScript|javaScriptProxy/);
  assert.match(src, /@Concurrent\s+async function/);
  assert.doesNotMatch(readEts('views/pages/RootTabPage'), /MathRenderHost|mathHostActive/);
  for (const path of ['resources/rawfile/mathjax/render.html', 'resources/rawfile/mathjax/tex-svg-full.js',
    'ets/views/components/MathRenderHost.ets']) assert.equal(existsSync(new URL(path, main)), false);
});

test('standalone SVG includes glyphs and scaled sizes for inline, AMS, color, bold and chemistry', async () => {
  for (const tex of ['x^2+y^2=z^2', '\\sqrt{2}', '\\frac{1}{2}', '\\boldsymbol{a}', '\\color{red}{x}',
    '\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}', '\\ce{2H2 + O2 -> 2H2O}', '\\sum_{i=1}^{n} i']) {
    const { svg, width, height, depth } = await compile(tex, true);
    assert.ok(width>0 && height>0 && depth>=0,tex); assert.match(svg, /^<svg /); assert.match(svg, /<path /);
    assert.match(svg, new RegExp(` width="${2*width}"`)); assert.match(svg,new RegExp(` height="${2*height}"`));
    assert.doesNotMatch(svg, /<use|<image|<script|<foreignObject|merror|href=|url\(/i);
  }
  const tex='\\sum_{i=1}^n i';
  assert.ok((await compile(tex,true)).height > (await compile(tex,false)).height);
  assert.equal((await compile(tex,true,3)).width, (await compile(tex,true,1)).width);
});

test('formula compiler rejects unknown commands, injected attributes and unbounded layout', async () => {
  for (const tex of ['', 'x'.repeat(4097), '\\badcommand{x}', '\\frac{', '\\href{https://example.test}{x}',
    '\\color{url(https://example.test)}{x}', '\\require{html}', '\\hspace{5000em}x']) {
    await assert.rejects(compile(tex),/unavailable/);
  }
  assert.ok((await compile('a+b')).svg.includes('<path'));
});
