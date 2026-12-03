/**
 * 离屏世界模拟（ARCHITECTURE 25.3）的界面部件：设置页的一组开关、世界设置里的另设、
 * 观察模式侧栏和剧情 ADV 面板里的「世界动态」。
 */
import type { OffscreenView, PlayRef, WorldDetail } from '@auto-adv/engine/api';
import type { StorySettings, StorySettingsPatch } from '@auto-adv/schema';
import { type ReactNode, useEffect, useState } from 'react';
import { engine } from '../lib/engine.ts';
import { Button, Card, cx, Input, Select } from './ui.tsx';

type BoolKey = 'offscreenObserver' | 'offscreenAdv' | 'offscreenChat' | 'offscreenOnTimeSkip' | 'offscreenMajor' | 'meanwhile' | 'advWorldPanel';
type NumKey = 'offscreenEvery' | 'offscreenMax' | 'meanwhileEvery';

const NUMS: Record<NumKey, { min: number; max: number; unit: string }> = {
  offscreenEvery: { min: 1, max: 50, unit: '拍' },
  offscreenMax: { min: 1, max: 12, unit: '个' },
  meanwhileEvery: { min: 1, max: 100, unit: '拍' },
};

const clampNum = (key: NumKey, raw: string) => {
  const { min, max } = NUMS[key];
  return Math.max(min, Math.min(max, Math.round(Number(raw) || min)));
};

/** 每一项的名称和说明（设置页和世界设置共用）。 */
const ROWS: { key: BoolKey | NumKey; name: string; hint: string; testId: string }[] = [
  { key: 'offscreenEvery', name: '每隔几拍推演一次', hint: '隔得近，不在场的人动得勤，调用也多。', testId: 'off-every' },
  {
    key: 'offscreenOnTimeSkip',
    name: '故事时间往前跳时马上推演',
    hint: '"第二天""三天后"这样的跳跃，不在场的人这段时间也在过日子。',
    testId: 'off-skip',
  },
  { key: 'offscreenMax', name: '每次最多推演几个角色', hint: '先挑最久没推演的、和主线关系近的。', testId: 'off-max' },
  {
    key: 'offscreenMajor',
    name: '离屏可以有重大变化',
    hint: '打开以后，角色可以在不在场时死去或者永久离开。关着时推演写了这种事会被驳回。',
    testId: 'off-major',
  },
  {
    key: 'meanwhile',
    name: '观察模式插「与此同时」',
    hint: '两拍之间插一小段不在场角色的戏，舞台上单独一幕。主线里的人不知道这一段。',
    testId: 'meanwhile',
  },
  { key: 'meanwhileEvery', name: '「与此同时」最多每几拍一次', hint: '只演最近一次推演里标了"值得演"的那个角色。', testId: 'meanwhile-every' },
  {
    key: 'advWorldPanel',
    name: '剧情 ADV 里能看「世界动态」',
    hint: '会剧透：能看到主角不知道的事。观察模式的侧栏一直有，只算到读到的地方。',
    testId: 'adv-world',
  },
];

const MODES: { key: BoolKey; name: string; testId: string }[] = [
  { key: 'offscreenObserver', name: '观察模式', testId: 'off-observer' },
  { key: 'offscreenAdv', name: '剧情 ADV', testId: 'off-adv' },
  { key: 'offscreenChat', name: '自由对话', testId: 'off-chat' },
];

const isNum = (k: BoolKey | NumKey): k is NumKey => k in NUMS;

