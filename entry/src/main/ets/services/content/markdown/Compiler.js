// 此模块只在 TaskPool 线程中按需加载。保留随应用分发的 markdown-it 原包及其许可。
import markdownIt from './markdown-it.min.js';

const md = markdownIt({ html: true, linkify: true, breaks: true, typographer: false });

// Discourse 的 ![文件名|宽x高](upload://…) 把尺寸放在 alt 末尾。转换成尺寸属性，
// 防止后续原生富文本解析将段落内的大图当作表情。所有非数字属性都必须转义。
md.renderer.rules.image = (tokens, index) => {
  const token = tokens[index];
  const alt = token.content || '';
  const size = alt.match(/\|(\d+)x(\d+)\s*$/);
  const escape = md.utils.escapeHtml;
  const label = size ? alt.slice(0, size.index) : alt;
  let image = `<img src="${escape(token.attrGet('src') || '')}" alt="${escape(label)}"`;
  if (size) image += ` width="${size[1]}" height="${size[2]}"`;
  const title = token.attrGet('title');
  if (title) image += ` title="${escape(title)}"`;
  return image + '>';
};

// HTML 仅作为 PostRichContent 的解析输入，不能注入浏览器或作为代码运行。
export function compileMarkdown(raw) {
  return md.render(raw);
}
