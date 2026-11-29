/**
 * 剧情图编辑器右边的表单（docs/ARCHITECTURE.md 20.6）：幕、出口、条件积木、数值变化、检定、
 * 剧情图本身（核心、章、伏笔），手写剧本和它在舞台上的预览。
 */
import type { WorldDetail } from '@auto-adv/engine/api';
import { parseAdv } from '@auto-adv/engine/adv';
import { describeCondition } from '@auto-adv/engine/conditions';
import { previewScene } from '@auto-adv/engine/plotedit';
import type { PlotIssue } from '@auto-adv/engine/plotcheck';
import { buildTimeline } from '@auto-adv/engine/stage';
import {
  COMPARE_OPS,
  type CheckSpec,
  type CompareOp,
  type Condition,
  PLOT_LIMITS,
  type PlotExit,
  type PlotGraph,
  type PlotScene,
  type Scalar,
  type VarEffect,
  type VariableDef,
} from '@auto-adv/schema';
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { StageLayers, StageTextBox } from '../components/stage.tsx';
import { useColorOf } from '../components/story.tsx';
import { Badge, Button, cx, Input, Select, Textarea } from '../components/ui.tsx';
import { Chips, LField, LinesInput, type LockApi, LockIcon } from './WorldEditor.tsx';

export const ENDING_KIND = { good: '好结局', normal: '普通结局', bad: '坏结局' } as const;
export const sceneName = (graph: Pick<PlotGraph, 'scenes'>, id: string) => graph.scenes.find((s) => s.id === id)?.title || id;

// ───────────── 条件积木（16.3） ─────────────

type CondKind = 'none' | 'compare' | 'flag' | 'visited' | 'check' | 'all' | 'any' | 'not';

const COND_KINDS: { kind: CondKind; label: string }[] = [
  { kind: 'compare', label: '数值比较' },
  { kind: 'flag', label: '开关打开' },
  { kind: 'visited', label: '到过某一幕' },
  { kind: 'check', label: '检定结果' },
  { kind: 'all', label: '全部满足' },
  { kind: 'any', label: '任一满足' },
  { kind: 'not', label: '不满足' },
];