/** 设置页「剧情」里的一组：离屏世界。 */
export function OffscreenSettingsRows({ draft, onChange }: { draft: StorySettings; onChange: (v: StorySettings) => void }) {
  const row = (name: string, hint: string, input: ReactNode, key: string) => (
    <div key={key} className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{name}</div>
        <p className="mt-1 text-xs leading-relaxed text-faint">{hint}</p>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-1.5 text-sm text-muted">{input}</div>
    </div>
  );
  return (
    <>
      <div className="border-t border-line pt-4 text-xs font-medium text-muted">不在场的角色</div>
      <p className="-mt-2 text-xs leading-relaxed text-faint">
        主要角色不在场时，「世界推演」隔一阵替他们想一想：在哪、在做什么、有什么打算，世界上又出了什么事。导演会知道，他们回到场上时自己能说出来。每次推演是一次额外的模型调用，用设置里「世界推演」职责的模型（没配用「书记」的）。
      </p>
      {row(
        '哪几种玩法推演',
        '观察模式和剧情 ADV 默认打开；自由对话默认关。',
        <span className="flex items-center gap-3" data-testid="story-off-modes">
          {MODES.map((m) => (
            <label key={m.key} className="flex items-center gap-1.5">
              <input type="checkbox" checked={draft[m.key]} onChange={(e) => onChange({ ...draft, [m.key]: e.target.checked })} data-testid={`story-${m.testId}`} />
              {m.name}
            </label>
          ))}
        </span>,
        'modes',
      )}
      {ROWS.map((r) =>
        row(
          r.name,
          r.hint,
          isNum(r.key) ? (
            <>
              <Input
                type="number"
                min={NUMS[r.key].min}
                max={NUMS[r.key].max}
                className="w-20"
                value={draft[r.key]}
                onChange={(e) => onChange({ ...draft, [r.key]: clampNum(r.key as NumKey, e.target.value) })}
                data-testid={`story-${r.testId}`}
              />
              {NUMS[r.key].unit}
            </>
          ) : (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft[r.key]} onChange={(e) => onChange({ ...draft, [r.key]: e.target.checked })} data-testid={`story-${r.testId}`} />
              打开
            </label>
          ),
          r.key,
        ),
      )}
    </>
  );
}

/** 世界设置里的另设：数字留空、开关选「跟设置」就跟着全局走。 */
export function WorldOffscreenRows({
  story,
  global,
  onChange,
}: {
  story: StorySettingsPatch;
  global: StorySettings | undefined;
  onChange: (v: StorySettingsPatch) => void;
}) {
  const without = (key: string) => Object.fromEntries(Object.entries(story).filter(([k]) => k !== key)) as StorySettingsPatch;
  const boolSelect = (key: BoolKey, testId: string) => (
    <Select
      value={story[key] === undefined ? '' : String(story[key])}
      onChange={(e) => onChange(e.target.value === '' ? without(key) : { ...without(key), [key]: e.target.value === 'true' })}
      data-testid={`world-story-${testId}`}
    >
      <option value="">跟设置（{global ? (global[key] ? '打开' : '关') : '…'}）</option>
      <option value="true">打开</option>
      <option value="false">关</option>
    </Select>
  );
  const line = (key: string, name: string, input: ReactNode) => (
    <div key={key} className="grid grid-cols-[1fr_200px] items-center gap-3">
      <div className="text-sm">{name}</div>
      {input}
    </div>
  );
  return (
    <div className="mt-2 space-y-2">
      {MODES.map((m) => line(m.key, `${m.name}推演不在场的角色`, boolSelect(m.key, m.testId)))}
      {ROWS.map((r) =>
        line(
          r.key,
          r.name,
          isNum(r.key) ? (
            <div className="flex items-center gap-1.5 text-sm text-muted">
              <Input
                className="w-20"
                value={story[r.key] ?? ''}
                placeholder={String(global?.[r.key] ?? '')}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  onChange(raw ? { ...without(r.key), [r.key]: clampNum(r.key as NumKey, raw) } : without(r.key));
                }}
                data-testid={`world-story-${r.testId}`}
              />
              {NUMS[r.key].unit}
            </div>
          ) : (
            boolSelect(r.key, r.testId)
          ),
        ),
      )}
    </div>
  );
}

// ───────────── 世界动态 ─────────────

