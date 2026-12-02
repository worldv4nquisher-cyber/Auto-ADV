/**
 * 创世用的表单（20.2、20.3、20.11）：按步骤分组的"更多世界选项"、每一步的模型和附加要求、向导停在哪几步。
 * 新建世界页、设置里的「创世」、世界的设置都用这几个。
 */
import type { SettingsView } from '@auto-adv/engine/api';
import {
  type DesignatedCharacter,
  type DesignatedLocation,
  GENESIS_STEPS,
  type GenesisOptions,
  type GenesisStepId,
  migrateGenesisOptions,
  type StepRoute,
  WIZARD_STOPS,
  type WizardStopId,
} from '@auto-adv/schema';
import { type ReactNode, useState } from 'react';
import { Button, cx, Field, Input, Select, Textarea } from './ui.tsx';

export const RATING_NAMES = { all: '全年龄', teen: '青少年', mature: '成人向' } as const;
export const LENGTH_NAMES = { short: '短篇', medium: '中篇', long: '长篇', endless: '不设上限' } as const;
export const PLAY_MODE_NAMES = { chat: '自由对话', adv: '剧情 ADV', observer: '观察模式' } as const;
export const GENESIS_MODE_NAMES = {
  oneClick: { name: '一键', hint: '一口气生成完，生成完再改' },
  wizard: { name: '向导', hint: '在几个地方停下来给你看，改好了再往下' },
  manual: { name: '手动', hint: '建一个空世界自己写，哪块想让 AI 写就点一下' },
} as const;
const ROLE_NAMES = { heroine: '女主角', hero: '男主角', rival: '对手', antagonist: '反派', mentor: '导师', npc: '其他角色' } as const;
const CONTROL_NAMES = { sandbox: '沙盒（自由走）', guided: '引导（有主线，可以偏）', linear: '线性（照着走）' } as const;
const BRANCHING_NAMES = { few: '少', some: '适中', many: '多' } as const;

const stepName = (id: GenesisStepId) => GENESIS_STEPS.find((s) => s.id === id)?.name ?? id;
const blank = (v: string) => (v.trim() ? v : undefined);

/**
 * 设置里存的"更多世界选项"默认值：每一步的模型和附加要求不算在里面（它们另有设置，运行时按世界、设置、职责一层层退回）。
 */
export function defaultOptions(raw: unknown): GenesisOptions {
  return { ...migrateGenesisOptions(raw), models: {}, notes: {} };
}

/** 一项都没填。 */
export function isBlankOptions(o: GenesisOptions): boolean {
  return JSON.stringify(o) === JSON.stringify(defaultOptions(undefined));
}

// ───────────── 选模型 ─────────────

const routeKey = (r: StepRoute | undefined) => (r ? `${r.endpointId}\u0000${r.model}` : '');

/** 选一个接入点上的模型；空的是"用默认"（placeholder 说默认是什么）。 */
export function ModelPicker({
  settings,
  value,
  onChange,
  placeholder = '用默认',
  className,
  testId,
}: {
  settings: SettingsView | null;
  value: StepRoute | undefined;
  onChange: (v: StepRoute | undefined) => void;
  placeholder?: string;
  className?: string;
  testId?: string;
}) {
  const endpoints = settings?.endpoints ?? [];
  const known = endpoints.some((e) => e.id === value?.endpointId && e.models.includes(value.model));
  return (
    <Select
      className={className}
      value={routeKey(value)}
      data-testid={testId}
      onChange={(e) => {
        if (!e.target.value) return onChange(undefined);
        const [endpointId = '', model = ''] = e.target.value.split('\u0000');
        // 换模型时保留温度和输出上限
        onChange({ ...(value ?? {}), endpointId, model });
      }}
    >
      <option value="">{placeholder}</option>
      {value && !known && <option value={routeKey(value)}>{value.model}（接入点不在了）</option>}
      {endpoints.map((ep) =>
        ep.models.length ? (
          <optgroup key={ep.id} label={ep.name}>
            {ep.models.map((m) => (
              <option key={m} value={`${ep.id}\u0000${m}`}>
                {m}
              </option>
            ))}
          </optgroup>
        ) : null,
      )}
    </Select>
  );
}

