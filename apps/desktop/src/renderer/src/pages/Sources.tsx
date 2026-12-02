/**
 * 原作库（M6 第 2 步，docs/ARCHITECTURE.md 23.2）：侧栏的「原作」页，和一部原作的页面（章节、原文、改章节）。
 */
import type { SourceChapterOp, SourceDetail, SourceIndexView, SourceSummary } from '@auto-adv/engine/api';
import { SOURCE_KIND_LABELS, type SourceChapter } from '@auto-adv/schema';
import { BookPlus, ClipboardPaste, Eye, EyeOff, FilePlus2, Merge, Pencil, RotateCcw, Scissors, Search, WandSparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PeopleTab, ReadTab, readLine, ThingsTab, TimelineTab, useSourceRead } from '../components/source-read.tsx';
import { StyleTab } from '../components/source-style.tsx';
import { formatChars, KIND_TONE, SourceImportDialog, type SourceImportMode, SourceMetaDialog, SourceSpine } from '../components/sources.tsx';
import { Badge, Button, Card, ConfirmButton, Empty, Input, PageHeader, Segmented, Spinner, useToast } from '../components/ui.tsx';
import { engine, errorMessage, onConnectionChange } from '../lib/engine.ts';
import { useRouter } from '../lib/router.tsx';
import { useCrumb } from '../lib/shell.tsx';
import { ago } from './Home.tsx';

type Dialog = { mode: SourceImportMode; files?: string[]; sourceId?: string };

// ───────────── 原作库 ─────────────

