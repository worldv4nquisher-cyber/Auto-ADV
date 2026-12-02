/**
 * `.advworld` 导出导入（20.9）：世界文件夹打成 zip，根目录多一个 export.json。
 *
 * 导出：按勾选的部分挑文件。没带的图片、音乐从素材登记里去掉（只留你改过的提示词），周目存档和收集进度从 play.db 里另做一份。
 * 导入：包里的东西只当数据处理。路径不安全（绝对路径、..、符号链接）、加密、超过大小或文件数上限的包整个拒绝；
 * 世界格式里没有的文件不解压；每个文件按格式校验，校验不过的列出来、不导入，其余照样导入。
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sniffAudio, sniffImage } from '@auto-adv/providers';
import {
  AssetIndex,
  AssetSettingsPatch,
  Character,
  ExportManifest,
  type ExportParts,
  FORMAT_VERSION,
  Location,
  LoreEntry,
  migrate,
  PlotGraph,
  PlotLayout,
  StoryOpening,
  StyleGuide,
  VariablesFile,
  VoiceCast,
  WORLD_PACKAGE_FORMAT,
  WORLD_PACKAGE_VERSION,
  WorldBrief,
  WorldManifest,
} from '@auto-adv/schema';
import type { z } from 'zod';
import { addHistory, HISTORY_DIR, HISTORY_NAME } from './store.ts';
import { type ZipEntry, ZipReader, ZipWriter } from './zip.ts';

/** 包里一个文件属于哪一部分。db 是 playthroughs/play.db（周目存档和收集进度都在里面）。 */
export type PackageFileKind = 'world' | 'images' | 'bgm' | 'voice' | 'db' | 'history';

