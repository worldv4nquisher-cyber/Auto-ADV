/**
 * 原作库（M6 第 2 步，docs/ARCHITECTURE.md 23.2）：导入原作的对话框（文件、贴一段文字、只写作品名）、
 * 改原作信息的对话框，和原作卡片上的书脊。
 */
import type { SourceDetail, SourceFileInfo, SourceSummary } from '@auto-adv/engine/api';
import { SOURCE_KIND_LABELS, type SourceRole, TEXT_ENCODING_LABELS, TEXT_ENCODINGS, type TextEncoding } from '@auto-adv/schema';
import { ArrowDown, ArrowUp, FileText, Plus, TriangleAlert, X } from 'lucide-react';
import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { engine, errorMessage } from '../lib/engine.ts';
import { Badge, Button, cx, Field, Input, Modal, Segmented, Select, Spinner, Textarea, useToast } from './ui.tsx';

/** 拖进窗口的文件里哪些交给原作导入。 */
export const SOURCE_FILE_RE = /\.(txt|epub|md|markdown|html?|xhtml)$/i;

const FORMAT_NAME: Record<string, string> = { txt: 'TXT', epub: 'EPUB', md: 'Markdown', html: 'HTML', paste: '贴的文字' };

const baseName = (file: string) => file.split(/[\\/]/).pop() ?? file;

/** 字数：不到一万写"3,214 字"，以上写"31.5 万字"。 */
export function formatChars(n: number): string {
  if (n < 10_000) return `${n.toLocaleString('zh-CN')} 字`;
  const w = n / 10_000;
  return `${w >= 100 ? Math.round(w) : w.toFixed(1)} 万字`;
}

/** 文件大小。 */
const formatSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** 原作卡片上的书脊：颜色跟着书名走，同一部原作每次都一样。 */
export function SourceSpine({ source, className }: { source: Pick<SourceSummary, 'id' | 'title' | 'kind'>; className?: string }) {
  let h = 0;
  for (const ch of source.title + source.id) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  const style = { '--spine-h': h } as CSSProperties;
  return (
    <div className={cx('source-spine', source.kind === 'name' && 'source-spine-ghost', className)} style={style} aria-hidden>
      <span>{source.title.slice(0, 1)}</span>
    </div>
  );
}

export const KIND_TONE = { novel: 'accent', reference: 'neutral', name: 'warn' } as const;

// ───────────── 导入 ─────────────

export type SourceImportMode = 'files' | 'paste' | 'name';

type Row = { file: string; info: SourceFileInfo | null; role: SourceRole; encoding?: TextEncoding };

/**
 * 导入原作。mode：files 选好的文件（可以几个，按顺序接起来）；paste 贴一段文字；name 只写作品名。
 * sourceId 给了就是接在这部原作后面（原作页上的「加文件」「贴一段」）。
 */
