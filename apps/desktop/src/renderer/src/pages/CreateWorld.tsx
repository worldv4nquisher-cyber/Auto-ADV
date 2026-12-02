import type { GenesisEstimate } from '@auto-adv/engine/api';
import {
  composeOptions,
  type FanficEntry,
  GENESIS_STEPS,
  type GenesisMode,
  genesisSteps,
  GenesisOptions,
  type PresetKind,
  ROLE_LABELS,
  stopSteps,
  switchOptions,
  WIZARD_STOPS,
  type WizardStopId,
} from '@auto-adv/schema';
import { useEffect, useRef, useState } from 'react';
import { draftPeople, type FanficDraft, FanficForm, fanficDraft, fanficInput, useMoment } from '../components/fanfic.tsx';
import { defaultOptions, GENESIS_MODE_NAMES, GenesisOptionsForm, isBlankOptions, StopsPicker } from '../components/genesis.tsx';
import { PresetChips, PresetEditor, styleOnly } from '../components/presets.tsx';
import { Button, Card, Field, Input, PageHeader, Segmented, Textarea, cx, useToast } from '../components/ui.tsx';
import { formatTokens } from '../lib/format.ts';
import { engine, errorMessage } from '../lib/engine.ts';
import { useGenesis } from '../lib/genesis.tsx';
import { useRouter } from '../lib/router.tsx';
import { useSettings } from '../lib/settings.tsx';

