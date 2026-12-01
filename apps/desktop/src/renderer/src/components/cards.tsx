/**
 * SillyTavern 角色卡和世界书（M6 第 1 步，docs/ARCHITECTURE.md 23.7）：导入的预览对话框、导出角色卡的对话框、
 * 设定集的「导入世界书」「导出世界书」，和角色页上的「卡片信息」。
 */
import type { CardFileInfo, ImportCardsResult, WorldDetail, WorldSummary } from '@auto-adv/engine/api';
import type { Character, CompatSettings } from '@auto-adv/schema';
import { BookOpen, FileJson, ImageIcon, UserRound } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import { useSettings } from '../lib/settings.tsx';
import { Badge, Button, cx, Field, Input, Modal, Segmented, Select, Spinner, useToast } from './ui.tsx';

const baseName = (file: string) => file.split(/[\\/]/).pop() ?? file;

/** 拖进窗口、首页选的文件里哪些交给角色卡导入（.advworld、.zip 是世界包）。 */
export const CARD_FILE_RE = /\.(png|json|charx)$/i;

const SPEC_NAME: Record<string, string> = { chara_card_v1: 'V1', chara_card_v2: 'V2', chara_card_v3: 'V3' };
const FORMAT_NAME: Record<string, string> = { png: 'PNG', json: 'JSON', charx: 'CharX' };

const STRUCTURE: { value: CompatSettings['structure']; label: string; hint: string }[] = [
  { value: 'ai', label: 'AI 整理成字段', hint: '把描述拆进外貌、性格、经历、目标、关系，画图用的外貌提示词也写好。每张卡用一次文本模型；没配模型时按原文。' },
  { value: 'raw', label: '按原文', hint: '不调模型：描述原文放进经历，性格按逗号拆成特点，台词从示例对话里取。之后可以在角色页让 AI 重写。' },
];

const IMAGE: { value: CompatSettings['image']; label: string; hint: string }[] = [
  { value: 'reference', label: '当参考图', hint: '画基础立绘时拿它当参考，长相和衣着跟卡片一致，画风跟世界走。' },
  { value: 'sprite', label: '直接当立绘', hint: '本来就是透明背景的立绘选这个；不是透明的会先抠图，抠不好就用原图，素材页上标出来。' },
  { value: 'none', label: '不用', hint: '立绘照常按外貌描述画。' },
];

type Inspected = { file: string; info: CardFileInfo | null; error: string | null };

// ───────────── 导入 ─────────────

/**
 * 导入角色卡（可以几张，可以夹着世界书）。worldId 给了就是加进那个世界（编辑器里的「导入角色卡」），
 * 没给可以选新建世界或者加进已有的世界。
 */
