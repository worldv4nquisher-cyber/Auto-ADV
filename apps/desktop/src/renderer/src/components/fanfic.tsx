/**
 * 新建同人世界（M6 第 5 步，docs/ARCHITECTURE.md 23.4、23.5）：选原作、切入方式、分歧点，
 * 看那一刻的局面，选要带进世界的人物和主角。新建世界页的「从原作」用。
 */
import type { SettingsView, SourceIndexView, SourceMomentView, SourceSummary } from '@auto-adv/engine/api';
import {
  FANFIC_ENTRY_LABELS,
  type FanficEntry,
  type FanficInput,
  type FanficLater,
  type FanficPoint,
  type FanficProtagonist,
} from '@auto-adv/schema';
import { BookOpen, GitFork, Sparkles, UserRound, UsersRound } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import { useRouter } from '../lib/router.tsx';
import { readLine } from './source-read.tsx';
import { SourceSpine } from './sources.tsx';
import { Badge, Button, cx, Empty, Field, Input, Segmented, Select, Spinner, Textarea, Toggle, useToast } from './ui.tsx';

/** 新建页上同人这一块填的。 */
export interface FanficDraft {
  sourceId: string | null;
  entry: FanficEntry;
  /** null：读到的最后（沿原作走是开头）。 */
  point: FanficPoint | null;
  change: string;
  setting: string;
  protagonist: FanficProtagonist;
  /** 带进世界的原作人物；null 按默认（那一刻出场多的前几个）。 */
  people: string[] | null;
  later: FanficLater;
}

export function fanficDraft(settings: SettingsView | null, sourceId?: string): FanficDraft {
  return {
    sourceId: sourceId ?? null,
    entry: settings?.fanfic.entry ?? 'whatif',
    point: null,
    change: '',
    setting: '',
    protagonist: { kind: 'none' },
    people: null,
    later: settings?.fanfic.later ?? 'hidden',
  };
}

/** 这一刻实际要带的人物（没改过就是默认的那几个；原作主角一定带）。 */
export function draftPeople(d: FanficDraft, moment: SourceMomentView | null): string[] {
  const ids = d.people ?? moment?.defaults ?? [];
  const lead = d.protagonist.kind === 'canon' ? d.protagonist.person : null;
  return lead && !ids.includes(lead) ? [lead, ...ids] : ids;
}

/** 交给 createWorld 的；还不能建（没选原作、没读、一个人物都没带）时为 null。 */
export function fanficInput(d: FanficDraft, moment: SourceMomentView | null): FanficInput | null {
  if (!d.sourceId || !moment) return null;
  const people = draftPeople(d, moment);
  if (!people.length) return null;
  return {
    sourceId: d.sourceId,
    entry: d.entry,
    ...(d.point ? { point: d.point } : {}),
    change: d.entry === 'whatif' ? d.change.trim() : '',
    setting: d.entry === 'parallel' ? d.setting.trim() : '',
    protagonist: d.protagonist,
    people,
    later: d.later,
  };
}

const read = (s: SourceSummary) => s.read.done > 0;

