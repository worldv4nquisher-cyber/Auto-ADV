/**
 * 题材和风格预设（20.7）：新建世界页上的两排选择、"存成预设"的对话框、设置里编辑一个预设的表单。
 */
import type { SettingsView } from '@auto-adv/engine/api';
import { type GenesisOptions, migrateGenesisOptions, type PresetKind, type PresetView, STYLE_FIELDS } from '@auto-adv/schema';
import { useState } from 'react';
import { Modal } from '../pages/WorldEditor.tsx';
import { GenesisOptionsForm } from './genesis.tsx';
import { Button, ConfirmButton, cx, Field, Input, Select, Textarea } from './ui.tsx';

export const PRESET_KIND_NAMES: Record<PresetKind, string> = { genre: '题材', style: '风格' };

/** 一排预设，点了选上。none 给了就在最前面放一个"不选"。 */
export function PresetChips({
  presets,
  value,
  onChange,
  none,
  testId,
}: {
  presets: PresetView[];
  value: string | null;
  onChange: (id: string | null) => void;
  none?: string;
  testId: string;
}) {
  const chip = (id: string | null, label: string, title?: string, mine = false) => (
    <button
      key={id ?? '-'}
      type="button"
      title={title}
      data-preset={id ?? ''}
      onClick={() => onChange(id)}
      className={cx(
        'h-8 rounded-lg border px-3 text-sm transition-colors',
        value === id ? 'border-accent bg-accent-soft text-fg' : 'border-line text-muted hover:border-line-strong hover:text-fg',
        mine && value !== id && 'border-dashed',
      )}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap gap-2" data-testid={testId}>
      {none !== undefined && chip(null, none)}
      {presets.map((p) => chip(p.id, p.name, [p.hint, p.prompt, p.builtin ? '' : '你自己的预设'].filter(Boolean).join('；') || undefined, !p.builtin))}
    </div>
  );
}

/** 风格预设管的几项（在"简报和风格"里）。 */
export function StyleFields({ value, onChange }: { value: GenesisOptions; onChange: (v: GenesisOptions) => void }) {
  const b = value.brief;
  const set = (p: Partial<GenesisOptions['brief']>) => onChange({ ...value, brief: { ...b, ...p } });
  const text = (v: string) => (v.trim() ? v : undefined);
  return (
    <div className="grid grid-cols-2 gap-4">
      <Field label="画风" className="col-span-full">
        <Input value={b.art ?? ''} onChange={(e) => set({ art: text(e.target.value) })} data-testid="preset-art" />
      </Field>
      <Field label="画风里不要的" hint="反向提示词" className="col-span-full">
        <Input value={b.artNegative ?? ''} onChange={(e) => set({ artNegative: text(e.target.value) })} />
      </Field>
      <Field label="文风" className="col-span-full">
        <Textarea rows={2} value={b.prose ?? ''} onChange={(e) => set({ prose: text(e.target.value) })} data-testid="preset-prose" />
      </Field>
      <Field label="文风例句" hint="一行一句" className="col-span-full">
        <Textarea rows={2} value={b.samples ?? ''} onChange={(e) => set({ samples: text(e.target.value) })} />
      </Field>
      <Field label="叙述人称">
        <Select value={b.pov ?? ''} onChange={(e) => set({ pov: (e.target.value || undefined) as GenesisOptions['brief']['pov'] })}>
          <option value="">交给 AI</option>
          <option value="first">第一人称</option>
          <option value="second">第二人称</option>
          <option value="third">第三人称</option>
        </Select>
      </Field>
      <Field label="音乐风格">
        <Input value={b.music ?? ''} onChange={(e) => set({ music: text(e.target.value) })} data-testid="preset-music" />
      </Field>
    </div>
  );
}

/** 风格预设只留风格的几项。 */
export function styleOnly(o: GenesisOptions): GenesisOptions {
  const brief = Object.fromEntries(STYLE_FIELDS.map((k) => [k, o.brief[k]]).filter(([, v]) => v !== undefined));
  return migrateGenesisOptions({ brief });
}

/**
 * 编辑一个预设（新建、改、复制内置的）：名字、题材方向（题材预设）、选项。
 * 题材预设用整张"更多世界选项"（不含模型，接入点是这台电脑上的）；风格预设只有画风、文风、音乐。
 */
