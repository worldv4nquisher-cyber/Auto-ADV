/**
 * 原作标注（M6 第 5 步，docs/ARCHITECTURE.md 23.4）：编辑器里原作来的内容带的「原作」「原作改编」标记、出处，
 * 按来历筛选，世界概览里的同人信息。
 */
import type { WorldDetail } from '@auto-adv/engine/api';
import { FANFIC_ENTRY_LABELS, type FanficInfo } from '@auto-adv/schema';
import { BookOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { engine } from '../lib/engine.ts';
import { useRouter } from '../lib/router.tsx';
import { Badge, Card, cx, Segmented } from './ui.tsx';

interface CanonMeta {
  origin?: 'canon' | 'adapted';
  canon?: { source: string; id?: string; refs: string[]; fields: string[] };
}

/** 原作的章节名（id → 标题）：一部原作取一次，存着。原作删了就是空的。 */
const titleCache = new Map<string, Promise<Map<string, string>>>();
export function useChapterTitles(sourceId: string | null | undefined): Map<string, string> {
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!sourceId) return;
    let p = titleCache.get(sourceId);
    if (!p) {
      p = engine.call('getSource', { id: sourceId }).then(
        (d) => new Map(d.chapters.map((c) => [c.id, c.title])),
        () => new Map<string, string>(),
      );
      titleCache.set(sourceId, p);
    }
    let live = true;
    void p.then((m) => live && setTitles(m));
    return () => {
      live = false;
    };
  }, [sourceId]);
  return titles;
}

/** 「原作」「原作改编」的小标；原创的没有。 */
export function OriginTag({ meta, source }: { meta: CanonMeta | undefined; source?: string }) {
  if (!meta?.origin) return null;
  const canon = meta.origin === 'canon';
  const from = source ? `《${source}》` : '原作';
  return (
    <span data-testid="origin-tag" data-origin={meta.origin}>
      <Badge tone={canon ? 'accent' : 'neutral'} title={canon ? `照${from}写的，没改过` : `从${from}来，你或者 AI 改过一些地方`}>
        <BookOpen className="size-3" strokeWidth={2} />
        {canon ? '原作' : '原作改编'}
      </Badge>
    </span>
  );
}

/** 出处：原作的哪几章，点一下打开原文。 */
export function CanonRefs({ meta, className }: { meta: CanonMeta | undefined; className?: string }) {
  const { navigate } = useRouter();
  const source = meta?.canon?.source;
  const titles = useChapterTitles(source);
  const refs = meta?.canon?.refs ?? [];
  if (!source || !refs.length) return null;
  const shown = refs.slice(0, 4);
  return (
    <div className={cx('flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-faint', className)} data-testid="canon-refs">
      <span>出处：</span>
      {shown.map((id) => (
        <button key={id} type="button" className="hover:text-accent-strong" onClick={() => navigate({ page: 'source', sourceId: source, chapter: id })} title="打开原作这一章">
          「{titles.get(id) ?? '原作的一章'}」
        </button>
      ))}
      {refs.length > shown.length && <span>等 {refs.length} 章</span>}
    </div>
  );
}

/** 这个字段是不是照原作写的（还没改过）。 */
export function isCanonField(meta: CanonMeta | undefined, path: string): boolean {
  const fields = meta?.origin ? (meta.canon?.fields ?? []) : [];
  return fields.some((f) => f === path || f.startsWith(`${path}.`) || path.startsWith(`${f}.`));
}

export type OriginFilter = 'all' | 'canon' | 'adapted' | 'original';

export function matchOrigin(meta: CanonMeta | undefined, f: OriginFilter): boolean {
  if (f === 'all') return true;
  if (f === 'original') return !meta?.origin;
  return meta?.origin === f;
}

/** 同人世界的列表上面：按来历筛（原作、改编、原创）。不是同人世界不显示。 */
export function OriginFilterBar({ world, items, value, onChange }: { world: WorldDetail; items: { _meta: CanonMeta }[]; value: OriginFilter; onChange: (f: OriginFilter) => void }) {
  if (!world.manifest.fanfic) return null;
  const n = (f: OriginFilter) => items.filter((x) => matchOrigin(x._meta, f)).length;
  return (
    <Segmented
      size="sm"
      value={value}
      onChange={onChange}
      items={[
        { value: 'all', label: `全部 ${items.length}` },
        { value: 'canon', label: `原作 ${n('canon')}` },
        { value: 'adapted', label: `改编 ${n('adapted')}` },
        { value: 'original', label: `原创 ${n('original')}` },
      ]}
      testIdPrefix="origin-filter"
    />
  );
}

/** 一句话说这个世界是怎么从原作来的："《X》的同人 · 如果……"。 */
export function fanficLine(f: FanficInfo): string {
  return `《${f.source.title}》的同人 · ${FANFIC_ENTRY_LABELS[f.entry].name}`;
}

/** 世界概览里的同人信息：原作、切入方式、分歧点、改变了什么、主角、带进来的人物。 */
export function FanficCard({ world }: { world: WorldDetail }) {
  const { navigate } = useRouter();
  const f = world.manifest.fanfic;
  if (!f) return null;
  const p = f.protagonist;
  const point = f.point
    ? `${f.point.chapterTitle ? `「${f.point.chapterTitle}」` : ''}${f.point.side === 'before' ? '这件事之前' : '这件事之后'}：${f.point.text}`
    : f.entry === 'follow'
      ? '从开头'
      : '读到的最后';
  const rows: [string, string][] = [
    [f.entry === 'follow' ? '起点' : f.entry === 'parallel' ? '人物取自' : '分歧点', point],
    ...(f.change ? [['改变了什么', f.change] as [string, string]] : []),
    ...(f.setting ? [['新的世界设定', f.setting] as [string, string]] : []),
    ['主角', p.kind === 'canon' ? `原作人物「${p.name}」` : p.kind === 'original' ? `原创角色${p.name ? `「${p.name}」` : ''}${p.description ? `，${p.description}` : ''}` : '没有固定主角'],
    ['带进来的原作人物', f.people.map((x) => x.name).join('、')],
  ];
  if (f.entry !== 'follow') rows.push(['原作后面的剧情', f.later === 'director' ? '给导演参考（演员看不到）' : '不给 AI 看']);
  return (
    <Card className="p-5" data-testid="fanfic-card">
      <div className="flex items-center gap-2">
        <BookOpen className="size-4 text-accent-strong" strokeWidth={1.8} />
        <span className="text-sm font-semibold">{fanficLine(f)}</span>
        <span className="flex-1" />
        <button type="button" className="text-xs text-accent-strong hover:underline" onClick={() => navigate({ page: 'source', sourceId: f.source.id })}>
          打开原作
        </button>
      </div>
      <dl className="mt-3 grid grid-cols-[96px_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-xs leading-6 text-faint">{k}</dt>
            <dd className="leading-6 text-muted">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