export function SourcesPage() {
  const { navigate } = useRouter();
  const toast = useToast();
  const [list, setList] = useState<SourceSummary[] | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const load = useCallback(() => {
    engine
      .call('listSources')
      .then(setList)
      .catch((err) => toast('err', errorMessage(err)));
  }, [toast]);
  useEffect(() => {
    load();
    return onConnectionChange((c) => c && load());
  }, [load]);

  const pick = async () => {
    const files = await window.autoAdv?.pickSources('选择原作的文件（可以几个，按顺序接起来）');
    if (files?.length) setDialog({ mode: 'files', files });
  };

  return (
    <div className="flex h-full flex-col" data-testid="sources">
      <PageHeader
        title="原作"
        subtitle="同人用的原作：小说、设定资料，或者只写一个作品名。一部原作可以建好几个世界，只读一次。"
        actions={
          <>
            <Button variant="ghost" onClick={() => setDialog({ mode: 'name' })} data-testid="source-new-name">
              只写作品名
            </Button>
            <Button variant="ghost" onClick={() => setDialog({ mode: 'paste' })} data-testid="source-new-paste">
              <ClipboardPaste className="size-4" strokeWidth={1.7} />
              贴一段文字
            </Button>
            <Button variant="primary" onClick={() => void pick()} data-testid="source-import">
              <BookPlus className="size-4" strokeWidth={1.8} />
              导入文件
            </Button>
          </>
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-8 pb-10">
          {list === null ? (
            <Spinner />
          ) : list.length === 0 ? (
            <Empty title="原作库还是空的">
              导入 txt、epub、Markdown 或者 HTML（直接拖进窗口也行），贴一段设定资料，或者只写一个作品名。导入只在本地整理和分章，不调模型。
            </Empty>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3" data-testid="source-list">
              {list.map((s) => (
                <button key={s.id} type="button" className="source-card press" onClick={() => navigate({ page: 'source', sourceId: s.id })} data-testid="source-card" data-title={s.title}>
                  <SourceSpine source={s} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[15px] font-semibold">{s.title}</span>
                      <Badge tone={KIND_TONE[s.kind]}>{SOURCE_KIND_LABELS[s.kind]}</Badge>
                    </div>
                    {s.author && <div className="mt-0.5 truncate text-xs text-muted">{s.author}</div>}
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-faint">
                      {s.kind === 'name' ? (
                        <span className="truncate">{s.note || '凭 AI 的记忆写，可能不准'}</span>
                      ) : (
                        <>
                          <span>{formatChars(s.chars)}</span>
                          <span>
                            {s.chapters} 章{s.volumes ? ` · ${s.volumes} 卷` : ''}
                          </span>
                          {s.files > 1 && <span>{s.files} 个文件</span>}
                        </>
                      )}
                      {s.read.done > 0 && (
                        <span className={s.read.done >= s.read.total ? 'text-ok' : undefined} data-testid="source-card-read">
                          {readLine(s.read, s.kind)}
                        </span>
                      )}
                      <span>{ago(Date.parse(s.updatedAt))}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {dialog && (
        <SourceImportDialog
          key={`${dialog.mode}:${dialog.files?.join('|') ?? ''}`}
          mode={dialog.mode}
          files={dialog.files}
          onClose={() => setDialog(null)}
          onImported={(d) => navigate({ page: 'source', sourceId: d.manifest.id })}
        />
      )}
    </div>
  );
}

// ───────────── 一部原作 ─────────────

const shortChars = (n: number) => (n >= 10_000 ? `${(n / 10_000).toFixed(1)}万` : n.toLocaleString('zh-CN'));

type SourceTab = 'chapters' | 'people' | 'things' | 'timeline' | 'style' | 'read';

export function SourcePage({ sourceId, initialChapter }: { sourceId: string; initialChapter?: string }) {
  const { navigate } = useRouter();
  const toast = useToast();
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(initialChapter ?? null);
  const [focusAt, setFocusAt] = useState<{ at: number; n: number } | null>(null);
  const [tab, setTab] = useState<SourceTab | null>(initialChapter ? 'chapters' : null);
  const [person, setPerson] = useState<string | null>(null);
  const [idx, setIdx] = useState<SourceIndexView | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [meta, setMeta] = useState(false);
  const read = useSourceRead(sourceId);
  useCrumb(detail?.manifest.title);

  const load = useCallback(() => {
    engine
      .call('getSource', { id: sourceId })
      .then((d) => {
        setDetail(d);
        setError(null);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [sourceId]);
  useEffect(load, [load]);

  // 默认的标签：只有作品名的没有章节，先看读取
  useEffect(() => {
    if (detail && !tab) setTab(detail.manifest.kind === 'name' ? 'read' : 'chapters');
  }, [detail, tab]);

  // 读完一次（或者停下）：章节、索引都重新取
  const idle = read?.state === 'idle';
  const readKey = idle ? `${read?.last?.finishedAt ?? ''}|${read?.done ?? 0}|${detail?.manifest.updatedAt ?? ''}` : 'running';
  // biome-ignore lint/correctness/useExhaustiveDependencies: 读完一次重新取
  useEffect(() => {
    if (readKey !== 'running') load();
  }, [readKey]);
  const indexTab = tab === 'people' || tab === 'things' || tab === 'timeline';
  // biome-ignore lint/correctness/useExhaustiveDependencies: 看 readKey
  useEffect(() => {
    if (!indexTab || (readKey === 'running' && idx)) return;
    let live = true;
    engine
      .call('getSourceIndex', { sourceId })
      .then((v) => live && setIdx(v))
      .catch((err) => live && toast('err', errorMessage(err)));
    return () => {
      live = false;
    };
  }, [sourceId, indexTab, readKey]);

  const openChapter = useCallback((chapter: string, at?: number) => {
    setSelected(chapter);
    setFocusAt(at === undefined ? null : { at, n: Date.now() });
    setTab('chapters');
  }, []);
  const openPerson = useCallback((id: string) => {
    setPerson(id);
    setTab('people');
  }, []);

  // 默认选第一个不跳过的章节；选中的被合并掉了就选它前面那一章。还没取到章节时不动（从出处点进来的那一章要留着）
  const chapters = detail?.chapters ?? [];
  useEffect(() => {
    if (!detail) return;
    if (!chapters.length) return setSelected(null);
    setSelected((cur) => {
      if (cur && chapters.some((c) => c.id === cur)) return cur;
      return (chapters.find((c) => !c.skip) ?? chapters[0])?.id ?? null;
    });
  }, [chapters]);

  const apply = async (op: SourceChapterOp, done?: string) => {
    try {
      const d = await engine.call('editSourceChapters', { id: sourceId, op });
      setDetail(d);
      if (done) toast('ok', done);
      return d;
    } catch (err) {
      toast('err', errorMessage(err));
      return null;
    }
  };

  const remove = async () => {
    try {
      await engine.call('deleteSource', { id: sourceId });
      toast('ok', `已删除「${detail?.manifest.title ?? ''}」`);
      navigate({ page: 'sources' });
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };

  const addFiles = async () => {
    const files = await window.autoAdv?.pickSources('选择要接在后面的文件');
    if (files?.length) setDialog({ mode: 'files', files, sourceId });
  };

  if (error) {
    return (
      <div className="p-8">
        <Empty title="打不开这部原作">{error}</Empty>
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="p-8">
        <Spinner />
      </div>
    );
  }
  const s = detail.summary;
  const m = detail.manifest;
  const subtitle = [
    m.author,
    SOURCE_KIND_LABELS[m.kind],
    s.chars ? formatChars(s.chars) : '',
    s.chapters ? `${s.chapters} 章${s.skipped ? `（跳过 ${s.skipped} 章）` : ''}` : '',
    detail.chunks.count ? `读的时候切成 ${detail.chunks.count} 块` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const progress = read ? { done: read.done, total: read.total } : s.read;
  const reading = !!read && read.state !== 'idle';
  const name = m.kind === 'name';
  const counts = idx ? { people: idx.people.length, things: idx.places.length + idx.terms.length, timeline: idx.events.length } : null;

  return (
    <div className="flex h-full flex-col" data-testid="source-page">
      <PageHeader
        title={m.title}
        subtitle={
          <>
            <span data-testid="source-subtitle">{subtitle}</span>
            {progress.total > 0 && <span className="text-faint"> · {reading ? '正在读' : readLine(progress, m.kind)}</span>}
          </>
        }
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate({ page: 'sources' })}>
              返回
            </Button>
            <Button variant="ghost" onClick={() => setMeta(true)} data-testid="source-edit-meta">
              原作信息
            </Button>
            {progress.done > 0 && !reading && (
              <Button variant="primary" onClick={() => navigate({ page: 'create', source: sourceId })} data-testid="source-fanfic">
                <WandSparkles className="size-4" strokeWidth={1.8} />
                建同人世界
              </Button>
            )}
            <Button variant="ghost" onClick={() => void addFiles()} data-testid="source-add">
              <FilePlus2 className="size-4" strokeWidth={1.7} />
              加文件
            </Button>
            <Button variant="ghost" onClick={() => setDialog({ mode: 'paste', sourceId })} data-testid="source-add-paste">
              <ClipboardPaste className="size-4" strokeWidth={1.7} />
              贴一段
            </Button>
            <ConfirmButton size="md" variant="ghost" onConfirm={() => void remove()} confirmText="确认删除？" testId="source-delete">
              删除原作
            </ConfirmButton>
          </>
        }
      />
      {name && (
        <div className="px-8 pb-3">
          <div className="panel flex items-center gap-4 rounded-2xl px-5 py-3.5" data-testid="source-name-only">
            <SourceSpine source={s} className="scale-75" />
            <div className="min-w-0">
              <div className="text-sm font-medium">只有作品名，没有正文</div>
              <p className="mt-0.5 text-xs leading-relaxed text-faint">
                凭 AI 对这部作品的记忆来写，可能记错，也可能混进别的作品。{m.note ? `说明：${m.note}。` : ''}有原文的话「加文件」或者「贴一段」，就能照着原文读。
              </p>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center gap-3 px-8 pb-4">
        <Segmented
          value={tab ?? 'chapters'}
          onChange={setTab}
          testIdPrefix="source-tab"
          items={[
            ...(name ? [] : [{ value: 'chapters' as const, label: `章节 ${s.chapters || ''}` }]),
            { value: 'people' as const, label: `人物${counts?.people ? ` ${counts.people}` : ''}` },
            { value: 'things' as const, label: `地点和术语${counts?.things ? ` ${counts.things}` : ''}` },
            { value: 'timeline' as const, label: `时间线${counts?.timeline ? ` ${counts.timeline}` : ''}` },
            ...(name ? [] : [{ value: 'style' as const, label: '文风' }]),
            {
              value: 'read' as const,
              label: (
                <span className="inline-flex items-center gap-1.5">
                  {reading && <Spinner className="size-2.5 text-accent" />}
                  读取
                  {progress.total > 0 && (
                    <span className="text-faint tabular-nums" data-testid="source-read-count">
                      {progress.done}/{progress.total}
                    </span>
                  )}
                </span>
              ),
            },
          ]}
        />
        {tab !== 'read' && tab !== 'style' && progress.done < progress.total && !reading && (
          <button type="button" className="text-xs text-faint hover:text-accent-strong" onClick={() => setTab('read')}>
            {progress.done ? `还有 ${progress.total - progress.done} 块没读` : '还没读：人物、时间线要读过才有'}
          </button>
        )}
      </div>
      {tab === 'chapters' && !name && (
        <div className="flex min-h-0 flex-1 gap-4 px-8 pb-6">
          <ChapterList
            detail={detail}
            selected={selected}
            onSelect={(id) => {
              setSelected(id);
              setFocusAt(null);
            }}
            onToggleSkip={(c) => void apply({ kind: 'skip', chapterIds: [c.id], skip: !c.skip })}
            onRenameVolume={(from, to) => void apply({ kind: 'renameVolume', from, to }, '已改卷名')}
            onReset={() => void apply({ kind: 'reset' }, '已按自动认出来的样子重新分章')}
          />
          {selected && (
            <ChapterReader
              key={selected}
              sourceId={sourceId}
              detail={detail}
              chapterId={selected}
              focusAt={focusAt}
              apply={apply}
              onSelect={setSelected}
            />
          )}
        </div>
      )}
      {tab === 'read' && <ReadTab sourceId={sourceId} detail={detail} view={read} onOpenChapter={openChapter} />}
      {tab === 'style' && !name && <StyleTab sourceId={sourceId} detail={detail} readKey={readKey} onOpenChapter={openChapter} onRead={() => setTab('read')} />}
      {indexTab &&
        (!idx ? (
          <div className="px-8">
            <Spinner />
          </div>
        ) : tab === 'people' ? (
          <PeopleTab sourceId={sourceId} detail={detail} idx={idx} onIdx={setIdx} selected={person} onSelect={setPerson} onOpenChapter={openChapter} />
        ) : tab === 'things' ? (
          <ThingsTab detail={detail} idx={idx} onOpenChapter={openChapter} />
        ) : (
          <TimelineTab detail={detail} idx={idx} onOpenChapter={openChapter} onOpenPerson={openPerson} />
        ))}
      {dialog && (
        <SourceImportDialog
          key={`${dialog.mode}:${dialog.files?.join('|') ?? ''}`}
          mode={dialog.mode}
          files={dialog.files}
          sourceId={dialog.sourceId}
          onClose={() => setDialog(null)}
          onImported={setDetail}
        />
      )}
      {meta && <SourceMetaDialog detail={detail} onClose={() => setMeta(false)} onSaved={setDetail} />}
    </div>
  );
}

function ChapterList({
  detail,
  selected,
  onSelect,
  onToggleSkip,
  onRenameVolume,
  onReset,
}: {
  detail: SourceDetail;
  selected: string | null;
  onSelect: (id: string) => void;
  onToggleSkip: (c: SourceChapter) => void;
  onRenameVolume: (from: string, to: string) => void;
  onReset: () => void;
}) {
  const [query, setQuery] = useState('');
  const [volume, setVolume] = useState<{ from: string; to: string } | null>(null);
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => detail.chapters.map((c, i) => ({ c, i })).filter(({ c }) => !q || c.title.toLowerCase().includes(q)), [detail.chapters, q]);
  const list = useRef<HTMLDivElement>(null);
  // 选中的章节滚进视野
  useEffect(() => {
    list.current?.querySelector('[data-on="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  let lastVolume = '';
  return (
    <Card className="flex w-[320px] shrink-0 flex-col overflow-hidden" data-testid="chapter-list">
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" strokeWidth={1.8} />
          <Input className="h-8 pl-8 text-xs" value={query} placeholder={`在 ${detail.chapters.length} 章里找`} onChange={(e) => setQuery(e.target.value)} data-testid="chapter-search" />
        </div>
        {detail.edited && (
          <ConfirmButton variant="ghost" onConfirm={onReset} confirmText="确认重来？" title="丢掉手改的章节，按导入时自动认出来的样子重新分" testId="chapter-reset">
            <RotateCcw className="size-3.5" strokeWidth={1.8} />
            重新认章节
          </ConfirmButton>
        )}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {rows.map(({ c, i }) => {
          const head = c.volume && c.volume !== lastVolume ? c.volume : null;
          lastVolume = c.volume;
          return (
            <div key={c.id}>
              {head && (
                <div className="ch-volume group flex items-center gap-1" data-testid="chapter-volume">
                  {volume?.from === head ? (
                    <form
                      className="flex w-full items-center gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (volume.to.trim() && volume.to.trim() !== head) onRenameVolume(head, volume.to);
                        setVolume(null);
                      }}
                    >
                      <Input autoFocus className="h-7 text-xs" value={volume.to} onChange={(e) => setVolume({ from: head, to: e.target.value })} data-testid="volume-name" />
                      <Button size="sm" variant="ghost" type="submit" data-testid="volume-save">
                        好
                      </Button>
                    </form>
                  ) : (
                    <>
                      <span className="truncate">{head}</span>
                      <button
                        type="button"
                        className="icon-btn size-6 opacity-0 group-hover:opacity-100"
                        title="改卷名"
                        aria-label="改卷名"
                        onClick={() => setVolume({ from: head, to: head })}
                        data-testid="volume-rename"
                      >
                        <Pencil className="size-3" strokeWidth={1.8} />
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="group relative">
                <button
                  type="button"
                  className="ch-row"
                  data-on={selected === c.id}
                  data-skip={c.skip}
                  onClick={() => onSelect(c.id)}
                  data-testid="chapter-row"
                  data-title={c.title}
                >
                  <span className="w-7 shrink-0 text-right text-[11px] text-faint tabular-nums">{i + 1}</span>
                  <span className="ch-title min-w-0 flex-1 truncate text-[13px]">{c.title}</span>
                  {c.role === 'reference' && <Badge>设定</Badge>}
                  <span className="shrink-0 text-[11px] text-faint tabular-nums group-hover:invisible">{shortChars(c.end - c.start)}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn absolute top-1/2 right-1.5 size-6 -translate-y-1/2 opacity-0 group-hover:opacity-100"
                  title={c.skip ? '不跳过' : '跳过这一章（以后不读）'}
                  aria-label={c.skip ? '不跳过' : '跳过这一章'}
                  onClick={() => onToggleSkip(c)}
                  data-testid="chapter-skip-toggle"
                >
                  {c.skip ? <Eye className="size-3.5" strokeWidth={1.8} /> : <EyeOff className="size-3.5" strokeWidth={1.8} />}
                </button>
              </div>
            </div>
          );
        })}
        {!rows.length && <p className="px-3 py-6 text-center text-xs text-faint">没有名字里带「{query}」的章节</p>}
      </div>
      <p className="border-t border-line px-4 py-2.5 text-[11px] leading-relaxed text-faint">跳过的章节以后不读：作者的话、广告、重复的章节。</p>
    </Card>
  );
}

function ChapterReader({
  sourceId,
  detail,
  chapterId,
  focusAt,
  apply,
  onSelect,
}: {
  sourceId: string;
  detail: SourceDetail;
  chapterId: string;
  /** 打开时滚到原文的这个位置（人物的台词、时间线跳过来的）。 */
  focusAt?: { at: number; n: number } | null;
  apply: (op: SourceChapterOp, done?: string) => Promise<SourceDetail | null>;
  onSelect: (id: string) => void;
}) {
  const index = detail.chapters.findIndex((c) => c.id === chapterId);
  const chapter = detail.chapters[index];
  const next = detail.chapters[index + 1];
  const [text, setText] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [cut, setCut] = useState<{ at: number; title: string } | null>(null);
  const range = chapter ? `${chapter.start}:${chapter.end}` : '';

  // 章节的范围变了（合并、拆开）就重新读
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只看范围
  useEffect(() => {
    let live = true;
    setText(null);
    engine
      .call('getSourceChapter', { id: sourceId, chapterId })
      .then((r) => live && setText(r.text))
      .catch(() => live && setText(''));
    return () => {
      live = false;
    };
  }, [sourceId, chapterId, range]);

  const lines = useMemo(() => {
    if (text === null || !chapter) return [];
    const out: { at: number; line: string }[] = [];
    let at = chapter.start;
    for (const line of text.split('\n')) {
      out.push({ at, line });
      at += line.length + 1;
    }
    while (out.length && !out[out.length - 1]?.line) out.pop();
    return out;
  }, [text, chapter]);

  // 跳到原文的某个位置：滚过去，闪一下
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusAt || !lines.length) return;
    const hit = [...lines].reverse().find((l) => l.at <= focusAt.at && l.line);
    const el = hit && box.current?.querySelector<HTMLElement>(`.ch-line[data-at="${hit.at}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('ch-flash');
    void el.offsetWidth;
    el.classList.add('ch-flash');
  }, [focusAt, lines]);

  if (!chapter) return null;
  const mergeable = !!next && next.role === chapter.role;

  return (
    <Card className="flex min-w-0 flex-1 flex-col overflow-hidden" data-testid="chapter-reader">
      <div className="flex items-start gap-3 border-b border-line px-6 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          {rename !== null ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void apply({ kind: 'rename', chapterId, title: rename }).then((d) => d && setRename(null));
              }}
            >
              <Input autoFocus className="h-8" value={rename} maxLength={200} onChange={(e) => setRename(e.target.value)} data-testid="chapter-title-input" />
              <Button size="sm" variant="primary" type="submit" disabled={!rename.trim()} data-testid="chapter-title-save">
                保存
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRename(null)}>
                取消
              </Button>
            </form>
          ) : (
            <h2 className="truncate font-serif text-lg font-semibold" data-testid="chapter-title">
              {chapter.title}
            </h2>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-faint">
            <span>
              第 {index + 1} / {detail.chapters.length} 章
            </span>
            {chapter.volume && <span>{chapter.volume}</span>}
            <span>{formatChars(chapter.end - chapter.start)}</span>
            <span>{chapter.role === 'reference' ? '设定资料' : '正文'}</span>
            {chapter.auto && <span>按字数自动分的</span>}
            {chapter.skip && <Badge tone="warn">跳过</Badge>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setRename(chapter.title)} data-testid="chapter-rename">
            <Pencil className="size-3.5" strokeWidth={1.8} />
            改名
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!mergeable}
            title={!next ? '这是最后一章' : !mergeable ? '正文和设定资料不能合并' : `把「${next.title}」并进这一章`}
            onClick={() => void apply({ kind: 'merge', chapterId }, `已把「${next?.title ?? ''}」并进来`)}
            data-testid="chapter-merge"
          >
            <Merge className="size-3.5" strokeWidth={1.8} />
            和下一章合并
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void apply({ kind: 'skip', chapterIds: [chapterId], skip: !chapter.skip })} data-testid="chapter-skip">
            {chapter.skip ? <Eye className="size-3.5" strokeWidth={1.8} /> : <EyeOff className="size-3.5" strokeWidth={1.8} />}
            {chapter.skip ? '不跳过' : '跳过'}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {chapter.skip && <p className="mb-4 rounded-lg bg-warn/10 px-4 py-2.5 text-xs text-warn">这一章跳过了：以后抽取人物、设定时不读它。</p>}
        {text === null ? (
          <Spinner />
        ) : (
          <div ref={box} className="ch-text mx-auto max-w-[46em]" data-testid="chapter-text">
            {lines.map(({ at, line }, i) =>
              !line ? (
                <div key={at} className="ch-line-gap" />
              ) : (
                <div key={at}>
                  {cut?.at === at && (
                    <form
                      className="ch-cut flex items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void apply({ kind: 'split', chapterId, at, title: cut.title }, '已拆成两章').then((d) => {
                          if (!d) return;
                          setCut(null);
                          onSelect(`c${at}`);
                        });
                      }}
                      data-testid="chapter-cut"
                    >
                      <Scissors className="size-4 shrink-0 text-accent" strokeWidth={1.8} />
                      <span className="shrink-0 text-xs text-muted">从这一行开始新的一章，章名</span>
                      <Input autoFocus className="h-8 text-sm" value={cut.title} maxLength={200} onChange={(e) => setCut({ at, title: e.target.value })} data-testid="chapter-cut-title" />
                      <Button size="sm" variant="primary" type="submit" data-testid="chapter-cut-go">
                        拆开
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setCut(null)}>
                        取消
                      </Button>
                    </form>
                  )}
                  <div className="ch-line" data-at={at}>
                    {i > 0 && (
                      <button
                        type="button"
                        className="ch-split icon-btn"
                        title="从这一行开始新的一章"
                        aria-label="从这一行开始新的一章"
                        onClick={() => setCut({ at, title: line.slice(0, 40) })}
                        data-testid="chapter-split"
                      >
                        <Scissors className="size-3.5" strokeWidth={1.8} />
                      </button>
                    )}
                    {line}
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