const OP_TEXT: Record<CompareOp, string> = { eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' };

function kindOf(c: Condition | undefined): CondKind {
  if (!c) return 'none';
  if ('all' in c) return 'all';
  if ('any' in c) return 'any';
  if ('not' in c) return 'not';
  if ('flag' in c) return 'flag';
  if ('visited' in c) return 'visited';
  if ('check' in c) return 'check';
  return 'compare';
}

function compareOf(c: Condition): { op: CompareOp; v: string; value: Scalar } {
  for (const op of COMPARE_OPS) if (op in c) {
    const [v, value] = (c as Record<CompareOp, [string, Scalar]>)[op];
    return { op, v, value };
  }
  return { op: 'gte', v: '', value: 0 };
}

interface CondCtx {
  variables: readonly VariableDef[];
  scenes: readonly PlotScene[];
}

/** 新建一种条件：尽量用已有的变量填好，能直接用。 */
function blankOf(kind: CondKind, ctx: CondCtx, from?: Condition): Condition | undefined {
  const num = ctx.variables.find((v) => v.type === 'number') ?? ctx.variables[0];
  const flag = ctx.variables.find((v) => v.type === 'boolean');
  switch (kind) {
    case 'none':
      return undefined;
    case 'compare':
      return num ? { gte: [num.id, num.type === 'number' ? (num.min ?? 0) : (num.initial as number)] } as Condition : { gte: ['var', 0] };
    case 'flag':
      return { flag: flag?.id ?? 'flag' };
    case 'visited':
      return { visited: ctx.scenes[0]?.id ?? 'sc_01' };
    case 'check':
      return { check: 'pass' };
    case 'all':
    case 'any': {
      const inner = from && kindOf(from) !== 'all' && kindOf(from) !== 'any' ? [from] : [];
      return kind === 'all' ? { all: inner } : { any: inner };
    }
    case 'not':
      return { not: from ?? blankOf('compare', ctx) ?? { check: 'pass' } };
  }
}

/** 一块条件积木：选种类，再填变量、比较、值；"全部满足 / 任一满足 / 不满足"里面再套积木。 */
function CondBlock({ value, onChange, ctx, depth, testId }: { value: Condition; onChange: (c: Condition | undefined) => void; ctx: CondCtx; depth: number; testId: string }) {
  const kind = kindOf(value);
  const head = (
    <Select
      className="h-8 w-28 shrink-0 text-xs"
      value={kind}
      data-testid={`${testId}-kind`}
      onChange={(e) => onChange(blankOf(e.target.value as CondKind, ctx, value))}
    >
      {COND_KINDS.map((k) => (
        <option key={k.kind} value={k.kind}>
          {k.label}
        </option>
      ))}
    </Select>
  );
  const remove = (
    <button type="button" className="shrink-0 px-1 text-xs text-faint hover:text-err" title="去掉这一条" onClick={() => onChange(undefined)} data-testid={`${testId}-remove`}>
      ✕
    </button>
  );
  if (kind === 'all' || kind === 'any' || kind === 'not') {
    const list: Condition[] = kind === 'not' ? [(value as { not: Condition }).not] : kind === 'all' ? (value as { all: Condition[] }).all : (value as { any: Condition[] }).any;
    const set = (next: Condition[]) => {
      if (kind === 'not') onChange(next[0] ? { not: next[0] } : undefined);
      else onChange(kind === 'all' ? { all: next } : { any: next });
    };
    return (
      <div className={cx('rounded-lg border border-line p-2', depth % 2 ? 'bg-panel' : 'bg-panel-2/60')} data-testid={testId}>
        <div className="mb-1.5 flex items-center gap-1.5">
          {head}
          <span className="flex-1 text-[11px] text-faint">{kind === 'all' ? '下面的都成立' : kind === 'any' ? '下面的有一条成立' : '下面这条不成立'}</span>
          {remove}
        </div>
        <div className="space-y-1.5 pl-3">
          {list.map((c, i) => (
            <CondBlock
              key={i}
              value={c}
              ctx={ctx}
              depth={depth + 1}
              testId={`${testId}-${i}`}
              onChange={(n) => set(n ? list.map((x, j) => (j === i ? n : x)) : list.filter((_, j) => j !== i))}
            />
          ))}
          {kind !== 'not' && (
            <button
              type="button"
              className="text-xs text-accent-strong hover:underline"
              data-testid={`${testId}-add`}
              onClick={() => set([...list, blankOf('compare', ctx) as Condition])}
            >
              ＋ 加一条
            </button>
          )}
        </div>
      </div>
    );
  }
  let body: ReactNode = null;
  if (kind === 'compare') {
    const { op, v, value: val } = compareOf(value);
    const def = ctx.variables.find((x) => x.id === v);
    const numeric = !def || def.type === 'number';
    const ops = numeric ? COMPARE_OPS : (['eq', 'ne'] as const);
    const make = (o: CompareOp, id: string, x: Scalar) => ({ [o]: [id, x] }) as Condition;
    const coerce = (raw: string, d: VariableDef | undefined): Scalar => {
      if (!d || d.type === 'number') return Number(raw) || 0;
      if (d.type === 'boolean') return raw === 'true';
      return raw;
    };
    // 种类、数值、比较、值放一行太挤：窄的时候数值和后面的换到下一行
    body = (
      <div className="flex min-w-[200px] flex-1 items-center gap-1.5">
        <Select
          className="h-8 min-w-0 flex-1 text-xs"
          value={v}
          data-testid={`${testId}-var`}
          onChange={(e) => {
            const d = ctx.variables.find((x) => x.id === e.target.value);
            const nextOp = d && d.type !== 'number' && op !== 'eq' && op !== 'ne' ? 'eq' : op;
            onChange(make(nextOp, e.target.value, d ? (d.type === 'number' ? (typeof val === 'number' ? val : 0) : d.initial) : val));
          }}
        >
          {!def && <option value={v}>{v || '（选一个数值）'}</option>}
          {ctx.variables.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label || x.id}
            </option>
          ))}
        </Select>
        <Select className="h-8 w-[72px] shrink-0 text-xs" value={op} data-testid={`${testId}-op`} onChange={(e) => onChange(make(e.target.value as CompareOp, v, val))}>
          {ops.map((o) => (
            <option key={o} value={o}>
              {OP_TEXT[o]}
            </option>
          ))}
        </Select>
        {def?.type === 'boolean' ? (
          <Select className="h-8 w-20 shrink-0 text-xs" value={String(val)} onChange={(e) => onChange(make(op, v, e.target.value === 'true'))}>
            <option value="true">开</option>
            <option value="false">关</option>
          </Select>
        ) : (
          <Input
            className="h-8 w-20 shrink-0 text-xs"
            type={numeric ? 'number' : 'text'}
            value={String(val)}
            data-testid={`${testId}-value`}
            onChange={(e) => onChange(make(op, v, coerce(e.target.value, def)))}
          />
        )}
      </div>
    );
  } else if (kind === 'flag') {
    const id = (value as { flag: string }).flag;
    const flags = ctx.variables.filter((x) => x.type === 'boolean');
    body = (
      <Select className="h-8 min-w-0 flex-1 text-xs" value={id} data-testid={`${testId}-flag`} onChange={(e) => onChange({ flag: e.target.value })}>
        {!flags.some((x) => x.id === id) && <option value={id}>{id}</option>}
        {flags.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label || x.id}
          </option>
        ))}
      </Select>
    );
  } else if (kind === 'visited') {
    const id = (value as { visited: string }).visited;
    body = (
      <Select className="h-8 min-w-0 flex-1 text-xs" value={id} data-testid={`${testId}-scene`} onChange={(e) => onChange({ visited: e.target.value })}>
        {!ctx.scenes.some((x) => x.id === id) && <option value={id}>{id}（不存在）</option>}
        {ctx.scenes.map((x) => (
          <option key={x.id} value={x.id}>
            {x.title || x.id}
          </option>
        ))}
      </Select>
    );
  } else if (kind === 'check') {
    const c = (value as { check: 'pass' | 'fail' }).check;
    body = (
      <Select className="h-8 min-w-0 flex-1 text-xs" value={c} onChange={(e) => onChange({ check: e.target.value as 'pass' | 'fail' })}>
        <option value="pass">这一幕最近一次检定通过</option>
        <option value="fail">这一幕最近一次检定失败</option>
      </Select>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid={testId}>
      {head}
      {body}
      {remove}
    </div>
  );
}

