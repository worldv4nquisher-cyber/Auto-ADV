/**
 * 这个世界自己的设置（20.11 的世界一层）：编辑器设置里和全局不一样的项、创世每一步的模型和附加要求、
 * 向导停在哪几步。没另设的跟着全局走（全局改了这里也跟着变）。素材的世界设置在「素材」标签里。
 */
import type { WorldDetail } from '@auto-adv/engine/api';
import type { EditorSettings, FanficLater, GenesisOptions, StorySettingsPatch, WizardStopId } from '@auto-adv/schema';
import { useState } from 'react';
import { StepExtrasTable, StopsPicker } from '../components/genesis.tsx';
import { WorldOffscreenRows } from '../components/offscreen.tsx';
import { Button, Input, Select, useToast } from '../components/ui.tsx';
import { engine, errorMessage } from '../lib/engine.ts';
import { useSettings } from '../lib/settings.tsx';
import { Modal } from './WorldEditor.tsx';

type Patch = Partial<Omit<EditorSettings, 'historyLimit'>>;

/** 编辑器设置里能按世界另设的项：[键, 名称, 说明, 选项]。 */
const CHOICES: { key: keyof Patch; name: string; hint: string; options: [string, string][] }[] = [
  { key: 'autoLock', name: '手改的字段自动锁住', hint: '锁住的字段重抽时不会被冲掉', options: [['true', '锁住'], ['false', '不锁']] },
  { key: 'downstream', name: '上游改了以后', hint: '剧情图、设定集、开场还是按改之前写的时候', options: [['prompt', '提示'], ['auto', '自动重写'], ['ignore', '不管']] },
  { key: 'rename', name: '改名时替换正文里的旧名字', hint: '', options: [['ask', '问我'], ['always', '总是替换'], ['never', '从不替换']] },
  { key: 'plotSnap', name: '剧情图拖动时对齐网格', hint: '', options: [['true', '对齐'], ['false', '不对齐']] },
  { key: 'trialAsk', name: '从某一幕试玩之前先改数值', hint: '', options: [['true', '先问'], ['false', '直接开始']] },
];

const show = (v: unknown) => (typeof v === 'boolean' ? String(v) : String(v ?? ''));

