import type { BuiltinTrackInfo, EndpointView, ProbeChunk } from '@auto-adv/engine/api';
import { ENDPOINT_PRESETS, PROBE_STEP_LABELS, type ProbeStep } from '@auto-adv/providers';
import {
  type AssetSettings,
  type Capabilities,
  CompatSettings,
  ComfySettings,
  comfyUsesModel,
  type CustomApi,
  DEFAULT_EFFORT,
  DEFAULT_MOODS,
  type Effort,
  EFFORT_LABELS,
  ENDPOINT_KIND_LABELS,
  ENDPOINT_KINDS,
  type EndpointKind,
  GEMINI_SAFETY_CATEGORIES,
  GEMINI_SAFETY_LABELS,
  GEMINI_THRESHOLD_LABELS,
  type GeminiSafety,
  type GeminiSafetyThreshold,
  type EditorSettings,
  EXPORT_PART_NAMES,
  EXPORT_PARTS,
  type GenesisOptions,
  GenesisSettings,
  MEDIA_ROLE_APIS,
  MEDIA_ROLE_LABELS,
  type MediaRoleId,
  type MediaRoute,
  ROLE_DEFAULT_EFFORT,
  ROLE_INHERIT,
  ROLE_IDS,
  ROLE_LABELS,
  type RoleId,
  type RoleRoute,
  ShareSettings,
  SourceSettings,
  FANFIC_ENTRY_LABELS,
  type FanficEntry,
  FanficSettings,
  StorySettings,
  type VoiceDef,
} from '@auto-adv/schema';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { defaultOptions, GENESIS_MODE_NAMES, GenesisOptionsForm, isBlankOptions, StepExtrasTable, StopsPicker } from '../components/genesis.tsx';
import { OffscreenSettingsRows } from '../components/offscreen.tsx';
import { PresetsSettings } from '../components/presets.tsx';
import { Badge, Button, Card, cx, Empty, Field, Input, PageHeader, Select, Spinner, Tabs, Textarea, Toggle, useToast } from '../components/ui.tsx';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import type { SettingsTab } from '../lib/router.tsx';
import { useSettings } from '../lib/settings.tsx';
import { AppearanceTab } from './AppearanceSettings.tsx';
import { AssetSettingsForm } from './AssetSettingsForm.tsx';
import { ComfyEditor } from './ComfyEditor.tsx';
import { CustomApiEditor, defaultCustomApi } from './CustomApiEditor.tsx';

type Tab = SettingsTab;

export function SettingsPage({ initialTab }: { initialTab?: SettingsTab } = {}) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'endpoints');
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="设置"
        subtitle="接入模型、给引擎里的各个职责分配模型"
        actions={
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: 'endpoints', label: '模型接入点' },
              { value: 'roles', label: '职责路由' },
              { value: 'assets', label: '素材' },
              { value: 'genesis', label: '创世' },
              { value: 'presets', label: '预设' },
              { value: 'editor', label: '编辑器' },
              { value: 'story', label: '剧情' },
              { value: 'cards', label: '角色卡' },
              { value: 'sources', label: '原作' },
              { value: 'appearance', label: '外观' },
              { value: 'share', label: '分享' },
              { value: 'about', label: '关于' },
            ]}
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        {tab === 'endpoints' && <EndpointsTab />}
        {tab === 'roles' && <RolesTab />}
        {tab === 'assets' && <AssetsSettingsTab />}
        {tab === 'genesis' && <GenesisSettingsTab />}
        {tab === 'presets' && <PresetsTab />}
        {tab === 'editor' && <EditorSettingsTab />}
        {tab === 'story' && <StorySettingsTab />}
        {tab === 'cards' && <CompatSettingsTab />}
        {tab === 'sources' && <SourceSettingsTab />}
        {tab === 'appearance' && <AppearanceTab />}
        {tab === 'share' && <ShareSettingsTab />}
        {tab === 'about' && <AboutTab />}
      </div>
    </div>
  );
}

// ───────────── 接入点 ─────────────

function EndpointsTab() {
  const { settings, error } = useSettings();
  const [editing, setEditing] = useState<EndpointView | 'new' | null>(null);

  if (error) return <p className="text-sm text-err">{error}</p>;
  if (!settings) return <Spinner />;

  if (editing) {
    return <EndpointEditor initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted">任何 OpenAI 兼容接口都可以接入。API Key 用系统加密保存，不会写进设置文件和日志。</p>
        <Button variant="primary" onClick={() => setEditing('new')} data-testid="add-endpoint">
          ＋ 添加接入点
        </Button>
      </div>
      {settings.endpoints.length === 0 ? (
        <Empty title="还没有接入点">先添加一个，比如 DeepSeek、通义千问，或者本地运行的 Ollama。</Empty>
      ) : (
        settings.endpoints.map((ep) => <EndpointCard key={ep.id} endpoint={ep} onEdit={() => setEditing(ep)} />)
      )}
    </div>
  );
}

function CapabilityBadges({ caps }: { caps: Capabilities | undefined }) {
  if (!caps) return <Badge>未探测</Badge>;
  const items: [string, boolean][] = [
    ['流式', caps.streaming],
    ['用量', caps.streamUsage],
    ['JSON Schema', caps.jsonSchema],
    ['JSON', caps.jsonObject],
    ['工具调用', caps.tools],
  ];
  return (
    <div className="flex flex-wrap gap-1">
      {items.map(([label, ok]) => (
        <Badge key={label} tone={ok ? 'ok' : 'neutral'} title={ok ? '支持' : '不支持'}>
          {ok ? '✓' : '✕'} {label}
        </Badge>
      ))}
    </div>
  );
}