export function SourceImportDialog({
  mode,
  files: initial = [],
  sourceId: fixedSource,
  onClose,
  onImported,
}: {
  mode: SourceImportMode;
  files?: string[];
  sourceId?: string;
  onClose: () => void;
  onImported?: (d: SourceDetail) => void;
}) {
  const toast = useToast();
  const [rows, setRows] = useState<Row[]>(() => initial.map((file) => ({ file, info: null, role: 'story' })));
  const [sources, setSources] = useState<SourceSummary[] | null>(null);
  const [target, setTarget] = useState<'new' | 'existing'>(fixedSource ? 'existing' : 'new');
  const [sourceId, setSourceId] = useState(fixedSource ?? '');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const [pasteRole, setPasteRole] = useState<SourceRole>('reference');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    engine
      .call('listSources')
      .then(setSources)
      .catch(() => setSources([]));
  }, []);

  // 新加进来、换了编码的文件读一遍
  const pending = rows.filter((r) => !r.info).map((r) => r.file);
  const pendingKey = pending.join('|');
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在有没读过的文件时读
  useEffect(() => {
    if (!pending.length) return;
    let live = true;
    const enc = Object.fromEntries(rows.filter((r) => !r.info && r.encoding).map((r) => [r.file, r.encoding as TextEncoding]));
    engine
      .call('inspectSourceFiles', { files: pending, encodings: enc })
      .then((list) => {
        if (!live) return;
        setRows((cur) => cur.map((r) => ({ ...r, info: list.find((x) => x.file === r.file) ?? r.info })));
      })
      .catch((err) => live && setError(errorMessage(err)));
    return () => {
      live = false;
    };
  }, [pendingKey]);

  const ok = rows.filter((r) => r.info && !r.info.error);
  const first = ok[0]?.info;
  const isNew = target === 'new';
  const reading = rows.some((r) => !r.info);
  const others = (sources ?? []).filter((s) => s.kind !== 'name' || s.id === fixedSource);
  const targetName = (sources ?? []).find((s) => s.id === sourceId)?.title;

  const ready =
    !busy &&
    (isNew || !!sourceId) &&
    (mode === 'files' ? ok.length > 0 && !reading : mode === 'paste' ? !!text.trim() && (!!title.trim() || !isNew) : !!title.trim());

  const addFiles = async () => {
    const picked = await window.autoAdv?.pickSources('再选几个文件（接在后面）');
    if (!picked?.length) return;
    setRows((cur) => [...cur, ...picked.filter((f) => !cur.some((r) => r.file === f)).map((file) => ({ file, info: null, role: 'story' as const }))]);
  };
  const move = (i: number, d: -1 | 1) =>
    setRows((cur) => {
      const next = [...cur];
      const [x] = next.splice(i, 1);
      if (x) next.splice(i + d, 0, x);
      return next;
    });
  const patch = (file: string, p: Partial<Row>) => setRows((cur) => cur.map((r) => (r.file === file ? { ...r, ...p } : r)));

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const base = isNew
        ? { title: title.trim() || (mode === 'files' ? (first?.title ?? '') : ''), author: author.trim() || (mode === 'files' ? (first?.author ?? '') : ''), note: note.trim() }
        : { sourceId };
      const d = await engine.call('importSource', {
        ...base,
        ...(mode === 'files' ? { files: ok.map((r) => ({ file: r.file, role: r.role, ...(r.encoding ? { encoding: r.encoding } : {}) })) } : {}),
        ...(mode === 'paste' ? { text: { content: text, title: title.trim() || '贴进来的资料', role: pasteRole } } : {}),
      });
      const s = d.summary;
      toast(
        'ok',
        s.kind === 'name'
          ? `已加进原作库：「${s.title}」（只有作品名）`
          : `${isNew ? '已导入' : '已加进'}「${s.title}」：${formatChars(s.chars)}，${s.chapters} 章`,
      );
      onImported?.(d);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const heading = mode === 'files' ? '导入原作' : mode === 'paste' ? '贴一段文字' : '只写作品名';

  return (
    <Modal onClose={busy ? () => {} : onClose} testId="source-import-dialog" wide={mode !== 'name'}>
      <h2 className="text-base font-semibold">{heading}</h2>
      <p className="mt-1 text-xs leading-relaxed text-faint">
        {mode === 'files' && 'txt、epub、Markdown、HTML。几个文件按下面的顺序接起来（比如分卷的 txt，或者正文加设定集）。只在本地整理，不调模型。'}
        {mode === 'paste' && '设定资料、wiki 摘录这类：抽取时只要人物、地点、术语，不要时间线和台词。也可以当正文。'}
        {mode === 'name' &&
          '没有正文：以后建世界时凭 AI 对这部作品的记忆来写，可能记错，也可能混进别的作品。写清楚是哪一部、什么版本会好一些。'}
      </p>

      {mode === 'files' && (
        <div className="mt-4 grid gap-2" data-testid="source-files">
          {rows.map((r, i) => (
            <FileRow
              key={r.file}
              row={r}
              first={i === 0}
              last={i === rows.length - 1}
              onMove={(d) => move(i, d)}
              onRemove={() => setRows((cur) => cur.filter((x) => x.file !== r.file))}
              onRole={(role) => patch(r.file, { role })}
              onEncoding={(encoding) => patch(r.file, { encoding, info: null })}
            />
          ))}
          <button
            type="button"
            className="panel-dashed press flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs text-muted hover:text-fg"
            onClick={() => void addFiles()}
            data-testid="source-add-files"
          >
            <Plus className="size-3.5" strokeWidth={1.8} />
            再加文件
          </button>
        </div>
      )}

      {mode === 'paste' && (
        <div className="mt-4 grid gap-3">
          <Textarea
            rows={10}
            value={text}
            placeholder="把设定资料、人物介绍、wiki 摘录贴在这里"
            onChange={(e) => setText(e.target.value)}
            data-testid="source-paste-text"
          />
          <div className="flex items-center justify-between gap-3 text-xs text-faint">
            <span>{text.trim() ? formatChars(text.trim().length) : ''}</span>
            <Segmented
              size="sm"
              value={pasteRole}
              onChange={setPasteRole}
              items={[
                { value: 'reference', label: '设定资料' },
                { value: 'story', label: '正文' },
              ]}
              testIdPrefix="source-paste-role"
            />
          </div>
        </div>
      )}

      {(mode !== 'files' || rows.length > 0) && (
        <div className="mt-5 grid gap-4">
          {!fixedSource && mode !== 'name' && (
            <div className="grid gap-2">
              <div className="text-xs font-medium text-muted">放到</div>
              <Segmented
                size="sm"
                value={target}
                onChange={setTarget}
                items={[
                  { value: 'new', label: '新建一部原作' },
                  { value: 'existing', label: '接在已有的原作后面' },
                ]}
                testIdPrefix="source-target"
              />
              {target === 'existing' && (
                <Select value={sourceId} onChange={(e) => setSourceId(e.target.value)} data-testid="source-target-source">
                  <option value="">（选一部原作）</option>
                  {others.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          )}
          {fixedSource && targetName && <p className="text-xs text-faint">接在「{targetName}」后面。</p>}
          {(isNew || mode === 'paste') && (
            <div className="grid grid-cols-2 gap-4">
              <Field label={mode === 'paste' && !isNew ? '这段叫什么' : mode === 'name' ? '作品名' : '书名'}>
                <Input
                  value={title}
                  maxLength={200}
                  placeholder={mode === 'files' ? first?.title || '书名' : mode === 'paste' ? '比如：人物设定' : '比如：某部动画'}
                  onChange={(e) => setTitle(e.target.value)}
                  data-testid="source-title"
                />
              </Field>
              {isNew && (
                <Field label="作者">
                  <Input value={author} maxLength={200} placeholder={mode === 'files' ? first?.author || '可以不写' : '可以不写'} onChange={(e) => setAuthor(e.target.value)} data-testid="source-author" />
                </Field>
              )}
            </div>
          )}
          {isNew && (
            <Field label="说明" hint={mode === 'name' ? '比如「2019 年的 TV 动画」「原著小说第一部」。' : '可以不写。'}>
              {mode === 'name' ? (
                <Textarea rows={3} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} data-testid="source-note" />
              ) : (
                <Input value={note} maxLength={2000} placeholder="哪一部、什么版本" onChange={(e) => setNote(e.target.value)} data-testid="source-note" />
              )}
            </Field>
          )}
        </div>
      )}

      {error && (
        <p className="mt-4 rounded-lg bg-err/10 px-4 py-3 text-sm leading-relaxed text-err" data-testid="source-import-error">
          {error}
        </p>
      )}

      <div className="mt-5 flex items-center justify-end gap-2 border-t border-line pt-4">
        {mode === 'files' && rows.length > ok.length && !reading && (
          <span className="mr-auto text-xs text-faint">读不了的 {rows.length - ok.length} 个文件不导入</span>
        )}
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void go()} data-testid="source-import-go">
          {busy ? '正在整理' : mode === 'name' ? '加进原作库' : isNew ? '导入' : '接上去'}
        </Button>
      </div>
    </Modal>
  );
}