export function PresetEditor({
  settings,
  initial,
  title,
  saving,
  onSave,
  onClose,
  kindFixed = false,
}: {
  settings: SettingsView | null;
  initial: { kind: PresetKind; name: string; prompt: string; options: GenesisOptions };
  title: string;
  saving: boolean;
  onSave: (v: { kind: PresetKind; name: string; prompt: string; options: GenesisOptions }) => void;
  onClose: () => void;
  /** 改已有的预设时不能换种类。 */
  kindFixed?: boolean;
}) {
  const [kind, setKind] = useState<PresetKind>(initial.kind);
  const [name, setName] = useState(initial.name);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [options, setOptions] = useState<GenesisOptions>(initial.options);
  return (
    <Modal onClose={onClose} testId="preset-editor" wide>
      <div className="mb-3 text-base font-semibold">{title}</div>
      <div className="grid grid-cols-[1fr_160px] gap-4">
        <Field label="名字">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus data-testid="preset-name" />
        </Field>
        <Field label="种类">
          <Select value={kind} disabled={kindFixed} onChange={(e) => setKind(e.target.value as PresetKind)} data-testid="preset-kind">
            <option value="genre">题材（规模、剧情、角色……）</option>
            <option value="style">风格（画风、文风、音乐）</option>
          </Select>
        </Field>
        {kind === 'genre' && (
          <Field label="题材方向" hint="交给 AI 的一句话，可以不写" className="col-span-full">
            <Textarea rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="比如：海边小镇的悬疑，有一点温情" data-testid="preset-prompt" />
          </Field>
        )}
      </div>
      <p className="mt-3 text-xs text-faint">
        {kind === 'genre'
          ? '下面填了的项，新建世界选了这个题材就会填进"更多世界选项"（还能再改）；每一步的模型不存在预设里。'
          : '选了这个风格，新建世界时就把这几项填进"简报和风格"（还能再改）。'}
      </p>
      <div className="mt-3 rounded-lg border border-line">
        {kind === 'genre' ? (
          <GenesisOptionsForm value={options} onChange={setOptions} settings={settings} extras="notes" />
        ) : (
          <div className="p-4">
            <StyleFields value={options} onChange={setOptions} />
          </div>
        )}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={!name.trim()}
          onClick={() => onSave({ kind, name: name.trim(), prompt, options: kind === 'style' ? styleOnly(options) : options })}
          data-testid="preset-save"
        >
          保存
        </Button>
      </div>
    </Modal>
  );
}

// ───────────── 设置里的「预设」标签 ─────────────

const LENGTH = { short: '短', medium: '中', long: '长' } as const;

/** 一个预设填了些什么（一行字）。 */
export function presetSummary(p: PresetView): string {
  const o = p.options;
  if (p.kind === 'style') {
    const b = o.brief;
    return [b.art && `画风：${b.art}`, b.prose && `文风：${b.prose}`, b.music && `音乐：${b.music}`].filter(Boolean).join('；') || '什么都没填';
  }
  const notes = Object.values(o.notes).filter((x) => x?.trim()).length;
  const items = [
    o.worldview.length && `世界观${LENGTH[o.worldview.length]}`,
    o.cast.count !== undefined && `其他角色 ${o.cast.count} 个`,
    o.cast.characters.length > 0 && `指定 ${o.cast.characters.length} 个角色`,
    o.locations.count !== undefined && `地点 ${o.locations.count} 个`,
    o.plot.scenes !== undefined && `${o.plot.scenes} 幕`,
    o.plot.endings !== undefined && `${o.plot.endings} 个结局`,
    o.plot.badEnding === true && '有坏结局',
    o.plot.hiddenEnding === true && '有隐藏结局',
    o.plot.variables === false && '不用数值',
    o.plot.variables !== false && o.plot.variableHints && `数值：${o.plot.variableHints}`,
    o.plot.checks === true && '用检定',
    o.lore.count !== undefined && `设定 ${o.lore.count} 条`,
    notes > 0 && `${notes} 条附加要求`,
    (o.brief.art || o.brief.prose || o.brief.music) && '带了风格',
  ].filter(Boolean);
  return items.join(' · ') || (p.prompt ? '只有题材方向' : '什么都没填');
}

type Editing = { id?: string; from?: string; title: string; kindFixed: boolean; initial: { kind: PresetKind; name: string; prompt: string; options: GenesisOptions } };