/** 那一刻的局面：选原作、切入方式、分歧点都会变；读不到的时候是 null。 */
export function useMoment(d: FanficDraft): { moment: SourceMomentView | null; error: string | null } {
  const [state, setState] = useState<{ moment: SourceMomentView | null; error: string | null }>({ moment: null, error: null });
  const key = JSON.stringify([d.sourceId, d.entry, d.point]);
  useEffect(() => {
    const [sourceId, entry, point] = JSON.parse(key) as [string | null, FanficEntry, FanficPoint | null];
    if (!sourceId) return setState({ moment: null, error: null });
    let live = true;
    engine.call('getSourceMoment', { sourceId, entry, ...(point ? { point } : {}) }).then(
      (moment) => live && setState({ moment, error: null }),
      (err) => live && setState({ moment: null, error: errorMessage(err) }),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return state;
}

export function FanficForm({
  value,
  onChange,
  moment,
  momentError,
}: {
  value: FanficDraft;
  onChange: (d: FanficDraft) => void;
  moment: SourceMomentView | null;
  momentError: string | null;
}) {
  const { navigate } = useRouter();
  const [sources, setSources] = useState<SourceSummary[] | null>(null);
  const [idx, setIdx] = useState<SourceIndexView | null>(null);
  const d = value;
  const set = (p: Partial<FanficDraft>) => onChange({ ...d, ...p });

  useEffect(() => {
    engine.call('listSources').then(
      (list) => {
        setSources(list);
        // 没选的话选上第一部读过的
        if (!d.sourceId) {
          const first = list.find(read);
          if (first) onChange({ ...d, sourceId: first.id });
        }
      },
      () => setSources([]),
    );
    // biome-ignore lint/correctness/useExhaustiveDependencies: 打开时取一次
  }, []);

  useEffect(() => {
    if (!d.sourceId) return setIdx(null);
    let live = true;
    setIdx(null);
    engine.call('getSourceIndex', { sourceId: d.sourceId }).then(
      (v) => live && setIdx(v),
      () => live && setIdx(null),
    );
    return () => {
      live = false;
    };
  }, [d.sourceId]);

  if (sources === null) return <Spinner />;
  if (!sources.length) {
    return (
      <Empty title="原作库还是空的">
        先把原作导入原作库，读一遍，就能从它建同人世界。
        <div className="mt-3">
          <Button size="sm" onClick={() => navigate({ page: 'sources' })} data-testid="fanfic-go-sources">
            去原作库
          </Button>
        </div>
      </Empty>
    );
  }
  const source = sources.find((s) => s.id === d.sourceId) ?? null;
  const entry = d.entry;
  const lead = d.protagonist.kind === 'canon' ? d.protagonist.person : null;
  const chosen = new Set(draftPeople(d, moment));

  return (
    <div className="space-y-5" data-testid="fanfic-form">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted">从哪部原作</span>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2" data-testid="fanfic-sources">
          {sources.map((s) => (
            <button
              key={s.id}
              type="button"
              data-on={d.sourceId === s.id}
              data-testid="fanfic-source"
              data-title={s.title}
              onClick={() => (read(s) ? onChange({ ...d, sourceId: s.id, point: null, people: null, protagonist: { kind: 'none' } }) : navigate({ page: 'source', sourceId: s.id }))}
              className="choice-card flex items-center gap-3 rounded-xl px-3 py-2.5 text-left"
              title={read(s) ? undefined : '还没读：点一下去原作页读一遍'}
            >
              <SourceSpine source={s} className="scale-[0.62] -m-2.5" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{s.title}</span>
                <span className={cx('block truncate text-xs', read(s) ? 'text-faint' : 'text-warn')}>{read(s) ? readLine(s.read, s.kind) : '还没读，点一下去读'}</span>
              </span>
            </button>
          ))}
        </div>
        {source && source.read.done < source.read.total && read(source) && (
          <span className="text-xs text-faint">只读了一部分：分歧点只能选在读过的部分，后面的人物和剧情 AI 也不知道。</span>
        )}
        {source?.kind === 'name' && <span className="text-xs text-faint">只有作品名：人物、时间线是凭 AI 的记忆写的，可能不准。</span>}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted">怎么切入</span>
        <div className="grid grid-cols-3 gap-2" data-testid="fanfic-entry">
          {(Object.keys(FANFIC_ENTRY_LABELS) as FanficEntry[]).map((e) => (
            <button
              key={e}
              type="button"
              data-entry={e}
              data-on={entry === e}
              onClick={() => set({ entry: e, point: null, people: null })}
              className="choice-card rounded-xl px-3 py-2.5 text-left"
            >
              <div className="text-sm font-medium">{FANFIC_ENTRY_LABELS[e].name}</div>
              <div className="mt-0.5 text-xs leading-snug text-muted">{FANFIC_ENTRY_LABELS[e].hint}</div>
            </button>
          ))}
        </div>
      </div>

      {d.sourceId && (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.82fr)] gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">{entry === 'follow' ? '从哪里开始' : entry === 'parallel' ? '人物取自哪一刻' : '从哪一刻分出来'}</span>
            {idx ? <PointPicker idx={idx} entry={entry} point={d.point} onChange={(point) => set({ point, people: null })} /> : <Spinner />}
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">{entry === 'follow' ? '全书的人物' : '那一刻'}</span>
            <MomentPanel
              moment={moment}
              error={momentError}
              entry={entry}
              chosen={chosen}
              lead={lead}
              onToggle={(id, on) => {
                const cur = draftPeople(d, moment);
                set({ people: on ? [...cur, id] : cur.filter((x) => x !== id) });
              }}
            />
          </div>
        </div>
      )}

      {entry === 'whatif' && d.sourceId && <ChangeField draft={d} onChange={(change) => set({ change })} />}
      {entry === 'parallel' && (
        <Field label="新的世界设定" hint="人物的性格、说话方式和彼此的关系照原作，世界换成这里写的。">
          <Textarea rows={2} value={d.setting} onChange={(e) => set({ setting: e.target.value })} placeholder="例如：现代都市，所有人都是同一所高中的学生" data-testid="fanfic-setting" />
        </Field>
      )}

      {d.sourceId && <ProtagonistField draft={d} moment={moment} onChange={(protagonist) => set({ protagonist })} />}

      {entry !== 'follow' && d.sourceId && (
        <div className="flex items-start gap-3">
          <Toggle checked={d.later === 'director'} onChange={(on) => set({ later: on ? 'director' : 'hidden' })} label="原作后面的剧情给导演参考" testId="fanfic-later" />
          <div>
            <div className="text-sm">原作后面的剧情给导演参考</div>
            <div className="text-xs leading-relaxed text-faint">导演知道原作后来怎么发展，可以借后面的伏笔和人物；演员永远看不到。走向还是按这次的改变来。建好以后在世界设置里也能改。</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────── 分歧点 ─────────────

function PointPicker({ idx, entry, point, onChange }: { idx: SourceIndexView; entry: FanficEntry; point: FanficPoint | null; onChange: (p: FanficPoint | null) => void }) {
  const [min, setMin] = useState<'3' | '2' | '1'>('2');
  const [forks, setForks] = useState(false);
  const titles = useMemo(() => new Map(idx.chapters.map((c) => [c.id, c.title])), [idx.chapters]);
  const names = useMemo(() => new Map(idx.people.map((p) => [p.id, p.name])), [idx.people]);
  const events = idx.events.filter((e) => e.id === point?.event || (e.weight >= Number(min) && (!forks || e.fork)));
  const groups = useMemo(() => {
    const out: { chapter: string; events: typeof events }[] = [];
    for (const e of events) {
      const g = out.at(-1);
      if (g && g.chapter === e.chapter) g.events.push(e);
      else out.push({ chapter: e.chapter, events: [e] });
    }
    return out;
  }, [events]);
  const pick = (e: (typeof events)[number], side: FanficPoint['side']) =>
    onChange({ event: e.id, side, text: e.text, chapter: e.chapter, chapterTitle: titles.get(e.chapter) ?? '', at: e.at });
  // 沿原作走从这件事开始（这件事之前切）；别的默认在这件事之后切
  const side: FanficPoint['side'] = entry === 'follow' ? 'before' : (point?.side ?? 'after');
  if (!idx.events.length) return <Empty title="没有时间线">读过的部分里没有事件，只能从读到的最后分出来。</Empty>;
  return (
    <div className="panel flex min-h-0 flex-col rounded-2xl" data-testid="fanfic-points">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pt-3 pb-2">
        <Segmented
          size="sm"
          value={min}
          onChange={setMin}
          items={[
            { value: '3', label: '关键' },
            { value: '2', label: '重要以上' },
            { value: '1', label: '全部' },
          ]}
          testIdPrefix="fanfic-weight"
        />
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <Toggle checked={forks} onChange={setForks} label="只看岔路口" testId="fanfic-forks" />
          只看岔路口
        </span>
        {point && entry !== 'follow' && (
          <Segmented
            size="sm"
            className="ml-auto"
            value={side}
            onChange={(s) => {
              const e = idx.events.find((x) => x.id === point.event);
              if (e) pick(e, s);
            }}
            items={[
              { value: 'before', label: '这件事之前' },
              { value: 'after', label: '之后' },
            ]}
            testIdPrefix="fanfic-side"
          />
        )}
      </div>
      <div className="max-h-[340px] min-h-0 space-y-2 overflow-y-auto px-2 pb-2">
        <button type="button" className="fp-pick w-full" data-on={!point} onClick={() => onChange(null)} data-testid="fanfic-point-default">
          <span className="tl-dot" aria-hidden />
          <span className="text-[13px]">{entry === 'follow' ? '从开头' : '读到的最后'}</span>
        </button>
        {groups.map((g, gi) => (
          <div key={`${g.chapter}:${gi}`}>
            {g.chapter && (
              <div className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-[11px] font-medium text-faint">
                <BookOpen className="size-3" strokeWidth={1.8} />
                {titles.get(g.chapter)}
              </div>
            )}
            {g.events.map((e) => (
              <button
                key={e.id}
                type="button"
                className="fp-pick w-full"
                data-on={point?.event === e.id}
                data-weight={e.weight}
                onClick={() => pick(e, side)}
                data-testid="fanfic-event"
              >
                <span className="tl-dot" aria-hidden />
                <span className="min-w-0 flex-1 text-left">
                  <span className="text-[13px] leading-relaxed">{e.text}</span>
                  {e.fork && (
                    <span className="ml-1.5 inline-flex translate-y-[2px]">
                      <Badge tone="accent" title="有人做了一个会改变后面走向的决定">
                        <GitFork className="size-3" strokeWidth={2} />
                        岔路口
                      </Badge>
                    </span>
                  )}
                  {e.who.length > 0 && <span className="mt-0.5 block truncate text-[11px] text-faint">{e.who.map((w) => names.get(w)).filter(Boolean).join('、')}</span>}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// ───────────── 那一刻 ─────────────

function MomentPanel({
  moment,
  error,
  entry,
  chosen,
  lead,
  onToggle,
}: {
  moment: SourceMomentView | null;
  error: string | null;
  entry: FanficEntry;
  chosen: Set<string>;
  lead: string | null;
  onToggle: (id: string, on: boolean) => void;
}) {
  if (error) return <div className="panel rounded-2xl p-4 text-sm text-err">{error}</div>;
  if (!moment) return <Spinner />;
  const m = moment;
  return (
    <div className="panel flex min-h-0 flex-col rounded-2xl" data-testid="fanfic-moment">
      <div className="px-4 pt-3 pb-2">
        {m.chapter ? (
          <>
            <div className="text-sm font-medium">{m.chapter.title}</div>
            {m.chapter.summary && <p className="mt-0.5 line-clamp-3 text-xs leading-relaxed text-faint">{m.chapter.summary}</p>}
          </>
        ) : (
          <div className="text-sm font-medium">{entry === 'follow' ? '从开头沿原作走' : '读到的最后'}</div>
        )}
        <div className="mt-1 text-[11px] text-faint">
          {entry === 'follow' ? '后面要登场的人物也算上' : `这之前有 ${m.eventsBefore} 件事、${m.chaptersBefore} 章`}
          {m.memory && ' · 凭 AI 的记忆，可能不准'}
        </div>
      </div>
      <div className="flex items-center justify-between px-4 pb-1 text-[11px] text-muted">
        <span className="flex items-center gap-1">
          <UsersRound className="size-3.5" strokeWidth={1.8} />
          带进世界的人物 <span className="text-fg">{chosen.size}</span>
        </span>
        <span className="text-faint">别的写进设定集</span>
      </div>
      <ul className="max-h-[280px] min-h-0 space-y-0.5 overflow-y-auto px-2 pb-2" data-testid="fanfic-people">
        {m.people.map((p) => (
          <li key={p.id}>
            <label className={cx('fp-person', p.gone && 'opacity-60')} data-testid="fanfic-person" data-name={p.name} data-gone={p.gone ? 'true' : undefined}>
              <input type="checkbox" checked={chosen.has(p.id)} disabled={p.id === lead} onChange={(e) => onToggle(p.id, e.target.checked)} />
              <span className="min-w-0 flex-1">
                <span className="text-[13px]">{p.name}</span>
                {p.id === lead && <span className="ml-1.5 text-[11px] text-accent-strong">主角</span>}
                {p.here && <span className="ml-1.5 text-[11px] text-accent-strong">在场</span>}
                <span className="ml-1.5 text-[11px] text-faint">{p.presence} 章</span>
                {p.gone && <span className="block truncate text-[11px] text-warn">已经不在了：{p.gone}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {m.relations.length > 0 && (
        <div className="space-y-0.5 px-4 pb-3 text-[11px] text-faint">
          {m.relations.slice(0, 5).map((r) => (
            <div key={`${r.from}-${r.to}`} className="truncate">
              {r.from} — {r.to}：{r.relation}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────────── 如果……改了什么 ─────────────

function ChangeField({ draft, onChange }: { draft: FanficDraft; onChange: (v: string) => void }) {
  const toast = useToast();
  const [ideas, setIdeas] = useState<{ text: string; why: string }[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  // 换了原作或者分歧点，之前想的不算了
  const key = JSON.stringify([draft.sourceId, draft.point?.event, draft.point?.side]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 看 key
  useEffect(() => setIdeas([]), [key]);
  const suggest = async () => {
    if (!draft.sourceId) return;
    setBusy(0);
    try {
      const r = await engine.stream('suggestWhatIfs', { sourceId: draft.sourceId, ...(draft.point ? { point: draft.point } : {}), n: 4 }, (p) => setBusy(p.chars ?? 0));
      setIdeas(r.ideas);
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted">改变了什么</span>
        <Button size="sm" variant="ghost" loading={busy !== null} onClick={() => void suggest()} data-testid="fanfic-suggest">
          {busy === null && <Sparkles className="size-3.5" strokeWidth={1.8} />}
          {busy ? `在想…（${busy} 字）` : '让 AI 想几个'}
        </Button>
      </div>
      <Textarea rows={2} value={draft.change} onChange={(e) => onChange(e.target.value)} placeholder="例如：那天林夕没有离开雾港" data-testid="fanfic-change" />
      {ideas.length > 0 && (
        <div className="flex flex-wrap gap-2" data-testid="fanfic-ideas">
          {ideas.map((x) => (
            <button key={x.text} type="button" className="chip h-auto py-1.5 text-left leading-snug" title={x.why} aria-pressed={draft.change === x.text} onClick={() => onChange(x.text)} data-testid="fanfic-idea">
              {x.text}
            </button>
          ))}
        </div>
      )}
      <span className="text-xs text-faint">可以不写：不写就是"从这一刻起，后面的走向交给 AI 新写"。</span>
    </div>
  );
}

// ───────────── 主角 ─────────────

function ProtagonistField({ draft, moment, onChange }: { draft: FanficDraft; moment: SourceMomentView | null; onChange: (p: FanficProtagonist) => void }) {
  const p = draft.protagonist;
  const people = moment?.people ?? [];
  const first = people.find((x) => !x.gone) ?? people[0];
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-muted">主角（你扮演的人）</span>
      <Segmented
        value={p.kind}
        onChange={(k) =>
          onChange(
            k === 'canon' ? { kind: 'canon', person: first?.id ?? '', name: first?.name ?? '' } : k === 'original' ? { kind: 'original', name: '', description: '' } : { kind: 'none' },
          )
        }
        items={[
          { value: 'canon', label: '原作人物' },
          { value: 'original', label: '原创角色' },
          { value: 'none', label: '没有固定主角' },
        ]}
        testIdPrefix="fanfic-protagonist"
      />
      {p.kind === 'canon' && (
        <div className="flex items-center gap-2">
          <UserRound className="size-4 text-faint" strokeWidth={1.7} />
          <Select
            className="w-56"
            value={p.person}
            onChange={(e) => {
              const x = people.find((y) => y.id === e.target.value);
              if (x) onChange({ kind: 'canon', person: x.id, name: x.name });
            }}
            data-testid="fanfic-protagonist-person"
          >
            {people.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {x.gone ? '（已经不在了）' : ''}
              </option>
            ))}
          </Select>
          <span className="text-xs text-faint">你扮演这个原作人物，性格和说话方式照原作</span>
        </div>
      )}
      {p.kind === 'original' && (
        <div className="grid grid-cols-[180px_1fr] gap-2">
          <Input value={p.name} onChange={(e) => onChange({ ...p, name: e.target.value })} placeholder="名字（可以留空）" data-testid="fanfic-protagonist-name" />
          <Input value={p.description} onChange={(e) => onChange({ ...p, description: e.target.value })} placeholder="一句话：什么人、怎么来到这个世界" />
        </div>
      )}
      {p.kind === 'none' && <span className="text-xs text-faint">你以旁观者的身份看一群原作人物（观察模式最合适）。</span>}
    </div>
  );
}