function FileRow({
  row,
  first,
  last,
  onMove,
  onRemove,
  onRole,
  onEncoding,
}: {
  row: Row;
  first: boolean;
  last: boolean;
  onMove: (d: -1 | 1) => void;
  onRemove: () => void;
  onRole: (r: SourceRole) => void;
  onEncoding: (e: TextEncoding) => void;
}) {
  const { info } = row;
  const name = info?.name ?? baseName(row.file);
  const textual = info?.format && info.format !== 'epub';
  return (
    <div className="panel-sunken rounded-xl p-3" data-testid="source-file" data-name={name}>
      <div className="flex items-start gap-3">
        <FileText className={cx('mt-0.5 size-4 shrink-0', info?.error ? 'text-err' : 'text-accent')} strokeWidth={1.7} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium" data-testid="source-file-name">
              {name}
            </span>
            {info?.format && <Badge>{FORMAT_NAME[info.format]}</Badge>}
            {info && !info.error && <span className="text-[11px] text-faint">{formatSize(info.size)}</span>}
          </div>
          {!info && (
            <div className="mt-1 flex items-center gap-2 text-xs text-muted">
              <Spinner /> 正在读
            </div>
          )}
          {info?.error && (
            <div className="mt-1 text-xs leading-relaxed text-err" data-testid="source-file-error">
              {info.error}
            </div>
          )}
          {info && !info.error && (
            <>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted" data-testid="source-file-stats">
                <span>{formatChars(info.chars)}</span>
                <span>
                  {info.chapters} 章{info.volumes ? ` · ${info.volumes} 卷` : ''}
                </span>
                {(info.title || info.author) && (
                  <span className="text-faint">
                    {info.title && `《${info.title}》`}
                    {info.author && ` ${info.author}`}
                  </span>
                )}
              </div>
              {info.titles.length > 0 && <div className="mt-0.5 truncate text-[11px] text-faint">{info.titles.join(' · ')}</div>}
              {info.garbled && (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-warn" data-testid="source-file-garbled">
                  <TriangleAlert className="size-3.5" strokeWidth={1.8} />
                  看起来像乱码：编码可能不对，换一个试试
                </div>
              )}
              {info.sample && (
                <div className="mt-2 rounded-lg bg-black/20 px-3 py-2">
                  <p className={cx('line-clamp-3 text-xs leading-relaxed whitespace-pre-line', info.garbled ? 'text-warn/80' : 'text-muted')} data-testid="source-file-sample">
                    {info.sample}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button type="button" className="icon-btn" disabled={first} title="往前挪" aria-label="往前挪" onClick={() => onMove(-1)} data-testid="source-file-up">
            <ArrowUp className="size-3.5" strokeWidth={1.8} />
          </button>
          <button type="button" className="icon-btn" disabled={last} title="往后挪" aria-label="往后挪" onClick={() => onMove(1)} data-testid="source-file-down">
            <ArrowDown className="size-3.5" strokeWidth={1.8} />
          </button>
          <button type="button" className="icon-btn" title="不导入这个文件" aria-label="不导入这个文件" onClick={onRemove} data-testid="source-file-remove">
            <X className="size-3.5" strokeWidth={1.8} />
          </button>
        </div>
      </div>
      {info && !info.error && (
        <div className="mt-2.5 flex flex-wrap items-center gap-3 pl-7">
          <Segmented
            size="sm"
            value={row.role}
            onChange={onRole}
            items={[
              { value: 'story', label: '正文' },
              { value: 'reference', label: '设定资料' },
            ]}
            testIdPrefix="source-file-role"
          />
          {textual && (
            <Select
              className="h-7 w-72 text-xs"
              value={row.encoding ?? info.encoding ?? 'utf-8'}
              onChange={(e) => onEncoding(e.target.value as TextEncoding)}
              aria-label="编码"
              data-testid="source-file-encoding"
            >
              {TEXT_ENCODINGS.map((e) => (
                <option key={e} value={e}>
                  {TEXT_ENCODING_LABELS[e]}
                  {e === info.detected ? ' · 自动认出' : ''}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────── 原作信息 ─────────────

/** 改书名、作者、说明。 */
export function SourceMetaDialog({ detail, onClose, onSaved }: { detail: SourceDetail; onClose: () => void; onSaved: (d: SourceDetail) => void }) {
  const toast = useToast();
  const m = detail.manifest;
  const [title, setTitle] = useState(m.title);
  const [author, setAuthor] = useState(m.author);
  const [note, setNote] = useState(m.note);
  const [busy, setBusy] = useState(false);
  const changed = useMemo(() => title.trim() !== m.title || author.trim() !== m.author || note.trim() !== m.note, [title, author, note, m]);
  const save = async () => {
    setBusy(true);
    try {
      const d = await engine.call('updateSource', { id: m.id, title, author, note });
      toast('ok', '已保存');
      onSaved(d);
      onClose();
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} testId="source-meta-dialog">
      <h2 className="text-base font-semibold">原作信息</h2>
      <p className="mt-1 text-xs text-faint">{SOURCE_KIND_LABELS[m.kind]}</p>
      <div className="mt-4 grid gap-4">
        <Field label={m.kind === 'name' ? '作品名' : '书名'}>
          <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-testid="source-meta-title" />
        </Field>
        <Field label="作者">
          <Input value={author} maxLength={200} onChange={(e) => setAuthor(e.target.value)} data-testid="source-meta-author" />
        </Field>
        <Field label="说明" hint="哪一部、什么版本。只有作品名时，AI 靠它认出是哪一部。">
          <Textarea rows={3} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} data-testid="source-meta-note" />
        </Field>
      </div>
      <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button variant="primary" loading={busy} disabled={!changed || !title.trim()} onClick={() => void save()} data-testid="source-meta-save">
          保存
        </Button>
      </div>
    </Modal>
  );
}
