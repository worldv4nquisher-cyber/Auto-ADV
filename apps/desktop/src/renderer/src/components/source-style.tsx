/**
 * 文风学习（M6 第 4 步，docs/ARCHITECTURE.md 23.6）：原作页的「文风」标签，
 * 和编辑器里「从文字学习」用的画像卡片。
 */
import type { LearnProgress, SourceDetail, SourceSpeechRow, SourceStyleView } from '@auto-adv/engine/api';
import type { Pov, ProseProfile } from '@auto-adv/schema';
import { CircleAlert, MessageSquareQuote, RotateCw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import { useRouter } from '../lib/router.tsx';
import { ChapterLink, useTitles } from './source-read.tsx';
import { Badge, Button, Card, cx, Empty, Spinner, useToast } from './ui.tsx';

export const POV_LABEL: Record<Pov, string> = { first: '第一人称', second: '第二人称', third: '第三人称' };
const QUOTES: Record<ProseProfile['quotes'], string> = {
  corner: '「」',
  curly: '“”',
  straight: '""',
  mixed: '混着用',
  none: '几乎没有对话',
};

/** 文风画像：几个数字、对话占比的条、标点习惯、说话动词。引擎自己数的，不调模型。 */
export function ProfileGrid({ profile, compact }: { profile: ProseProfile; compact?: boolean }) {
  const p = profile;
  const pct = Math.round(p.dialogue * 100);
  return (
    <div className="space-y-2.5" data-testid="style-profile-grid">
      <div className={cx('grid gap-2', compact ? 'grid-cols-4' : 'grid-cols-2')}>
        <div className="sty-stat">
          <span className="text-[11px] text-faint">平均句长</span>
          <b>
            {p.sentence}
            <small>字</small>
          </b>
        </div>
        <div className="sty-stat">
          <span className="text-[11px] text-faint">平均段长</span>
          <b>
            {p.paragraph}
            <small>字</small>
          </b>
        </div>
        <div className="sty-stat" title={`引号外每千字"我" ${p.persons.first} 次、"你" ${p.persons.second} 次、"他/她" ${p.persons.third} 次`}>
          <span className="text-[11px] text-faint">叙述人称（猜的）</span>
          <b data-testid="style-pov">{POV_LABEL[p.pov]}</b>
        </div>
        <div className="sty-stat">
          <span className="text-[11px] text-faint">对话的引号</span>
          <b>{QUOTES[p.quotes]}</b>
        </div>
      </div>
      <div className="sty-stat">
        <div className="flex items-baseline justify-between text-[11px] text-faint">
          <span>对话占多少</span>
          <span className="text-sm font-semibold text-fg tabular-nums" data-testid="style-dialogue">
            {pct}%
          </span>
        </div>
        <div className="sty-meter">
          <span style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
      </div>
      <div className="sty-stat text-xs leading-relaxed text-muted">
        <span className="text-[11px] text-faint">每千字</span>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
          <span>省略号 {p.marks.ellipsis}</span>
          <span>破折号 {p.marks.dash}</span>
          <span>感叹号 {p.marks.exclaim}</span>
          <span>问号 {p.marks.question}</span>
        </div>
        {p.verbs.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-faint">说话动词</span>
            {p.verbs.map((v) => (
              <span key={v} className="src-chip h-5 px-2 text-[11px]">
                {v}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

type Running = { what: 'style' | 'speech'; names?: string[]; chars: number; done?: number; total?: number };

export function StyleTab({
  sourceId,
  detail,
  readKey,
  onOpenChapter,
  onRead,
}: {
  sourceId: string;
  detail: SourceDetail;
  /** 读完一次就变：说话方式的名单要重新取。 */
  readKey: string;
  onOpenChapter: (chapter: string, at?: number) => void;
  onRead: () => void;
}) {
  const toast = useToast();
  const { navigate } = useRouter();
  const title = useTitles(detail);
  const [view, setView] = useState<SourceStyleView | null>(null);
  const [running, setRunning] = useState<Running | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    engine
      .call('getSourceStyle', { sourceId })
      .then(setView)
      .catch((err) => toast('err', errorMessage(err)));
  }, [sourceId, toast]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 读完一次、章节变了重新取
  useEffect(load, [load, readKey, detail.manifest.updatedAt]);
  useEffect(() => () => ctrl.current?.abort(), []);

  const learn = async (what: 'style' | 'speech', names?: string[]) => {
    ctrl.current = new AbortController();
    setRunning({ what, chars: 0, ...(names ? { names } : {}) });
    try {
      const v = await engine.stream(
        'learnSourceStyle',
        { sourceId, what, ...(names ? { names } : {}) },
        (p: LearnProgress) => setRunning((r) => r && { ...r, ...p }),
        ctrl.current.signal,
      );
      setView(v);
      toast('ok', what === 'style' ? '学好了文风' : names ? `重新学了${names.join('、')}的说话方式` : '学好了说话方式');
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
      load();
    } finally {
      setRunning(null);
    }
  };

  if (!view) return <div className="px-8"><Spinner /></div>;
  if (!view.profile) {
    return (
      <div className="px-8">
        <Empty title="没有正文">文风要从正文里学。只有设定资料或者只有作品名的原作，「加文件」放进正文以后再来。</Empty>
      </div>
    );
  }
  const st = view.style;
  const todo = view.people.filter((p) => !p.learned || p.stale).length;
  const busy = !!running || view.learning;
  const progress = running && (
    <span className="text-xs text-faint tabular-nums" data-testid="style-progress">
      {running.total ? `第 ${Math.min((running.done ?? 0) + 1, running.total)}/${running.total} 批 · ` : ''}收到 {running.chars} 字
    </span>
  );

  return (
    <div className="flex min-h-0 flex-1 gap-4 px-8 pb-6" data-testid="source-style">
      <div className="w-[360px] shrink-0 space-y-3 overflow-y-auto pb-2">
        <Card className="p-5" data-testid="style-profile">
          <div className="mb-3 flex items-baseline justify-between">
            <div className="text-sm font-medium">文风画像</div>
            <span className="text-[11px] text-faint">引擎数的，不调模型</span>
          </div>
          <ProfileGrid profile={view.profile} />
          <p className="mt-3 text-[11px] leading-relaxed text-faint">
            数了 {view.profile.chars.toLocaleString('zh-CN')} 字{view.profile.chars >= 390_000 ? '（长篇从全书均匀取一部分数）' : ''}。学文风时这些数字也交给模型参考。
          </p>
        </Card>
        <Card className="space-y-4 p-5" data-testid="style-actions">
          <div>
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-medium">学文风</div>
              <Button
                size="sm"
                variant={st ? 'ghost' : 'primary'}
                loading={running?.what === 'style'}
                disabled={busy}
                onClick={() => void learn('style')}
                data-testid="style-learn"
              >
                {st ? <RotateCw className="size-3.5" strokeWidth={2} /> : <Sparkles className="size-3.5" strokeWidth={2} />}
                {st ? '重新学' : '学文风'}
              </Button>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-faint">
              从全书均匀挑 {view.candidates} 段候选（设置里改），一次调用：模型挑出最有代表性的几段当例段，再写一段文风说明。例段都是原文。
            </p>
          </div>
          <div className="border-t border-line pt-4">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-medium">学说话方式</div>
              <Button
                size="sm"
                variant={view.people.length && todo ? 'primary' : 'ghost'}
                loading={running?.what === 'speech' && !running.names}
                disabled={busy || !view.people.length || !todo}
                onClick={() => void learn('speech')}
                data-testid="speech-learn"
              >
                <MessageSquareQuote className="size-3.5" strokeWidth={2} />
                {!view.people.length ? '学说话方式' : todo ? `学 ${todo} 个人` : '都学过了'}
              </Button>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-faint">
              {view.read
                ? `从每个人核对过的原文台词里挑最有特点的几句，再写一句说话方式。台词有两句以上的才学，每 8 个人一次调用。`
                : '要先读过原作（核对过的台词从读取里来）。'}
            </p>
            {!view.read && (
              <Button size="sm" variant="ghost" className="mt-2" onClick={onRead}>
                去读取
              </Button>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-4 text-xs">
            <span className="min-w-0 truncate text-muted" title="用「读原作」职责的模型">
              {view.model ?? '还没配模型'}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {progress}
              {running ? (
                <Button size="sm" variant="ghost" onClick={() => ctrl.current?.abort()} data-testid="style-stop">
                  停下
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'settings', tab: 'roles' })}>
                  换模型
                </Button>
              )}
            </div>
          </div>
        </Card>
      </div>

      <div className="min-w-0 flex-1 space-y-3 overflow-y-auto pb-2">
        <Card className="p-5" data-testid="style-learned">
          <div className="mb-3 flex items-center gap-2">
            <div className="text-sm font-medium">学到的文风</div>
            {st && <Badge tone="accent">{POV_LABEL[st.pov]}</Badge>}
            {st?.stale && (
              <Badge tone="warn" title="原文、章节或者候选段数变了，学的是改之前的">
                <CircleAlert className="size-3" strokeWidth={2} />
                原文变了
              </Badge>
            )}
            {st && <span className="ml-auto text-[11px] text-faint">{st.model}</span>}
          </div>
          {!st ? (
            <p className="py-6 text-center text-sm text-faint">还没学。点左边的「学文风」，建同人世界时也会自动学。</p>
          ) : (
            <>
              <p className="sty-desc whitespace-pre-wrap" data-testid="style-description">
                {st.description}
              </p>
              <div className="mt-5 mb-2 text-xs font-medium text-muted">例段 {st.samples.length}</div>
              <div className="space-y-2" data-testid="style-samples">
                {st.samples.map((x) => (
                  <figure key={x.at} className="src-quote" data-testid="style-sample">
                    <blockquote className="whitespace-pre-wrap">{x.text}</blockquote>
                    <figcaption>
                      <ChapterLink chapter={x.chapter} at={x.at} title={title(x.chapter)} onOpen={onOpenChapter} />
                    </figcaption>
                  </figure>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-faint">演出时带几段例段在「设置 → 剧情」里改（世界里也能另设）。</p>
            </>
          )}
        </Card>

        {view.people.length > 0 && (
          <Card className="p-5" data-testid="style-speech">
            <div className="mb-1 flex items-baseline justify-between">
              <div className="text-sm font-medium">说话方式</div>
              <span className="text-[11px] text-faint">台词够多的 {view.people.length} 个人</span>
            </div>
            {view.people.map((p) => (
              <SpeechRow
                key={p.id}
                p={p}
                title={title}
                busy={busy}
                running={running?.names?.includes(p.name) ?? false}
                onOpen={onOpenChapter}
                onRelearn={() => void learn('speech', [p.name])}
              />
            ))}
          </Card>
        )}
      </div>
    </div>
  );
}

function SpeechRow({
  p,
  title,
  busy,
  running,
  onOpen,
  onRelearn,
}: {
  p: SourceSpeechRow;
  title: (id: string) => string;
  busy: boolean;
  running: boolean;
  onOpen: (chapter: string, at?: number) => void;
  onRelearn: () => void;
}) {
  return (
    <div className="sty-person py-3.5" data-testid="speech-person" data-name={p.name}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">{p.name}</span>
        <span className="text-[11px] text-faint">{p.quotes} 句台词</span>
        {p.stale && <Badge tone="warn">台词变了</Badge>}
        {!p.learned && <Badge>还没学</Badge>}
        {p.learned && (
          <Button size="sm" variant="ghost" className="ml-auto" loading={running} disabled={busy} onClick={onRelearn} data-testid="speech-relearn">
            重学
          </Button>
        )}
      </div>
      {p.learned && (
        <>
          <p className="mt-1 text-[13px] leading-relaxed text-muted" data-testid="speech-style">
            {p.style || '（模型没写说话方式）'}
          </p>
          <div className="mt-2 space-y-1.5">
            {p.examples.map((x) => (
              <div key={x.at} className="src-line" data-testid="speech-example">
                <span className="min-w-0 flex-1 font-serif text-[14px] text-fg/90">「{x.text}」</span>
                <ChapterLink chapter={x.chapter} at={x.at} title={title(x.chapter)} onOpen={onOpen} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