/** 不在场的角色和世界上的事。stage 为 true 时用在舞台的面板里（深色底）。 */
export function WorldDynamicsList({ view, world, stage }: { view: OffscreenView; world: WorldDetail; stage?: boolean }) {
  const nameOf = (id: string | null) => world.characters.find((c) => c.id === id)?.name ?? '';
  const muted = stage ? 'text-white/65' : 'text-muted';
  const faint = stage ? 'text-white/45' : 'text-faint';
  if (!view.characters.length && !view.world.length) {
    return (
      <p className={cx('text-xs leading-relaxed', faint)} data-testid="world-dynamics-empty">
        还没有推演过。演过几拍以后，这里会写下不在场的角色在做什么。
      </p>
    );
  }
  return (
    <div className="space-y-3" data-testid="world-dynamics">
      {view.characters.map((s) => (
        <div key={s.characterId} className="text-sm" data-testid="world-dynamics-character">
          <div className="flex items-baseline gap-2">
            <span className="font-medium">{nameOf(s.characterId)}</span>
            <span className={cx('min-w-0 truncate text-xs', faint)}>{s.where}</span>
            {s.mood && <span className={cx('ml-auto shrink-0 text-xs', faint)}>{s.mood}</span>}
          </div>
          {s.did && <p className={cx('mt-0.5 text-xs leading-relaxed', muted)}>{s.did}</p>}
          {s.condition && <p className="mt-0.5 text-xs text-warn">{s.condition}</p>}
          {s.hook && (
            <p className={cx('mt-0.5 text-xs leading-relaxed', s.hook.due ? 'text-accent-strong' : faint)} data-testid="world-dynamics-hook">
              {s.hook.due ? '快要找上门：' : '之后会找上门：'}
              {s.hook.what}
              {s.hook.targetId && nameOf(s.hook.targetId) ? `（找${nameOf(s.hook.targetId)}）` : ''}
            </p>
          )}
        </div>
      ))}
      {view.world.length > 0 && (
        <div className={cx(view.characters.length > 0 && 'border-t pt-3', stage ? 'border-white/10' : 'border-line')}>
          <div className={cx('mb-1 text-xs', faint)}>世界上</div>
          <ul className="space-y-1">
            {[...view.world].reverse().map((w, i) => (
              <li key={i} className={cx('text-xs leading-relaxed', muted)} data-testid="world-dynamics-world">
                {w.time && <span className={faint}>{w.time} · </span>}
                {w.text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * 观察模式侧栏的「世界动态」：读到的位置变了再取一次（还没读到的推演不剧透）。
 * 这种玩法没开离屏模拟时不显示。
 */
export function WorldDynamicsCard({ playRef, world, readKey }: { playRef: PlayRef; world: WorldDetail; readKey: string }) {
  const [view, setView] = useState<OffscreenView | null | undefined>(undefined);
  const { worldId, playthroughId } = playRef;
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      engine.call('worldDynamics', { worldId, playthroughId }).then(
        (v) => alive && setView(v),
        () => {},
      );
    }, 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [worldId, playthroughId, readKey]);
  if (!view) return null;
  return (
    <Card className="p-4" data-testid="observe-world">
      <div className="mb-2 flex items-baseline justify-between text-xs">
        <span className="font-medium text-muted">世界动态</span>
        {view.runs > 0 && <span className="text-faint">推演过 {view.runs} 次</span>}
      </div>
      <WorldDynamicsList view={view} world={world} />
    </Card>
  );
}

const SPOILER_KEY = 'adv-world-spoiler-ok';

/** 剧情 ADV：第一次打开先提醒会剧透（记在这台电脑上）。打开时再取一次：推演是在后台跑的。 */
export function AdvWorldDynamics({ playRef, initial, world }: { playRef: PlayRef; initial: OffscreenView; world: WorldDetail }) {
  const [view, setView] = useState(initial);
  const { worldId, playthroughId } = playRef;
  useEffect(() => {
    let alive = true;
    engine.call('worldDynamics', { worldId, playthroughId }).then(
      (v) => alive && v && setView(v),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [worldId, playthroughId]);
  const [ok, setOk] = useState(() => {
    try {
      return localStorage.getItem(SPOILER_KEY) === '1';
    } catch {
      return false;
    }
  });
  if (!ok) {
    return (
      <div className="space-y-3 text-sm" data-testid="adv-world-spoiler">
        <p className="leading-relaxed text-white/75">这里能看到不在场的角色在做什么、世界上出了什么事。主角并不知道这些，看了会剧透。</p>
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            try {
              localStorage.setItem(SPOILER_KEY, '1');
            } catch {
              // 存不下也没关系：这一次照样打开
            }
            setOk(true);
          }}
          data-testid="adv-world-spoiler-ok"
        >
          知道了，打开
        </Button>
      </div>
    );
  }
  return <WorldDynamicsList view={view} world={world} stage />;
}