// ───────────── 向导停在哪几步 ─────────────

/** fanfic：false 不列「原作」（不是同人世界），不给全列（设置里的默认，同人世界才用得上「原作」）。 */
export function StopsPicker({
  value,
  onChange,
  testId = 'wizard-stops',
  fanfic,
}: {
  value: WizardStopId[];
  onChange: (v: WizardStopId[]) => void;
  testId?: string;
  fanfic?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5" data-testid={testId}>
      {WIZARD_STOPS.filter((s) => fanfic !== false || s.id !== 'canon').map((s) => (
        <label key={s.id} className="flex items-center gap-1.5 text-sm text-muted">
          <input
            type="checkbox"
            checked={value.includes(s.id)}
            data-stop={s.id}
            onChange={(e) => onChange(WIZARD_STOPS.map((x) => x.id).filter((id) => (id === s.id ? e.target.checked : value.includes(id))))}
          />
          {s.name}
          {s.id === 'canon' && fanfic === undefined && <span className="text-[11px] text-faint">（同人世界）</span>}
        </label>
      ))}
    </div>
  );
}

// ───────────── 每一步的模型和附加要求 ─────────────

/** 一步的模型和附加要求（一行）。fallback：没选的时候用什么（显示在"用默认"里）。 */
export function StepExtras({
  settings,
  step,
  model,
  note,
  onModel,
  onNote,
  fallback,
  notePlaceholder = '原样交给模型，比如：反派不要太脸谱化',
  noModel = false,
}: {
  settings: SettingsView | null;
  step: GenesisStepId;
  model: StepRoute | undefined;
  note: string | undefined;
  onModel: (v: StepRoute | undefined) => void;
  onNote: (v: string | undefined) => void;
  fallback?: string;
  notePlaceholder?: string;
  /** 不显示模型（预设里不存模型：接入点是这台电脑上的）。 */
  noModel?: boolean;
}) {
  return (
    <div className={cx('col-span-full grid gap-3 border-t border-dashed border-line pt-3', noModel ? 'grid-cols-1' : 'grid-cols-[200px_1fr]')} data-step-extras={step}>
      {!noModel && (
        <Field label="这一步用的模型">
          <ModelPicker settings={settings} value={model} onChange={onModel} placeholder={fallback ? `用默认（${fallback}）` : '用默认'} testId={`step-model-${step}`} />
        </Field>
      )}
      <Field label="这一步的附加要求">
        <Input
          value={note ?? ''}
          onChange={(e) => onNote(blank(e.target.value))}
          placeholder={settings?.genesis.notes[step] ? `用默认：${settings.genesis.notes[step]}` : notePlaceholder}
          data-testid={`step-note-${step}`}
        />
      </Field>
    </div>
  );
}

/** "用默认"指的是哪个模型：设置里这一步的默认，再退回「创世」职责、「默认」职责。 */
export function defaultModelName(settings: SettingsView | null, step: GenesisStepId, layer: 'world' | 'settings' = 'world'): string {
  const own = layer === 'world' ? settings?.genesis.models[step] : undefined;
  const r = own ?? settings?.roles.worldgen ?? settings?.roles.default;
  return r?.model ?? '没配';
}

// ───────────── 更多世界选项 ─────────────

function Section({ title, hint, children, open, onToggle, testId }: { title: string; hint?: string; children: ReactNode; open: boolean; onToggle: () => void; testId: string }) {
  return (
    <div className="border-t border-line first:border-t-0" data-testid={testId}>
      <button type="button" className="flex w-full items-center gap-2 px-5 py-2.5 text-left text-sm hover:bg-panel-2" onClick={onToggle} data-testid={`${testId}-toggle`}>
        <span className="w-3 text-faint">{open ? '▾' : '▸'}</span>
        <span className="font-medium">{title}</span>
        {hint && <span className="truncate text-xs text-faint">{hint}</span>}
      </button>
      {open && <div className="grid grid-cols-2 gap-4 px-5 pt-1 pb-4">{children}</div>}
    </div>
  );
}