/** 条件编辑器：积木，或者切到 JSON 直接写（16.3）。 */
export function ConditionEditor({
  value,
  onChange,
  variables,
  scenes,
  testId = 'cond',
  readOnly,
}: {
  value: Condition | undefined;
  onChange: (c: Condition | undefined) => void;
  variables: readonly VariableDef[];
  scenes: readonly PlotScene[];
  testId?: string;
  readOnly?: boolean;
}) {
  const [json, setJson] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ctx = { variables, scenes };
  const names = { vars: new Map(variables.map((v) => [v.id, v])), scenes: new Map(scenes.map((s) => [s.id, s.title || s.id])) };
  const applyJson = (text: string) => {
    setJson(text);
    if (!text.trim()) {
      setErr(null);
      onChange(undefined);
      return;
    }
    try {
      onChange(JSON.parse(text) as Condition);
      setErr(null);
    } catch (e) {
      setErr(`JSON 写得不对：${(e as Error).message}`);
    }
  };
  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className="flex items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate text-muted" data-testid={`${testId}-text`}>
          {value ? describeCondition(value, names) : '没有条件（总是能走）'}
        </span>
        {!readOnly && (
          <button
            type="button"
            className="text-faint hover:text-fg"
            data-testid={`${testId}-json`}
            onClick={() => {
              setErr(null);
              setJson(json === null ? (value ? JSON.stringify(value) : '') : null);
            }}
          >
            {json === null ? 'JSON' : '积木'}
          </button>
        )}
      </div>
      {readOnly ? null : json !== null ? (
        <>
          <Textarea rows={3} className="font-mono text-xs" value={json} spellCheck={false} onChange={(e) => applyJson(e.target.value)} data-testid={`${testId}-json-editor`} placeholder='例如 {"gte": ["affinity.char_02", 60]}' />
          {err && <p className="text-xs text-err">{err}</p>}
        </>
      ) : value ? (
        <CondBlock value={value} onChange={onChange} ctx={ctx} depth={0} testId={`${testId}-b`} />
      ) : (
        <button type="button" className="text-xs text-accent-strong hover:underline" onClick={() => onChange(blankOf('compare', ctx))} data-testid={`${testId}-add`}>
          ＋ 加条件
        </button>
      )}
    </div>
  );
}

// ───────────── 数值变化、检定 ─────────────

function EffectsEditor({ value, onChange, variables }: { value: VarEffect[]; onChange: (v: VarEffect[]) => void; variables: readonly VariableDef[] }) {
  return (
    <div className="space-y-1.5" data-testid="exit-effects">
      {value.map((e, i) => {
        const def = variables.find((x) => x.id === e.var);
        const up = (n: VarEffect) => onChange(value.map((x, j) => (j === i ? n : x)));
        return (
          <div key={i} className="flex items-center gap-1.5">
            <Select className="h-8 min-w-0 flex-1 text-xs" value={e.var} onChange={(ev) => {
              const d = variables.find((x) => x.id === ev.target.value);
              up({ var: ev.target.value, op: d?.type === 'number' ? e.op : '=', value: d?.type === 'number' ? (typeof e.value === 'number' ? e.value : 0) : (d?.initial ?? e.value) });
            }}>
              {!def && <option value={e.var}>{e.var}</option>}
              {variables.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label || x.id}
                </option>
              ))}
            </Select>
            <Select className="h-8 w-14 shrink-0 text-xs" value={e.op} disabled={def && def.type !== 'number'} onChange={(ev) => up({ ...e, op: ev.target.value as VarEffect['op'] })}>
              <option value="+">+</option>
              <option value="-">−</option>
              <option value="=">=</option>
            </Select>
            {def?.type === 'boolean' ? (
              <Select className="h-8 w-20 shrink-0 text-xs" value={String(e.value)} onChange={(ev) => up({ ...e, value: ev.target.value === 'true' })}>
                <option value="true">开</option>
                <option value="false">关</option>
              </Select>
            ) : (
              <Input
                className="h-8 w-20 shrink-0 text-xs"
                type={def?.type === 'string' ? 'text' : 'number'}
                value={String(e.value)}
                onChange={(ev) => up({ ...e, value: def?.type === 'string' ? ev.target.value : Number(ev.target.value) || 0 })}
              />
            )}
            <button type="button" className="px-1 text-xs text-faint hover:text-err" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              ✕
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="text-xs text-accent-strong hover:underline disabled:opacity-40"
        disabled={!variables.length}
        data-testid="exit-effect-add"
        onClick={() => {
          const d = variables[0] as VariableDef;
          onChange([...value, { var: d.id, op: d.type === 'number' ? '+' : '=', value: d.type === 'number' ? 1 : d.initial }]);
        }}
      >
        ＋ 改一个数值
      </button>
    </div>
  );
}

function CheckEditor({ value, onChange, variables }: { value: CheckSpec | undefined; onChange: (v: CheckSpec | undefined) => void; variables: readonly VariableDef[] }) {
  const attrs = variables.filter((v) => v.type === 'number');
  return (
    <div className="space-y-1.5" data-testid="exit-check">
      <label className="flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? { dc: 12, label: '' } : undefined)} data-testid="exit-check-on" />
        选这条路时掷骰（d20 + 修正值，对比难度）
      </label>
      {value && (
        <div className="grid grid-cols-[1fr_72px] gap-1.5">
          <Select className="h-8 text-xs" value={value.var ?? ''} onChange={(e) => onChange({ ...value, var: e.target.value || undefined })}>
            <option value="">不加修正（纯运气）</option>
            {attrs.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label || v.id}
              </option>
            ))}
          </Select>
          <Input
            className="h-8 text-xs"
            type="number"
            min={1}
            max={40}
            value={value.dc}
            title="难度"
            onChange={(e) => onChange({ ...value, dc: Math.max(1, Math.min(40, Math.round(Number(e.target.value) || 1))) })}
          />
          <Input className="col-span-2 h-8 text-xs" value={value.label} placeholder="检定的名字（可以不写），比如：说服守卫" onChange={(e) => onChange({ ...value, label: e.target.value })} />
        </div>
      )}
    </div>
  );
}