const ID = '[a-z][a-z0-9_]*';
const JSON_FILES: Record<string, z.ZodType> = {
  'world.json': WorldManifest,
  'brief.json': WorldBrief,
  'style/style.json': StyleGuide,
  'systems/variables.json': VariablesFile,
  'story/opening.json': StoryOpening,
  'plot/outline.json': PlotGraph,
  'plot/layout.json': PlotLayout,
  'assets/index.json': AssetIndex,
  'assets/voices.json': VoiceCast,
  'assets/settings.json': AssetSettingsPatch,
};
const ENTITY_FILES: [RegExp, z.ZodType][] = [
  [new RegExp(`^characters/${ID}/character\\.json$`), Character],
  [new RegExp(`^locations/${ID}\\.json$`), Location],
  [new RegExp(`^setting/lore/${ID}\\.json$`), LoreEntry],
];
const TEXT_FILES = [/^setting\/worldview\.md$/, /^plot\/scenes\/[^/]+\.adv$/, /^story\/canon(?:-later)?\.md$/];
/** 有历史版本的内容（20.5）：清单、布局、素材登记没有。 */
const NO_HISTORY = new Set(['world.json', 'plot/layout.json', 'assets/index.json', 'assets/voices.json', 'assets/settings.json']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const AUDIO_EXTS = new Set(['mp3', 'ogg', 'opus', 'oga', 'wav', 'flac', 'm4a', 'aac']);

const extOf = (rel: string) => /\.([a-z0-9]+)$/i.exec(rel)?.[1]?.toLowerCase() ?? '';

/** 一个内容文件的格式：JSON 的 schema，或者 'text'（Markdown、剧本）；不是内容文件为 null。 */
function contentOf(rel: string): z.ZodType | 'text' | null {
  const s = JSON_FILES[rel];
  if (s) return s;
  for (const [re, schema] of ENTITY_FILES) if (re.test(rel)) return schema;
  if (TEXT_FILES.some((re) => re.test(rel))) return 'text';
  return null;
}

/** 世界目录里的一个文件（相对路径，用 / 分隔）属于哪一部分；不是世界格式里的文件为 null。 */
export function classifyFile(rel: string): PackageFileKind | null {
  if (contentOf(rel)) return 'world';
  if (rel === 'playthroughs/play.db') return 'db';
  if (rel.startsWith(`${HISTORY_DIR}/`)) {
    const rest = rel.slice(HISTORY_DIR.length + 1);
    const i = rest.lastIndexOf('/');
    if (i < 0) return null;
    const target = rest.slice(0, i);
    return contentOf(target) && !NO_HISTORY.has(target) && HISTORY_NAME.test(rest.slice(i + 1)) ? 'history' : null;
  }
  if (rel.startsWith('assets/')) {
    const ext = extOf(rel);
    if (AUDIO_EXTS.has(ext)) return rel.startsWith('assets/voice/') ? 'voice' : 'bgm';
    if (IMAGE_EXTS.has(ext)) return 'images';
  }
  return null;
}

/** 这一部分要不要带。 */
const wanted = (kind: PackageFileKind, parts: ExportParts): boolean =>
  kind === 'world' ? true : kind === 'db' ? parts.playthroughs || parts.progress : parts[kind];

const BAD_CHARS = /[\\:*?"<>|\x00-\x1f]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** 包里的文件名是不是安全的相对路径（不能是绝对路径、不能有 ..、Windows 上不能用的名字）。安全的原样返回。 */
export function safeRel(name: string): string | null {
  if (!name || name.length > 400) return null;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('\\')) return null;
  for (const seg of name.split('/')) {
    if (!seg || seg === '.' || seg === '..' || BAD_CHARS.test(seg) || RESERVED.test(seg) || /[. ]$/.test(seg)) return null;
  }
  return name;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** 世界目录里所有的文件（相对路径），不跟符号链接。 */
async function walk(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  let ents: import('node:fs').Dirent[];
  try {
    ents = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return out;
    throw err;
  }
  for (const e of ents) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(root, r)));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

/**
 * 没带的素材文件从登记里去掉：槽里只留你改过的提示词和重抽次数（对方按自己的设置重画），
 * 历史里只留带了的文件。keep 判断一个文件带没带。
 */
export function stripAssetIndex(index: AssetIndex, keep: (file: string) => boolean): AssetIndex {
  const slots: AssetIndex['slots'] = {};
  for (const [id, r] of Object.entries(index.slots)) {
    const history = r.history.filter((h) => keep(h.file)).map(({ rawFile, ...h }) => ({ ...h, ...(rawFile && keep(rawFile) ? { rawFile } : {}) }));
    if (r.file && keep(r.file)) {
      const { rawFile, ...rest } = r;
      slots[id] = { ...rest, ...(rawFile && keep(rawFile) ? { rawFile } : {}), history };
      continue;
    }
    slots[id] = {
      id: r.id,
      ...(r.prompt !== undefined ? { prompt: r.prompt } : {}),
      locked: false,
      variant: r.variant,
      requested: false,
      history,
    };
  }
  return { ...index, slots };
}

/**
 * 世界自己的素材设置里只在这台电脑上有意义的：本地曲库的文件夹（完整路径，会带出用户名、目录结构）。
 * 导出时去掉；读不懂的原样带（导入时会校验）。
 */
export function stripLocalSettings(data: Uint8Array): Uint8Array {
  const raw = parseJson(data);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return data;
  const bgm = (raw as { bgm?: unknown }).bgm;
  if (!bgm || typeof bgm !== 'object' || !('libraryDir' in bgm)) return data;
  const { libraryDir: _dir, ...rest } = bgm as Record<string, unknown>;
  return Buffer.from(`${JSON.stringify({ ...raw, bgm: rest }, null, 2)}\n`);
}

/** 覆盖导入时：包里的素材设置没写本地曲库的，用这台电脑上原来的。 */
export async function keepLocalSettings(oldDir: string, newDir: string): Promise<void> {
  const read = async (dir: string) => {
    const raw = await fs.readFile(path.join(dir, 'assets', 'settings.json')).catch(() => null);
    const v = raw === null ? null : parseJson(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown> & { bgm?: Record<string, unknown> }) : null;
  };
  const dir = (await read(oldDir))?.bgm?.libraryDir;
  if (typeof dir !== 'string' || !dir) return;
  const next: Record<string, unknown> & { bgm?: Record<string, unknown> } = (await read(newDir)) ?? {};
  if (next.bgm && typeof next.bgm === 'object' && 'libraryDir' in next.bgm) return;
  const out: Record<string, unknown> = { ...next, bgm: { ...(next.bgm && typeof next.bgm === 'object' ? next.bgm : {}), libraryDir: dir } };
  const { formatVersion: _v, ...body } = out;
  if (!AssetSettingsPatch.safeParse(body).success) return;
  await fs.mkdir(path.join(newDir, 'assets'), { recursive: true });
  await fs.writeFile(path.join(newDir, 'assets', 'settings.json'), `${JSON.stringify(out, null, 2)}\n`);
}

/** play.db 另做一份：只留要带的（周目存档、收集进度），试玩的周目不带。没有要带的返回 null。 */
function snapshotPlayDb(src: string, dest: string, parts: ExportParts): boolean {
  const db = new DatabaseSync(src, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
  const out = new DatabaseSync(dest);
  try {
    out.exec('PRAGMA foreign_keys = ON;');
    if (parts.playthroughs) out.exec(`DELETE FROM playthroughs WHERE json_extract(data, '$.trial') = 1;`);
    else out.exec('DELETE FROM playthroughs;');
    if (!parts.progress) out.exec('DELETE FROM unlocks;');
    const left = out.prepare('SELECT (SELECT COUNT(*) FROM playthroughs) + (SELECT COUNT(*) FROM unlocks) AS n').get() as { n: number };
    out.exec('VACUUM;');
    return left.n > 0;
  } finally {
    out.close();
  }
}

/**
 * 导出时不带原作摘录（23.10 第 3 条）：原作来的、还没改过的台词例句和文风例段拿掉。
 * 你改过的（不在 `_meta.canon.fields` 里了）是你自己写的，照样带。
 */
export function stripCanonQuotes(rel: string, data: Uint8Array): Uint8Array {
  const field = /^characters\/[^/]+\/character\.json$/.test(rel) ? 'speech.examples' : rel === 'style/style.json' ? 'prose.samples' : null;
  if (!field) return data;
  const raw = parseJson(data) as { _meta?: { canon?: { fields?: string[] } }; speech?: { examples?: unknown }; prose?: { samples?: unknown } } | null;
  if (!raw || typeof raw !== 'object' || !raw._meta?.canon?.fields?.includes(field)) return data;
  if (field === 'speech.examples' && raw.speech) raw.speech.examples = [];
  if (field === 'prose.samples' && raw.prose) raw.prose.samples = [];
  return Buffer.from(`${JSON.stringify(raw, null, 2)}\n`);
}

export interface ExportResult {
  file: string;
  /** 包里的文件数（不算 export.json）。 */
  files: number;
  bytes: number;
}

/** 把世界目录导出成 .advworld。先写到 <file>.part，写完再改名。 */
export async function exportWorldPackage(o: {
  worldDir: string;
  manifest: WorldManifest;
  parts: ExportParts;
  file: string;
  appVersion: string;
  /** 临时文件放哪（play.db 的副本）。 */
  tmpDir: string;
}): Promise<ExportResult> {
  const rels = await walk(o.worldDir);
  const kindOf = new Map<string, PackageFileKind>();
  for (const rel of rels) {
    const kind = classifyFile(rel);
    if (kind && wanted(kind, o.parts)) kindOf.set(rel, kind);
  }
  const keep = (file: string) => kindOf.has(file);
  const part = `${o.file}.part`;
  const zip = await ZipWriter.create(part);
  const hashes: Record<string, string> = {};
  let dbCopy: string | null = null;
  try {
    for (const [rel, kind] of kindOf) {
      if (kind === 'db') continue;
      let data: Uint8Array = await fs.readFile(path.join(o.worldDir, ...rel.split('/')));
      if (rel === 'assets/index.json') {
        const raw = tryMigrate(parseJson(data));
        const index = raw.ok ? AssetIndex.safeParse(raw.data) : null;
        if (index?.success) data = Buffer.from(`${JSON.stringify(stripAssetIndex(index.data, keep), null, 2)}\n`);
      }
      if (rel === 'assets/settings.json') data = stripLocalSettings(data);
      if (!o.parts.quotes && o.manifest.fanfic) data = stripCanonQuotes(rel, data);
      hashes[rel] = sha256(data);
      await zip.add(rel, data, { compress: kind !== 'images' && kind !== 'bgm' && kind !== 'voice' });
    }
    if (kindOf.has('playthroughs/play.db')) {
      await fs.mkdir(o.tmpDir, { recursive: true });
      dbCopy = path.join(o.tmpDir, `export-${randomBytes(6).toString('hex')}.db`);
      if (snapshotPlayDb(path.join(o.worldDir, 'playthroughs', 'play.db'), dbCopy, o.parts)) {
        const data = await fs.readFile(dbCopy);
        hashes['playthroughs/play.db'] = sha256(data);
        await zip.add('playthroughs/play.db', data);
      }
    }
    const manifest: ExportManifest = {
      format: WORLD_PACKAGE_FORMAT,
      version: WORLD_PACKAGE_VERSION,
      worldFormatVersion: o.manifest.formatVersion ?? FORMAT_VERSION,
      appVersion: o.appVersion,
      exportedAt: new Date().toISOString(),
      world: { id: o.manifest.id, title: o.manifest.title },
      parts: o.parts,
      files: hashes,
    };
    await zip.add('export.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
    await zip.close();
    const { size } = await fs.stat(part);
    await fs.rename(part, o.file);
    return { file: o.file, files: Object.keys(hashes).length, bytes: size };
  } catch (err) {
    await zip.abort();
    await fs.rm(part, { force: true });
    throw err;
  } finally {
    if (dbCopy) await fs.rm(dbCopy, { force: true }).catch(() => {});
  }
}

// ───────────── 导入 ─────────────

export interface ImportLimits {
  maxBytes: number;
  maxFiles: number;
}

/** 打开一个包看一眼（还没导入）。 */
export interface PackageInfo {
  id: string;
  title: string;
  /** 包里带了哪些部分（看实际的文件）。 */
  parts: ExportParts;
  /** 世界格式里的文件数。 */
  files: number;
  /** 解压以后多大。 */
  bytes: number;
  /** export.json 里写的；手工打的 zip 没有。 */
  appVersion: string | null;
  exportedAt: string | null;
  /** 不导入的文件（世界格式里没有的）。 */
  skipped: string[];
  /** 同人世界（才有"原作摘录"这一部分）。 */
  fanfic: boolean;
}

interface Picked {
  entry: ZipEntry;
  rel: string;
  kind: PackageFileKind;
}

/** 一个打开的 .advworld 包。 */
export class WorldPackage {
  private readonly zip: ZipReader;
  private readonly picked: Picked[];
  private readonly exportManifest: ExportManifest | null;
  readonly manifest: WorldManifest;
  readonly info: PackageInfo;

  private constructor(zip: ZipReader, picked: Picked[], exportManifest: ExportManifest | null, manifest: WorldManifest, info: PackageInfo) {
    this.zip = zip;
    this.picked = picked;
    this.exportManifest = exportManifest;
    this.manifest = manifest;
    this.info = info;
  }

  /** 打开、检查路径和上限、读出 world.json。不安全的包直接报错。 */
  static async open(file: string, limits: ImportLimits): Promise<WorldPackage> {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) throw new Error('找不到这个文件');
    let zip: ZipReader;
    try {
      zip = await ZipReader.open(file);
    } catch (err) {
      throw new Error(`读不了这个包：${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const files = zip.entries.filter((e) => !e.isDir || e.isSymlink);
      if (files.length > limits.maxFiles) throw new Error(`包里的文件太多了（${files.length} 个，上限 ${limits.maxFiles} 个，可以在设置里改）`);
      const total = files.reduce((a, e) => a + e.size, 0);
      if (total > limits.maxBytes) throw new Error(`包解压以后太大了（${mb(total)}，上限 ${mb(limits.maxBytes)}，可以在设置里改）`);
      for (const e of zip.entries) {
        if (e.isSymlink) throw new Error(`包里有符号链接（${e.name}），不安全，不导入`);
        if (e.encrypted) throw new Error('包里有加密的文件，不支持');
        if (!e.isDir && !safeRel(e.name)) throw new Error(`包里有不安全的路径（${e.name.slice(0, 80)}），不导入`);
      }
      // 世界在根目录，或者在唯一的一层文件夹里（自己把世界文件夹压缩成 zip 的时候）
      let prefix = '';
      if (!files.some((e) => e.name === 'world.json')) {
        const tops = new Set(files.map((e) => e.name.split('/')[0]));
        const top = [...tops][0];
        if (tops.size === 1 && top && files.some((e) => e.name === `${top}/world.json`)) prefix = `${top}/`;
        else throw new Error('这个包里没有 world.json，不是世界包');
      }
      const picked: Picked[] = [];
      const skipped: string[] = [];
      const seen = new Set<string>();
      let exportEntry: ZipEntry | null = null;
      for (const e of files) {
        if (!e.name.startsWith(prefix)) {
          skipped.push(e.name);
          continue;
        }
        const rel = e.name.slice(prefix.length);
        if (rel === 'export.json') {
          exportEntry = e;
          continue;
        }
        const kind = classifyFile(rel);
        // Windows 上不分大小写：同名的只要第一个
        if (!kind || seen.has(rel.toLowerCase())) {
          skipped.push(rel);
          continue;
        }
        seen.add(rel.toLowerCase());
        picked.push({ entry: e, rel, kind });
      }
      let exportManifest: ExportManifest | null = null;
      if (exportEntry) {
        const r = ExportManifest.safeParse(parseJson(await zip.read(exportEntry).catch(() => Buffer.alloc(0))));
        if (r.success) exportManifest = r.data;
      }
      const worldEntry = picked.find((p) => p.rel === 'world.json')?.entry as ZipEntry;
      const raw = tryMigrate(parseJson(await zip.read(worldEntry)));
      if (!raw.ok) throw new Error(`包里的 world.json 读不懂：${raw.error}`);
      const m = WorldManifest.safeParse(raw.data);
      if (!m.success) throw new Error('包里的 world.json 格式不对，不是世界包');
      const has = (k: PackageFileKind) => picked.some((p) => p.kind === k);
      const parts: ExportParts = {
        images: has('images'),
        bgm: has('bgm'),
        voice: has('voice'),
        playthroughs: has('db') && (exportManifest ? exportManifest.parts.playthroughs : true),
        progress: has('db') && (exportManifest ? exportManifest.parts.progress : true),
        history: has('history'),
        quotes: exportManifest ? exportManifest.parts.quotes : true,
      };
      const info: PackageInfo = {
        id: m.data.id,
        title: m.data.title,
        parts,
        files: picked.length,
        bytes: picked.reduce((a, p) => a + p.entry.size, 0),
        appVersion: exportManifest?.appVersion ?? null,
        exportedAt: exportManifest?.exportedAt ?? null,
        skipped,
        fanfic: !!m.data.fanfic,
      };
      return new WorldPackage(zip, picked, exportManifest, m.data, info);
    } catch (err) {
      await zip.close();
      throw err;
    }
  }

  /**
   * 解压到 dir（必须是空的新目录）：每个文件读出来先校验，校验不过的不写、记进 problems。
   * world.json 的 id 换成 id。
   */
  /** 解压到 dir：world.json 里的 id 换成 id，给了 title 也换掉名字。 */
  async extractTo(dir: string, id: string, title?: string): Promise<{ problems: string[] }> {
    const problems: string[] = [];
    const hashes = this.exportManifest?.files ?? null;
    for (const p of this.picked) {
      let data: Buffer;
      try {
        data = await this.zip.read(p.entry);
      } catch (err) {
        problems.push(`${p.rel}：${err instanceof Error ? err.message : String(err)}，没有导入`);
        continue;
      }
      if (hashes && hashes[p.rel] && hashes[p.rel] !== sha256(data)) problems.push(`${p.rel}：和导出时不一样（包可能被改过）`);
      const bad = p.rel === 'world.json' ? null : validate(p.rel, p.kind, data);
      if (bad) {
        problems.push(`${p.rel}：${bad}，没有导入`);
        continue;
      }
      if (p.rel === 'world.json') data = Buffer.from(`${JSON.stringify({ ...this.manifest, id, ...(title ? { title } : {}) }, null, 2)}\n`);
      const out = path.join(dir, ...p.rel.split('/'));
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, data, { flag: 'wx' });
      if (p.kind === 'db') {
        const err = checkPlayDb(out);
        if (err) {
          await fs.rm(out, { force: true });
          problems.push(`${p.rel}：${err}，没有导入`);
        }
      }
    }
    return { problems };
  }

  /** 包里带了这个文件吗。 */
  has(rel: string): boolean {
    return this.picked.some((p) => p.rel === rel);
  }

  async close(): Promise<void> {
    await this.zip.close();
  }
}

const mb = (n: number) => (n >= 1024 * 1024 * 1024 ? `${(n / 1024 / 1024 / 1024).toFixed(1)} GB` : `${Math.ceil(n / 1024 / 1024)} MB`);

/** migrate 读不懂（不是对象、来自更新版本的应用）时返回出错原因。 */
function tryMigrate(raw: unknown): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  try {
    return { ok: true, data: migrate(raw) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function parseJson(b: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b));
  } catch {
    return undefined;
  }
}

/** 校验一个文件：返回问题，没问题为 null。 */
function validate(rel: string, kind: PackageFileKind, data: Uint8Array): string | null {
  if (kind === 'images') return sniffImage(data) ? null : '不是图片';
  if (kind === 'bgm' || kind === 'voice') {
    const adts = data.length >= 2 && data[0] === 0xff && ((data[1] as number) & 0xf0) === 0xf0;
    return sniffAudio(data) || adts ? null : '不是音频';
  }
  if (kind === 'db') {
    return Buffer.from(data.subarray(0, 16)).toString('latin1') === 'SQLite format 3\0' ? null : '不是周目数据库';
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return '不是 UTF-8 文本';
  }
  // 历史版本读的时候再校验（读不懂的显示原文）
  if (kind === 'history') return null;
  const content = contentOf(rel);
  if (content === 'text' || !content) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return '不是 JSON';
  }
  const migrated = tryMigrate(raw);
  if (!migrated.ok) return migrated.error;
  // 素材设置文件里多一个 formatVersion
  const body = rel === 'assets/settings.json' ? (({ formatVersion: _v, ...rest }) => rest)(migrated.data) : migrated.data;
  const r = content.safeParse(body);
  return r.success ? null : `格式不对（${r.error.issues[0]?.path.join('.') || '整个文件'}：${r.error.issues[0]?.message ?? ''}）`;
}

/** 解压出来的 play.db 能不能用：能打开、表都在、完整性检查通过。 */
function checkPlayDb(file: string): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file);
    const ok = db.prepare('PRAGMA quick_check').get() as Record<string, unknown>;
    if (Object.values(ok)[0] !== 'ok') return '周目数据库坏了';
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
    if (!tables.has('playthroughs') || !tables.has('events')) return '不是周目数据库';
    return null;
  } catch {
    return '周目数据库打不开';
  } finally {
    db?.close();
  }
}

// ───────────── 覆盖原来的世界 ─────────────

/** 内容文件（有历史版本的那些）：覆盖之前不一样的旧版本存进历史。 */
export async function snapshotReplaced(oldDir: string, newDir: string, historyLimit: number): Promise<number> {
  let n = 0;
  for (const rel of await walk(oldDir)) {
    if (classifyFile(rel) !== 'world' || NO_HISTORY.has(rel)) continue;
    const old = await fs.readFile(path.join(oldDir, ...rel.split('/')), 'utf8');
    const next = await fs.readFile(path.join(newDir, ...rel.split('/')), 'utf8').catch(() => null);
    if (next === old) continue;
    await addHistory(newDir, rel, old, 'import', historyLimit);
    n++;
  }
  return n;
}

/**
 * 覆盖时包里没带的素材（图片、音乐、语音缓存）：原来世界里的文件留下，登记也接过来（包里同一个槽有自己的文件就用包里的）。
 * kinds 是包里没带的部分。
 */
export async function keepMedia(oldDir: string, newDir: string, kinds: ReadonlySet<PackageFileKind>): Promise<void> {
  if (!kinds.size) return;
  const kept = new Set<string>();
  for (const rel of await walk(oldDir)) {
    const kind = classifyFile(rel);
    if (!kind || !kinds.has(kind)) continue;
    const to = path.join(newDir, ...rel.split('/'));
    if (await fs.stat(to).catch(() => null)) continue;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(path.join(oldDir, ...rel.split('/')), to);
    kept.add(rel);
  }
  if (!kept.size) return;
  const read = async (dir: string) => {
    const raw = await fs.readFile(path.join(dir, 'assets', 'index.json'), 'utf8').catch(() => null);
    const m = raw === null ? null : tryMigrate(parseJson(Buffer.from(raw)));
    const r = m?.ok ? AssetIndex.safeParse(m.data) : null;
    return r?.success ? r.data : null;
  };
  const oldIndex = await read(oldDir);
  if (!oldIndex) return;
  const next = (await read(newDir)) ?? AssetIndex.parse({});
  const has = (f: string | undefined) => !!f && kept.has(f);
  for (const [id, r] of Object.entries(oldIndex.slots)) {
    if (!has(r.file) || next.slots[id]?.file) continue;
    const mine = next.slots[id];
    next.slots[id] = {
      ...r,
      ...(mine?.prompt !== undefined ? { prompt: mine.prompt } : {}),
      ...(r.rawFile && !has(r.rawFile) ? { rawFile: undefined } : {}),
      history: r.history.filter((h) => has(h.file)),
    };
  }
  await fs.mkdir(path.join(newDir, 'assets'), { recursive: true });
  await fs.writeFile(path.join(newDir, 'assets', 'index.json'), `${JSON.stringify(AssetIndex.parse(next), null, 2)}\n`);
}
