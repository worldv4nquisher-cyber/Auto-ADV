import { crc32, inflateSync } from 'node:zlib';

/**
 * 读写 PNG 里的文本块（SillyTavern 把角色卡 JSON 用 base64 放在 `tEXt` 块里，23.7）。
 * 只按块处理，不解码图像；不依赖任何库。
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** 文本块解出来最多多少字节（防止压缩炸弹）。 */
const MAX_TEXT = 32 * 1024 * 1024;

export function isPngData(data: Uint8Array): boolean {
  return data.length >= 8 && SIGNATURE.every((b, i) => data[i] === b);
}

interface Chunk {
  type: string;
  data: Uint8Array;
  /** 整块（长度、类型、数据、CRC）在文件里的起止。 */
  start: number;
  end: number;
}

const u32 = (d: Uint8Array, o: number) => (((d[o] as number) << 24) | ((d[o + 1] as number) << 16) | ((d[o + 2] as number) << 8) | (d[o + 3] as number)) >>> 0;

function chunksOf(data: Uint8Array): Chunk[] {
  if (!isPngData(data)) throw new Error('不是 PNG 图片');
  const out: Chunk[] = [];
  let o = 8;
  while (o + 12 <= data.length) {
    const len = u32(data, o);
    const type = String.fromCharCode(...data.subarray(o + 4, o + 8));
    const end = o + 12 + len;
    if (end > data.length) throw new Error('PNG 文件不完整');
    out.push({ type, data: data.subarray(o + 8, o + 8 + len), start: o, end });
    o = end;
    if (type === 'IEND') break;
  }
  if (!out.some((c) => c.type === 'IEND')) throw new Error('PNG 文件不完整');
  return out;
}

const latin1 = (d: Uint8Array) => Buffer.from(d).toString('latin1');

function inflateLimited(d: Uint8Array): Uint8Array {
  return inflateSync(d, { maxOutputLength: MAX_TEXT });
}

export interface PngText {
  keyword: string;
  text: string;
}

/** PNG 里所有的文本块（tEXt、zTXt、iTXt），按出现的顺序。读不懂的块跳过。 */
export function readPngText(data: Uint8Array): PngText[] {
  const out: PngText[] = [];
  for (const c of chunksOf(data)) {
    try {
      if (c.type === 'tEXt') {
        const z = c.data.indexOf(0);
        if (z <= 0) continue;
        out.push({ keyword: latin1(c.data.subarray(0, z)), text: latin1(c.data.subarray(z + 1)) });
      } else if (c.type === 'zTXt') {
        const z = c.data.indexOf(0);
        if (z <= 0 || c.data[z + 1] !== 0) continue;
        out.push({ keyword: latin1(c.data.subarray(0, z)), text: latin1(inflateLimited(c.data.subarray(z + 2))) });
      } else if (c.type === 'iTXt') {
        const z = c.data.indexOf(0);
        if (z <= 0) continue;
        const compressed = c.data[z + 1] === 1;
        const lang = c.data.indexOf(0, z + 3);
        const trans = lang < 0 ? -1 : c.data.indexOf(0, lang + 1);
        if (trans < 0) continue;
        const body = c.data.subarray(trans + 1);
        out.push({
          keyword: latin1(c.data.subarray(0, z)),
          text: Buffer.from(compressed ? inflateLimited(body) : body).toString('utf8'),
        });
      }
    } catch {
      // 坏的文本块不影响别的
    }
  }
  return out;
}

function chunk(type: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'ascii');
  out.set(body, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
  return out;
}

/**
 * 写文本块：先去掉关键词在 remove 里的文本块，再把 entries 写成 tEXt 块放在 IEND 前面。
 * tEXt 只能是 Latin-1，SillyTavern 的卡片是 base64，正好。
 */
export function writePngText(data: Uint8Array, entries: readonly PngText[], remove: readonly string[] = entries.map((e) => e.keyword)): Buffer {
  const drop = new Set(remove);
  const parts: Uint8Array[] = [data.subarray(0, 8)];
  for (const c of chunksOf(data)) {
    if (c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt') {
      const z = c.data.indexOf(0);
      if (z > 0 && drop.has(latin1(c.data.subarray(0, z)))) continue;
    }
    if (c.type === 'IEND') {
      for (const e of entries) {
        if (!/^[\x20-\x7e]{1,79}$/.test(e.keyword)) throw new Error(`文本块的关键词不合法：${e.keyword}`);
        if (/[^\x00-\xff]/.test(e.text)) throw new Error('tEXt 块只能放 Latin-1 文字（先转成 base64）');
        parts.push(chunk('tEXt', Buffer.concat([Buffer.from(e.keyword, 'latin1'), Buffer.from([0]), Buffer.from(e.text, 'latin1')])));
      }
    }
    parts.push(data.subarray(c.start, c.end));
  }
  return Buffer.concat(parts);
}