// ───────────── 出口 ─────────────

export function ExitForm({
  graph,
  from,
  index,
  variables,
  lock,
  readOnly,
  onChange,
  onBack,
  onRemove,
  onInsert,
}: {
  graph: PlotGraph;
  from: PlotScene;
  index: number;
  variables: readonly VariableDef[];
  lock: LockApi;
  readOnly: boolean;
  onChange: (scene: PlotScene) => void;
  onBack: () => void;
  onRemove: () => void;
  onInsert: () => void;
}) {
  const e = from.exits[index] as PlotExit;
  const up = (next: PlotExit) => {
    const exits = from.exits.map((x, i) => (i === index ? next : x));
    const def = from.default === e.to ? (next.if ? undefined : next.to) : from.default;
    const { default: _d, ...rest } = from;
    onChange({ ...rest, exits, ...(def ? { default: def } : {}) });
  };
  const isDefault = from.default === e.to;
  const fork = from.exits.filter((x) => !x.auto).length >= 2;
  return (
    <div className="space-y-4" data-testid="exit-form">
      <div className="flex items-center gap-2">
        <button type="button" className="text-xs text-faint hover:text-fg" onClick={onBack} data-testid="exit-back">
          ← {from.title || from.id}
        </button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">→ {sceneName(graph, e.to)}</span>
      </div>
      <LField label="出口（这一幕所有的出口一起锁）" path="exits" lock={lock}>
        <span className="text-xs text-faint">{fork ? '这一幕是岔路：玩家从选项里选，或者导演按条件判断走哪条' : '只有一条路：演完就走'}</span>
      </LField>
      <fieldset disabled={readOnly} className="space-y-4">
        <LField label="去哪一幕">
          <Select value={e.to} onChange={(ev) => up({ ...e, to: ev.target.value })} data-testid="exit-to">
            {graph.scenes
              .filter((s) => s.id === e.to || (s.id !== from.id && !from.exits.some((x) => x.to === s.id)))
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || s.id}（{s.id}）
                </option>
              ))}
          </Select>
        </LField>
        <LField label="给玩家看的选项文字" hint={fork ? undefined : '只有一条路时可以不写'}>
          <Input value={e.label} onChange={(ev) => up({ ...e, label: ev.target.value })} data-testid="exit-label" placeholder="比如：一起去旧书库" />
        </LField>
        <LField label="给导演看的条件" hint="导演按这句话判断这条路该不该走，比如：主角答应帮忙">
          <Input value={e.when} onChange={(ev) => up({ ...e, when: ev.target.value })} data-testid="exit-when" />
        </LField>
        <LField label="条件（满足时这条路才打开）">
          <ConditionEditor
            value={e.if}
            variables={variables}
            scenes={graph.scenes}
            testId="exit-cond"
            onChange={(c) => {
              const { if: _old, ...rest } = e;
              up(c ? { ...rest, if: c } : { ...rest, auto: false });
            }}
          />
        </LField>
        <label className={cx('flex items-center gap-2 text-xs', e.if ? 'text-muted' : 'text-faint')}>
          <input type="checkbox" checked={e.auto} disabled={!e.if} onChange={(ev) => up({ ...e, auto: ev.target.checked })} data-testid="exit-auto" />
          条件一满足就直接走，不等这一幕演完
        </label>
        <label className={cx('flex items-center gap-2 text-xs', e.if ? 'text-faint' : 'text-muted')}>
          <input
            type="checkbox"
            checked={isDefault}
            disabled={!!e.if}
            data-testid="exit-default"
            onChange={(ev) => {
              const { default: _d, ...rest } = from;
              onChange(ev.target.checked ? { ...rest, default: e.to } : rest);
            }}
          />
          默认出口（演满最多几拍还没判出走哪条路时走这条；带条件的不能当默认）
        </label>
        <LField label="走这条路时改哪些数值">
          <EffectsEditor value={e.set} onChange={(set) => up({ ...e, set })} variables={variables} />
        </LField>
        <LField label="掷骰检定" hint={fork ? '结果记下来，下一幕的第一拍按结果演，条件里能用「检定结果」读到' : '只有岔路上的选项才掷骰'}>
          <CheckEditor
            value={e.check}
            variables={variables}
            onChange={(c) => {
              const { check: _old, ...rest } = e;
              up(c ? { ...rest, check: c } : rest);
            }}
          />
        </LField>
        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          <Button size="sm" variant="ghost" onClick={onInsert} data-testid="exit-ai-insert" title="让 AI 在这条路中间插一幕：前一幕演完先到新的一幕，再接着去原来的下一幕">
            让 AI 在这里插一幕
          </Button>
          <Button size="sm" variant="danger" onClick={onRemove} data-testid="exit-remove" className="ml-auto">
            删掉这条出口
          </Button>
        </div>
      </fieldset>
    </div>
  );
}