export function WorldSettingsDialog({ world, onClose, onSaved }: { world: WorldDetail; onClose: () => void; onSaved: (w: WorldDetail) => void }) {
  const { settings } = useSettings();
  const toast = useToast();
  const global = settings?.editor;
  const [patch, setPatch] = useState<Patch>(() => (world.manifest.editor ?? {}) as Patch);
  const [models, setModels] = useState<GenesisOptions['models']>(world.options.models);
  const [notes, setNotes] = useState<GenesisOptions['notes']>(world.options.notes);
  const wizardOpen = world.summary.mode === 'wizard' && world.summary.status !== 'ready';
  const [stops, setStops] = useState<WizardStopId[]>((world.manifest.genesis.stops ?? []) as WizardStopId[]);
  const [story, setStory] = useState<StorySettingsPatch>(world.storyOverride);
  const fanfic = world.manifest.fanfic;
  const [later, setLater] = useState<FanficLater>(fanfic?.later ?? 'hidden');
  const globalStory = settings?.story;
  const [saving, setSaving] = useState(false);
  const nameOf = (key: keyof Patch, v: unknown) => CHOICES.find((c) => c.key === key)?.options.find(([k]) => k === show(v))?.[1] ?? show(v);

  const put = (key: keyof Patch, raw: string) => {
    const { [key]: _, ...rest } = patch;
    if (raw === '') return setPatch(rest);
    const v = raw === 'true' ? true : raw === 'false' ? false : raw;
    setPatch({ ...rest, [key]: v } as Patch);
  };
  const putNumber = (key: 'sceneMinBeats' | 'sceneMaxBeats', raw: string) => {
    const { [key]: _, ...rest } = patch;
    if (raw.trim() === '') return setPatch(rest);
    setPatch({ ...rest, [key]: Math.max(key === 'sceneMinBeats' ? 0 : 1, Math.min(50, Math.round(Number(raw) || 0))) });
  };

  const save = async () => {
    setSaving(true);
    try {
      const w = await engine.call('saveWorldSettings', {
        worldId: world.manifest.id,
        editor: Object.keys(patch).length ? patch : null,
        models,
        notes,
        ...(wizardOpen ? { stops } : {}),
        story: Object.keys(story).length ? story : null,
        ...(fanfic ? { later } : {}),
      });
      onSaved(w);
      toast('ok', '已保存这个世界的设置');
      onClose();
    } catch (err) {
      toast('err', errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} testId="world-settings" wide>
      <div className="mb-1 text-base font-semibold">这个世界的设置</div>
      <p className="text-xs leading-relaxed text-faint">没另设的跟着设置里的走（那边改了这里也跟着变）。素材的设置在「素材」标签里。</p>

      {fanfic && fanfic.entry !== 'follow' && (
        <>
          <div className="mt-4 text-xs font-medium text-muted">同人：《{fanfic.source.title}》</div>
          <div className="mt-2 grid grid-cols-[1fr_200px] items-center gap-3">
            <div>
              <div className="text-sm">原作后面的剧情</div>
              <div className="text-xs text-faint">给导演参考时，导演能借后面的伏笔和人物，演员永远看不到；走向还是按这次的改变来</div>
            </div>
            <Select value={later} onChange={(e) => setLater(e.target.value as FanficLater)} data-testid="world-fanfic-later">
              <option value="hidden">不给 AI 看</option>
              <option value="director">给导演参考</option>
            </Select>
          </div>
        </>
      )}

      <div className="mt-4 text-xs font-medium text-muted">编辑器</div>
      <div className="mt-2 space-y-2">
        {CHOICES.map((c) => (
          <div key={c.key} className="grid grid-cols-[1fr_200px] items-center gap-3">
            <div>
              <div className="text-sm">{c.name}</div>
              {c.hint && <div className="text-xs text-faint">{c.hint}</div>}
            </div>
            <Select value={show(patch[c.key])} onChange={(e) => put(c.key, e.target.value)} data-testid={`world-editor-${c.key}`}>
              <option value="">跟设置（{global ? nameOf(c.key, global[c.key]) : '…'}）</option>
              {c.options.map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
        ))}
        <div className="grid grid-cols-[1fr_200px] items-center gap-3">
          <div className="text-sm">新加的幕默认演几拍</div>
          <div className="flex items-center gap-1.5 text-sm text-muted">
            <Input className="w-16" value={patch.sceneMinBeats ?? ''} placeholder={String(global?.sceneMinBeats ?? '')} onChange={(e) => putNumber('sceneMinBeats', e.target.value)} />
            ～
            <Input className="w-16" value={patch.sceneMaxBeats ?? ''} placeholder={String(global?.sceneMaxBeats ?? '')} onChange={(e) => putNumber('sceneMaxBeats', e.target.value)} />
            拍
          </div>
        </div>
      </div>

      <div className="mt-5 text-xs font-medium text-muted">剧情：设定集、文风和台词</div>
      <div className="mt-2 space-y-2">
        <div className="grid grid-cols-[1fr_200px] items-center gap-3">
          <div>
            <div className="text-sm">往回看几条记录找关键词</div>
            <div className="text-xs text-faint">看得多前面提过的不容易忘，但带的设定也多</div>
          </div>
          <div className="flex items-center gap-1.5 text-sm text-muted">
            <Input
              className="w-20"
              value={story.loreScanDepth ?? ''}
              placeholder={String(globalStory?.loreScanDepth ?? '')}
              onChange={(e) => {
                const { loreScanDepth: _d, ...rest } = story;
                const raw = e.target.value.trim();
                setStory(raw ? { ...rest, loreScanDepth: Math.max(1, Math.min(50, Math.round(Number(raw) || 1))) } : rest);
              }}
              data-testid="world-story-depth"
            />
            条
          </div>
        </div>
        <div className="grid grid-cols-[1fr_200px] items-center gap-3">
          <div>
            <div className="text-sm">递归触发</div>
            <div className="text-xs text-faint">带上的设定里又提到别的设定，把那条也带上</div>
          </div>
          <Select
            value={story.loreRecursion === undefined ? '' : String(story.loreRecursion)}
            onChange={(e) => {
              const { loreRecursion: _r, ...rest } = story;
              setStory(e.target.value === '' ? rest : { ...rest, loreRecursion: e.target.value === 'true' });
            }}
            data-testid="world-story-recursion"
          >
            <option value="">跟设置（{globalStory ? (globalStory.loreRecursion ? '打开' : '关') : '…'}）</option>
            <option value="true">打开</option>
            <option value="false">关</option>
          </Select>
        </div>
        {(
          [
            ['proseSamples', '带几段文风例段', '风格里的例段演出时给模型看几段，0 就是只给文风说明', 0, 6, '段', 'world-story-prose'],
            ['speechExamples', '每个角色带几句台词例句', '演出时角色的台词例句带前几句', 0, 20, '句', 'world-story-speech'],
          ] as const
        ).map(([key, label, hint, min, max, unit, testId]) => (
          <div key={key} className="grid grid-cols-[1fr_200px] items-center gap-3">
            <div>
              <div className="text-sm">{label}</div>
              <div className="text-xs text-faint">{hint}</div>
            </div>
            <div className="flex items-center gap-1.5 text-sm text-muted">
              <Input
                className="w-20"
                value={story[key] ?? ''}
                placeholder={String(globalStory?.[key] ?? '')}
                onChange={(e) => {
                  const { [key]: _x, ...rest } = story;
                  const raw = e.target.value.trim();
                  setStory(raw ? { ...rest, [key]: Math.max(min, Math.min(max, Math.round(Number(raw) || 0))) } : rest);
                }}
                data-testid={testId}
              />
              {unit}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-5 text-xs font-medium text-muted">剧情：不在场的角色</div>
      <p className="mt-1 text-xs text-faint">推演不在场的角色在做什么，「与此同时」，剧情 ADV 里的「世界动态」。</p>
      <WorldOffscreenRows story={story} global={globalStory} onChange={setStory} />

      <div className="mt-5 text-xs font-medium text-muted">创世：每一步用的模型和附加要求</div>
      <p className="mt-1 text-xs text-faint">重抽一步、让 AI 写一块、让 AI 加一个的时候用。</p>
      <div className="mt-2">
        <StepExtrasTable
          settings={settings}
          models={models}
          notes={notes}
          layer="world"
          onChange={(m, n) => {
            setModels(m);
            setNotes(n);
          }}
          fanfic={!!world.manifest.fanfic}
        />
      </div>

      {wizardOpen && (
        <>
          <div className="mt-5 text-xs font-medium text-muted">向导接下来停在哪几步</div>
          <div className="mt-2">
            <StopsPicker value={stops} onChange={setStops} testId="world-stops" fanfic={!!world.manifest.fanfic} />
          </div>
        </>
      )}

      <div className="mt-6 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button variant="primary" loading={saving} onClick={() => void save()} data-testid="world-settings-save">
          保存
        </Button>
      </div>
    </Modal>
  );
}
