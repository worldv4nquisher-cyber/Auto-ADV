/**
 * 读 epub 用的一个很小的 XML / HTML 解析：不求完整，只求不出错。
 * 标签名、属性名都转成小写；结束标签对不上时往回找到对得上的那一层，找不到就忽略。
 */

export interface XmlNode {
  /** 小写的标签名，带前缀（dc:title）。 */
  name: string;
  attrs: Record<string, string>;
  children: (XmlNode | string)[];
}

export type XmlToken =
  | { type: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: 'close'; name: string }
  | { type: 'text'; text: string };

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<![^>]*>|<\?[\s\S]*?(?:\?>|$)|<(\/?)([a-zA-Z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g;
const ATTR = /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** 把标签和文字一个个切出来（文字里的实体已经解开）。 */
export function* tokenize(src: string): Generator<XmlToken> {
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(src); m; m = TOKEN.exec(src)) {
    if (m[1] !== undefined) {
      if (m[1]) yield { type: 'text', text: m[1] };
    } else if (m[3] !== undefined) {
      const name = m[3].toLowerCase();
      if (m[2]) {
        yield { type: 'close', name };
      } else {
        const rest = m[4] ?? '';
        yield { type: 'open', name, attrs: parseAttrs(rest), selfClosing: /\/\s*$/.test(rest) };
      }
    } else if (m[5] !== undefined) {
      yield { type: 'text', text: decodeEntities(m[5]) };
    } else if (m[0] === '<') {
      yield { type: 'text', text: '<' };
    }
  }
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(src); m; m = ATTR.exec(src)) {
    const name = (m[1] ?? '').toLowerCase();
    if (name === '/') continue;
    out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** 解析成树。HTML 里不用写结束标签的那几个（br、img……）当作自闭合。 */
export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  for (const t of tokenize(src)) {
    const top = stack[stack.length - 1] ?? root;
    if (t.type === 'text') {
      top.children.push(t.text);
    } else if (t.type === 'open') {
      const node: XmlNode = { name: t.name, attrs: t.attrs, children: [] };
      top.children.push(node);
      if (!t.selfClosing && !VOID.has(t.name)) stack.push(node);
    } else {
      const at = stack.findLastIndex((n) => n.name === t.name);
      if (at > 0) stack.length = at;
    }
  }
  return root;
}

export const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'embed', 'param', 'track']);

/** 去掉前缀的标签名：dc:title → title。 */
export const localName = (name: string) => name.slice(name.indexOf(':') + 1);

export function children(node: XmlNode, name?: string): XmlNode[] {
  return node.children.filter((c): c is XmlNode => typeof c !== 'string' && (!name || localName(c.name) === name));
}

/** 按去掉前缀的名字找所有后代（深度优先，按文档顺序）。 */
export function findAll(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (localName(c.name) === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}

export function find(node: XmlNode, name: string): XmlNode | undefined {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (localName(c.name) === name) return c;
    const r = find(c, name);
    if (r) return r;
  }
  return undefined;
}

/** 节点里所有的文字，空白压成一个空格。 */
export function textOf(node: XmlNode): string {
  const parts: string[] = [];
  const walk = (n: XmlNode) => {
    for (const c of n.children) {
      if (typeof c === 'string') parts.push(c);
      else if (c.name !== 'rt' && c.name !== 'rp') walk(c);
    }
  };
  walk(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  deg: '°',
  shy: '­',
  zwsp: '​',
};

/** 解开 HTML 实体：命名的（常用的那些）和数字的。不认识的原样留着。 */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    return NAMED[body.toLowerCase()] ?? all;
  });
}