// ───────────── 幕 ─────────────

/** 要点：一行一条，原来的 id 按顺序留着（手写剧本里的 point 用的是它们）。 */
function pointsOf(scene: PlotScene, lines: string[], graph: PlotGraph): PlotScene['points'] {
  const used = new Set(graph.scenes.filter((s) => s.id !== scene.id).flatMap((s) => s.points.map((p) => p.id)));
  const out: PlotScene['points'] = [];
  for (const [i, text] of lines.entries()) {
    let id = scene.points[i]?.id ?? `${scene.id}_${i + 1}`;
    for (let n = i + 1; used.has(id) || out.some((p) => p.id === id); n++) id = `${scene.id}_${n + 1}`;
    out.push({ id, text });
  }
  return out;
}

export function SceneForm({
  world,
  graph,
  scene,
  lock,
  readOnly,
  onChange,
  onSelectExit,
  onAddExit,
  onBranch,
}: {
  world: WorldDetail;
  graph: PlotGraph;
  scene: PlotScene;
  lock: LockApi;
  readOnly: boolean;
  onChange: (scene: PlotScene) => void;
  onSelectExit: (index: number) => void;
  onAddExit: (to: string) => void;
  onBranch: () => void;
}) {
  const set = <K extends keyof PlotScene>(k: K, v: PlotScene[K]) => {
    const next = { ...scene, [k]: v };
    if (v === undefined) delete next[k];
    onChange(next);
  };
  const [target, setTarget] = useState('');
  const targets = graph.scenes.filter((s) => s.id !== scene.id && !scene.exits.some((e) => e.to === s.id));
  const plain = scene.exits.filter((e) => !e.if);
  return (
    <fieldset disabled={readOnly} className="space-y-4" data-testid="scene-form">
      <LField label="标题" path="title" lock={lock}>
        <Input value={scene.title} onChange={(e) => set('title', e.target.value)} data-testid="scene-title" />
      </LField>
      <LField label="章" path="chapter" lock={lock}>
        <Select value={scene.chapter ?? ''} onChange={(e) => set('chapter', e.target.value || undefined)} data-testid="scene-chapter">
          <option value="">（不分章）</option>
          {graph.chapters.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title || c.id}
            </option>
          ))}
        </Select>
      </LField>
      <LField label="这一幕要发生什么" path="what" lock={lock}>
        <Textarea rows={2} value={scene.what} onChange={(e) => set('what', e.target.value)} data-testid="scene-what" />
      </LField>
      <LField label={`要点（最多 ${PLOT_LIMITS.points} 条，陆续在故事里出现）`} path="points" lock={lock}>
        <LinesInput value={scene.points.map((p) => p.text)} onChange={(lines) => set('points', pointsOf(scene, lines, graph))} testId="scene-points" />
      </LField>
      <LField label="演到什么算演完" path="done" lock={lock}>
        <Input value={scene.done} onChange={(e) => set('done', e.target.value)} data-testid="scene-done" />
      </LField>
      <LField label="建议的地点" path="location" lock={lock}>
        <Select value={scene.location ?? ''} onChange={(e) => set('location', e.target.value || undefined)} data-testid="scene-location">
          <option value="">（不指定）</option>
          {world.locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </Select>
      </LField>
      <LField label="建议出场的角色" path="cast" lock={lock}>
        <Chips options={world.characters.map((c) => ({ id: c.id, name: c.name }))} value={scene.cast} onChange={(v) => set('cast', v)} testId="scene-cast" />
      </LField>
      <div className="grid grid-cols-2 gap-3">
        <LField label="最少演几拍" path="minBeats" lock={lock}>
          <Input type="number" min={0} value={scene.minBeats} onChange={(e) => set('minBeats', Math.max(0, Math.round(Number(e.target.value) || 0)))} />
        </LField>
        <LField label="最多演几拍" path="maxBeats" lock={lock}>
          <Input type="number" min={1} value={scene.maxBeats} onChange={(e) => set('maxBeats', Math.max(1, Math.round(Number(e.target.value) || 1)))} />
        </LField>
      </div>
      <LField label="结局" path="ending" lock={lock}>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={!!scene.ending}
            data-testid="scene-ending"
            onChange={(e) => {
              if (e.target.checked) {
                const { default: _d, ...rest } = scene;
                onChange({ ...rest, exits: [], ending: { kind: 'normal', hidden: false, text: '' } });
              } else set('ending', undefined);
            }}
          />
          这是结局{!scene.ending && scene.exits.length > 0 && <span className="text-xs text-faint">（结局没有出口：打开以后这一幕的 {scene.exits.length} 个出口会去掉）</span>}
        </label>
        {scene.ending && (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <Select className="w-32" value={scene.ending.kind} onChange={(e) => set('ending', { ...(scene.ending as NonNullable<PlotScene['ending']>), kind: e.target.value as 'good' })} data-testid="scene-ending-kind">
                {Object.entries(ENDING_KIND).map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
              </Select>
              <label className="flex items-center gap-1.5 text-xs text-muted">
                <input type="checkbox" checked={scene.ending.hidden} onChange={(e) => set('ending', { ...(scene.ending as NonNullable<PlotScene['ending']>), hidden: e.target.checked })} />
                隐藏结局（达成之前不计入结局总数）
              </label>
            </div>
            <Textarea rows={2} value={scene.ending.text} placeholder="收场要求：结局要写出什么" onChange={(e) => set('ending', { ...(scene.ending as NonNullable<PlotScene['ending']>), text: e.target.value })} data-testid="scene-ending-text" />
          </div>
        )}
      </LField>
      {!scene.ending && (
        <LField label={`出口（最多 ${PLOT_LIMITS.exits} 个；两个以上就是岔路）`} path="exits" lock={lock}>
          <div className="space-y-1.5" data-testid="scene-exits">
            {scene.exits.length === 0 && <p className="text-xs text-err">还没有出口：不是结局的幕至少要有一个出口。也可以在图上从这一幕右边的圆点拉一条线。</p>}
            {scene.exits.map((e, i) => (
              <button
                key={`${e.to}${i}`}
                type="button"
                onClick={() => onSelectExit(i)}
                data-testid={`scene-exit-${i}`}
                className="flex w-full items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-left text-xs transition-colors hover:border-line-strong hover:bg-panel-2"
              >
                <span className="min-w-0 flex-1 truncate">
                  → {sceneName(graph, e.to)}
                  {e.label && <span className="text-muted">（{e.label}）</span>}
                </span>
                {e.if && <Badge tone="accent">条件</Badge>}
                {e.auto && <Badge tone="warn">自动</Badge>}
                {e.check && <Badge>检定</Badge>}
                {e.set.length > 0 && <Badge>改数值</Badge>}
                {scene.default === e.to && <Badge tone="ok">默认</Badge>}
              </button>
            ))}
            {scene.exits.length < PLOT_LIMITS.exits && (
              <div className="flex items-center gap-1.5 pt-1">
                <Select className="h-8 min-w-0 flex-1 text-xs" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="scene-exit-target">
                  <option value="">加一条出口，去……</option>
                  {targets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || s.id}（{s.id}）
                    </option>
                  ))}
                </Select>
                <Button
                  size="sm"
                  disabled={!target}
                  data-testid="scene-exit-add"
                  onClick={() => {
                    onAddExit(target);
                    setTarget('');
                  }}
                >
                  加
                </Button>
              </div>
            )}
            <div className="flex items-center gap-2 pt-1">
              <Button size="sm" variant="ghost" disabled={scene.exits.length >= PLOT_LIMITS.exits} onClick={onBranch} data-testid="scene-ai-branch" title="让 AI 从这一幕多开一条支线（1～3 幕），最后回到你选的一幕，或者以新的结局收尾">
                让 AI 加一条支线
              </Button>
            </div>
          </div>
        </LField>
      )}
      {!scene.ending && plain.length > 0 && (
        <LField label="默认出口" path="default" lock={lock} hint="演满最多几拍还没判出走哪条路时走这条；带条件的出口不能当默认">
          <Select value={scene.default ?? ''} onChange={(e) => set('default', e.target.value || undefined)} data-testid="scene-default">
            <option value="">（不设）</option>
            {plain.map((e) => (
              <option key={e.to} value={e.to}>
                {sceneName(graph, e.to)}
              </option>
            ))}
          </Select>
        </LField>
      )}
    </fieldset>
  );
}