export function CardImportDialog({
  files,
  worldId: fixedWorld,
  onClose,
  onImported,
}: {
  files: string[];
  worldId?: string;
  onClose: () => void;
  /** 导入完了（结果窗口还开着）。 */
  onImported?: (r: ImportCardsResult) => void;
}) {
  const { settings } = useSettings();
  const toast = useToast();
  const [items, setItems] = useState<Inspected[] | null>(null);
  const [worlds, setWorlds] = useState<WorldSummary[] | null>(null);
  const [target, setTarget] = useState<'new' | 'existing'>(fixedWorld ? 'existing' : 'new');
  const [worldId, setWorldId] = useState(fixedWorld ?? '');
  const [title, setTitle] = useState('');
  const [userName, setUserName] = useState('');
  const [greeting, setGreeting] = useState(0);
  const [structure, setStructure] = useState<CompatSettings['structure'] | null>(null);
  const [image, setImage] = useState<CompatSettings['image'] | null>(null);
  const [busy, setBusy] = useState<AbortController | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const [result, setResult] = useState<ImportCardsResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all(
      files.map((file) =>
        engine.call('inspectCardFile', { file }).then(
          (info): Inspected => ({ file, info, error: null }),
          (err: unknown): Inspected => ({ file, info: null, error: errorMessage(err) }),
        ),
      ),
    ).then((r) => live && setItems(r));
    if (!fixedWorld) {
      engine
        .call('listWorlds')
        .then((w) => live && setWorlds(w.filter((x) => !x.running)))
        .catch(() => live && setWorlds([]));
    }
    return () => {
      live = false;
    };
  }, [files, fixedWorld]);

  const cards = (items ?? []).flatMap((x) => (x.info?.kind === 'card' ? [x.info] : []));
  const books = (items ?? []).flatMap((x) => (x.info?.kind === 'lorebook' ? [x.info] : []));
  const first = cards[0];
  const isNew = !fixedWorld && target === 'new';
  const defaultTitle = cards.length > 1 ? `${first?.name}等${cards.length}人` : (first?.name ?? '');
  const s = settings?.compat;
  const st = structure ?? s?.structure ?? 'ai';
  const im = image ?? s?.image ?? 'reference';
  const anyImage = cards.some((c) => c.image);
  const targetName = fixedWorld ? null : worlds?.find((w) => w.id === worldId)?.title;
  const ready = items !== null && (cards.length > 0 || (!isNew && books.length > 0)) && (isNew || !!worldId);

  const go = async () => {
    const ctrl = new AbortController();
    setBusy(ctrl);
    setError(null);
    try {
      const r = await engine.stream(
        'importCards',
        {
          files: [...cards.map((c) => c.file), ...books.map((b) => b.file)],
          ...(isNew ? { title: title.trim() || defaultTitle, ...(userName.trim() ? { userName: userName.trim() } : {}), greeting } : { worldId }),
          structure: st,
          image: im,
        },
        (c) => setProgress(c),
        ctrl.signal,
      );
      onImported?.(r);
      if (r.notes.length) setResult(r);
      else {
        toast('ok', summaryOf(r));
        onClose();
      }
    } catch (err) {
      if (!isAborted(err)) setError(errorMessage(err));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const close = busy ? () => {} : onClose;

  if (result) {
    return (
      <Modal onClose={onClose} testId="card-import-result">
        <h2 className="text-base font-semibold">{result.created ? `已建好「${result.world.title}」` : `已加进「${result.world.title}」`}</h2>
        <p className="mt-1.5 text-sm text-muted">{summaryOf(result)}</p>
        <ul className="mt-4 space-y-1.5 text-sm leading-relaxed text-warn" data-testid="card-import-notes">
          {result.notes.map((n) => (
            <li key={n}>· {n}</li>
          ))}
        </ul>
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={onClose} data-testid="card-import-close">
            好
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={close} testId="card-import-dialog" wide>
      <h2 className="text-base font-semibold">{fixedWorld ? '导入角色卡' : '导入角色卡和世界书'}</h2>
      <p className="mt-1 text-xs leading-relaxed text-faint">
        SillyTavern 的角色卡（PNG、JSON、CharX）和世界书。卡片只当资料读：里面的脚本和网址不会执行，系统提示词不会自动用。
      </p>

      {!items && (
        <div className="mt-6 flex items-center gap-2 text-sm text-muted">
          <Spinner /> 正在读卡片
        </div>
      )}
      {items && (
        <div className="mt-4 grid gap-2" data-testid="card-import-files">
          {items.map((x) => (
            <FileRow key={x.file} item={x} />
          ))}
        </div>
      )}

      {items && (cards.length > 0 || books.length > 0) && (
        <div className="mt-5 grid gap-4">
          {!fixedWorld && (
            <div className="grid gap-2">
              <div className="text-xs font-medium text-muted">导入到</div>
              <Segmented
                size="sm"
                value={target}
                onChange={setTarget}
                items={[
                  { value: 'new', label: '新建一个世界' },
                  { value: 'existing', label: '加进已有的世界' },
                ]}
                testIdPrefix="card-target"
              />
              {target === 'existing' && (
                <Select value={worldId} onChange={(e) => setWorldId(e.target.value)} data-testid="card-target-world">
                  <option value="">（选一个世界）</option>
                  {(worlds ?? []).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.title}
                    </option>
                  ))}
                </Select>
              )}
              {target === 'new' && cards.length === 0 && <p className="text-xs text-warn">只有世界书：选一个世界并进去，或者再选几张角色卡一起导入。</p>}
            </div>
          )}

          {isNew && cards.length > 0 && (
            <>
              <div className="grid grid-cols-2 gap-4">
                <Field label="世界的名字">
                  <Input value={title} placeholder={defaultTitle} maxLength={80} onChange={(e) => setTitle(e.target.value)} data-testid="card-world-title" />
                </Field>
                <Field label="你的名字" hint="卡片里的 {{user}} 换成这个名字，你扮演这个主角">
                  <Input value={userName} placeholder="你" maxLength={40} onChange={(e) => setUserName(e.target.value)} data-testid="card-user-name" />
                </Field>
              </div>
              {first && first.greetings.length > 1 && (
                <div className="grid gap-1.5">
                  <div className="text-xs font-medium text-muted">开场用哪一句开场白（{first.name}的）</div>
                  {first.greetings.map((g, i) => (
                    <label key={i} className="choice-card flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2" data-on={greeting === i}>
                      <input type="radio" className="mt-1" checked={greeting === i} onChange={() => setGreeting(i)} data-testid={`card-greeting-${i}`} />
                      <span className="line-clamp-2 text-xs leading-relaxed text-muted">{g}</span>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}

          {!isNew && targetName !== undefined && cards.length > 0 && (
            <p className="text-xs leading-relaxed text-faint">
              {targetName ? `加进「${targetName}」：` : ''}卡片的场景写进这个角色的经历（现在的处境）；内嵌的世界书只在这个角色在场时带上，条目名和关键词都一样的算重复，跳过。
            </p>
          )}

          {cards.length > 0 && (
            <div className="grid grid-cols-2 gap-4">
              <Choices label="怎么整理" value={st} items={STRUCTURE} onChange={setStructure} testId="card-structure" />
              {anyImage && <Choices label="卡片的图" value={im} items={IMAGE} onChange={setImage} testId="card-image" />}
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="mt-4 rounded-lg bg-err/10 px-4 py-3 text-sm leading-relaxed text-err" data-testid="card-import-error">
          {error}
        </p>
      )}

      <div className="mt-5 flex items-center justify-end gap-2 border-t border-line pt-4">
        {progress && (
          <span className="mr-auto flex items-center gap-2 text-xs text-muted" data-testid="card-import-progress">
            <Spinner />
            {progress.name ? `${st === 'ai' ? '正在整理' : '正在导入'}「${progress.name}」（${progress.done + 1}/${progress.total}）` : '正在写进世界'}
          </span>
        )}
        <Button variant="ghost" onClick={() => (busy ? busy.abort() : onClose())}>
          {busy ? '停下' : '取消'}
        </Button>
        <Button variant="primary" loading={!!busy} disabled={!ready} onClick={() => void go()} data-testid="card-import-go">
          {busy ? '正在导入' : isNew ? '建成世界' : '导入'}
        </Button>
      </div>
    </Modal>
  );
}

function summaryOf(r: ImportCardsResult): string {
  const parts = [
    r.characterIds.length ? `${r.characterIds.length} 个角色` : '',
    r.lore ? `设定 ${r.lore} 条` : '',
    r.skipped ? `${r.skipped} 条设定重复，跳过` : '',
    r.structured ? `AI 整理了 ${r.structured} 张卡` : '',
  ].filter(Boolean);
  return `${r.created ? `已建好「${r.world.title}」` : `已加进「${r.world.title}」`}${parts.length ? `：${parts.join('，')}` : ''}`;
}

function FileRow({ item }: { item: Inspected }) {
  const { info, error } = item;
  if (!info) {
    return (
      <div className="panel-sunken flex items-center gap-3 rounded-xl px-3 py-2.5" data-testid="card-file-error">
        <FileJson className="size-4 shrink-0 text-err" strokeWidth={1.7} />
        <div className="min-w-0">
          <div className="truncate text-sm">{baseName(item.file)}</div>
          <div className="text-xs text-err">{error}</div>
        </div>
      </div>
    );
  }
  if (info.kind === 'lorebook') {
    return (
      <div className="panel-sunken flex items-start gap-3 rounded-xl px-3 py-2.5" data-testid="card-file-lorebook">
        <BookOpen className="mt-0.5 size-4 shrink-0 text-accent" strokeWidth={1.7} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{info.name}</span>
            <Badge>世界书 · {info.entries} 条</Badge>
          </div>
          {info.titles.length > 0 && <div className="mt-0.5 truncate text-xs text-faint">{info.titles.join('、')}</div>}
        </div>
      </div>
    );
  }
  return (
    <div className="panel-sunken flex items-start gap-3 rounded-xl p-2.5" data-testid="card-file" data-name={info.name}>
      <div className="grid h-[84px] w-[60px] shrink-0 place-items-center overflow-hidden rounded-lg bg-black/25">
        {info.image ? (
          <img src={info.image} alt="" className="size-full object-cover" draggable={false} />
        ) : (
          <UserRound className="size-6 text-faint" strokeWidth={1.4} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-semibold" data-testid="card-file-name">
            {info.name}
          </span>
          <Badge>
            {FORMAT_NAME[info.format]} · {SPEC_NAME[info.spec]}
          </Badge>
          {info.lore > 0 && <Badge tone="accent">世界书 {info.lore} 条</Badge>}
          {info.image && (
            <span className="text-faint" title="带图">
              <ImageIcon className="size-3.5" strokeWidth={1.7} />
            </span>
          )}
        </div>
        {info.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{info.description}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-faint">
          <span>{info.greetings.length} 句开场白</span>
          {info.creator && <span>作者：{info.creator}</span>}
          {info.tags.length > 0 && <span className="truncate">{info.tags.join(' · ')}</span>}
          {info.hasPrompt && <span className="text-warn">卡片自带提示词：不会自动用，角色页上可以放进「附加说明」</span>}
        </div>
      </div>
    </div>
  );
}

function Choices<T extends string>({
  label,
  value,
  items,
  onChange,
  testId,
}: {
  label: string;
  value: T;
  items: { value: T; label: string; hint: string }[];
  onChange: (v: T) => void;
  testId: string;
}) {
  const hint = items.find((x) => x.value === value)?.hint;
  return (
    <div className="grid content-start gap-1.5">
      <div className="text-xs font-medium text-muted">{label}</div>
      <Segmented size="sm" value={value} onChange={onChange} items={items.map(({ value: v, label: l }) => ({ value: v, label: l }))} testIdPrefix={testId} />
      {hint && <p className="text-xs leading-relaxed text-faint">{hint}</p>}
    </div>
  );
}

// ───────────── 导出 ─────────────

const LORE: { value: CompatSettings['exportLore']; label: string }[] = [
  { value: 'all', label: '这个角色的和全局的' },
  { value: 'character', label: '只带这个角色的' },
  { value: 'none', label: '不带' },
];

/** 一个角色导出成角色卡。 */
export function ExportCardDialog({ world, character, onClose }: { world: WorldDetail; character: Character; onClose: () => void }) {
  const { settings } = useSettings();
  const toast = useToast();
  const s = settings?.compat;
  const [format, setFormat] = useState<CompatSettings['exportFormat'] | null>(null);
  const [lore, setLore] = useState<CompatSettings['exportLore'] | null>(null);
  const [greeting, setGreeting] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<AbortController | null>(null);
  if (!s) {
    return (
      <Modal onClose={onClose} testId="export-card-dialog">
        <Spinner />
      </Modal>
    );
  }
  const fmt = format ?? s.exportFormat;
  const lr = lore ?? s.exportLore;
  const gr = greeting ?? s.exportGreeting;

  const go = async () => {
    const file = await window.autoAdv?.saveFile('导出角色卡', character.name, fmt);
    if (!file) return;
    const ctrl = new AbortController();
    setBusy(ctrl);
    try {
      const r = await engine.stream(
        'exportCard',
        { worldId: world.manifest.id, characterId: character.id, file, format: fmt, lore: lr, greeting: gr },
        () => {},
        ctrl.signal,
      );
      toast('ok', `已导出「${character.name}」的角色卡：${r.file}`);
      onClose();
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal onClose={busy ? () => {} : onClose} testId="export-card-dialog">
      <h2 className="text-base font-semibold">导出「{character.name}」的角色卡</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        导出成 SillyTavern 能读的角色卡。从卡片导入、没改过的内容用卡片原文；{world.characters.some((c) => c.role === 'protagonist' && c.id !== character.id) ? '主角的名字换成 {{user}}。' : ''}
      </p>
      <div className="mt-4 grid gap-4">
        <div className="grid gap-1.5">
          <div className="text-xs font-medium text-muted">格式</div>
          <Segmented
            size="sm"
            value={fmt}
            onChange={setFormat}
            items={[
              { value: 'png', label: 'PNG（图和卡片在一起）' },
              { value: 'json', label: 'JSON' },
            ]}
            testIdPrefix="export-card-format"
          />
          <p className="text-xs text-faint">PNG 里 V2 和 V3 两种都写，老版本也能读；图用基础立绘，没有就用卡片原来的图，再没有就画一张占位图。</p>
        </div>
        <Field label="卡片里带哪些设定（世界书）">
          <Select value={lr} onChange={(e) => setLore(e.target.value as CompatSettings['exportLore'])} data-testid="export-card-lore">
            {LORE.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </Select>
        </Field>
        <label className="flex items-start gap-2.5 text-sm">
          <input type="checkbox" className="mt-0.5" checked={gr} onChange={(e) => setGreeting(e.target.checked)} data-testid="export-card-greeting" />
          <span>
            没有开场白时让 AI 写一段
            <span className="mt-0.5 block text-xs text-faint">卡片原来有开场白、或者开场里这个角色有台词时不写。会用一次文本模型。</span>
          </span>
        </label>
      </div>
      <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={() => (busy ? busy.abort() : onClose())}>
          {busy ? '停下' : '取消'}
        </Button>
        <Button variant="primary" loading={!!busy} onClick={() => void go()} data-testid="export-card-go">
          {busy ? (gr ? '正在写开场白' : '正在导出') : '选位置并导出'}
        </Button>
      </div>
    </Modal>
  );
}

/** 所有角色卡打成一个 zip（世界页「导出」里）。 */
export async function exportAllCards(worldId: string, title: string): Promise<string | null> {
  const file = await window.autoAdv?.saveFile('导出所有角色卡', `${title} 角色卡`, 'zip');
  if (!file) return null;
  const r = await engine.call('exportCards', { worldId, file });
  return `已导出 ${r.cards} 张角色卡：${r.file}`;
}

// ───────────── 设定集：世界书 ─────────────

export function LorebookButtons({ world, onSaved }: { world: WorldDetail; onSaved: (w: WorldDetail) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<'import' | 'export' | null>(null);
  const importBook = async () => {
    const [file] = (await window.autoAdv?.pickCards('选择世界书（SillyTavern 的世界书 JSON，或者带世界书的角色卡）', true)) ?? [];
    if (!file) return;
    setBusy('import');
    try {
      const r = await engine.call('importLorebook', { worldId: world.manifest.id, file });
      onSaved(r.world);
      toast('ok', `新加了 ${r.added} 条设定${r.skipped ? `，${r.skipped} 条和已有的重复，跳过` : ''}`);
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const exportBook = async () => {
    const file = await window.autoAdv?.saveFile('导出世界书', `${world.manifest.title} 世界书`, 'json');
    if (!file) return;
    setBusy('export');
    try {
      const r = await engine.call('exportLorebook', { worldId: world.manifest.id, file });
      toast('ok', `已导出 ${r.entries} 条设定：${r.file}`);
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Button size="sm" variant="ghost" loading={busy === 'import'} disabled={!world.editable} onClick={() => void importBook()} data-testid="import-lorebook" title="SillyTavern 的世界书 JSON，或者带世界书的角色卡">
        导入世界书
      </Button>
      <Button size="sm" variant="ghost" loading={busy === 'export'} disabled={world.lore.length === 0} onClick={() => void exportBook()} data-testid="export-lorebook" title="导出成 SillyTavern 的世界书 JSON">
        导出世界书
      </Button>
    </>
  );
}

// ───────────── 角色页：卡片信息 ─────────────

interface CardOrigin {
  spec: string;
  card: Record<string, unknown>;
}

/** 这个角色是从角色卡导入的：原来的卡片。 */
export function cardOrigin(c: Character): CardOrigin | null {
  const st = c._meta.st as { kind?: unknown; spec?: unknown; card?: unknown } | undefined;
  if (st?.kind !== 'card' || !st.card || typeof st.card !== 'object') return null;
  return { spec: typeof st.spec === 'string' ? st.spec : '', card: st.card as Record<string, unknown> };
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 卡片自带的提示词（系统提示词、越狱提示词）。 */
export function cardPrompts(c: Character): { label: string; text: string }[] {
  const o = cardOrigin(c);
  if (!o) return [];
  const ext = o.card.extensions && typeof o.card.extensions === 'object' ? (o.card.extensions as Record<string, unknown>) : {};
  const depth = ext.depth_prompt && typeof ext.depth_prompt === 'object' ? (ext.depth_prompt as Record<string, unknown>) : {};
  return [
    { label: '系统提示词', text: text(o.card.system_prompt) },
    { label: '对话后的提示词', text: text(o.card.post_history_instructions) },
    { label: '角色备注', text: text(depth.prompt) },
  ].filter((x) => x.text);
}

/** 角色页阅读视图里的「卡片信息」。 */
export function CardInfo({ c }: { c: Character }) {
  const o = cardOrigin(c);
  if (!o) return null;
  const tags = Array.isArray(o.card.tags) ? o.card.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()) : [];
  const rows: [string, ReactNode][] = [
    ['格式', `SillyTavern ${SPEC_NAME[o.spec] ?? o.spec}`],
    ...(text(o.card.creator) ? [['作者', text(o.card.creator)] as [string, ReactNode]] : []),
    ...(text(o.card.character_version) ? [['版本', text(o.card.character_version)] as [string, ReactNode]] : []),
    ...(tags.length ? [['标签', tags.join(' · ')] as [string, ReactNode]] : []),
  ];
  const notes = text(o.card.creator_notes);
  const prompts = cardPrompts(c);
  return (
    <details className="col-span-2 text-sm" data-testid="card-info">
      <summary className="cursor-pointer text-xs text-faint select-none">卡片信息（从角色卡导入）</summary>
      <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <span className="text-faint">{k}</span>
            <span className="text-muted">{v}</span>
          </div>
        ))}
      </div>
      {notes && <p className="mt-2 text-xs leading-relaxed whitespace-pre-wrap text-muted">{notes}</p>}
      {prompts.length > 0 && <p className="mt-2 text-xs text-faint">卡片自带{prompts.map((p) => p.label).join('和')}：编辑这个角色时可以放进「附加说明」。</p>}
    </details>
  );
}

/** 编辑表单里：卡片自带的提示词，一键放进附加说明。 */
export function CardPromptsHint({ c, notes, onUse }: { c: Character; notes: string; onUse: (notes: string) => void }) {
  const prompts = cardPrompts(c);
  if (!prompts.length) return null;
  return (
    <div className="panel-sunken mt-2 grid gap-2 rounded-lg px-3 py-2.5" data-testid="card-prompts">
      {prompts.map((p) => {
        const used = notes.includes(p.text);
        return (
          <div key={p.label} className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs text-faint">卡片自带的{p.label}</div>
              <p className={cx('mt-0.5 line-clamp-3 text-xs leading-relaxed whitespace-pre-wrap', used ? 'text-faint' : 'text-muted')}>{p.text}</p>
            </div>
            <Button size="sm" variant="ghost" disabled={used} onClick={() => onUse([notes.trim(), p.text].filter(Boolean).join('\n\n'))} data-testid="card-prompt-use">
              {used ? '已放进去' : '放进附加说明'}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