function NumberSelect({ value, onChange, from, to, unit, def, testId }: { value: number | undefined; onChange: (v: number | undefined) => void; from: number; to: number; unit: string; def: string; testId?: string }) {
  return (
    <Select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} data-testid={testId}>
      <option value="">{def}</option>
      {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => (
        <option key={n} value={n}>
          {n} {unit}
        </option>
      ))}
    </Select>
  );
}

function TriSelect({ value, onChange, yes, no, testId }: { value: boolean | undefined; onChange: (v: boolean | undefined) => void; yes: string; no: string; testId?: string }) {
  return (
    <Select value={value === undefined ? '' : value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'yes')} data-testid={testId}>
      <option value="">交给 AI</option>
      <option value="yes">{yes}</option>
      <option value="no">{no}</option>
    </Select>
  );
}

/** 一个枚举的下拉框，空的是"交给 AI"。 */
function EnumSelect<K extends string>({ value, names, onChange, def = '交给 AI', testId }: { value: K | undefined; names: Record<K, string>; onChange: (v: K | undefined) => void; def?: string; testId?: string }) {
  return (
    <Select value={value ?? ''} onChange={(e) => onChange((e.target.value || undefined) as K | undefined)} data-testid={testId}>
      <option value="">{def}</option>
      {(Object.entries(names) as [K, string][]).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </Select>
  );
}

const CHAR_MORE: { key: keyof DesignatedCharacter; label: string; placeholder: string }[] = [
  { key: 'gender', label: '性别', placeholder: '' },
  { key: 'age', label: '年龄', placeholder: '' },
  { key: 'appearance', label: '外貌', placeholder: '比如：总穿一件旧雨衣' },
  { key: 'speech', label: '说话方式', placeholder: '比如：说话慢，爱打比方' },
  { key: 'background', label: '经历', placeholder: '' },
  { key: 'goals', label: '目标', placeholder: '几个的话用分号隔开' },
];

function DesignatedCharacters({ value, onChange }: { value: DesignatedCharacter[]; onChange: (v: DesignatedCharacter[]) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const put = (i: number, c: DesignatedCharacter) => onChange(value.map((x, j) => (j === i ? c : x)));
  return (
    <div className="col-span-full space-y-2" data-testid="designated-characters">
      <div className="text-xs font-medium text-muted">指定的角色（填了的定下来，没填的 AI 补）</div>
      {value.map((c, i) => (
        <div key={i} className="panel rounded-lg p-2.5" data-designated-character={i}>
          <div className="grid grid-cols-[140px_120px_1fr_auto] items-center gap-2">
            <Input value={c.name} onChange={(e) => put(i, { ...c, name: e.target.value })} placeholder="名字" data-testid="dc-name" />
            <EnumSelect value={c.role === 'protagonist' ? undefined : c.role} names={ROLE_NAMES} onChange={(role) => put(i, { ...c, role })} testId="dc-role" />
            <Input value={c.summary ?? ''} onChange={(e) => put(i, { ...c, summary: blank(e.target.value) })} placeholder="一句话介绍" data-testid="dc-summary" />
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setOpen(open === i ? null : i)}>
                {open === i ? '收起' : '更多'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onChange(value.filter((_, j) => j !== i))} title="去掉">
                ✕
              </Button>
            </div>
          </div>
          {open === i && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {CHAR_MORE.map((f) => (
                <Field key={f.key} label={f.label}>
                  <Input value={(c[f.key] as string | undefined) ?? ''} onChange={(e) => put(i, { ...c, [f.key]: blank(e.target.value) })} placeholder={f.placeholder} />
                </Field>
              ))}
            </div>
          )}
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={() => onChange([...value, { name: '' }])} data-testid="dc-add" disabled={value.length >= 12}>
        加一个角色
      </Button>
    </div>
  );
}

function DesignatedLocations({ value, onChange }: { value: DesignatedLocation[]; onChange: (v: DesignatedLocation[]) => void }) {
  const put = (i: number, l: DesignatedLocation) => onChange(value.map((x, j) => (j === i ? l : x)));
  return (
    <div className="col-span-full space-y-2" data-testid="designated-locations">
      <div className="text-xs font-medium text-muted">指定的地点</div>
      {value.map((l, i) => (
        <div key={i} className="grid grid-cols-[160px_1fr_auto] items-center gap-2" data-designated-location={i}>
          <Input value={l.name} onChange={(e) => put(i, { ...l, name: e.target.value })} placeholder="名字" data-testid="dl-name" />
          <Input value={l.description ?? ''} onChange={(e) => put(i, { ...l, description: blank(e.target.value) })} placeholder="描述（可以不写）" data-testid="dl-description" />
          <Button size="sm" variant="ghost" onClick={() => onChange(value.filter((_, j) => j !== i))} title="去掉">
            ✕
          </Button>
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={() => onChange([...value, { name: '' }])} data-testid="dl-add" disabled={value.length >= 12}>
        加一个地点
      </Button>
    </div>
  );
}

/**
 * "更多世界选项"（20.2）：按创世步骤分组，都可以不填。每组最后是这一步用的模型和附加要求。
 * extras：每组最后显示什么。all 模型和附加要求；notes 只有附加要求（预设）；none 都不显示（设置里的默认选项，那里另有一张表）。
 */
export function GenesisOptionsForm({
  value,
  onChange,
  settings,
  extras: extrasMode = 'all',
}: {
  value: GenesisOptions;
  onChange: (v: GenesisOptions) => void;
  settings: SettingsView | null;
  extras?: 'all' | 'notes' | 'none';
}) {
  const withExtras = extrasMode !== 'none';
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpen((s) => new Set(s.has(k) ? [...s].filter((x) => x !== k) : [...s, k]));
  const o = value;
  const brief = (p: Partial<GenesisOptions['brief']>) => onChange({ ...o, brief: { ...o.brief, ...p } });
  const cast = (p: Partial<GenesisOptions['cast']>) => onChange({ ...o, cast: { ...o.cast, ...p } });
  const plot = (p: Partial<GenesisOptions['plot']>) => onChange({ ...o, plot: { ...o.plot, ...p } });
  const extras = (step: GenesisStepId) =>
    withExtras && (
      <StepExtras
        settings={settings}
        step={step}
        model={o.models[step]}
        note={o.notes[step]}
        fallback={defaultModelName(settings, step)}
        noModel={extrasMode === 'notes'}
        onModel={(r) => {
          const { [step]: _, ...rest } = o.models;
          onChange({ ...o, models: r ? { ...rest, [step]: r } : rest });
        }}
        onNote={(n) => {
          const { [step]: _, ...rest } = o.notes;
          onChange({ ...o, notes: n ? { ...rest, [step]: n } : rest });
        }}
      />
    );
  const filled = (...xs: unknown[]) => xs.some((x) => (Array.isArray(x) ? x.length : x !== undefined && x !== ''));
  const hint = (step: GenesisStepId, ...xs: unknown[]) =>
    [filled(...xs) && '填了一些', o.models[step] && `用 ${o.models[step]?.model}`, o.notes[step] && '有附加要求'].filter(Boolean).join(' · ') || undefined;

  return (
    <div data-testid="genesis-options">
      <Section title="简报和风格" hint={hint('brief', ...Object.values(o.brief))} open={open.has('brief')} onToggle={() => toggle('brief')} testId="opt-brief">
        <Field label="题材">
          <Input value={o.brief.genre ?? ''} onChange={(e) => brief({ genre: blank(e.target.value) })} placeholder="比如：海港悬疑" data-testid="opt-genre" />
        </Field>
        <Field label="基调">
          <Input value={o.brief.tone ?? ''} onChange={(e) => brief({ tone: blank(e.target.value) })} placeholder="比如：阴郁中带着温情" data-testid="opt-tone" />
        </Field>
        <Field label="时代">
          <Input value={o.brief.era ?? ''} onChange={(e) => brief({ era: blank(e.target.value) })} placeholder="比如：蒸汽与电灯交替的年代" />
        </Field>
        <Field label="主题" hint="几个的话用顿号隔开">
          <Input value={o.brief.themes ?? ''} onChange={(e) => brief({ themes: blank(e.target.value) })} placeholder="比如：归乡、秘密" />
        </Field>
        <div className="col-span-full grid grid-cols-4 gap-4">
          <Field label="内容分级">
            <EnumSelect value={o.brief.rating} names={RATING_NAMES} onChange={(rating) => brief({ rating })} testId="opt-rating" />
          </Field>
          <Field label="篇幅">
            <EnumSelect value={o.brief.length} names={LENGTH_NAMES} onChange={(length) => brief({ length })} def="交给 AI（不设上限）" testId="opt-length" />
          </Field>
          <Field label="默认玩法">
            <EnumSelect value={o.brief.defaultMode} names={PLAY_MODE_NAMES} onChange={(defaultMode) => brief({ defaultMode })} />
          </Field>
          <Field label="叙述人称">
            <EnumSelect value={o.brief.pov} names={{ first: '第一人称', second: '第二人称', third: '第三人称' }} onChange={(pov) => brief({ pov })} def="交给 AI（第二人称）" />
          </Field>
        </div>
        <Field label="文风" className="col-span-full">
          <Textarea rows={2} value={o.brief.prose ?? ''} onChange={(e) => brief({ prose: blank(e.target.value) })} placeholder="比如：短句为主，多写声音和气味" data-testid="opt-prose" />
        </Field>
        <Field label="文风例句" hint="一行一句" className="col-span-full">
          <Textarea rows={2} value={o.brief.samples ?? ''} onChange={(e) => brief({ samples: blank(e.target.value) })} />
        </Field>
        <Field label="画风">
          <Input value={o.brief.art ?? ''} onChange={(e) => brief({ art: blank(e.target.value) })} placeholder="比如：水彩质感的日系插画" data-testid="opt-art" />
        </Field>
        <Field label="音乐风格">
          <Input value={o.brief.music ?? ''} onChange={(e) => brief({ music: blank(e.target.value) })} placeholder="比如：钢琴和大提琴，慢节奏" />
        </Field>
        <Field label="画风里不要的" hint="反向提示词" className="col-span-full">
          <Input value={o.brief.artNegative ?? ''} onChange={(e) => brief({ artNegative: blank(e.target.value) })} placeholder="比如：写实照片，3D 渲染" data-testid="opt-art-negative" />
        </Field>
        {extras('brief')}
      </Section>

      <Section title="世界观" hint={hint('worldview', o.worldview.length, o.worldview.must)} open={open.has('worldview')} onToggle={() => toggle('worldview')} testId="opt-worldview">
        <Field label="篇幅">
          <EnumSelect value={o.worldview.length} names={{ short: '短（400～800 字）', medium: '中（800～1500 字）', long: '长（1500～2500 字）' }} onChange={(length) => onChange({ ...o, worldview: { ...o.worldview, length } })} def="交给 AI（中）" />
        </Field>
        <div />
        <Field label="必须写进去的设定" className="col-span-full">
          <Textarea rows={2} value={o.worldview.must ?? ''} onChange={(e) => onChange({ ...o, worldview: { ...o.worldview, must: blank(e.target.value) } })} placeholder="比如：港口每逢雾潮之夜封港" data-testid="opt-worldview-must" />
        </Field>
        {extras('worldview')}
      </Section>

      <Section
        title="角色"
        hint={hint('cast', o.cast.count, o.cast.protagonist, o.cast.protagonistName, o.cast.protagonistGender, o.cast.protagonistDescription, o.cast.characters)}
        open={open.has('cast')}
        onToggle={() => toggle('cast')}
        testId="opt-cast"
      >
        <Field label="主角">
          <Select value={o.cast.protagonist ?? 'fixed'} onChange={(e) => cast({ protagonist: e.target.value === 'none' ? 'none' : undefined })} data-testid="opt-protagonist">
            <option value="fixed">有主角（你来扮演）</option>
            <option value="none">没有固定主角（适合观察模式）</option>
          </Select>
        </Field>
        <Field label="其他角色数量" hint="指定的角色算在内">
          <NumberSelect value={o.cast.count} onChange={(count) => cast({ count })} from={0} to={12} unit="个" def="交给 AI（3 个）" testId="opt-cast-count" />
        </Field>
        {o.cast.protagonist !== 'none' && (
          <>
            <Field label="主角名字">
              <Input value={o.cast.protagonistName ?? ''} onChange={(e) => cast({ protagonistName: blank(e.target.value) })} placeholder="自动生成" data-testid="opt-protagonist-name" />
            </Field>
            <Field label="主角性别">
              <Input value={o.cast.protagonistGender ?? ''} onChange={(e) => cast({ protagonistGender: blank(e.target.value) })} placeholder="自动生成" />
            </Field>
            <Field label="主角设定" className="col-span-full">
              <Input
                value={o.cast.protagonistDescription ?? ''}
                onChange={(e) => cast({ protagonistDescription: blank(e.target.value) })}
                placeholder="例如：刚转学来的高二学生，有一台旧相机"
              />
            </Field>
          </>
        )}
        <DesignatedCharacters value={o.cast.characters} onChange={(characters) => cast({ characters })} />
        {extras('cast')}
      </Section>

      <Section title="地点" hint={hint('locations', o.locations.count, o.locations.locations)} open={open.has('locations')} onToggle={() => toggle('locations')} testId="opt-locations">
        <Field label="地点数量" hint="指定的地点算在内">
          <NumberSelect value={o.locations.count} onChange={(count) => onChange({ ...o, locations: { ...o.locations, count } })} from={1} to={12} unit="个" def="交给 AI（4～6 个）" testId="opt-location-count" />
        </Field>
        <div />
        <DesignatedLocations value={o.locations.locations} onChange={(locations) => onChange({ ...o, locations: { ...o.locations, locations } })} />
        {extras('locations')}
      </Section>

      <Section title="剧情图" hint={hint('plot', ...Object.values(o.plot))} open={open.has('plot')} onToggle={() => toggle('plot')} testId="opt-plot">
        <div className="col-span-full grid grid-cols-4 gap-4">
          <Field label="幕数">
            <NumberSelect value={o.plot.scenes} onChange={(scenes) => plot({ scenes })} from={3} to={40} unit="幕" def="按篇幅" />
          </Field>
          <Field label="章数">
            <NumberSelect value={o.plot.chapters} onChange={(chapters) => plot({ chapters })} from={1} to={10} unit="章" def="交给 AI" />
          </Field>
          <Field label="结局数">
            <NumberSelect value={o.plot.endings} onChange={(endings) => plot({ endings })} from={1} to={8} unit="个" def="交给 AI" testId="opt-endings" />
          </Field>
          <Field label="岔路">
            <EnumSelect value={o.plot.branching} names={BRANCHING_NAMES} onChange={(branching) => plot({ branching })} />
          </Field>
          <Field label="推进方式" className="col-span-2">
            <EnumSelect value={o.plot.control} names={CONTROL_NAMES} onChange={(control) => plot({ control })} testId="opt-control" />
          </Field>
          <Field label="隐藏结局">
            <TriSelect value={o.plot.hiddenEnding} onChange={(hiddenEnding) => plot({ hiddenEnding })} yes="要" no="不要" />
          </Field>
          <Field label="坏结局">
            <TriSelect value={o.plot.badEnding} onChange={(badEnding) => plot({ badEnding })} yes="要" no="不要" />
          </Field>
          <Field label="数值" hint="好感、标记这些">
            <TriSelect value={o.plot.variables} onChange={(variables) => plot({ variables })} yes="用" no="不用" testId="opt-variables" />
          </Field>
          <Field label="掷骰检定">
            <TriSelect value={o.plot.variables === false ? false : o.plot.checks} onChange={(checks) => plot({ checks })} yes="用" no="不用" />
          </Field>
          <Field label="想要的数值" className="col-span-2">
            <Input value={o.plot.variableHints ?? ''} disabled={o.plot.variables === false} onChange={(e) => plot({ variableHints: blank(e.target.value) })} placeholder="比如：好感度、理智" />
          </Field>
        </div>
        {extras('plot')}
      </Section>

      <Section title="设定集" hint={hint('lore', o.lore.count, o.lore.must)} open={open.has('lore')} onToggle={() => toggle('lore')} testId="opt-lore">
        <Field label="条目数" hint="0 是不要设定集">
          <NumberSelect value={o.lore.count} onChange={(count) => onChange({ ...o, lore: { ...o.lore, count } })} from={0} to={40} unit="条" def="交给 AI（8～12 条）" testId="opt-lore-count" />
        </Field>
        <Field label="必须有的条目">
          <Input value={o.lore.must ?? ''} onChange={(e) => onChange({ ...o, lore: { ...o.lore, must: blank(e.target.value) } })} placeholder="比如：港口的货币、雾潮" />
        </Field>
        {extras('lore')}
      </Section>

      <Section title="开场" hint={hint('opening', o.opening.location, o.opening.present, o.opening.what)} open={open.has('opening')} onToggle={() => toggle('opening')} testId="opt-opening">
        <Field label="开场地点" hint="写地点的名字">
          <Input value={o.opening.location ?? ''} onChange={(e) => onChange({ ...o, opening: { ...o.opening, location: blank(e.target.value) } })} placeholder="交给 AI" data-testid="opt-opening-location" />
        </Field>
        <Field label="在场角色" hint="写名字，顿号隔开">
          <Input
            value={(o.opening.present ?? []).join('、')}
            onChange={(e) => {
              const present = e.target.value.split(/[、，,]/).map((x) => x.trim());
              onChange({ ...o, opening: { ...o.opening, present: present.some(Boolean) ? present : undefined } });
            }}
            placeholder="交给 AI"
          />
        </Field>
        <Field label="开场要发生什么" className="col-span-full">
          <Input value={o.opening.what ?? ''} onChange={(e) => onChange({ ...o, opening: { ...o.opening, what: blank(e.target.value) } })} placeholder="比如：主角在码头被人认出来" />
        </Field>
        {extras('opening')}
      </Section>

      <div className="border-t border-line px-5 py-4">
        <Field label="对整个世界的其他要求" hint="每一步都会带上">
          <Textarea rows={2} value={o.extra ?? ''} onChange={(e) => onChange({ ...o, extra: blank(e.target.value) })} placeholder="例如：不要超自然元素；角色名用日式名字" data-testid="opt-extra" />
        </Field>
      </div>
    </div>
  );
}

/** 每一步的模型和附加要求的表（设置里的默认、世界的设置用）。 */
export function StepExtrasTable({
  settings,
  models,
  notes,
  onChange,
  layer,
  fanfic,
}: {
  settings: SettingsView | null;
  models: GenesisOptions['models'];
  notes: GenesisOptions['notes'];
  onChange: (models: GenesisOptions['models'], notes: GenesisOptions['notes']) => void;
  /** settings：设置里的默认（没选用「创世」职责）；world：世界里的（没选用设置里的默认）。 */
  layer: 'settings' | 'world';
  /** 世界一层：是不是同人世界（不是就不列「原作」）。 */
  fanfic?: boolean;
}) {
  return (
    <div className="space-y-2" data-testid={`step-extras-${layer}`}>
      {GENESIS_STEPS.filter((s) => fanfic !== false || s.id !== 'canon').map((s) => (
        <div key={s.id} className={cx('grid grid-cols-[90px_220px_1fr] items-center gap-3')}>
          <span className="text-sm" title={s.id === 'canon' ? '只有同人世界有这一步' : undefined}>
            {stepName(s.id)}
          </span>
          <ModelPicker
            settings={settings}
            value={models[s.id]}
            placeholder={`用默认（${layer === 'world' ? defaultModelName(settings, s.id) : defaultModelName(settings, s.id, 'settings')}）`}
            testId={`step-model-${s.id}`}
            onChange={(r) => {
              const { [s.id]: _, ...rest } = models;
              onChange(r ? { ...rest, [s.id]: r } : rest, notes);
            }}
          />
          <Input
            value={notes[s.id] ?? ''}
            placeholder={layer === 'world' && settings?.genesis.notes[s.id] ? `用默认：${settings.genesis.notes[s.id]}` : '附加要求（可以不写）'}
            data-testid={`step-note-${s.id}`}
            onChange={(e) => {
              const { [s.id]: _, ...rest } = notes;
              onChange(models, e.target.value ? { ...rest, [s.id]: e.target.value } : rest);
            }}
          />
        </div>
      ))}
    </div>
  );
}