export function PresetsSettings({
  settings,
  refresh,
  toast,
  call,
}: {
  settings: SettingsView;
  refresh: () => Promise<void>;
  toast: (tone: 'ok' | 'err', text: string) => void;
  /** 调引擎；失败时抛错。 */
  call: {
    save: (p: { id?: string; kind: PresetKind; name: string; prompt: string; options: GenesisOptions; from?: string }) => Promise<unknown>;
    remove: (id: string) => Promise<void>;
    exportTo: (ids: string[], file: string) => Promise<{ count: number }>;
    importFrom: (file: string) => Promise<{ imported: PresetView[] }>;
  };
}) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const mine = settings.presets.filter((p) => !p.builtin);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const builtinOf = (id: string | undefined) => settings.presets.find((p) => p.builtin && p.id === id);

  const save = (v: { kind: PresetKind; name: string; prompt: string; options: GenesisOptions }) =>
    run(async () => {
      if (!editing) return;
      await call.save({ ...v, ...(editing.id ? { id: editing.id } : {}), ...(editing.from ? { from: editing.from } : {}) });
      await refresh();
      setEditing(null);
      toast('ok', `已保存预设「${v.name}」`);
    });

  const doExport = (ids: string[]) =>
    run(async () => {
      const file = await window.autoAdv.saveJson('导出预设', ids.length === 1 ? `${mine.find((p) => p.id === ids[0])?.name ?? 'preset'}.json` : 'auto-adv-presets.json');
      if (!file) return;
      const r = await call.exportTo(ids, file);
      toast('ok', `导出了 ${r.count} 个预设`);
    });

  const doImport = () =>
    run(async () => {
      const file = await window.autoAdv.pickJson('导入预设');
      if (!file) return;
      const r = await call.importFrom(file);
      await refresh();
      toast('ok', `导入了 ${r.imported.length} 个预设：${r.imported.map((p) => p.name).join('、')}`);
    });

  const section = (kind: PresetKind) => {
    const list = settings.presets.filter((p) => p.kind === kind);
    return (
      <div className="rounded-xl border border-line" data-testid={`presets-${kind}`}>
        <div className="border-b border-line px-5 py-3">
          <div className="text-sm font-medium">{kind === 'genre' ? '题材预设' : '风格预设'}</div>
          <p className="mt-1 text-xs text-faint">
            {kind === 'genre'
              ? '规模、剧情图、设定集、每一步的附加要求，再加一句交给 AI 的题材方向。'
              : '画风（提示词和反向提示词）、文风、音乐风格。和题材分开选，可以随便搭配。'}
          </p>
        </div>
        <ul className="divide-y divide-line">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-5 py-2.5" data-preset-row={p.id}>
              {!p.builtin && (
                <input
                  type="checkbox"
                  checked={picked.has(p.id)}
                  onChange={(e) => setPicked((s) => new Set(e.target.checked ? [...s, p.id] : [...s].filter((x) => x !== p.id)))}
                  data-testid="preset-pick"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm">
                  {p.name}
                  <span className="text-[11px] text-faint">{p.builtin ? '内置' : p.from ? `从「${builtinOf(p.from)?.name ?? p.from}」复制` : '我的'}</span>
                </div>
                <div className="truncate text-xs text-faint" title={presetSummary(p)}>
                  {presetSummary(p)}
                </div>
              </div>
              {p.builtin ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setEditing({ from: p.id, title: `复制「${p.name}」`, kindFixed: true, initial: { kind: p.kind, name: `${p.name}（我的）`, prompt: p.prompt, options: p.options } })
                  }
                  data-testid="preset-copy"
                >
                  复制一份
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setEditing({ id: p.id, title: `改「${p.name}」`, kindFixed: true, initial: { kind: p.kind, name: p.name, prompt: p.prompt, options: p.options } })} data-testid="preset-edit">
                    改
                  </Button>
                  {p.from && builtinOf(p.from) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          const b = builtinOf(p.from) as PresetView;
                          await call.save({ id: p.id, kind: p.kind, name: p.name, prompt: b.prompt, options: b.options });
                          await refresh();
                          toast('ok', `「${p.name}」恢复成了内置的「${b.name}」`);
                        })
                      }
                    >
                      恢复成内置的
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void doExport([p.id])}>
                    导出
                  </Button>
                  <ConfirmButton
                    variant="ghost"
                    confirmText="确定删掉？"
                    disabled={busy}
                    testId="preset-delete"
                    onConfirm={() =>
                      void run(async () => {
                        await call.remove(p.id);
                        setPicked((s) => new Set([...s].filter((x) => x !== p.id)));
                        await refresh();
                        toast('ok', `删掉了预设「${p.name}」`);
                      })
                    }
                  >
                    删掉
                  </ConfirmButton>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4" data-testid="presets-settings">
      {editing && (
        <PresetEditor
          settings={settings}
          title={editing.title}
          initial={editing.initial}
          kindFixed={editing.kindFixed}
          saving={busy}
          onSave={(v) => void save(v)}
          onClose={() => setEditing(null)}
        />
      )}
      <div className="flex items-center gap-2">
        <p className="flex-1 text-sm text-muted">新建世界时选一个题材、一个风格，它们填的项会合进"更多世界选项"。内置的不能改，复制一份再改。</p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setEditing({ title: '新建预设', kindFixed: false, initial: { kind: 'genre', name: '', prompt: '', options: migrateGenesisOptions({}) } })}
          data-testid="preset-new"
        >
          新建预设
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void doImport()} data-testid="presets-import">
          导入
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || !picked.size} onClick={() => void doExport([...picked])} data-testid="presets-export">
          导出选中的{picked.size ? `（${picked.size}）` : ''}
        </Button>
      </div>
      {section('genre')}
      {section('style')}
    </div>
  );
}