export function CreateWorldPage({ initialSeed, initialGenre, initialSource }: { initialSeed?: string; initialGenre?: string; initialSource?: string } = {}) {
  const { navigate } = useRouter();
  const { settings, refresh } = useSettings();
  const genesis = useGenesis();
  const toast = useToast();
  const [seed, setSeed] = useState(initialSeed ?? '');
  const [title, setTitle] = useState('');
  // 题材和风格预设（20.7）：选了就把它们填的项合进"更多世界选项"
  const [genre, setGenre] = useState('random');
  const [style, setStyle] = useState<string | null>(null);
  const [savingPreset, setSavingPreset] = useState<PresetKind | null>(null);
  const [presetBusy, setPresetBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [mode, setMode] = useState<GenesisMode>('oneClick');
  const [stops, setStops] = useState<WizardStopId[]>(WIZARD_STOPS.map((s) => s.id));
  const [opts, setOpts] = useState<GenesisOptions>(() => GenesisOptions.parse({}));
  const [busy, setBusy] = useState(false);
  // 从灵感，还是从原作（同人，23.5）
  const [from, setFrom] = useState<'seed' | 'source'>(initialSource ? 'source' : 'seed');
  const [fan, setFan] = useState<FanficDraft>(() => fanficDraft(null, initialSource));
  const { moment, error: momentError } = useMoment(fan);
  const fanfic = from === 'source';
  const fanInput = fanfic ? fanficInput(fan, moment) : null;
  // 设置里的默认值（创建方式、停靠点、更多世界选项）：页面打开时填一次
  const inited = useRef(false);
  useEffect(() => {
    if (!settings || inited.current) return;
    inited.current = true;
    setMode(settings.genesis.mode);
    setStops(settings.genesis.stops);
    setFan((d) => ({ ...d, entry: settings.fanfic.entry, later: settings.fanfic.later }));
    // 主页一句话创世栏选了题材：像在这里点了那个题材一样，把它填的项盖上去
    const g = initialGenre && settings.presets.some((p) => p.id === initialGenre && p.kind === 'genre') ? initialGenre : null;
    setOpts(g ? composeOptions(defaultOptions(settings.genesis.defaults), settings.presets.find((p) => p.id === g)?.options ?? {}) : defaultOptions(settings.genesis.defaults));
    if (g) setGenre(g);
  }, [settings, initialGenre]);

  const presets = settings?.presets ?? [];
  const genres = presets.filter((p) => p.kind === 'genre');
  const styles = presets.filter((p) => p.kind === 'style');
  const layer = (id: string | null) => (id ? (presets.find((p) => p.id === id)?.options ?? {}) : {});
  /** 默认值、题材、风格一层层盖上去的样子。 */
  const composed = (g: string, st: string | null) => composeOptions(defaultOptions(settings?.genesis.defaults), layer(g), layer(st));
  // 换预设：还是上一个预设填的项换成新的，你改过的留着
  const pickGenre = (id: string | null) => {
    const next = id ?? 'random';
    setOpts((o) => switchOptions(o, composed(genre, style), composed(next, style)));
    setGenre(next);
  };
  const pickStyle = (id: string | null) => {
    setOpts((o) => switchOptions(o, composed(genre, style), composed(genre, id)));
    setStyle(id);
  };
  const genrePrompt = presets.find((p) => p.id === genre)?.prompt;

  const route = settings?.roles.worldgen ?? settings?.roles.default;
  const routeName = route
    ? `${settings?.endpoints.find((e) => e.id === route.endpointId)?.name ?? '?'} / ${route.model}`
    : null;
  // 每一步的模型和附加要求不存进默认值（设置里另有一张表）
  const changedFromDefault = !!settings && JSON.stringify(defaultOptions(opts)) !== JSON.stringify(defaultOptions(settings.genesis.defaults));
  // 同人世界不能手动建（要用模型读原作、写人物）
  const effMode: GenesisMode = fanfic && mode === 'manual' ? 'oneClick' : mode;
  const stopSet = stopSteps(effMode === 'wizard' ? stops : []);
  const steps = genesisSteps(fanfic);

  const create = async () => {
    setBusy(true);
    try {
      const worldId = await genesis.create({
        seed,
        title: title.trim() || undefined,
        options: opts,
        mode: effMode,
        ...(effMode === 'wizard' ? { stops: fanfic ? stops : stops.filter((x) => x !== 'canon') } : {}),
        ...(fanInput ? { fanfic: fanInput } : { preset: genre }),
      });
      navigate({ page: 'world', worldId });
    } catch (err) {
      toast('err', errorMessage(err));
      setBusy(false);
    }
  };

  const saveDefaults = async () => {
    try {
      const d = defaultOptions(opts);
      await engine.call('saveGenesisSettings', { settings: { defaults: isBlankOptions(d) ? null : d } });
      await refresh();
      toast('ok', '以后新建世界默认按这些选项填');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };

  /** 把现在的选项存成一个题材或风格预设，存好就选上它。 */
  const savePreset = async (v: { kind: PresetKind; name: string; prompt: string; options: GenesisOptions }) => {
    setPresetBusy(true);
    try {
      const saved = await engine.call('savePreset', v);
      await refresh();
      if (saved.kind === 'genre') setGenre(saved.id);
      else setStyle(saved.id);
      setSavingPreset(null);
      toast('ok', `已存成${saved.kind === 'genre' ? '题材' : '风格'}预设「${saved.name}」`);
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setPresetBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {savingPreset && (
        <PresetEditor
          settings={settings}
          title="存成预设"
          initial={{ kind: savingPreset, name: '', prompt: savingPreset === 'genre' ? (genrePrompt ?? '') : '', options: savingPreset === 'style' ? styleOnly(opts) : { ...opts, models: {} } }}
          saving={presetBusy}
          onSave={(v) => void savePreset(v)}
          onClose={() => setSavingPreset(null)}
        />
      )}
      <PageHeader
        title="新建世界"
        subtitle={fanfic ? '从原作库里的一部作品分出一个世界：改一件事、沿原作走，或者换一个世界。' : '写一句灵感，或者什么都不写，交给 AI。'}
        actions={
          <Button variant="ghost" onClick={() => navigate({ page: 'home' })}>
            返回
          </Button>
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-5xl grid-cols-[1fr_280px] gap-6 px-8 py-8">
          <div className="space-y-5">
            <Segmented
              value={from}
              onChange={setFrom}
              items={[
                { value: 'seed', label: '从灵感' },
                { value: 'source', label: '从原作（同人）' },
              ]}
              testIdPrefix="create-from"
            />
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted">怎么建</span>
              <div className={cx('grid gap-2', fanfic ? 'grid-cols-2' : 'grid-cols-3')} data-testid="genesis-mode">
                {(Object.keys(GENESIS_MODE_NAMES) as GenesisMode[])
                  .filter((m) => !fanfic || m !== 'manual')
                  .map((m) => (
                  <button
                    key={m}
                    type="button"
                    data-mode={m}
                    onClick={() => setMode(m)}
                    data-on={effMode === m}
                    className="choice-card rounded-xl px-3 py-2.5 text-left"
                  >
                    <div className="text-sm font-medium">{GENESIS_MODE_NAMES[m].name}</div>
                    <div className="mt-0.5 text-xs leading-snug text-muted">{GENESIS_MODE_NAMES[m].hint}</div>
                  </button>
                ))}
              </div>
              {effMode === 'wizard' && (
                <div className="mt-1 flex items-center gap-3">
                  <span className="shrink-0 text-xs text-faint">写完这几块停下来给你看：</span>
                  <StopsPicker value={stops} onChange={setStops} fanfic={fanfic} />
                </div>
              )}
            </div>

            {fanfic && <FanficForm value={fan} onChange={setFan} moment={moment} momentError={momentError} />}

            <Field
              label={fanfic ? '还想要什么（可以留空）' : effMode === 'manual' ? '灵感（可以留空；之后让 AI 写的时候会参考）' : '灵感（可以留空）'}
            >
              <Textarea
                data-testid="seed"
                rows={fanfic ? 2 : 4}
                value={seed}
                onChange={(e) => setSeed(e.target.value)}
                placeholder={fanfic ? '例如：多写两个人之间的感情线，节奏慢一点' : '例如：一座只在雨天出现的图书馆，管理员是个不会说谎的少女'}
                autoFocus={!fanfic}
              />
            </Field>

            {!fanfic && (
              <>
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted">题材</span>
                  <PresetChips presets={genres} value={genre} onChange={pickGenre} testId="genre-presets" />
                  {genrePrompt && <span className="text-xs text-faint">题材方向：{genrePrompt}</span>}
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted">风格</span>
                  <PresetChips presets={styles} value={style} onChange={pickStyle} none="不选" testId="style-presets" />
                  <span className="text-xs text-faint">选了题材和风格，"更多世界选项"里会填好对应的项（规模、剧情、画风、文风、音乐），还能再改。</span>
                </div>
              </>
            )}

            <Field label={effMode === 'manual' ? '世界名' : '世界名（可以留空，自动起名）'}>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={effMode === 'manual' ? '新世界' : '自动起名'} data-testid="world-title" />
            </Field>

            <Card>
              <button
                type="button"
                className="flex w-full items-center justify-between px-5 py-3 text-sm text-muted hover:text-fg"
                onClick={() => setMore((m) => !m)}
                data-testid="more-options"
              >
                <span>
                  更多世界选项
                  <span className="ml-2 text-xs text-faint">
                    {fanfic ? '原作来的人物、地点、文风已经定了；这里的角色数量是另加的原创角色' : '按步骤分组，都可以不填；填了的就是定了的，AI 照着写'}
                  </span>
                </span>
                <span>{more ? '收起' : '展开'}</span>
              </button>
              {more && (
                <div className="border-t border-line">
                  <GenesisOptionsForm value={opts} onChange={setOpts} settings={settings} />
                  <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setOpts(GenesisOptions.parse({}));
                        setGenre('random');
                        setStyle(null);
                      }}
                    >
                      全部清空
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSavingPreset('genre')} data-testid="options-save-preset">
                      存成题材预设
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSavingPreset('style')} data-testid="options-save-style">
                      存成风格预设
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!changedFromDefault} onClick={() => void saveDefaults()} data-testid="options-save-default">
                      存为默认
                    </Button>
                  </div>
                </div>
              )}
            </Card>

            <div className="flex items-center gap-3">
              <Button
                variant="primary"
                data-testid="create-world"
                loading={busy}
                disabled={(!route && effMode !== 'manual') || (fanfic && !fanInput)}
                onClick={create}
              >
                {effMode === 'manual' ? '建一个空世界' : effMode === 'wizard' ? '开始向导' : fanfic ? '创建同人世界' : '创建世界'}
              </Button>
              {!route && effMode !== 'manual' && <span className="text-xs text-err">还没有给「默认」职责指定模型</span>}
              {fanfic && route && !fanInput && <span className="text-xs text-faint">{fan.sourceId ? '至少带一个原作人物进世界' : '先选一部读过的原作'}</span>}
            </div>
          </div>

          <div className="space-y-3">
            <Card className="p-5">
              <div className="text-xs font-medium text-muted">{effMode === 'manual' ? '建好以后' : '将会生成'}</div>
              {effMode === 'manual' ? (
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  不调模型，直接建一个空世界（上面填了的选项先写进去）。每一块都可以自己写，想让 AI 写哪块就在世界页点一下，也可以让 AI 加一个角色、地点或设定。
                </p>
              ) : (
                <ol className="mt-3 space-y-2">
                  {steps.map((s, i) => (
                    <li key={s.id} className="flex gap-2 text-sm">
                      <span className="w-4 text-faint">{i + 1}</span>
                      <span>
                        {s.name}
                        <span className="ml-1.5 text-xs text-faint">{s.hint}</span>
                        {stopSet.has(s.id) && <span className="ml-1.5 text-[11px] text-accent-strong">停下来看</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Card>
            {effMode !== 'manual' && <UsageEstimate options={opts} fanfic={fanfic ? { people: Math.max(1, draftPeople(fan, moment).length), entry: fan.entry } : undefined} />}
            {routeName && effMode !== 'manual' && (
              <p className="px-1 text-xs leading-relaxed text-faint">
                使用模型：{routeName}
                <br />
                （{settings?.roles.worldgen ? ROLE_LABELS.worldgen.name : `${ROLE_LABELS.default.name}职责`}，可在设置 → 职责路由里修改；每一步另选的在"更多世界选项"里）
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const range = ([a, b]: [number, number], unit: string) => (a === b ? `${a} ${unit}` : `${a}～${b} ${unit}`);
/** 估算的钱：保留两位小数（不到一分的写"不到 ¥0.01"）。 */
const cash = (x: number, currency: string) => {
  const sign = currency === 'CNY' ? '¥' : '$';
  return x > 0 && x < 0.01 ? `不到 ${sign}0.01` : `${sign}${x.toFixed(2)}`;
};
const money = ([a, b]: [number, number], currency: string) => (a === b ? cash(a, currency) : `${cash(a, currency)}～${cash(b, currency)}`);

/**
 * 创世前估算新世界的素材用量（6.5、18.3）：按素材设置和角色数量，给出图片张数、音乐首数、每拍念的字数；
 * 设置里填了单价就折算成钱。估算是可选的，设置里没打开就不显示。
 */
function UsageEstimate({ options, fanfic }: { options: GenesisOptions; fanfic?: { people: number; entry: FanficEntry } }) {
  const { navigate } = useRouter();
  const [est, setEst] = useState<GenesisEstimate | null>(null);
  const [steps, setSteps] = useState(false);
  // 估算在本地算，很快；选项一变就重新算
  const key = JSON.stringify([options, fanfic ?? null]);
  useEffect(() => {
    let live = true;
    const [o, f] = JSON.parse(key) as [GenesisOptions, { people: number; entry: FanficEntry } | null];
    engine.call('estimateAssets', { options: o, ...(f ? { fanfic: f } : {}) }).then(
      (e) => live && setEst(e),
      () => live && setEst(null),
    );
    return () => {
      live = false;
    };
  }, [key]);
  if (!est?.enabled) return null;
  const im = est.images;
  const cost = est.cost;
  const text = est.text;
  const tok = ([a, b]: [number, number]) => (a === b ? formatTokens(a) : `${formatTokens(a)}～${formatTokens(b)}`);
  return (
    <Card className="p-5" data-testid="usage-estimate">
      <div className="text-xs font-medium text-muted">预计用量</div>
      {text && (
        <div className="mt-3 text-sm" data-testid="usage-text">
          <div>
            创世的文本约 {tok([text.input[0] + text.output[0], text.input[1] + text.output[1]])} token
            {text.costs.map((c) => (
              <span key={c.currency} data-testid="usage-text-cost">
                ，约 {money(c.range, c.currency)}
              </span>
            ))}
          </div>
          <div className="text-xs text-faint">
            输入 {tok(text.input)}，输出 {tok(text.output)}
            {text.missingModel && '；有的步骤还没配模型'}
            {text.unpriced && (text.costs.length ? '；有的模型没填单价，钱只算了一部分' : '；在接入点里填了模型单价就能折成钱')}
          </div>
          {text.reasoningUnknown && (
            <div className="text-xs text-faint" data-testid="usage-text-reasoning">
              有的模型还没有调用记录：会先想一大段的推理模型，输出可能多出好几倍（用过一次以后按记录估）。
            </div>
          )}
          <button type="button" className="mt-1 text-xs text-accent-strong hover:underline" onClick={() => setSteps((x) => !x)} data-testid="usage-text-steps">
            {steps ? '收起每一步' : '看每一步'}
          </button>
          {steps && (
            <ul className="mt-1 space-y-0.5 text-xs text-muted">
              {text.steps.map((s) => (
                <li key={s.step} className="flex justify-between gap-2">
                  <span>{GENESIS_STEPS.find((x) => x.id === s.step)?.name}</span>
                  <span className="text-right">
                    {s.input[1] + s.output[1] === 0 ? '不调模型' : `${tok([s.input[0] + s.output[0], s.input[1] + s.output[1]])}${s.cost && s.currency ? ` · ${money(s.cost, s.currency)}` : ''}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="mt-4 text-xs font-medium text-muted">素材</div>
      <ul className="mt-2 space-y-2 text-sm">
        {cost?.upfront && (
          <li data-testid="usage-cost">
            开局约 {money(cost.upfront, cost.currency)}
            <div className="text-xs text-faint">按设置里填的单价算{cost.voicePer100Beats ? '，不含语音' : ''}</div>
          </li>
        )}
        {est.imageReady ? (
          <>
            <li data-testid="usage-images">
              开局画 {range(im.upfront, '张')}
              <div className="text-xs text-faint">
                背景 {range(im.backgrounds, '张')}，立绘 {range(im.sprites, '张')}（含表情差分）
              </div>
            </li>
            <li className="text-xs text-faint">
              玩的时候：CG 每个周目 {range(im.cgs, '张')}；时段背景用到才画，最多 {im.timeOfDay[1]} 张
              {cost?.perPlaythrough && `（每个周目约 ${money(cost.perPlaythrough, cost.currency)}）`}
            </li>
            <li className="text-xs text-faint">
              每个世界最多画 {im.cap} 张（算上重抽{cost?.cap !== null && cost?.cap !== undefined ? `，约 ${cash(cost.cap, cost.currency)}` : ''}），可以在设置里改
            </li>
          </>
        ) : (
          <li className="text-xs text-faint">没配图像模型：不画图，舞台上用占位图</li>
        )}
        <li data-testid="usage-music">
          {est.music.tracks ? `音乐：生成 ${est.music.tracks} 首` : '音乐：不生成'}
          {est.music.note && <div className="text-xs text-faint">{est.music.note}</div>}
        </li>
        <li data-testid="usage-voice">
          {est.voice ? `语音：每拍约 ${range(est.voice.perBeat, '字')}` : '语音：不配音'}
          {cost?.voicePer100Beats && <div className="text-xs text-faint">每 100 拍约 {money(cost.voicePer100Beats, cost.currency)}</div>}
        </li>
      </ul>
      <button type="button" className="mt-3 text-xs text-accent-strong hover:underline" onClick={() => navigate({ page: 'settings' })}>
        改估算的设置和单价
      </button>
    </Card>
  );
}
