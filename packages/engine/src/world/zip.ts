/**
 * 自己写的 zip 读写（20.9）：只用 Node 自带的 zlib（deflate 和 crc32），不加依赖。
 * 只做这里用得到的：不加密、不分卷、不用 ZIP64（包最大 2 GB，到不了 4 GB 的上限），文件名用 UTF-8。
 * 读的时候只当数据处理：大小、方法、校验和都核对，解压出来的长度不能超过目录里写的。
 */
import { type FileHandle, open } from 'node:fs/promises';
import zlib from 'node:zlib';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** 文件名是 UTF-8。 */
const FLAG_UTF8 = 0x0800;
const FLAG_ENCRYPTED = 0x0001;
const MAX_U32 = 0xffffffff;
/** 不用 ZIP64，最多这么多个文件。 */
export const ZIP_MAX_ENTRIES = 0xffff;

const crc32 = (data: Uint8Array): number => zlib.crc32(data) >>> 0;

/** zip 里的时间是 DOS 格式（本地时间，精确到 2 秒）。 */
function dosTime(d: Date): { time: number; date: number } {
  const y = Math.max(1980, Math.min(2107, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** 一层层写进文件，最后写目录。 */
export class ZipWriter {
  private offset = 0;
  private readonly central: Buffer[] = [];
  private readonly names = new Set<string>();
  private readonly fh: FileHandle;

  private constructor(fh: FileHandle) {
    this.fh = fh;
  }

  static async create(file: string): Promise<ZipWriter> {
    return new ZipWriter(await open(file, 'w'));
  }

  /** 写进去的字节数（算上还没写的目录之前的部分）。 */
  get bytes(): number {
    return this.offset;
  }

  /** 加一个文件。name 用 / 分隔的相对路径；compress 为 false 时原样存（图片、音频本来就压缩过）。 */
  async add(name: string, data: Uint8Array, opts: { compress?: boolean; mtime?: Date } = {}): Promise<void> {
    if (this.names.has(name)) throw new Error(`zip 里重复的文件：${name}`);
    if (this.central.length >= ZIP_MAX_ENTRIES) throw new Error('文件太多了，一个包最多 65535 个文件');
    this.names.add(name);
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    let body: Uint8Array = data;
    let method = 0;
    if (opts.compress !== false && data.length > 0) {
      const z = zlib.deflateRawSync(data, { level: 6 });
      // 压不小的就原样存
      if (z.length < data.length) {
        body = z;
        method = 8;
      }
    }
    if (this.offset + 30 + nameBytes.length + body.length > MAX_U32) throw new Error('包太大了（超过 4 GB）');
    const { time, date } = dosTime(opts.mtime ?? new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const at = this.offset;
    await this.write(local);
    await this.write(nameBytes);
    await this.write(body);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(CENTRAL, 0);
    // 由 Unix 写的（文件权限放在外部属性的高 16 位），zip 2.0
    c.writeUInt16LE((3 << 8) | 20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(FLAG_UTF8, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBytes.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    c.writeUInt32LE(at, 42);
    this.central.push(Buffer.concat([c, nameBytes]));
  }

  /** 写目录、关文件。 */
  async close(): Promise<void> {
    const start = this.offset;
    for (const c of this.central) await this.write(c);
    const size = this.offset - start;
    if (this.offset > MAX_U32) throw new Error('包太大了（超过 4 GB）');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.central.length, 8);
    end.writeUInt16LE(this.central.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(start, 16);
    end.writeUInt16LE(0, 20);
    await this.write(end);
    await this.fh.close();
  }

  /** 出错时：关掉文件（调用方删掉写了一半的文件）。 */
  async abort(): Promise<void> {
    await this.fh.close().catch(() => {});
  }

  private async write(b: Uint8Array): Promise<void> {
    let done = 0;
    while (done < b.length) {
      const { bytesWritten } = await this.fh.write(b, done, b.length - done, this.offset + done);
      done += bytesWritten;
    }
    this.offset += b.length;
  }
}

/** 目录里的一项。 */
export interface ZipEntry {
  /** 文件名（原样，没有检查过）。 */
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** 本地文件头的位置。 */
  offset: number;
  isDir: boolean;
  isSymlink: boolean;
  encrypted: boolean;
}

/** 读 zip 的目录，再一个个读出文件。 */
export class ZipReader {
  private readonly fh: FileHandle;
  readonly fileSize: number;
  readonly entries: ZipEntry[];

  private constructor(fh: FileHandle, fileSize: number, entries: ZipEntry[]) {
    this.fh = fh;
    this.fileSize = fileSize;
    this.entries = entries;
  }

  static async open(file: string): Promise<ZipReader> {
    const fh = await open(file, 'r');
    try {
      const { size } = await fh.stat();
      const entries = await readDirectory(fh, size);
      return new ZipReader(fh, size, entries);
    } catch (err) {
      await fh.close().catch(() => {});
      throw err;
    }
  }

  /** 读出一个文件的内容：核对大小和校验和；解压出来比目录里写的长就报错（防压缩炸弹）。 */
  async read(e: ZipEntry): Promise<Buffer> {
    if (e.encrypted) throw new Error('加密的文件不支持');
    if (e.method !== 0 && e.method !== 8) throw new Error(`不支持的压缩方式（${e.method}）`);
    const head = await this.bytes(e.offset, 30);
    if (head.readUInt32LE(0) !== LOCAL) throw new Error('文件头不对');
    const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    if (start + e.compressedSize > this.fileSize) throw new Error('文件被截断了');
    const raw = await this.bytes(start, e.compressedSize);
    let out: Buffer;
    if (e.method === 0) {
      out = raw;
    } else {
      try {
        out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) });
      } catch {
        throw new Error('解压失败（文件坏了，或者比写的大）');
      }
    }
    if (out.length !== e.size) throw new Error('解压出来的大小不对');
    if (crc32(out) !== e.crc) throw new Error('校验和不对，文件坏了');
    return out;
  }

  async close(): Promise<void> {
    await this.fh.close().catch(() => {});
  }

  private async bytes(at: number, n: number): Promise<Buffer> {
    const b = Buffer.alloc(n);
    let done = 0;
    while (done < n) {
      const { bytesRead } = await this.fh.read(b, done, n - done, at + done);
      if (!bytesRead) throw new Error('文件被截断了');
      done += bytesRead;
    }
    return b;
  }
}

async function readDirectory(fh: FileHandle, size: number): Promise<ZipEntry[]> {
  if (size < 22) throw new Error('不是 zip 文件');
  // 目录结尾在最后 22 字节加上最多 65535 字节的注释里
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = Buffer.alloc(tailLen);
  await fh.read(tail, 0, tailLen, size - tailLen);
  let end = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('不是 zip 文件（找不到目录）');
  const count = tail.readUInt16LE(end + 10);
  const cdSize = tail.readUInt32LE(end + 12);
  const cdOffset = tail.readUInt32LE(end + 16);
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0) throw new Error('不支持分卷的 zip');
  if (count === 0xffff || cdSize === MAX_U32 || cdOffset === MAX_U32) throw new Error('不支持 ZIP64 格式的 zip');
  if (cdOffset + cdSize > size) throw new Error('zip 的目录不完整');
  const cd = Buffer.alloc(cdSize);
  if (cdSize) await fh.read(cd, 0, cdSize, cdOffset);
  const out: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL) throw new Error('zip 的目录坏了');
    const madeBy = cd.readUInt16LE(p + 4) >> 8;
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    const compressedSize = cd.readUInt32LE(p + 20);
    const fileSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const external = cd.readUInt32LE(p + 38);
    const offset = cd.readUInt32LE(p + 42);
    if (p + 46 + nameLen > cd.length) throw new Error('zip 的目录坏了');
    if (compressedSize === MAX_U32 || fileSize === MAX_U32 || offset === MAX_U32) throw new Error('不支持 ZIP64 格式的 zip');
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLen);
    // 没标 UTF-8 的（比如系统自带的压缩）也按 UTF-8 读：英文路径一样，中文名读不对的会在检查路径时去掉
    const name = new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);
    const mode = madeBy === 3 ? external >>> 16 : 0;
    const isSymlink = (mode & 0o170000) === 0o120000;
    const isDir = name.endsWith('/') || (mode & 0o170000) === 0o040000 || (madeBy === 0 && (external & 0x10) !== 0);
    out.push({
      name,
      method,
      flags,
      crc,
      compressedSize,
      size: fileSize,
      offset,
      isDir,
      isSymlink,
      encrypted: (flags & FLAG_ENCRYPTED) !== 0,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
