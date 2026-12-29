import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import 'mathjax-full/js/input/tex/color/ColorConfiguration.js';
import 'mathjax-full/js/input/tex/mhchem/MhchemConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';
import 'mathjax-full/js/input/tex/braket/BraketConfiguration.js';
import 'mathjax-full/js/input/tex/cancel/CancelConfiguration.js';

// 不注册 HTML、require 或 autoload 扩展。每条公式使用独立的 TeX 上下文，宏不跨帖子生效。
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const packages = ['base', 'ams', 'boldsymbol', 'color', 'mhchem', 'newcommand', 'braket', 'cancel'];
const shapes = new Set(['g', 'path', 'rect', 'line', 'polyline', 'polygon', 'circle', 'ellipse', 'text']);
const geometry = new Set(['d', 'transform', 'width', 'height', 'x', 'y', 'rx', 'ry', 'r', 'cx', 'cy', 'x1', 'x2',
  'y1', 'y2', 'points', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'font-size']);

function fail() { throw new Error('formula unavailable'); }

// 不把用户提供的 HTML、链接、样式、外部字体或引用传给系统 SVG 解码器。
function serialize(node, depth = 0) {
  const kind = adaptor.kind(node);
  if (kind === '#text') return adaptor.value(node).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  if (!shapes.has(kind) || depth > 96 || adaptor.getAttribute(node, 'data-mml-node') === 'merror') fail();
  let attrs = '';
  for (let { name, value } of adaptor.allAttributes(node)) {
    if (name === 'stroke' || name === 'fill') {
      if (value === 'currentColor') value = '#000000';
      if (!/^(?:[a-zA-Z]+|#[\da-fA-F]{3,8}|rgba?\([\d., %]+\))$/.test(value)) fail();
    } else if (geometry.has(name)) {
      if (!/^[\w.,+() -]+$/.test(value) || /url\(/i.test(value)) fail();
    } else continue;
    attrs += ` ${name}="${value}"`;
  }
  return `<${kind}${attrs}>${adaptor.childNodes(node).map(child => serialize(child, depth + 1)).join('')}</${kind}>`;
}

export function compileMath(latex, display, scale) {
  try {
    if (!latex.trim() || latex.length > 4096 || ![1, 2, 3].includes(scale)) fail();
    const input = new TeX({ packages, maxBuffer: 8192, maxMacros: 500, formatError: fail });
    const output = new SVG({ fontCache: 'none' });
    const document = mathjax.document('', { InputJax: input, OutputJax: output });
    const root = adaptor.firstChild(document.convert(latex, { display, em: 16, ex: 8 }));
    const attr = name => adaptor.getAttribute(root, name) || '';
    const width = Math.ceil(parseFloat(attr('width')) * 8), height = Math.ceil(parseFloat(attr('height')) * 8);
    const depth = Math.round(Math.abs(Number(attr('style').match(/vertical-align:\s*(-?[\d.]+)ex/)?.[1] || 0)) * 8);
    const viewBox = attr('viewBox');
    if (!(width > 0 && height > 0 && width * scale <= 4096 && height * scale <= 2048 &&
        width * height * scale * scale <= 2000000) || !/^[-\d. ]+$/.test(viewBox)) fail();
    const content = adaptor.childNodes(root).map(child => serialize(child)).join('');
    if (!content || content.length > 524288) fail();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="${viewBox}">${content}</svg>`;
    return JSON.stringify({ svg, width, height, depth });
  } catch { fail(); }
}
