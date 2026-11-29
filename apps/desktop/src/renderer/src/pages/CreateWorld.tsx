import type { AssetEstimate } from '@auto-adv/engine/api';
import {
  GENESIS_PRESETS,
  GENESIS_STEPS,
  type GenesisMode,
  GenesisOptions,
  type GenesisPresetId,
  ROLE_LABELS,
  stopSteps,
  WIZARD_STOPS,
  type WizardStopId,
} from '@auto-adv/schema';
import { useEffect, useRef, useState } from 'react';
import { defaultOptions, GENESIS_MODE_NAMES, GenesisOptionsForm, isBlankOptions, StopsPicker } from '../components/genesis.tsx';
import { Button, Card, cx, Field, Input, PageHeader, Textarea, useToast } from '../components/ui.tsx';
import { engine, errorMessage } from '../lib/engine.ts';
import { useGenesis } from '../lib/genesis.tsx';
import { useRouter } from '../lib/router.tsx';
import { useSettings } from '../lib/settings.tsx';

export function CreateWorldPage() {
  const { navigate } = useRouter();
  const { settings, refresh } = useSettings();
  const genesis = useGenesis();
  const toast = useToast();
  const [seed, setSeed] = useState('');
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState<GenesisPresetId>('random');
  const [more, setMore] = useState(false);
  const [mode, setMode] = useState<GenesisMode>('oneClick');
  const [stops, setStops] = useState<WizardStopId[]>(WIZARD_STOPS.map((s) => s.id));
  const [opts, setOpts] = useState<GenesisOptions>(() => GenesisOptions.parse({}));
  const [busy, setBusy] = useState(false);
  // 设置里的默认值（创建方式、停靠点、更多世界选项）：页面打开时填一次
  const inited = useRef(false);
  useEffect(() => {
    if (!settings || inited.current) return;
    inited.current = true;
    setMode(settings.genesis.mode);
    setStops(settings.genesis.stops);
    setOpts(defaultOptions(settings.genesis.defaults));
  }, [settings]);

  const route = settings?.roles.worldgen ?? settings?.roles.default;
  const routeName = route
    ? `${settings?.endpoints.find((e) => e.id === route.endpointId)?.name ?? '?'} / ${route.model}`
    : null;
  // 每一步的模型和附加要求不存进默认值（设置里另有一张表）
  const changedFromDefault = !!settings && JSON.stringify(defaultOptions(opts)) !== JSON.stringify(defaultOptions(settings.genesis.defaults));
  const stopSet = stopSteps(mode === 'wizard' ? stops : []);

  const create = async () => {
    setBusy(true);
    try {
      const worldId = await genesis.create({ seed, title: title.trim() || undefined, preset, options: opts, mode, ...(mode === 'wizard' ? { stops } : {}) });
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

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="新建世界"
        subtitle="写一句灵感，或者什么都不写，交给 AI。"
        actions={
          <Button variant="ghost" onClick={() => navigate({ page: 'home' })}>
            返回
          </Button>
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-5xl grid-cols-[1fr_280px] gap-6 px-8 py-8">
          <div className="space-y-5">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted">怎么建</span>
              <div className="grid grid-cols-3 gap-2" data-testid="genesis-mode">
                {(Object.keys(GENESIS_MODE_NAMES) as GenesisMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    data-mode={m}
                    onClick={() => setMode(m)}
                    className={cx(
                      'rounded-lg border px-3 py-2 text-left transition-colors',
                      mode === m ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong',
                    )}
                  >
                    <div className="text-sm font-medium">{GENESIS_MODE_NAMES[m].name}</div>
                    <div className="mt-0.5 text-xs leading-snug text-muted">{GENESIS_MODE_NAMES[m].hint}</div>
                  </button>
                ))}
              </div>
              {mode === 'wizard' && (
                <div className="mt-1 flex items-center gap-3">
                  <span className="shrink-0 text-xs text-faint">写完这几块停下来给你看：</span>
                  <StopsPicker value={stops} onChange={setStops} />
                </div>
              )}
            </div>

            <Field label={mode === 'manual' ? '灵感（可以留空；之后让 AI 写的时候会参考）' : '灵感（可以留空）'}>
              <Textarea
                data-testid="seed"
                rows={4}
                value={seed}
                onChange={(e) => setSeed(e.target.value)}
                placeholder="例如：一座只在雨天出现的图书馆，管理员是个不会说谎的少女"
                autoFocus
              />
            </Field>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted">题材</span>
              <div className="flex flex-wrap gap-2">
                {GENESIS_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPreset(p.id)}
                    className={cx(
                      'h-8 rounded-lg border px-3 text-sm transition-colors',
                      preset === p.id
                        ? 'border-accent bg-accent-soft text-fg'
                        : 'border-line text-muted hover:border-line-strong hover:text-fg',
                    )}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <Field label={mode === 'manual' ? '世界名' : '世界名（可以留空，自动起名）'}>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={mode === 'manual' ? '新世界' : '自动起名'} data-testid="world-title" />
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
                  <span className="ml-2 text-xs text-faint">按步骤分组，都可以不填；填了的就是定了的，AI 照着写</span>
                </span>
                <span>{more ? '收起' : '展开'}</span>
              </button>
              {more && (
                <div className="border-t border-line">
                  <GenesisOptionsForm value={opts} onChange={setOpts} settings={settings} />
                  <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
                    <Button size="sm" variant="ghost" onClick={() => setOpts(GenesisOptions.parse({}))}>
                      全部清空
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!changedFromDefault} onClick={() => void saveDefaults()} data-testid="options-save-default">
                      存为默认
                    </Button>
                  </div>
                </div>
              )}
            </Card>

            <div className="flex items-center gap-3">
              <Button variant="primary" data-testid="create-world" loading={busy} disabled={!route && mode !== 'manual'} onClick={create}>
                {mode === 'manual' ? '建一个空世界' : mode === 'wizard' ? '开始向导' : '创建世界'}
              </Button>
              {!route && mode !== 'manual' && <span className="text-xs text-err">还没有给「默认」职责指定模型</span>}
            </div>
          </div>

          <div className="space-y-3">
            <Card className="p-5">
              <div className="text-xs font-medium text-muted">{mode === 'manual' ? '建好以后' : '将会生成'}</div>
              {mode === 'manual' ? (
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  不调模型，直接建一个空世界（上面填了的选项先写进去）。每一块都可以自己写，想让 AI 写哪块就在世界页点一下，也可以让 AI 加一个角色、地点或设定。
                </p>
              ) : (
                <ol className="mt-3 space-y-2">
                  {GENESIS_STEPS.map((s, i) => (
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
            {mode !== 'manual' && <UsageEstimate options={opts} />}
            {routeName && mode !== 'manual' && (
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
function UsageEstimate({ options }: { options: GenesisOptions }) {
  const { navigate } = useRouter();
  const [est, setEst] = useState<AssetEstimate | null>(null);
  // 估算在本地算，很快；选项一变就重新算
  const key = JSON.stringify(options);
  useEffect(() => {
    let live = true;
    engine.call('estimateAssets', { options: JSON.parse(key) as GenesisOptions }).then(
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
  return (
    <Card className="p-5" data-testid="usage-estimate">
      <div className="text-xs font-medium text-muted">预计素材用量</div>
      <ul className="mt-3 space-y-2 text-sm">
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
        改素材设置和单价
      </button>
    </Card>
  );
}