// ───────────── 剧情图本身：核心、章、伏笔 ─────────────

const CONTROL = {
  guided: '引导：导演按剧情图推进，允许小的偏离',
  linear: '线性：严格按剧情图走',
  sandbox: '沙盒：剧情图只是参考，跟着玩家走',
} as const;

const pad = (n: number) => String(n).padStart(2, '0');
const nextNum = (ids: readonly string[], prefix: string) => {
  let n = 0;
  for (const id of ids) {
    const m = new RegExp(`^${prefix}_(\\d+)$`).exec(id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${prefix}_${pad(n + 1)}`;
};

export function GraphForm({ graph, readOnly, onChange }: { graph: PlotGraph; readOnly: boolean; onChange: (g: PlotGraph) => void }) {
  const whole = graph._meta.locked.includes('*');
  return (
    <fieldset disabled={readOnly} className="space-y-5" data-testid="graph-form">
      <label className="flex items-start gap-2 text-sm text-muted">
        <input
          type="checkbox"
          className="mt-1"
          checked={whole}
          onChange={(e) => onChange({ ...graph, _meta: { ...graph._meta, locked: e.target.checked ? ['*'] : [] } })}
          data-testid="graph-lock"
        />
        <span>
          <span className="inline-flex items-center gap-1">
            <LockIcon open={!whole} /> 整张剧情图锁住
          </span>
          <span className="block text-xs text-faint">重抽「剧情图」这一步时原样留下。只想留几幕的话，在那几幕上锁字段。</span>
        </span>
      </label>
      <LField label="故事核心">
        <Textarea rows={3} value={graph.premise} onChange={(e) => onChange({ ...graph, premise: e.target.value })} data-testid="graph-premise" />
      </LField>
      <LField label="导演怎么用剧情图">
        <Select value={graph.control} onChange={(e) => onChange({ ...graph, control: e.target.value as PlotGraph['control'] })}>
          {Object.entries(CONTROL).map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </Select>
      </LField>
      <LField label="章（只用来分组和出标题卡）">
        <div className="space-y-1.5" data-testid="graph-chapters">
          {graph.chapters.map((c, i) => (
            <div key={c.id} className="flex items-center gap-1.5">
              <span className="w-12 shrink-0 font-mono text-[11px] text-faint">{c.id}</span>
              <Input className="h-8 text-sm" value={c.title} onChange={(e) => onChange({ ...graph, chapters: graph.chapters.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
              <button
                type="button"
                className="px-1 text-xs text-faint hover:text-err"
                title="删掉这一章（里面的幕变成不分章）"
                onClick={() =>
                  onChange({
                    ...graph,
                    chapters: graph.chapters.filter((x) => x.id !== c.id),
                    scenes: graph.scenes.map((s) => {
                      if (s.chapter !== c.id) return s;
                      const { chapter: _c, ...rest } = s;
                      return rest;
                    }),
                  })
                }
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="text-xs text-accent-strong hover:underline"
            data-testid="graph-chapter-add"
            onClick={() => onChange({ ...graph, chapters: [...graph.chapters, { id: nextNum(graph.chapters.map((c) => c.id), 'ch'), title: `第 ${graph.chapters.length + 1} 章` }] })}
          >
            ＋ 加一章
          </button>
        </div>
      </LField>
      <LField label="伏笔（埋在哪一幕、在哪一幕回收）">
        <div className="space-y-2" data-testid="graph-threads">
          {graph.threads.map((t, i) => {
            const up = (n: typeof t) => onChange({ ...graph, threads: graph.threads.map((x, j) => (j === i ? n : x)) });
            const pick = (k: 'plant' | 'payoff', v: string) => {
              const { [k]: _old, ...rest } = t;
              up(v ? { ...rest, [k]: v } : rest);
            };
            return (
              <div key={t.id} className="space-y-1.5 rounded-lg border border-line p-2">
                <div className="flex items-center gap-1.5">
                  <Input className="h-8 text-sm" value={t.text} placeholder="埋下什么" onChange={(e) => up({ ...t, text: e.target.value })} />
                  <button type="button" className="px-1 text-xs text-faint hover:text-err" onClick={() => onChange({ ...graph, threads: graph.threads.filter((_, j) => j !== i) })}>
                    ✕
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['plant', 'payoff'] as const).map((k) => (
                    <Select key={k} className="h-8 text-xs" value={t[k] ?? ''} onChange={(e) => pick(k, e.target.value)}>
                      <option value="">{k === 'plant' ? '埋在……（不指定）' : '回收在……（不指定）'}</option>
                      {t[k] && !graph.scenes.some((s) => s.id === t[k]) && <option value={t[k]}>{t[k]}</option>}
                      {graph.scenes.map((s) => (
                        <option key={s.id} value={s.id}>
                          {k === 'plant' ? '埋在' : '回收在'}「{s.title || s.id}」
                        </option>
                      ))}
                    </Select>
                  ))}
                </div>
              </div>
            );
          })}
          <button
            type="button"
            className="text-xs text-accent-strong hover:underline"
            data-testid="graph-thread-add"
            onClick={() => onChange({ ...graph, threads: [...graph.threads, { id: nextNum(graph.threads.map((t) => t.id), 'thread'), text: '' }] })}
          >
            ＋ 加一条伏笔
          </button>
        </div>
      </LField>
    </fieldset>
  );
}

// ───────────── 手写剧本和预览 ─────────────

const SCRIPT_HELP = `一行一条指令：narrate "旁白"、角色 id "台词"、show 角色 表情 位置、bg 背景、bgm 曲子、point 要点 id、set 变量 +1、
choice 下面缩进写选项、if {"flag": "变量"} 下面缩进、jump 幕 id（只能去这一幕的出口）。`;

export function ScriptEditor({
  scene,
  text,
  issues,
  readOnly,
  lock,
  focusLine,
  onChange,
  onHistory,
}: {
  scene: PlotScene;
  text: string;
  /** 结构检查里这一幕剧本的问题（带行号）。 */
  issues: readonly (PlotIssue & { error: boolean })[];
  readOnly: boolean;
  lock: LockApi;
  /** 点了检查结果跳过来的行。 */
  focusLine: number | null;
  onChange: (text: string) => void;
  onHistory: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const deferred = useDeferredValue(text);
  const parsed = useMemo(() => (deferred.trim() ? parseAdv(deferred) : null), [deferred]);
  const lineCount = Math.max(1, text.split('\n').length);
  const bad = new Map<number, string>();
  for (const e of parsed?.errors ?? []) bad.set(e.line, e.message);
  for (const i of issues) if (i.line && i.error && !bad.has(i.line)) bad.set(i.line, i.message.replace(/^剧本：/, ''));
  const goLine = (line: number) => {
    const el = ref.current;
    if (!el) return;
    const lines = el.value.split('\n');
    const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    el.focus();
    el.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    el.scrollTop = Math.max(0, (line - 4) * 18);
  };
  useEffect(() => {
    if (focusLine) goLine(focusLine);
  }, [focusLine]);
  const list = [
    ...(parsed?.errors ?? []).map((e) => ({ line: e.line, message: e.message, error: true })),
    ...issues.filter((i) => !(parsed?.errors ?? []).some((e) => e.line === i.line && `剧本：${e.message}` === i.message)).map((i) => ({ line: i.line, message: i.message.replace(/^剧本：/, ''), error: i.error })),
  ];
  return (
    <div className="space-y-2" data-testid="script-editor">
      <div className="flex items-center gap-2">
        <LField label="手写剧本" path="script" lock={lock}>
          <span className="sr-only">剧本</span>
        </LField>
        <span className="ml-auto" />
        <Button size="sm" variant="ghost" onClick={onHistory} data-testid="script-history">
          历史
        </Button>
        {text.trim() && !readOnly && (
          <Button size="sm" variant="ghost" onClick={() => onChange('')} data-testid="script-clear" title="清空以后这一幕由 AI 演出">
            清空
          </Button>
        )}
      </div>
      {!text.trim() && (
        <div className="rounded-lg border border-dashed border-line p-3 text-xs leading-relaxed text-faint">
          这一幕现在由 AI 演出。写了剧本就照着剧本演，不调模型。
          {!readOnly && (
            <button
              type="button"
              className="ml-1 text-accent-strong hover:underline"
              data-testid="script-start"
              onClick={() => onChange(`# ${scene.title || scene.id}\nnarrate "……"\n`)}
            >
              开始写剧本
            </button>
          )}
        </div>
      )}
      {(text.trim() || text) && (
        <div className="flex max-h-[420px] overflow-hidden rounded-lg border border-line bg-bg focus-within:border-accent">
          <div ref={gutter} className="shrink-0 overflow-hidden py-2 pr-2 pl-2 text-right font-mono text-[11px] leading-[18px] text-faint select-none">
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i} className={cx(bad.has(i + 1) && 'text-err')} title={bad.get(i + 1)} data-bad={bad.has(i + 1) ? 'true' : undefined}>
                {i + 1}
              </div>
            ))}
          </div>
          <textarea
            ref={ref}
            value={text}
            readOnly={readOnly}
            spellCheck={false}
            wrap="off"
            rows={Math.min(22, Math.max(8, lineCount + 1))}
            data-testid="script-text"
            onChange={(e) => onChange(e.target.value)}
            onScroll={(e) => {
              if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
            }}
            className="min-w-0 flex-1 resize-none bg-transparent py-2 pr-2 font-mono text-xs leading-[18px] text-fg outline-none"
          />
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-faint">{SCRIPT_HELP}</p>
      {list.length > 0 && (
        <ul className="space-y-0.5 text-xs" data-testid="script-errors">
          {list.map((e, i) => (
            <li key={i}>
              <button type="button" className={cx('text-left hover:underline', e.error ? 'text-err' : 'text-warn')} onClick={() => e.line && goLine(e.line)}>
                {e.line ? `第 ${e.line} 行：` : ''}
                {e.message}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 这一幕在舞台上的样子（20.6）：照着剧本播，不调模型；遇到选项选第一个。 */
export function ScenePreview({ world, graph, scene, script }: { world: WorldDetail; graph: PlotGraph; scene: PlotScene; script: string }) {
  const deferred = useDeferredValue(script);
  const colorOf = useColorOf(world);
  const tint = (id: string | null, name: string) => colorOf(id, name) ?? '#a194ff';
  const timeline = useMemo(() => {
    const events = previewScene({ graph, variables: world.variables, characters: world.characters, scene: scene.id, script: deferred });
    return buildTimeline(events, { characters: world.characters, graph });
  }, [graph, world, scene.id, deferred]);
  const steps = timeline.steps;
  const [cursor, setCursor] = useState(0);
  useEffect(() => {
    setCursor((c) => Math.min(c, Math.max(0, steps.length - 1)));
  }, [steps.length]);
  const step = steps[cursor];
  const stepKey = `${cursor}:${step?.eventId ?? ''}:${step?.index ?? 0}`;
  const stage = step?.view ?? timeline.end;
  const textLen = [...(step?.text?.text ?? '')].length;
  return (
    <div className="space-y-2" data-testid="script-preview">
      <div
        className="relative w-full overflow-hidden rounded-lg bg-black text-white select-none"
        style={{ aspectRatio: '16 / 9', containerType: 'inline-size' }}
        data-step={cursor}
        data-steps={steps.length}
      >
        <StageLayers p="preview" stage={stage} step={step} stepKey={stepKey} tint={tint} />
        {step?.kind === 'card' && step.card && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60">
            {step.card.chapter && <div className="text-[2cqw] text-white/60">{step.card.chapter}</div>}
            <div className="text-[3.4cqw] font-semibold">{step.card.title}</div>
          </div>
        )}
        {step?.kind !== 'card' && (
          <StageTextBox
            p="preview"
            text={step?.text ?? null}
            shown={textLen}
            typed
            tint={tint}
            extra={!step ? <span className="text-white/50">{script.trim() ? '（剧本里没有能播的内容）' : '（没有剧本：这一幕由 AI 演出，这里只能看到开场的画面）'}</span> : step.kind !== 'text' ? <span className="text-white/50">（{step.kind === 'check' ? '检定' : step.kind === 'wait' ? `停顿 ${step.seconds ?? 1} 秒` : '画面变化'}）</span> : null}
            toolbar={<></>}
          />
        )}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted">
        <Button size="sm" variant="ghost" disabled={cursor <= 0} onClick={() => setCursor(cursor - 1)} data-testid="preview-prev">
          上一步
        </Button>
        <span data-testid="preview-pos">
          {steps.length ? `${cursor + 1} / ${steps.length}` : '0 / 0'}
        </span>
        <Button size="sm" variant="ghost" disabled={cursor >= steps.length - 1} onClick={() => setCursor(cursor + 1)} data-testid="preview-next">
          下一步
        </Button>
        <span className="ml-auto text-faint">只放画面，不调模型；遇到选项选第一个能选的</span>
      </div>
    </div>
  );
}