function EndpointCard({ endpoint, onEdit }: { endpoint: EndpointView; onEdit: () => void }) {
  const { refresh } = useSettings();
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [probing, setProbing] = useState<{ model: string; steps: ProbeChunk[]; ctrl: AbortController } | null>(null);

  const runProbe = async (model: string) => {
    const ctrl = new AbortController();
    setProbing({ model, steps: [], ctrl });
    try {
      await engine.stream(
        'probe',
        { endpointId: endpoint.id, model },
        (chunk) => setProbing((p) => (p ? { ...p, steps: [...p.steps, chunk] } : p)),
        ctrl.signal,
      );
      toast('ok', `${model} 能力探测完成`);
      await refresh();
    } catch (err) {
      if (!isAborted(err)) toast('err', `探测失败：${errorMessage(err)}`);
    } finally {
      setProbing(null);
    }
  };

  const remove = async () => {
    try {
      await engine.call('deleteEndpoint', { id: endpoint.id });
      await refresh();
      toast('ok', `已删除「${endpoint.name}」`);
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };

  return (
    <Card className="overflow-hidden" >
      <div className="flex items-start justify-between gap-4 px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium">{endpoint.name}</span>
            {endpoint.kind !== 'openai-compatible' && <Badge>{ENDPOINT_KIND_LABELS[endpoint.kind].name} 格式</Badge>}
            {endpoint.hasKey ? <Badge tone="ok">已保存密钥</Badge> : <Badge>未设置密钥</Badge>}
            <Badge>{endpoint.currency === 'CNY' ? '人民币计价' : '美元计价'}</Badge>
          </div>
          <div className="mt-1 truncate font-mono text-xs text-muted">{endpoint.baseURL}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" onClick={onEdit}>
            编辑
          </Button>
          {confirmDelete ? (
            <>
              <Button size="sm" variant="danger" onClick={remove}>
                确认删除
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                取消
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
              删除
            </Button>
          )}
        </div>
      </div>
      <div className="border-t border-line">
        {endpoint.models.length === 0 && (
          <div className="px-5 py-3 text-xs text-muted">还没有模型。点「编辑」添加或从服务拉取模型列表。</div>
        )}
        {endpoint.models.map((model) => {
          const caps = endpoint.capabilities[model];
          const active = probing?.model === model;
          return (
            <div key={model} className="border-b border-line/60 px-5 py-3 last:border-b-0">
              <div className="flex items-center gap-3">
                <div className="w-56 shrink-0 truncate font-mono text-[13px]" title={model}>
                  {model}
                  {endpoint.defaultModel === model && <span className="ml-2 text-xs text-faint">默认</span>}
                </div>
                <div className="min-w-0 flex-1">
                  <CapabilityBadges caps={caps} />
                </div>
                {active ? (
                  <Button size="sm" variant="ghost" onClick={() => probing?.ctrl.abort()}>
                    停止
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => runProbe(model)} disabled={!!probing} data-testid={`probe-${model}`}>
                    {caps ? '重新探测' : '能力探测'}
                  </Button>
                )}
              </div>
              {active && <ProbeProgress steps={probing.steps} />}
              {!active && caps && caps.notes.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs text-muted">
                  {caps.notes.map((n) => (
                    <li key={n}>· {n}</li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function ProbeProgress({ steps }: { steps: ProbeChunk[] }) {
  const order = Object.keys(PROBE_STEP_LABELS) as ProbeStep[];
  return (
    <div className="mt-3 grid grid-cols-5 gap-2">
      {order.map((step) => {
        const done = steps.find((s) => s.step === step);
        const running = !done && steps.length === order.indexOf(step);
        return (
          <div
            key={step}
            className={cx(
              'flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-colors',
              done ? (done.ok ? 'panel bg-ok/10 text-ok' : 'panel-dashed text-faint') : running ? 'panel text-fg' : 'panel-dashed text-muted',
            )}
          >
            {running ? <Spinner className="size-3" /> : done ? (done.ok ? '✓' : '✕') : '·'}
            <span className="truncate">{PROBE_STEP_LABELS[step]}</span>
          </div>
        );
      })}
    </div>
  );
}

interface PriceDraft {
  input: string;
  output: string;
  cachedInput: string;
  cacheWrite: string;
}

const SAFETY_DEFAULT: GeminiSafety = { harassment: 'none', hate: 'none', sexual: 'none', dangerous: 'none' };

function EndpointEditor({ initial, onClose }: { initial: EndpointView | null; onClose: () => void }) {
  const { refresh } = useSettings();
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<EndpointKind>(initial?.kind ?? 'openai-compatible');
  const [promptCache, setPromptCache] = useState(initial?.promptCache ?? true);
  const [safety, setSafety] = useState<GeminiSafety>(initial?.safety ?? SAFETY_DEFAULT);
  const [baseURL, setBaseURL] = useState(initial?.baseURL ?? '');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [currency, setCurrency] = useState<'USD' | 'CNY'>(initial?.currency ?? 'CNY');
  const [models, setModels] = useState<string[]>(initial?.models ?? []);
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? '');
  const [modelInput, setModelInput] = useState('');
  const [remoteModels, setRemoteModels] = useState<string[] | null>(null);
  const [remoteFilter, setRemoteFilter] = useState('');
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prices, setPrices] = useState<Record<string, PriceDraft>>(() => {
    const out: Record<string, PriceDraft> = {};
    for (const [m, p] of Object.entries(initial?.pricing ?? {})) {
      out[m] = {
        input: String(p.input),
        output: String(p.output),
        cachedInput: p.cachedInput === undefined ? '' : String(p.cachedInput),
        cacheWrite: p.cacheWrite === undefined ? '' : String(p.cacheWrite),
      };
    }
    return out;
  });

  const applyPreset = (id: string) => {
    const p = ENDPOINT_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setName(p.name);
    setKind(p.kind ?? 'openai-compatible');
    setBaseURL(p.baseURL);
    setCurrency(p.currency);
  };

  const addModel = (m: string) => {
    const v = m.trim();
    if (!v || models.includes(v)) return;
    setModels((list) => [...list, v]);
    if (!defaultModel) setDefaultModel(v);
  };

  const removeModel = (m: string) => {
    setModels((list) => list.filter((x) => x !== m));
    if (defaultModel === m) setDefaultModel('');
  };

  const fetchModels = async () => {
    setFetching(true);
    try {
      const list = await engine.call('fetchModels', {
        endpointId: initial?.id,
        kind,
        baseURL: baseURL || undefined,
        apiKey: apiKey || undefined,
      });
      setRemoteModels(list);
      if (list.length === 0) toast('info', '服务没有返回任何模型，可以手动填写');
    } catch (err) {
      toast('err', `拉取失败：${errorMessage(err)}`);
    } finally {
      setFetching(false);
    }
  };

  const filteredRemote = useMemo(
    () => (remoteModels ?? []).filter((m) => !models.includes(m) && m.toLowerCase().includes(remoteFilter.toLowerCase())),
    [remoteModels, models, remoteFilter],
  );

  const save = async () => {
    if (!name.trim() || !baseURL.trim()) {
      toast('err', '名称和 Base URL 必填');
      return;
    }
    const pricing: Record<string, { input: number; output: number; cachedInput?: number; cacheWrite?: number }> = {};
    for (const m of models) {
      const p = prices[m];
      if (!p || (p.input === '' && p.output === '')) continue;
      const input = Number(p.input || 0);
      const output = Number(p.output || 0);
      if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
        toast('err', `「${m}」的价格不是有效数字`);
        return;
      }
      pricing[m] = {
        input,
        output,
        ...(p.cachedInput !== '' ? { cachedInput: Number(p.cachedInput) } : {}),
        ...(p.cacheWrite !== '' && kind === 'anthropic' ? { cacheWrite: Number(p.cacheWrite) } : {}),
      };
    }
    setSaving(true);
    try {
      await engine.call('saveEndpoint', {
        id: initial?.id,
        name,
        kind,
        baseURL,
        models,
        defaultModel: defaultModel || undefined,
        currency,
        pricing,
        promptCache,
        safety,
        apiKey: clearKey ? null : apiKey || undefined,
      });
      await refresh();
      toast('ok', `已保存「${name}」`);
      onClose();
    } catch (err) {
      toast('err', `保存失败：${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const symbol = currency === 'CNY' ? '¥' : '$';

  return (
    <div className="mx-auto max-w-3xl space-y-5" data-testid="endpoint-editor">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{initial ? `编辑「${initial.name}」` : '添加接入点'}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          返回
        </Button>
      </div>

      <Card className="space-y-4 p-5">
        {!initial && (
          <Field label="从预设快速填写">
            <Select defaultValue="" onChange={(e) => applyPreset(e.target.value)} data-testid="preset">
              <option value="" disabled>
                选择一个服务…
              </option>
              {ENDPOINT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-4">
          <Field label="名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：DeepSeek" name="name" />
          </Field>
          <Field label="计价货币">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'CNY')}>
              <option value="CNY">人民币（¥）</option>
              <option value="USD">美元（$）</option>
            </Select>
          </Field>
        </div>
        <Field label="接口格式" hint="大多数服务是 OpenAI 兼容；Anthropic 官方和兼容 Anthropic 格式的服务选 Anthropic，Google 的选 Gemini。">
          <Select value={kind} onChange={(e) => setKind(e.target.value as EndpointKind)} data-testid="endpoint-kind">
            {ENDPOINT_KINDS.map((k) => (
              <option key={k} value={k}>
                {ENDPOINT_KIND_LABELS[k].name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Base URL" hint={ENDPOINT_KIND_LABELS[kind].hint}>
          <Input
            value={baseURL}
            onChange={(e) => setBaseURL(e.target.value)}
            placeholder={ENDPOINT_KIND_LABELS[kind].baseURL}
            className="font-mono"
            name="baseURL"
          />
        </Field>
        <Field
          label="API Key"
          hint={initial?.hasKey ? '已保存密钥。留空表示不修改。' : '本地服务（Ollama、LM Studio）可以留空。'}
        >
          <div className="flex gap-2">
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setClearKey(false);
              }}
              placeholder={initial?.hasKey ? '••••••••（已保存）' : 'sk-…'}
              className="font-mono"
              name="apiKey"
              autoComplete="off"
            />
            {initial?.hasKey && (
              <Button variant={clearKey ? 'danger' : 'ghost'} onClick={() => setClearKey((v) => !v)}>
                {clearKey ? '将删除密钥' : '删除密钥'}
              </Button>
            )}
          </div>
        </Field>
      </Card>

      {kind === 'anthropic' && (
        <Card className="p-5">
          <div className="flex items-start justify-between gap-6">
            <div>
              <div className="text-sm font-medium">提示词缓存</div>
              <p className="mt-1 text-xs leading-relaxed text-faint">
                世界设定、人物卡这些每次都一样的部分会被服务缓存起来，之后的调用按缓存价算，通常便宜很多、也更快。第一次写入缓存稍贵一点（官方是输入价的 1.25 倍）。服务不认时会自动关掉。
              </p>
            </div>
            <Toggle checked={promptCache} onChange={setPromptCache} label="提示词缓存" testId="endpoint-prompt-cache" />
          </div>
        </Card>
      )}

      {kind === 'gemini' && (
        <Card className="space-y-3 p-5" data-testid="endpoint-safety">
          <div>
            <div className="text-sm font-medium">安全过滤</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              故事里常有冲突、打斗和悲剧，Gemini 默认的过滤容易误拦，所以这里默认都是"不拦"。被拦下的那次会换备用模型（职责路由里设）。
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {GEMINI_SAFETY_CATEGORIES.map((c) => (
              <Field key={c} label={GEMINI_SAFETY_LABELS[c]}>
                <Select
                  value={safety[c]}
                  onChange={(e) => setSafety({ ...safety, [c]: e.target.value as GeminiSafetyThreshold })}
                  data-testid={`safety-${c}`}
                >
                  {(Object.keys(GEMINI_THRESHOLD_LABELS) as GeminiSafetyThreshold[]).map((t) => (
                    <option key={t} value={t}>
                      {GEMINI_THRESHOLD_LABELS[t]}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
          </div>
        </Card>
      )}

      <Card className="space-y-4 p-5">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-medium">模型</div>
            <div className="text-xs text-muted">手动填写模型名，或从服务拉取列表。</div>
          </div>
          <Button size="sm" onClick={fetchModels} loading={fetching} disabled={!baseURL} data-testid="fetch-models">
            从服务拉取
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {models.map((m) => (
            <span key={m} className="inline-flex items-center gap-1 rounded-md bg-panel-3 py-1 pr-1 pl-2 font-mono text-xs">
              {m}
              <button type="button" className="rounded px-1 text-faint hover:text-err" onClick={() => removeModel(m)} aria-label={`移除 ${m}`}>
                ×
              </button>
            </span>
          ))}
          <Input
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addModel(modelInput);
                setModelInput('');
              }
            }}
            placeholder="输入模型名后回车"
            className="h-7 w-56 font-mono text-xs"
            name="modelInput"
          />
        </div>
        {remoteModels && remoteModels.length > 0 && (
          <div className="panel-sunken rounded-lg p-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="text-xs text-muted">服务上的模型（{remoteModels.length}），点击添加：</span>
              <Input
                value={remoteFilter}
                onChange={(e) => setRemoteFilter(e.target.value)}
                placeholder="筛选"
                className="ml-auto h-7 w-40 text-xs"
              />
            </div>
            <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              {filteredRemote.slice(0, 200).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => addModel(m)}
                  className="pill rounded-full px-2.5 py-1 font-mono text-xs text-muted hover:text-fg"
                >
                  ＋ {m}
                </button>
              ))}
              {filteredRemote.length === 0 && <span className="text-xs text-faint">没有更多可添加的模型</span>}
            </div>
          </div>
        )}
        {models.length > 0 && (
          <Field label="默认模型">
            <Select value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)}>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </Card>

      {models.length > 0 && (
        <Card className="p-5">
          <div className="text-sm font-medium">价格</div>
          <div className="mb-3 text-xs text-muted">单位：{symbol} / 百万 token。用来计算每次调用的花费，留空则不计费。</div>
          <div
            className={cx(
              'grid items-center gap-2 text-xs',
              kind === 'anthropic' ? 'grid-cols-[1fr_6rem_6rem_6rem_6rem]' : 'grid-cols-[1fr_7rem_7rem_7rem]',
            )}
          >
            <span className="text-faint">模型</span>
            <span className="text-faint">输入</span>
            <span className="text-faint">输出</span>
            <span className="text-faint">缓存命中输入</span>
            {kind === 'anthropic' && <span className="text-faint">缓存写入</span>}
            {models.map((m) => {
              const p = prices[m] ?? { input: '', output: '', cachedInput: '', cacheWrite: '' };
              const set = (k: keyof PriceDraft, v: string) => setPrices((all) => ({ ...all, [m]: { ...p, [k]: v } }));
              return (
                <PriceRow key={m} model={m} price={p} onChange={set} cacheWrite={kind === 'anthropic'} />
              );
            })}
          </div>
        </Card>
      )}

      <div className="flex justify-end gap-2 pb-6">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button variant="primary" onClick={save} loading={saving} data-testid="save-endpoint">
          保存
        </Button>
      </div>
    </div>
  );
}

function PriceRow({
  model,
  price,
  onChange,
  cacheWrite,
}: {
  model: string;
  price: PriceDraft;
  onChange: (k: keyof PriceDraft, v: string) => void;
  cacheWrite?: boolean;
}) {
  return (
    <>
      <span className="truncate font-mono text-[13px]" title={model}>
        {model}
      </span>
      <Input inputMode="decimal" value={price.input} onChange={(e) => onChange('input', e.target.value)} placeholder="0" className="h-8" />
      <Input inputMode="decimal" value={price.output} onChange={(e) => onChange('output', e.target.value)} placeholder="0" className="h-8" />
      <Input
        inputMode="decimal"
        value={price.cachedInput}
        onChange={(e) => onChange('cachedInput', e.target.value)}
        placeholder="同输入"
        className="h-8"
      />
      {cacheWrite && (
        <Input
          inputMode="decimal"
          value={price.cacheWrite}
          onChange={(e) => onChange('cacheWrite', e.target.value)}
          placeholder="输入 ×1.25"
          className="h-8"
        />
      )}
    </>
  );
}

// ───────────── 职责路由 ─────────────

function RolesTab() {
  const { settings } = useSettings();
  if (!settings) return <Spinner />;
  if (settings.endpoints.length === 0) {
    return <Empty title="先添加一个模型接入点">职责路由决定引擎里的导演、演员、旁白等各自用哪个模型。</Empty>;
  }
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">
        每个职责可以用不同的模型：比如导演用最强的模型保证剧情质量，演员用便宜的模型控制成本。没有单独设置的职责使用「默认」。
      </p>
      {ROLE_IDS.map((role) => (
        <RoleRow key={role} role={role} />
      ))}
      <h3 className="pt-4 text-sm font-medium text-muted">素材</h3>
      <MediaRoleRow role="image" />
      <MediaRoleRow role="cutout" />
      <MediaRoleRow role="music" />
      <MediaRoleRow role="voice" />
    </div>
  );
}

/** 接口类型的名字（同一种接口类型在不同职责上是不同的地址）。 */
function apiLabel(role: MediaRoleId, api: MediaRoute['api']): string {
  if (api === 'custom') return '自定义';
  if (api === 'rembg') return 'rembg（/api/remove）';
  if (api === 'minimax') return role === 'voice' ? 'MiniMax（/t2a_v2）' : 'MiniMax（/music_generation）';
  if (api === 'comfyui') return 'ComfyUI';
  return role === 'voice' ? 'OpenAI 风格（/audio/speech）' : 'OpenAI 风格';
}

const MODEL_PLACEHOLDER: Record<MediaRoleId, string> = {
  image: '图像模型名，例如 MiniMax-H3-Image',
  cutout: '模型（可以不填），例如 isnet-anime',
  music: '音乐模型名，例如 music-2.6',
  voice: '语音模型名，例如 speech-2.6-hd',
};

/** 音色表写成文字：一行一个，id｜名字｜描述。 */
const voicesToText = (voices: VoiceDef[] | undefined) => (voices ?? []).map((v) => [v.id, v.name, v.description].join('｜')).join('\n');
const textToVoices = (text: string): VoiceDef[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [id = '', name = '', ...rest] = l.split(/[｜|]/).map((x) => x.trim());
      return { id, name, description: rest.join('｜') };
    });

/** 媒体职责的一行：图像（背景、立绘）、抠图（立绘的透明背景选了「抠图服务」时用）、音乐（BGM 的音乐模型来源）。 */
function MediaRoleRow({ role }: { role: MediaRoleId }) {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const current = settings?.media[role];
  const isImage = role === 'image';
  const isMusic = role === 'music';
  const isVoice = role === 'voice';
  const apis = MEDIA_ROLE_APIS[role];
  const savedApi = current && apis.includes(current.api) ? current.api : (apis[0] ?? 'openai');
  const [endpointId, setEndpointId] = useState(current?.endpointId ?? '');
  const [model, setModel] = useState(current?.model ?? '');
  const [api, setApi] = useState<MediaRoute['api']>(savedApi);
  const [custom, setCustom] = useState<CustomApi | null>(current?.custom ?? null);
  const [comfy, setComfy] = useState<ComfySettings | null>(current?.comfy ?? null);
  const [comfyModels, setComfyModels] = useState<string[]>([]);
  const [showTemplate, setShowTemplate] = useState(false);
  const savedVoices = voicesToText(current?.voices);
  const [voicesText, setVoicesText] = useState(savedVoices);
  const [showVoices, setShowVoices] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ dataUrl: string; latencyMs: number; revisedPrompt: string | null; durationMs?: number | null } | null>(
    null,
  );
  const savedCustom = JSON.stringify(current?.custom ?? null);
  const savedComfy = JSON.stringify(current?.comfy ?? null);
  useEffect(() => {
    setEndpointId(current?.endpointId ?? '');
    setModel(current?.model ?? '');
    setApi(savedApi);
    setCustom(savedCustom === 'null' ? null : (JSON.parse(savedCustom) as CustomApi));
    setComfy(savedComfy === 'null' ? null : (JSON.parse(savedComfy) as ComfySettings));
    setVoicesText(savedVoices);
  }, [current?.endpointId, current?.model, savedApi, savedCustom, savedComfy, savedVoices]);
  const endpoint = settings?.endpoints.find((e) => e.id === endpointId);
  const isCustom = api === 'custom';
  const isComfy = api === 'comfyui';
  // 自定义接口的模板、ComfyUI 的工作流里不用 {{model}} 时模型可以不填
  const needsModel = (isImage || isMusic || isVoice) && !isCustom && !(isComfy && comfy && !comfyUsesModel(comfy));
  const dirty =
    endpointId !== (current?.endpointId ?? '') ||
    model !== (current?.model ?? '') ||
    api !== savedApi ||
    (isCustom && JSON.stringify(custom) !== savedCustom) ||
    (isComfy && JSON.stringify(comfy) !== savedComfy) ||
    (isVoice && voicesText.trim() !== savedVoices.trim());
  const voices = isVoice ? textToVoices(voicesText) : [];
  const route = (): MediaRoute => ({
    endpointId,
    model: model.trim(),
    api,
    ...(custom ? { custom } : {}),
    ...(comfy ? { comfy } : {}),
    ...(voices.length ? { voices } : {}),
  });
  /** 从 ComfyUI 读模型列表（checkpoint 文件名），填进模型的下拉提示；还没填模型时填第一个。 */
  const readComfyModels = async () => {
    if (!endpointId) return;
    setFetching(true);
    try {
      const list = await engine.call('comfyModels', { route: route() });
      setComfyModels(list);
      if (!model.trim() && list[0]) setModel(list[0]);
      toast('ok', list.length ? `ComfyUI 上有 ${list.length} 个模型` : 'ComfyUI 上没有模型（models/checkpoints 是空的）');
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setFetching(false);
    }
  };
  /** 从服务拉取音色表（MiniMax）或者填入 OpenAI 的那一套。 */
  const fetchVoices = async () => {
    if (!endpointId) return;
    setFetching(true);
    try {
      const list = await engine.call('fetchVoices', { route: route() });
      setVoicesText(voicesToText(list));
      setShowVoices(true);
      toast('ok', `拿到 ${list.length} 个音色，保存后生效`);
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setFetching(false);
    }
  };
  const pickApi = (next: MediaRoute['api']) => {
    setApi(next);
    if (next === 'custom') {
      if (!custom) setCustom(defaultCustomApi(role));
      setShowTemplate(true);
    }
    if (next === 'comfyui' && !comfy) setComfy(ComfySettings.parse({}));
  };

  const label = MEDIA_ROLE_LABELS[role];
  const save = async (clear = false) => {
    if (!clear && (!endpointId || (needsModel && !model.trim()))) {
      toast(
        'err',
        isImage ? '请选择接入点并填写图像模型' : isMusic ? '请选择接入点并填写音乐模型' : isVoice ? '请选择接入点并填写语音模型' : '请选择抠图服务的接入点',
      );
      return;
    }
    setSaving(true);
    try {
      await engine.call('setMediaRole', { role, route: clear ? null : route() });
      await refresh();
      toast(
        'ok',
        clear
          ? `已清除「${label.name}」`
          : isImage
            ? '已保存「图像」，打开着的世界会开始画背景和立绘'
            : isMusic
              ? '已保存「音乐」，打开着的世界会给还没有曲子的情绪生成 BGM'
              : isVoice
                ? '已保存「语音」，玩的时候角色的台词会配上声音'
                : `已保存「${label.name}」`,
      );
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  const runTest = async () => {
    if (!endpointId || (needsModel && !model.trim())) return;
    setTesting(true);
    setTest(null);
    try {
      if (isMusic) {
        const r = await engine.call('testMusic', { route: route() });
        setTest({ ...r, revisedPrompt: null });
      } else if (isVoice) {
        const r = await engine.call('testVoice', { route: route() });
        setTest({ ...r, revisedPrompt: null });
      } else if (isImage) {
        setTest(await engine.call('testImage', { route: route() }));
      } else {
        const r = await engine.call('testCutout', { route: route() });
        setTest({ ...r, revisedPrompt: null });
      }
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card className="px-5 py-3.5" data-testid={`role-${role}`}>
      {/* 按钮多（ComfyUI）放不下时按钮换到下一行，模型框不至于挤没了 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="w-44 shrink-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            {label.name}
            {!current && (
              <span className="text-xs font-normal text-faint">
                {isImage ? '未设置，用占位图' : isMusic ? '未设置，不生成' : isVoice ? '未设置，不配音' : '未设置'}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-xs leading-snug text-muted">{label.hint}</div>
        </div>
        <Select
          value={endpointId}
          onChange={(e) => setEndpointId(e.target.value)}
          className="w-44"
          data-testid={`role-endpoint-${role}`}
        >
          <option value="">未设置</option>
          {settings?.endpoints.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </Select>
        <Input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder={isComfy ? 'checkpoint 的文件名，可以点「读取模型」' : MODEL_PLACEHOLDER[role]}
          list={`${role}-models`}
          className="min-w-24 flex-1 font-mono text-xs"
          disabled={!endpointId}
          data-testid={`role-model-${role}`}
        />
        <datalist id={`${role}-models`}>
          {(isComfy ? comfyModels : (endpoint?.models ?? [])).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <Select
          value={api}
          onChange={(e) => pickApi(e.target.value as MediaRoute['api'])}
          className="w-36"
          title="接口类型"
          data-testid={`role-api-${role}`}
        >
          {apis.map((a) => (
            <option key={a} value={a}>
              {apiLabel(role, a)}
            </option>
          ))}
        </Select>
        <div className="ml-auto flex min-w-44 shrink-0 justify-end gap-1">
          {isCustom && (
            <Button size="sm" variant="ghost" onClick={() => setShowTemplate((v) => !v)} data-testid={`role-template-${role}`}>
              {showTemplate ? '收起' : '模板'}
            </Button>
          )}
          {isComfy && (
            <>
              <Button size="sm" variant="ghost" loading={fetching} disabled={!endpointId} onClick={() => void readComfyModels()} title="从 ComfyUI 读能用的模型" data-testid="role-comfy-models">
                读取模型
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowTemplate((v) => !v)} data-testid="role-comfy-workflows">
                {showTemplate ? '收起' : '工作流'}
              </Button>
            </>
          )}
          {isVoice && (
            <Button size="sm" variant="ghost" onClick={() => setShowVoices((v) => !v)} data-testid="role-voices-toggle">
              音色
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={!endpointId || (needsModel && !model.trim())}
            loading={testing}
            onClick={() => void runTest()}
            title={
              isMusic ? '生成一首试试，会花一首曲子的额度' : isImage ? '画一张小图试试，会花一张图的额度' : isVoice ? '用音色表里的第一个音色念一句' : '抠一张示例图试试'
            }
            data-testid={`role-test-${role}`}
          >
            测试
          </Button>
          {dirty ? (
            <Button size="sm" variant="primary" onClick={() => void save()} loading={saving} data-testid={`role-save-${role}`}>
              保存
            </Button>
          ) : current ? (
            <Button size="sm" variant="ghost" onClick={() => void save(true)} loading={saving}>
              清除
            </Button>
          ) : null}
        </div>
      </div>
      {isCustom && showTemplate && custom && <CustomApiEditor role={role} value={custom} onChange={setCustom} />}
      {isComfy && showTemplate && comfy && <ComfyEditor value={comfy} onChange={setComfy} />}
      {isVoice && showVoices && (
        <div className="mt-3 space-y-2 border-t border-line pt-3" data-testid="role-voices">
          <div className="flex items-center justify-between gap-3 text-xs text-muted">
            <span>
              音色表：一行一个，写成「音色 id｜名字｜描述」。描述里写清性别、年龄和声音特点，分配音色时按它挑。空着的话，OpenAI 风格用它固定的一套，MiniMax
              自动从服务拉取，自定义接口一定要写。
            </span>
            {api !== 'custom' && (
              <Button size="sm" variant="ghost" loading={fetching} disabled={!endpointId} onClick={() => void fetchVoices()} data-testid="role-voices-fetch">
                {api === 'openai' ? '填入 OpenAI 的音色' : '从服务拉取'}
              </Button>
            )}
          </div>
          <Textarea
            rows={8}
            value={voicesText}
            onChange={(e) => setVoicesText(e.target.value)}
            placeholder={'female-shaonv｜少女｜女声，少女，清亮\nmale-qn-jingying｜精英青年｜男声，青年，干练'}
            className="font-mono text-xs"
            spellCheck={false}
            data-testid="role-voices-text"
          />
          <div className="text-xs text-faint">{voices.length ? `${voices.length} 个音色` : '空着'}</div>
        </div>
      )}
      {test && (
        <div className="mt-3 flex items-start gap-3 border-t border-line pt-3 text-xs text-muted">
          {isMusic || isVoice ? (
            <audio src={test.dataUrl} controls className="h-9" data-testid="role-test-audio" />
          ) : (
            <img
              src={test.dataUrl}
              alt="测试图"
              className={cx('size-24 rounded object-cover', !isImage && 'bg-[repeating-conic-gradient(#8884_0_25%,transparent_0_50%)] bg-[length:16px_16px]')}
              data-testid={`role-test-image-${role}`}
            />
          )}
          <div className="space-y-1">
            <div>
              {isMusic || isVoice ? '生成好了' : isImage ? '画好了' : '抠好了'}，用了 {formatMsShort(test.latencyMs)}
              {test.durationMs ? `，${isVoice ? '长' : '曲子长'} ${(test.durationMs / 1000).toFixed(isVoice ? 1 : 0)} 秒` : ''}。
            </div>
            {test.revisedPrompt && <div className="text-faint">服务端改写后的提示词：{test.revisedPrompt}</div>}
          </div>
        </div>
      )}
    </Card>
  );
}

const formatMsShort = (ms: number) => (ms < 1000 ? `${ms} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`);

/** 素材管线的全局设置（18.11）。 */
function AssetsSettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  if (!settings) return <Spinner />;
  const save = async (v: unknown) => {
    await engine.call('saveAssetSettings', { settings: v as AssetSettings });
    await refresh();
    toast('ok', '已保存素材设置');
  };
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">
        背景、立绘、BGM、语音的默认做法。每个世界的素材页里还可以单独改（只改和这里不一样的项）。图像模型在「职责路由」里配。
      </p>
      <Card className="p-5" data-testid="asset-settings-global">
        <AssetSettingsForm mode="global" global={settings.assets} value={settings.assets} onSave={save} />
      </Card>
    </div>
  );
}

// ───────────── 创世（20.11） ─────────────

const GENESIS_DEFAULTS: GenesisSettings = { ...GenesisSettings.parse({}), defaults: null };
/** 两份创世设置一样不一样（逐项比，不管键的顺序）。 */
const sameGenesis = (a: GenesisSettings, b: GenesisSettings) =>
  (['mode', 'stops', 'wizardAssets', 'models', 'notes', 'defaults'] as const).every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

function GenesisSettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<GenesisSettings | null>(null);
  const [options, setOptions] = useState<GenesisOptions | null>(null);
  useEffect(() => {
    if (!settings) return;
    setDraft(settings.genesis);
    setOptions(defaultOptions(settings.genesis.defaults));
  }, [settings]);
  if (!settings || !draft || !options) return <Spinner />;
  const next: GenesisSettings = { ...draft, defaults: isBlankOptions(options) ? null : options };
  const saved = defaultOptions(settings.genesis.defaults);
  const changed = !sameGenesis(next, { ...settings.genesis, defaults: isBlankOptions(saved) ? null : saved });
  const save = async () => {
    try {
      await engine.call('saveGenesisSettings', { settings: next });
      await refresh();
      toast('ok', '已保存创世设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const row = (title: string, hint: string, control: ReactNode) => (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-1 text-xs leading-relaxed text-faint">{hint}</p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">新建世界时的默认做法。新建世界页上都还能改；每个世界的「世界设置」里还能另选每一步的模型和附加要求。</p>
      <Card className="space-y-5 p-5" data-testid="genesis-settings">
        {row(
          '默认怎么建',
          '一键：一口气生成完；向导：在几个地方停下来给你看；手动：建一个空世界自己写。',
          <Select className="w-32" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as GenesisSettings['mode'] })} data-testid="genesis-default-mode">
            {(Object.keys(GENESIS_MODE_NAMES) as GenesisSettings['mode'][]).map((m) => (
              <option key={m} value={m}>
                {GENESIS_MODE_NAMES[m].name}
              </option>
            ))}
          </Select>,
        )}
        <div>
          <div className="text-sm font-medium">向导停在哪几步</div>
          <p className="mt-1 mb-2 text-xs leading-relaxed text-faint">写完这几块停下来给你看，改好了点「继续」。一个都不选就和一键一样。</p>
          <StopsPicker value={draft.stops} onChange={(stops) => setDraft({ ...draft, stops })} />
        </div>
        {row(
          '向导里素材什么时候开始画',
          '点了「继续」以后：看过、改好了再画，重抽不会白画；写完就画：停下来的时候就开始画，等的时间短一些。',
          <Select className="w-40" value={draft.wizardAssets} onChange={(e) => setDraft({ ...draft, wizardAssets: e.target.value as GenesisSettings['wizardAssets'] })} data-testid="genesis-wizard-assets">
            <option value="confirm">点了「继续」以后</option>
            <option value="immediate">写完就画</option>
          </Select>,
        )}
        <div className="border-t border-line pt-4">
          <div className="text-sm font-medium">每一步默认用的模型和附加要求</div>
          <p className="mt-1 mb-3 text-xs leading-relaxed text-faint">
            没选的用「创世」职责（再退回「默认」）。比如角色和剧情图用强一点的模型，设定集用便宜的。附加要求原样交给模型。
          </p>
          <StepExtrasTable
            settings={settings}
            models={draft.models}
            notes={draft.notes}
            layer="settings"
            onChange={(models, notes) => setDraft({ ...draft, models, notes })}
          />
        </div>
      </Card>
      <Card data-testid="genesis-default-options">
        <div className="px-5 pt-4 pb-2">
          <div className="text-sm font-medium">"更多世界选项"的默认值</div>
          <p className="mt-1 text-xs leading-relaxed text-faint">新建世界页一打开就按这些填好。新建世界页上的「存为默认」也存到这里。</p>
        </div>
        <GenesisOptionsForm value={options} onChange={setOptions} settings={settings} extras="none" />
      </Card>
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            setDraft(GENESIS_DEFAULTS);
            setOptions(defaultOptions(undefined));
          }}
          disabled={sameGenesis(next, GENESIS_DEFAULTS)}
        >
          恢复默认
        </Button>
        <Button variant="primary" disabled={!changed} onClick={() => void save()} data-testid="genesis-settings-save">
          保存
        </Button>
      </div>
    </div>
  );
}

// ───────────── 预设（20.7） ─────────────

function PresetsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  if (!settings) return <Spinner />;
  return (
    <PresetsSettings
      settings={settings}
      refresh={refresh}
      toast={toast}
      call={{
        save: (p) => engine.call('savePreset', p),
        remove: (id) => engine.call('deletePreset', { id }),
        exportTo: (ids, file) => engine.call('exportPresets', { ids, file }),
        importFrom: (file) => engine.call('importPresets', { file }),
      }}
    />
  );
}

// ───────────── 编辑器（20.11） ─────────────

const EDITOR_DEFAULTS: EditorSettings = {
  autoLock: true,
  historyLimit: 20,
  downstream: 'prompt',
  rename: 'ask',
  plotSnap: true,
  sceneMinBeats: 2,
  sceneMaxBeats: 8,
  trialAsk: true,
};

const SHARE_DEFAULTS = ShareSettings.parse({});

/** 分享世界（20.9）：导出默认带什么、导入的上限。 */
function ShareSettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<ShareSettings | null>(null);
  useEffect(() => {
    if (settings) setDraft(settings.share);
  }, [settings]);
  if (!settings || !draft) return <Spinner />;
  const save = async (v: ShareSettings) => {
    try {
      await engine.call('saveShareSettings', { settings: v });
      await refresh();
      toast('ok', '已保存分享设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.share);
  const clamp = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v) || min)));
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">
        世界可以导出成一个 .advworld 文件发给别人（世界页上的「导出」），对方在首页「导入」，或者把文件拖进窗口、双击打开。
      </p>
      <Card className="space-y-5 p-5" data-testid="share-settings">
        <div>
          <div className="text-sm font-medium">导出时默认带上</div>
          <p className="mt-1 text-xs leading-relaxed text-faint">
            世界本身（简报、风格、世界观、角色、地点、设定集、数值、剧情图、剧本、开场）总是带。导出时还能临时改，也能在那里勾"以后默认这样选"。
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {EXPORT_PARTS.map((id) => (
              <label key={id} className="choice-card flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5" data-on={draft.export[id]}>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={draft.export[id]}
                  onChange={(e) => setDraft({ ...draft, export: { ...draft.export, [id]: e.target.checked } })}
                  data-testid={`share-default-${id}`}
                />
                <span className="min-w-0">
                  <span className="block text-sm">{EXPORT_PART_NAMES[id].name}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-faint">{EXPORT_PART_NAMES[id].hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">导入</div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">包解压以后最大多少</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">超过的整个不导入，免得坏掉的、或者故意做大的包把硬盘塞满。带了很多图和语音的世界可以调大。</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
            <Input
              type="number"
              min={1}
              max={4000}
              className="w-24"
              value={draft.maxImportMB}
              onChange={(e) => setDraft({ ...draft, maxImportMB: clamp(e.target.value, 1, 4000) })}
              data-testid="share-max-mb"
            />
            MB
          </div>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">包里最多多少个文件</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">一般的世界几百到几千个文件（每张图、每句语音一个）。</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
            <Input
              type="number"
              min={100}
              max={65535}
              className="w-24"
              value={draft.maxImportFiles}
              onChange={(e) => setDraft({ ...draft, maxImportFiles: clamp(e.target.value, 100, 65535) })}
              data-testid="share-max-files"
            />
            个
          </div>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">这台电脑上已经有这个世界时</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              比如把自己导出的世界再导入一次。另存为新世界：两个都留着，导入的换个名字；覆盖：用包里的替换，改之前的存进历史版本，包里没带的周目、图片、音乐留着原来的。
            </p>
          </div>
          <Select
            className="w-36 shrink-0"
            value={draft.conflict}
            onChange={(e) => setDraft({ ...draft, conflict: e.target.value as ShareSettings['conflict'] })}
            data-testid="share-conflict"
          >
            <option value="ask">每次问我</option>
            <option value="new">另存为新世界</option>
            <option value="overwrite">覆盖原来的</option>
          </Select>
        </div>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={() => setDraft(SHARE_DEFAULTS)} disabled={JSON.stringify(draft) === JSON.stringify(SHARE_DEFAULTS)}>
            恢复默认
          </Button>
          <Button variant="primary" disabled={!changed} onClick={() => void save(draft)} data-testid="share-settings-save">
            保存
          </Button>
        </div>
      </Card>
    </div>
  );
}

function EditorSettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<EditorSettings | null>(null);
  useEffect(() => {
    if (settings) setDraft(settings.editor);
  }, [settings]);
  if (!settings || !draft) return <Spinner />;
  const save = async (v: EditorSettings) => {
    try {
      await engine.call('saveEditorSettings', { settings: v });
      await refresh();
      toast('ok', '已保存编辑器设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.editor);
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">在世界页里改世界的内容时的做法。</p>
      <Card className="space-y-5 p-5" data-testid="editor-settings">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">手改的字段自动锁住</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              改过的字段旁边出现一把锁，之后重抽这一步或者这个角色时不会被冲掉。关掉以后要锁哪个自己点。
            </p>
          </div>
          <label className="flex h-9 shrink-0 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.autoLock}
              onChange={(e) => setDraft({ ...draft, autoLock: e.target.checked })}
              data-testid="editor-autolock"
            />
            自动锁住
          </label>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">每个文件留几个历史版本</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">保存、重新生成、删除之前把原来的存一份，可以对照、退回去。0 不留。</p>
          </div>
          <Input
            type="number"
            min={0}
            max={200}
            className="w-24 shrink-0"
            value={draft.historyLimit}
            onChange={(e) => setDraft({ ...draft, historyLimit: Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0))) })}
            data-testid="editor-history-limit"
          />
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">上游改了以后</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              比如改了角色，剧情图、设定集、开场还是按改之前写的。提示：世界页顶上说一声，点了才重写；自动：马上重写这几步（锁住的保留，会用掉额度）；不管：只在创世步骤里标"过期"。
            </p>
          </div>
          <Select
            className="w-32 shrink-0"
            value={draft.downstream}
            onChange={(e) => setDraft({ ...draft, downstream: e.target.value as EditorSettings['downstream'] })}
            data-testid="editor-downstream"
          >
            <option value="prompt">提示</option>
            <option value="auto">自动重写</option>
            <option value="ignore">不管</option>
          </Select>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">改名时替换正文里的旧名字</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              角色、地点改了名字，世界观、别的角色的经历、剧情图、开场里还写着旧名字。问：列出来让你勾；总是：全部换掉；从不：不换（引用不会断，只是文字里还是旧名字）。
            </p>
          </div>
          <Select
            className="w-32 shrink-0"
            value={draft.rename}
            onChange={(e) => setDraft({ ...draft, rename: e.target.value as EditorSettings['rename'] })}
            data-testid="editor-rename"
          >
            <option value="ask">问我</option>
            <option value="always">总是替换</option>
            <option value="never">从不替换</option>
          </Select>
        </div>
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">剧情图编辑器</div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">拖动幕的时候对齐网格</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">关掉以后可以放在任意位置。</p>
          </div>
          <label className="flex h-9 shrink-0 items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.plotSnap} onChange={(e) => setDraft({ ...draft, plotSnap: e.target.checked })} data-testid="editor-plot-snap" />
            对齐
          </label>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">新加的幕默认演几拍</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">每一拍是几句对话、一个小转折。最少几拍之前不会换幕，演满最多几拍还没判出走哪条路就走默认出口。</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
            <Input
              type="number"
              min={0}
              max={50}
              className="w-16"
              value={draft.sceneMinBeats}
              onChange={(e) => setDraft({ ...draft, sceneMinBeats: Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0))) })}
              data-testid="editor-scene-min"
            />
            ～
            <Input
              type="number"
              min={1}
              max={50}
              className="w-16"
              value={draft.sceneMaxBeats}
              onChange={(e) => setDraft({ ...draft, sceneMaxBeats: Math.max(1, Math.min(50, Math.round(Number(e.target.value) || 1))) })}
              data-testid="editor-scene-max"
            />
            拍
          </div>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">从某一幕试玩之前先改数值</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">打开时先让你改好感、开关这些数值再开始；关掉就直接用初始值开始。</p>
          </div>
          <label className="flex h-9 shrink-0 items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.trialAsk} onChange={(e) => setDraft({ ...draft, trialAsk: e.target.checked })} data-testid="editor-trial-ask" />
            先问
          </label>
        </div>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={() => setDraft(EDITOR_DEFAULTS)} disabled={JSON.stringify(draft) === JSON.stringify(EDITOR_DEFAULTS)}>
            恢复默认
          </Button>
          <Button variant="primary" disabled={!changed} onClick={() => void save(draft)} data-testid="editor-settings-save">
            保存
          </Button>
        </div>
      </Card>
    </div>
  );
}

const STORY_DEFAULTS = StorySettings.parse({});

/** 剧情（23.8）：游玩时拼提示词的几项。每个世界可以另设（世界页「设置」）。 */
function StorySettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<StorySettings | null>(null);
  useEffect(() => {
    if (settings) setDraft(settings.story);
  }, [settings]);
  if (!settings || !draft) return <Spinner />;
  const save = async (v: StorySettings) => {
    try {
      await engine.call('saveStorySettings', { settings: v });
      await refresh();
      toast('ok', '已保存剧情设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.story);
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">游玩时（自由对话、剧情 ADV、观察模式）给模型带哪些资料。每个世界可以另设：世界页「设置」。</p>
      <Card className="space-y-5 p-5" data-testid="story-settings">
        <div className="text-xs font-medium text-muted">设定集</div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">往回看几条记录找关键词</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              最近这几条对话里出现了哪条设定的关键词，就把那条设定带给模型。看得多，前面提过的东西不容易忘，但带的设定也多，占的上下文多。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
            <Input
              type="number"
              min={1}
              max={50}
              className="w-20"
              value={draft.loreScanDepth}
              onChange={(e) => setDraft({ ...draft, loreScanDepth: Math.max(1, Math.min(50, Math.round(Number(e.target.value) || 1))) })}
              data-testid="story-scan-depth"
            />
            条
          </div>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">递归触发</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              带上的设定正文里又出现了别的设定的关键词，把那条也带上（最多三层）。设定之间引用多的世界（比如从 SillyTavern 导入的世界书）打开更完整。
            </p>
          </div>
          <label className="flex h-9 shrink-0 items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.loreRecursion} onChange={(e) => setDraft({ ...draft, loreRecursion: e.target.checked })} data-testid="story-recursion" />
            打开
          </label>
        </div>
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">文风和台词</div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">带几段文风例段</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">
              世界的风格里有例段时（「从文字学习」学来的，或者自己贴的），演出时给模型看几段，让它照着写法写。0 就是只给文风说明。段数多更像，但每次都要多带几百字。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
            <Input
              type="number"
              min={0}
              max={6}
              className="w-20"
              value={draft.proseSamples}
              onChange={(e) => setDraft({ ...draft, proseSamples: Math.max(0, Math.min(6, Math.round(Number(e.target.value) || 0))) })}
              data-testid="story-prose-samples"
            />
            段
          </div>
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">每个角色带几句台词例句</div>
            <p className="mt-1 text-xs leading-relaxed text-faint">角色的台词例句演出时带前几句，让模型学说话的口气。SillyTavern 角色卡导进来的例句可能很多，这里管着上限。</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
            <Input
              type="number"
              min={0}
              max={20}
              className="w-20"
              value={draft.speechExamples}
              onChange={(e) => setDraft({ ...draft, speechExamples: Math.max(0, Math.min(20, Math.round(Number(e.target.value) || 0))) })}
              data-testid="story-speech-examples"
            />
            句
          </div>
        </div>
        <OffscreenSettingsRows draft={draft} onChange={setDraft} />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={() => setDraft(STORY_DEFAULTS)} disabled={JSON.stringify(draft) === JSON.stringify(STORY_DEFAULTS)}>
            恢复默认
          </Button>
          <Button variant="primary" disabled={!changed} onClick={() => void save(draft)} data-testid="story-settings-save">
            保存
          </Button>
        </div>
      </Card>
    </div>
  );
}

const SOURCE_DEFAULTS = SourceSettings.parse({});

/** 原作（23.8）：导入的上限、分块大小、读取、合并人物、文风；下面一张卡是同人的默认值。 */
function SourceSettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<SourceSettings | null>(null);
  useEffect(() => {
    if (settings) setDraft(settings.sources);
  }, [settings]);
  if (!settings || !draft) return <Spinner />;
  const save = async (v: SourceSettings) => {
    try {
      await engine.call('saveSourceSettings', { settings: v });
      await refresh();
      toast('ok', '已保存原作设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.sources);
  const clamp = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v) || min)));
  const row = (title: string, hint: string, input: ReactNode) => (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-1 text-xs leading-relaxed text-faint">{hint}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">{input}</div>
    </div>
  );
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">同人用的原作（侧栏「原作」）：导入时整理、分章，读的时候切块。原作库是整个应用共用的，没有世界一层。</p>
      <Card className="space-y-5 p-5" data-testid="source-settings">
        <div className="text-xs font-medium text-muted">导入</div>
        {row(
          '一部原作最多多少字',
          '超过就不导入。长篇连载动辄几百万字，读一遍要花不少钱，可以先只导入要用的几卷。',
          <>
            <Input
              type="number"
              min={1}
              max={5000}
              className="w-24"
              value={Math.round(draft.maxChars / 10_000)}
              onChange={(e) => setDraft({ ...draft, maxChars: clamp(e.target.value, 1, 5000) * 10_000 })}
              data-testid="source-max-chars"
            />
            万字
          </>,
        )}
        {row(
          '一个文件最大多少',
          '太大的文件多半不是小说（比如带了很多图的 epub）。',
          <>
            <Input
              type="number"
              min={1}
              max={2048}
              className="w-24"
              value={draft.maxFileMB}
              onChange={(e) => setDraft({ ...draft, maxFileMB: clamp(e.target.value, 1, 2048) })}
              data-testid="source-max-file"
            />
            MB
          </>,
        )}
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">读取</div>
        {row(
          '分块大小',
          '读原作时每次交给模型多少字。块大，调用次数少，但每块里的细节容易漏；块小反过来。改了以后只重读内容变了的块。',
          <>
            <Input
              type="number"
              min={2000}
              max={50000}
              step={1000}
              className="w-24"
              value={draft.chunkSize}
              onChange={(e) => setDraft({ ...draft, chunkSize: clamp(e.target.value, 2000, 50_000) })}
              data-testid="source-chunk-size"
            />
            字
          </>,
        )}
        {row(
          '同时读几块',
          '块和块之间互不依赖，可以几块一起读，读得快；接口限流严的话调小。',
          <>
            <Input
              type="number"
              min={1}
              max={16}
              className="w-24"
              value={draft.concurrency}
              onChange={(e) => setDraft({ ...draft, concurrency: clamp(e.target.value, 1, 16) })}
              data-testid="source-concurrency"
            />
            块
          </>,
        )}
        {row(
          '一块失败了重试几次',
          '还是失败就标出来，读取页上能单独重读这一块。',
          <>
            <Input
              type="number"
              min={0}
              max={10}
              className="w-24"
              value={draft.retries}
              onChange={(e) => setDraft({ ...draft, retries: clamp(e.target.value, 0, 10) })}
              data-testid="source-retries"
            />
            次
          </>,
        )}
        {row(
          '读一次最多用多少',
          '到了就停，之后可以接着读。token 算输入加输出；钱按「读原作」那个模型在接入点里填的单价和币种算，没填单价时只看 token。0 是不限。开始读之前也能单独改这一次的。',
          <>
            <Input
              type="number"
              min={0}
              step={10}
              className="w-24"
              value={Math.round(draft.budgetTokens / 10_000)}
              onChange={(e) => setDraft({ ...draft, budgetTokens: Math.max(0, Math.round(Number(e.target.value) || 0)) * 10_000 })}
              data-testid="source-budget-tokens"
            />
            万 token，钱
            <Input
              type="number"
              min={0}
              step={1}
              className="w-24"
              value={draft.budgetMoney}
              onChange={(e) => setDraft({ ...draft, budgetMoney: Math.max(0, Number(e.target.value) || 0) })}
              data-testid="source-budget-money"
            />
          </>,
        )}
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">合并人物</div>
        {row(
          '读完以后让 AI 复核人物',
          '引擎按名字和称呼把同一个人并在一起；复核时把人物名单交给模型（一次调用），问哪些其实是同一个人、哪些被错并了。原作的人物页上也能手动合并、拆开。',
          <Toggle checked={draft.review} onChange={(v) => setDraft({ ...draft, review: v })} label="读完以后让 AI 复核人物" testId="source-review" />,
        )}
        <div>
          <div className="flex items-end justify-between gap-4">
            <div>
              <div className="text-sm font-medium">不参与合并的泛称</div>
              <p className="mt-1 text-xs leading-relaxed text-faint">两个人都被叫"师父""大哥"，不能因此算成同一个人。用顿号、逗号或者换行隔开。</p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={JSON.stringify(draft.genericNames) === JSON.stringify(SOURCE_DEFAULTS.genericNames)}
              onClick={() => setDraft({ ...draft, genericNames: SOURCE_DEFAULTS.genericNames })}
            >
              恢复默认
            </Button>
          </div>
          <GenericNames value={draft.genericNames} onChange={(genericNames) => setDraft({ ...draft, genericNames })} />
        </div>
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">文风</div>
        {row(
          '学文风时挑多少段候选',
          '从全文里均匀地挑这么多段（每段 150～500 字），交给模型挑出最有代表性的几段当例段，再写文风说明。挑得多，模型看得全，但这一次调用的输入也多。',
          <>
            <Input
              type="number"
              min={6}
              max={80}
              className="w-24"
              value={draft.styleCandidates}
              onChange={(e) => setDraft({ ...draft, styleCandidates: clamp(e.target.value, 6, 80) })}
              data-testid="source-style-candidates"
            />
            段
          </>,
        )}
        {row(
          '学说话方式时每人挑几句',
          '从这个人核对过的原文台词里挑最有特点的几句当台词例句。演出时带几句在「剧情」里另设。',
          <>
            <Input
              type="number"
              min={1}
              max={12}
              className="w-24"
              value={draft.speechPicks}
              onChange={(e) => setDraft({ ...draft, speechPicks: clamp(e.target.value, 1, 12) })}
              data-testid="source-speech-picks"
            />
            句
          </>,
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={() => setDraft(SOURCE_DEFAULTS)} disabled={JSON.stringify(draft) === JSON.stringify(SOURCE_DEFAULTS)}>
            恢复默认
          </Button>
          <Button variant="primary" disabled={!changed} onClick={() => void save(draft)} data-testid="source-settings-save">
            保存
          </Button>
        </div>
      </Card>
      <FanficSettingsCard />
    </div>
  );
}

const FANFIC_DEFAULTS = FanficSettings.parse({});

/** 同人（23.8）：新建同人世界的默认值。原作后面的剧情给不给看，每个世界在世界设置里另设。 */
function FanficSettingsCard() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<FanficSettings | null>(null);
  useEffect(() => {
    if (settings) setDraft(settings.fanfic);
  }, [settings]);
  if (!settings || !draft) return null;
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.fanfic);
  const save = async () => {
    try {
      await engine.call('saveFanficSettings', { settings: draft });
      await refresh();
      toast('ok', '已保存同人设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const clamp = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v) || 0)));
  const row = (title: string, hint: string, input: ReactNode) => (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-1 text-xs leading-relaxed text-faint">{hint}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted">{input}</div>
    </div>
  );
  return (
    <Card className="space-y-5 p-5" data-testid="fanfic-settings">
      <div className="text-xs font-medium text-muted">同人</div>
      {row(
        '默认的切入方式',
        '新建世界选「从原作」时先选上哪种。',
        <Select className="w-40" value={draft.entry} onChange={(e) => setDraft({ ...draft, entry: e.target.value as FanficEntry })} data-testid="fanfic-default-entry">
          {(Object.keys(FANFIC_ENTRY_LABELS) as FanficEntry[]).map((k) => (
            <option key={k} value={k}>
              {FANFIC_ENTRY_LABELS[k].name}
            </option>
          ))}
        </Select>,
      )}
      {row(
        '默认带几个原作人物',
        '按到分歧点为止出场的章数，取前几个（已经不在了的不算）。新建时可以再勾选。每个人物「原作」那一步调用一次模型。',
        <>
          <Input type="number" min={1} max={30} className="w-24" value={draft.people} onChange={(e) => setDraft({ ...draft, people: clamp(e.target.value, 1, 30) })} data-testid="fanfic-default-people" />
          个
        </>,
      )}
      {row(
        '没带进世界的原作人物写进设定集',
        '出场两章以上的写成设定集的「人物」条目（名字是触发词），故事里提到时 AI 知道是谁。不调模型。0 是不写。',
        <>
          最多
          <Input type="number" min={0} max={100} className="w-24" value={draft.lorePeople} onChange={(e) => setDraft({ ...draft, lorePeople: clamp(e.target.value, 0, 100) })} data-testid="fanfic-lore-people" />
          个
        </>,
      )}
      {row(
        '原作内容写进世界时锁住',
        '锁住的字段重抽时不会被冲掉。不锁的话，重抽角色、地点这几步时原作来的照样留着（归「原作」那一步管），重抽「原作」才会按原作重写。',
        <Toggle checked={draft.lock} onChange={(v) => setDraft({ ...draft, lock: v })} label="原作内容写进世界时锁住" testId="fanfic-lock" />,
      )}
      {row(
        '原作后面的剧情默认给导演参考',
        '"如果……"和平行世界：导演知道原作后来怎么发展，可以借伏笔和人物；演员永远看不到。每个世界在世界设置里能另改。',
        <Toggle checked={draft.later === 'director'} onChange={(v) => setDraft({ ...draft, later: v ? 'director' : 'hidden' })} label="原作后面的剧情默认给导演参考" testId="fanfic-default-later" />,
      )}
      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={() => setDraft(FANFIC_DEFAULTS)} disabled={JSON.stringify(draft) === JSON.stringify(FANFIC_DEFAULTS)}>
          恢复默认
        </Button>
        <Button variant="primary" disabled={!changed} onClick={() => void save()} data-testid="fanfic-settings-save">
          保存
        </Button>
      </div>
    </Card>
  );
}

/** 泛称的表：自己记着正在打的字，打完一个词再拆成列表。 */
function GenericNames({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join('、'));
  const joined = value.join('、');
  const parse = (t: string) => [...new Set(t.split(/[、，,;；\s]+/).map((x) => x.trim()).filter(Boolean))];
  // 外面换了（恢复默认）就跟着换
  useEffect(() => {
    setText((cur) => (parse(cur).join('、') === joined ? cur : joined));
  }, [joined]);
  return (
    <Textarea
      className="mt-2 min-h-24 text-xs leading-relaxed"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parse(e.target.value));
      }}
      data-testid="source-generic"
    />
  );
}

const COMPAT_DEFAULTS = CompatSettings.parse({});

/** 角色卡（23.7）：导入时怎么整理、卡片的图怎么用，导出时的默认。 */
function CompatSettingsTab() {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [draft, setDraft] = useState<CompatSettings | null>(null);
  useEffect(() => {
    if (settings) setDraft(settings.compat);
  }, [settings]);
  if (!settings || !draft) return <Spinner />;
  const save = async (v: CompatSettings) => {
    try {
      await engine.call('saveCompatSettings', { settings: v });
      await refresh();
      toast('ok', '已保存角色卡设置');
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.compat);
  const row = (title: string, hint: string, control: ReactNode) => (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-1 text-xs leading-relaxed text-faint">{hint}</p>
      </div>
      {control}
    </div>
  );
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <p className="text-sm text-muted">
        SillyTavern 的角色卡（PNG、JSON、CharX）和世界书：首页「导入」或者拖进窗口，编辑器的角色页「导入角色卡」、设定集「导入世界书」；角色页「导出卡片」，世界页「导出」里有「所有角色卡」。导入、导出时还能临时改。
      </p>
      <Card className="space-y-5 p-5" data-testid="compat-settings">
        <div className="text-xs font-medium text-muted">导入</div>
        {row(
          '整理成字段',
          '用 AI 把卡片的描述拆进外貌、性格、经历、目标、关系，画图用的外貌提示词也写好（每张卡用一次文本模型，没配模型时按原文）。按原文：描述放进经历，性格按逗号拆成特点。',
          <Select className="w-44 shrink-0" value={draft.structure} onChange={(e) => setDraft({ ...draft, structure: e.target.value as CompatSettings['structure'] })} data-testid="compat-structure">
            <option value="ai">有文本模型时整理</option>
            <option value="raw">按原文</option>
          </Select>,
        )}
        {row(
          '卡片的图',
          '当参考图：画基础立绘时拿它当参考，长相衣着跟卡片一致、画风跟世界走。直接当立绘：本来就是透明背景的立绘选这个，不是透明的先抠图。',
          <Select className="w-44 shrink-0" value={draft.image} onChange={(e) => setDraft({ ...draft, image: e.target.value as CompatSettings['image'] })} data-testid="compat-image">
            <option value="reference">当参考图</option>
            <option value="sprite">直接当立绘</option>
            <option value="none">不用</option>
          </Select>,
        )}
        <div className="border-t border-line pt-4 text-xs font-medium text-muted">导出</div>
        {row(
          '格式',
          'PNG：图和卡片在一起，V2 和 V3 两种都写，老版本的 SillyTavern 也能读。JSON：只有卡片（V3）。',
          <Select className="w-44 shrink-0" value={draft.exportFormat} onChange={(e) => setDraft({ ...draft, exportFormat: e.target.value as CompatSettings['exportFormat'] })} data-testid="compat-format">
            <option value="png">PNG</option>
            <option value="json">JSON</option>
          </Select>,
        )}
        {row(
          '卡片里带哪些设定',
          '设定集里的条目写成卡片内嵌的世界书。「所有角色卡」每张卡只带这个角色的，全局的另存一本世界书。',
          <Select className="w-44 shrink-0" value={draft.exportLore} onChange={(e) => setDraft({ ...draft, exportLore: e.target.value as CompatSettings['exportLore'] })} data-testid="compat-lore">
            <option value="all">这个角色的和全局的</option>
            <option value="character">只带这个角色的</option>
            <option value="none">不带</option>
          </Select>,
        )}
        {row(
          '作者名',
          '写进卡片的 creator。',
          <Input className="w-44 shrink-0" value={draft.creator} maxLength={100} placeholder="不写" onChange={(e) => setDraft({ ...draft, creator: e.target.value })} data-testid="compat-creator" />,
        )}
        {row(
          '没有开场白时让 AI 写一段',
          '卡片原来有开场白、或者开场里这个角色有台词时不写。会用一次文本模型。',
          <label className="flex h-9 shrink-0 items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.exportGreeting} onChange={(e) => setDraft({ ...draft, exportGreeting: e.target.checked })} data-testid="compat-greeting" />
            写
          </label>,
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={() => setDraft(COMPAT_DEFAULTS)} disabled={JSON.stringify(draft) === JSON.stringify(COMPAT_DEFAULTS)}>
            恢复默认
          </Button>
          <Button variant="primary" disabled={!changed} onClick={() => void save(draft)} data-testid="compat-settings-save">
            保存
          </Button>
        </div>
      </Card>
    </div>
  );
}

/** 没配的职责用谁的模型：有上一级（世界推演 → 书记）且上一级配了就用它的，否则用默认。 */
function inheritText(role: RoleId, roles: Partial<Record<RoleId, RoleRoute>> | undefined): string {
  const parent = ROLE_INHERIT[role];
  return parent && roles?.[parent] ? `用${ROLE_LABELS[parent].name}` : '用默认';
}

function RoleRow({ role }: { role: RoleId }) {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const current = settings?.roles[role];
  const [endpointId, setEndpointId] = useState(current?.endpointId ?? '');
  const [model, setModel] = useState(current?.model ?? '');
  const [temperature, setTemperature] = useState(current?.temperature?.toString() ?? '');
  const [maxTokens, setMaxTokens] = useState(current?.maxTokens?.toString() ?? '');
  const [effort, setEffort] = useState<Effort | ''>(current?.effort ?? '');
  const [fbEndpointId, setFbEndpointId] = useState(current?.fallback?.endpointId ?? '');
  const [fbModel, setFbModel] = useState(current?.fallback?.model ?? '');
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEndpointId(current?.endpointId ?? '');
    setModel(current?.model ?? '');
    setTemperature(current?.temperature?.toString() ?? '');
    setMaxTokens(current?.maxTokens?.toString() ?? '');
    setEffort(current?.effort ?? '');
    setFbEndpointId(current?.fallback?.endpointId ?? '');
    setFbModel(current?.fallback?.model ?? '');
  }, [current?.endpointId, current?.model, current?.temperature, current?.maxTokens, current?.effort, current?.fallback?.endpointId, current?.fallback?.model]);

  const endpoint = settings?.endpoints.find((e) => e.id === endpointId);
  const fbEndpoint = settings?.endpoints.find((e) => e.id === fbEndpointId);
  const dirty =
    endpointId !== (current?.endpointId ?? '') ||
    model !== (current?.model ?? '') ||
    temperature !== (current?.temperature?.toString() ?? '') ||
    maxTokens !== (current?.maxTokens?.toString() ?? '') ||
    effort !== (current?.effort ?? '') ||
    fbEndpointId !== (current?.fallback?.endpointId ?? '') ||
    fbModel !== (current?.fallback?.model ?? '');
  // 没设思考强度时实际用的：Anthropic、Gemini 按职责给默认值，OpenAI 兼容不发
  const effortDefault =
    !endpoint || endpoint.kind === 'openai-compatible'
      ? '不发'
      : EFFORT_LABELS[ROLE_DEFAULT_EFFORT[role] ?? DEFAULT_EFFORT];

  const save = async (clear = false) => {
    let route: RoleRoute | null = null;
    if (!clear) {
      if (!endpointId || !model) {
        toast('err', '请选择接入点和模型');
        return;
      }
      route = { endpointId, model };
      if (temperature !== '') {
        const t = Number(temperature);
        if (!Number.isFinite(t) || t < 0 || t > 2) {
          toast('err', '温度需要是 0 到 2 之间的数字');
          return;
        }
        route.temperature = t;
      }
      if (maxTokens !== '') {
        const n = Number(maxTokens);
        if (!Number.isInteger(n) || n <= 0) {
          toast('err', '输出上限需要是正整数');
          return;
        }
        route.maxTokens = n;
      }
      if (effort) route.effort = effort;
      if (fbEndpointId && fbModel.trim()) route.fallback = { endpointId: fbEndpointId, model: fbModel.trim() };
    }
    setSaving(true);
    try {
      await engine.call('setRole', { role, route });
      await refresh();
      toast('ok', clear ? `已清除「${ROLE_LABELS[role].name}」` : `已保存「${ROLE_LABELS[role].name}」`);
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const label = ROLE_LABELS[role];
  const fbName = current?.fallback && settings?.endpoints.find((e) => e.id === current.fallback?.endpointId)?.name;
  return (
    <Card className="px-5 py-3.5" data-testid={`role-row-${role}`}>
      <div className="flex items-center gap-4">
        <div className="w-44 shrink-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            {label.name}
            {!current && role !== 'default' && (
              <span className="text-xs font-normal text-faint" data-testid={`role-inherit-${role}`}>
                {inheritText(role, settings?.roles)}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-xs leading-snug text-muted">{label.hint}</div>
          {fbName && !more && (
            <div className="mt-1 truncate text-xs text-faint" title={`备用：${fbName} / ${current?.fallback?.model}`}>
              备用：{current?.fallback?.model}
            </div>
          )}
        </div>
        <Select
          value={endpointId}
          onChange={(e) => {
            setEndpointId(e.target.value);
            const ep = settings?.endpoints.find((x) => x.id === e.target.value);
            setModel(ep?.defaultModel ?? ep?.models[0] ?? '');
          }}
          className="w-44"
          data-testid={`role-endpoint-${role}`}
        >
          <option value="">未设置</option>
          {settings?.endpoints.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </Select>
        {endpoint && endpoint.models.length > 0 ? (
          <Select value={model} onChange={(e) => setModel(e.target.value)} className="min-w-0 flex-1 font-mono text-xs">
            {endpoint.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        ) : (
          <Input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="模型名"
            className="min-w-0 flex-1 font-mono text-xs"
            disabled={!endpointId}
          />
        )}
        <Input
          value={temperature}
          onChange={(e) => setTemperature(e.target.value)}
          placeholder="温度"
          title="temperature，留空用模型默认"
          className="w-16"
          inputMode="decimal"
        />
        <Input
          value={maxTokens}
          onChange={(e) => setMaxTokens(e.target.value)}
          placeholder="上限"
          title="最大输出 token，留空不限制"
          className="w-20"
          inputMode="numeric"
        />
        <div className="flex w-36 justify-end gap-1">
          <Button size="sm" variant="ghost" onClick={() => setMore((v) => !v)} data-testid={`role-more-${role}`}>
            {more ? '收起' : '更多'}
          </Button>
          {dirty ? (
            <Button size="sm" variant="primary" onClick={() => save()} loading={saving} data-testid={`role-save-${role}`}>
              保存
            </Button>
          ) : current ? (
            <Button size="sm" variant="ghost" onClick={() => save(true)} loading={saving}>
              清除
            </Button>
          ) : null}
        </div>
      </div>
      {more && (
        <div className="mt-3 flex items-center gap-4 border-t border-line pt-3">
          <div className="w-44 shrink-0 text-xs leading-snug text-muted">
            思考强度和备用模型。主模型拒答、被内容审查拦下，或者重试用完还失败时，这一次换备用模型再写。
          </div>
          <Select
            value={effort}
            onChange={(e) => setEffort(e.target.value as Effort | '')}
            className="w-44"
            title="让模型想多深：越高越慢、越贵"
            data-testid={`role-effort-${role}`}
          >
            <option value="">思考强度：默认（{effortDefault}）</option>
            {(Object.keys(EFFORT_LABELS) as Effort[]).map((k) => (
              <option key={k} value={k}>
                思考强度：{EFFORT_LABELS[k]}
              </option>
            ))}
          </Select>
          <Select
            value={fbEndpointId}
            onChange={(e) => {
              setFbEndpointId(e.target.value);
              const ep = settings?.endpoints.find((x) => x.id === e.target.value);
              setFbModel(ep ? (ep.defaultModel ?? ep.models[0] ?? '') : '');
            }}
            className="w-44"
            data-testid={`role-fallback-endpoint-${role}`}
          >
            <option value="">不用备用模型</option>
            {settings?.endpoints.map((e) => (
              <option key={e.id} value={e.id}>
                备用：{e.name}
              </option>
            ))}
          </Select>
          {fbEndpoint && fbEndpoint.models.length > 0 ? (
            <Select
              value={fbModel}
              onChange={(e) => setFbModel(e.target.value)}
              className="min-w-0 flex-1 font-mono text-xs"
              data-testid={`role-fallback-model-${role}`}
            >
              {fbEndpoint.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              value={fbModel}
              onChange={(e) => setFbModel(e.target.value)}
              placeholder="备用模型名"
              className="min-w-0 flex-1 font-mono text-xs"
              disabled={!fbEndpointId}
              data-testid={`role-fallback-model-${role}`}
            />
          )}
          <div className="w-36" />
        </div>
      )}
    </Card>
  );
}

// ───────────── 关于 ─────────────

function AboutTab() {
  const { settings } = useSettings();
  const v = window.autoAdv?.versions;
  const rows: [string, string][] = [
    ['数据目录', settings?.dataDir ?? '—'],
    ['密钥保存方式', settings ? (settings.secretsEncrypted ? '系统加密（Windows 上为 DPAPI）' : '明文（当前系统不支持加密）') : '—'],
    ['Electron', v?.electron ?? '—'],
    ['Chromium', v?.chrome ?? '—'],
    ['Node', v?.node ?? '—'],
  ];
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card className="divide-y divide-line">
        {rows.map(([k, val]) => (
          <div key={k} className="flex gap-4 px-5 py-3 text-sm">
            <span className="w-32 shrink-0 text-muted">{k}</span>
            <span className="min-w-0 font-mono text-[13px] break-all">{val}</span>
          </div>
        ))}
      </Card>
      <BuiltinBgmCard />
      <UiCreditsCard />
    </div>
  );
}

/** 界面用到的第三方素材（22.2）；授权全文在安装目录的 resources/licenses 里。 */
const UI_CREDITS: { name: string; use: string; license: string; url: string }[] = [
  { name: 'Lucide', use: '图标', license: 'ISC（一部分图标来自 Feather，MIT）', url: 'https://lucide.dev' },
  { name: 'Geist', use: '界面的西文字体', license: 'SIL Open Font License 1.1', url: 'https://github.com/vercel/geist-font' },
  { name: 'Noto Serif SC（思源宋体）', use: '故事正文、标题、名字牌', license: 'SIL Open Font License 1.1', url: 'https://github.com/notofonts/noto-cjk' },
  { name: 'ui-moments（观默）', use: '按下回弹的动效曲线、指示条的弹簧、滑块的橡皮筋', license: 'MIT', url: 'https://github.com/guanmo-ai/ui-moments' },
];

function UiCreditsCard() {
  return (
    <Card className="px-5 py-4 text-sm" data-testid="about-ui-credits">
      <div className="font-medium">界面用到的第三方素材</div>
      <p className="mt-1 text-muted">字体和图标打包在应用里，不联网。授权全文在安装目录的 resources/licenses 里。</p>
      <ul className="mt-3 divide-y divide-line">
        {UI_CREDITS.map((c) => (
          <li key={c.name} className="py-2">
            <div>
              <a href={c.url} target="_blank" rel="noreferrer" className="hover:underline">
                {c.name}
              </a>
              <span className="ml-2 text-xs text-muted">{c.use}</span>
            </div>
            <div className="mt-0.5 text-xs text-muted">{c.license}</div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const MOOD_NAMES = new Map(DEFAULT_MOODS.map((m) => [m.id, m.name]));

/** 内置曲库的曲目和授权（18.7）：每首写明乐谱从哪里来、怎么做出来的。 */
function BuiltinBgmCard() {
  const [tracks, setTracks] = useState<BuiltinTrackInfo[] | null>(null);
  useEffect(() => {
    void engine
      .call('builtinBgm')
      .then(setTracks)
      .catch(() => setTracks([]));
  }, []);
  if (!tracks) return null;
  const methods = [...new Set(tracks.map((t) => t.method))];
  return (
    <Card className="px-5 py-4 text-sm" data-testid="about-builtin-bgm">
      <div className="font-medium">内置曲库</div>
      {tracks.length === 0 ? (
        <p className="mt-1 text-muted">这个版本没有带内置曲目。</p>
      ) : (
        <>
          <p className="mt-1 text-muted">
            没配本地曲库和音乐模型时，舞台放这些曲子。作品和乐谱都是公有领域；{methods.length === 1 ? methods[0] : '每首的做法见下面'}。
          </p>
          <ul className="mt-3 divide-y divide-line">
            {tracks.map((t) => (
              <li key={t.file} className="py-2" data-testid="about-builtin-track">
                <div>
                  {t.title}
                  <span className="ml-2 text-muted">{t.composer}</span>
                  <span className="ml-2 text-xs text-muted">· {MOOD_NAMES.get(t.mood) ?? t.mood}</span>
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {t.license}
                  {methods.length > 1 && <>；{t.method}</>}
                  {/^https?:\/\//.test(t.source) && (
                    <>
                      {' · '}
                      <a href={t.source} target="_blank" rel="noreferrer" className="underline">
                        乐谱
                      </a>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
