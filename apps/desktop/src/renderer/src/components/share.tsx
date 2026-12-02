/**
 * 分享世界（20.9）：导出 .advworld 的对话框，和导入的对话框。
 * 导入可以从首页的按钮开始，也可以双击 .advworld、把它拖进窗口：所以导入放在最外面，哪个页面都能弹出来。
 * 角色卡和世界书（23.7）也从这里进：首页选的、拖进窗口的 .png、.json、.charx 交给角色卡导入。
 */
import type { ImportWorldPackageResult, WorldPackageInfo } from '@auto-adv/engine/api';
import { EXPORT_PART_NAMES, EXPORT_PARTS, type ExportPart, type ExportParts, FANFIC_EXPORT_PARTS, WORLD_PACKAGE_EXT } from '@auto-adv/schema';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { engine, errorMessage } from '../lib/engine.ts';
import { formatBytes } from '../lib/format.ts';
import { useGenesis } from '../lib/genesis.tsx';
import { useRouter } from '../lib/router.tsx';
import { useSettings } from '../lib/settings.tsx';
import { Modal } from '../pages/WorldEditor.tsx';
import { CARD_FILE_RE, CardImportDialog, exportAllCards } from './cards.tsx';
import { SOURCE_FILE_RE, SourceImportDialog } from './sources.tsx';
import { Badge, Button, cx, Input, Spinner, useToast } from './ui.tsx';

/** 世界本身总是带的部分（对话框里写给你看）。 */
const ALWAYS = '简报、风格、世界观、角色、地点、设定集、数值、剧情图、剧本、开场';

const baseName = (file: string) => file.split(/[\\/]/).pop() ?? file;

/** 这个世界的导出对话框、导入预览里列哪几部分：「原作摘录」只对同人世界有意义。 */
const partsFor = (fanfic: boolean): ExportPart[] => EXPORT_PARTS.filter((id) => fanfic || !FANFIC_EXPORT_PARTS.includes(id));

// ───────────── 导出 ─────────────

export function ExportWorldDialog({
  worldId,
  title,
  fanfic = false,
  unsaved,
  onClose,
}: {
  worldId: string;
  title: string;
  /** 同人世界：多一项「原作摘录」。 */
  fanfic?: boolean;
  /** 编辑器里有没保存的修改：导出的是保存过的内容。 */
  unsaved?: boolean;
  onClose: () => void;
}) {
  const { settings, refresh } = useSettings();
  const toast = useToast();
  const [parts, setParts] = useState<ExportParts | null>(settings?.share.export ?? null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cardsBusy, setCardsBusy] = useState(false);
  useEffect(() => {
    if (settings && !parts) setParts(settings.share.export);
  }, [settings, parts]);
  if (!settings || !parts) {
    return (
      <Modal onClose={onClose} testId="export-dialog">
        <Spinner />
      </Modal>
    );
  }
  const changed = JSON.stringify(parts) !== JSON.stringify(settings.share.export);

  const go = async () => {
    const file = await window.autoAdv?.saveWorldPackage('导出世界', title);
    if (!file) return;
    setBusy(true);
    try {
      const r = await engine.call('exportWorld', { worldId, file, parts, remember: remember && changed });
      if (remember && changed) await refresh();
      toast('ok', `已导出「${title}」：${r.files} 个文件，${formatBytes(r.bytes)}，在 ${r.file}`);
      onClose();
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const exportCards = async () => {
    setCardsBusy(true);
    try {
      const msg = await exportAllCards(worldId, title);
      if (msg) {
        toast('ok', msg);
        onClose();
      }
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setCardsBusy(false);
    }
  };

  return (
    <Modal onClose={busy || cardsBusy ? () => {} : onClose} testId="export-dialog">
      <h2 className="text-base font-semibold">导出世界</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        把「{title}」打成一个 .{WORLD_PACKAGE_EXT} 文件，发给别人，对方在 Auto-ADV 里导入就能玩。
      </p>
      <div className="panel-sunken mt-4 rounded-lg px-4 py-3 text-xs leading-relaxed text-faint">
        <span className="text-muted">总是带上：</span>
        {ALWAYS}。<br />
        <span className="text-muted">不会带上：</span>
        你的模型接入点和密钥、调用日志、本地曲库的位置。
      </div>
      {unsaved && <p className="mt-3 text-xs text-warn">编辑器里有没保存的修改，导出的是保存过的内容。</p>}
      <div className="mt-4 space-y-1">
        <div className="mb-1 text-xs font-medium text-muted">还要带上</div>
        {partsFor(fanfic).map((id) => (
          <label
            key={id}
            className={cx(
              'flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-panel-2',
              parts[id] && 'bg-panel-2/60',
            )}
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={parts[id]}
              onChange={(e) => setParts({ ...parts, [id]: e.target.checked })}
              data-testid={`export-part-${id}`}
            />
            <span className="min-w-0">
              <span className="block text-sm">{EXPORT_PART_NAMES[id].name}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-faint">
                {EXPORT_PART_NAMES[id].hint}
                {id === 'playthroughs' && '（从某一幕试玩的不带）'}
              </span>
            </span>
          </label>
        ))}
      </div>
      <div className="panel-sunken mt-4 flex items-center justify-between gap-4 rounded-lg px-4 py-3">
        <span className="text-xs leading-relaxed text-faint">
          <span className="text-muted">给 SillyTavern 用：</span>每个角色一张角色卡（主角除外），全局的设定另存一本世界书，打成一个 zip。
        </span>
        <Button size="sm" loading={cardsBusy} disabled={busy} onClick={() => void exportCards()} data-testid="export-cards">
          所有角色卡
        </Button>
      </div>
      <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4">
        <label className={cx('flex items-center gap-2 text-xs', changed ? 'text-muted' : 'text-faint')}>
          <input type="checkbox" disabled={!changed} checked={remember && changed} onChange={(e) => setRemember(e.target.checked)} data-testid="export-remember" />
          以后默认这样选
        </label>
        <div className="flex gap-2">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void go()} data-testid="export-go">
            {busy ? '正在打包' : '选位置并导出'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ───────────── 导入 ─────────────

/** 开始导入：给了路径就用它，没给就弹出选文件（世界包、角色卡、世界书都行）。 */
const ImportContext = createContext<(file?: string) => void>(() => {});

const PACKAGE_RE = new RegExp(`\\.(${WORLD_PACKAGE_EXT}|zip)$`, 'i');

export function usePackageImport() {
  return useContext(ImportContext);
}

export function PackageImportProvider({ children }: { children: ReactNode }) {
  const [file, setFile] = useState<string | null>(null);
  const [cards, setCards] = useState<string[] | null>(null);
  const [sources, setSources] = useState<string[] | null>(null);
  const { navigate } = useRouter();
  /** 一组文件：有世界包就导入世界包（一次一个），不然都交给角色卡导入。 */
  const route = useCallback((files: string[]) => {
    const pkg = files.find((f) => PACKAGE_RE.test(f));
    if (pkg) setFile(pkg);
    else if (files.length) setCards(files);
  }, []);
  const begin = useCallback(
    (f?: string) => {
      if (f) return route([f]);
      void window.autoAdv?.pickImport('导入世界（.advworld），或者 SillyTavern 的角色卡、世界书').then((p) => route(p));
    },
    [route],
  );

  // 双击 .advworld 打开的：启动时取一次，之后应用开着时再双击会发消息过来
  useEffect(() => {
    const take = () => void window.autoAdv?.takeOpenedFile().then((f) => f && setFile(f));
    take();
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string } | null;
      if (e.source === window && data?.type === 'auto-adv:open-file') take();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // 把 .advworld、角色卡、世界书、原作（txt、epub……）拖进窗口。别的文件拖进来什么都不做（不然窗口会跳去打开那个文件）
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      const files = [...e.dataTransfer.files];
      const pkg = files.find((x) => new RegExp(`\\.${WORLD_PACKAGE_EXT}$`, 'i').test(x.name));
      const pathOf = (list: File[]) => list.map((x) => window.autoAdv?.pathOfFile(x) ?? '').filter(Boolean);
      const cardFiles = files.filter((x) => CARD_FILE_RE.test(x.name));
      // 没有世界包和角色卡、只有小说之类的文件：交给原作导入
      if (!pkg && !cardFiles.length) {
        const texts = pathOf(files.filter((x) => SOURCE_FILE_RE.test(x.name)));
        if (texts.length) setSources(texts);
        return;
      }
      route(pathOf(pkg ? [pkg] : cardFiles));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [route]);

  return (
    <ImportContext.Provider value={begin}>
      {children}
      {file && <ImportPackageDialog key={file} file={file} onClose={() => setFile(null)} />}
      {cards && (
        <CardImportDialog
          key={cards.join('|')}
          files={cards}
          onClose={() => setCards(null)}
          onImported={(r) => navigate({ page: 'world', worldId: r.worldId, reload: Date.now() })}
        />
      )}
      {sources && (
        <SourceImportDialog
          key={sources.join('|')}
          mode="files"
          files={sources}
          onClose={() => setSources(null)}
          onImported={(d) => navigate({ page: 'source', sourceId: d.manifest.id })}
        />
      )}
    </ImportContext.Provider>
  );
}

function ImportPackageDialog({ file, onClose }: { file: string; onClose: () => void }) {
  const { navigate } = useRouter();
  const { settings } = useSettings();
  const genesis = useGenesis();
  const toast = useToast();
  const [info, setInfo] = useState<WorldPackageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 已经有这个世界时怎么办：设置里定了就先选上，"每次问"就等你选
  const rule = settings?.share.conflict ?? 'ask';
  const [conflict, setConflict] = useState<'new' | 'overwrite' | null>(rule === 'ask' ? null : rule);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportWorldPackageResult | null>(null);

  useEffect(() => {
    let live = true;
    engine
      .call('inspectWorldPackage', { path: file })
      .then((i) => {
        if (!live) return;
        setInfo(i);
        setTitle(`${i.title}（2）`);
      })
      .catch((err) => live && setError(errorMessage(err)));
    return () => {
      live = false;
    };
  }, [file]);

  const go = async () => {
    if (!info) return;
    setBusy(true);
    try {
      // 覆盖一个正在生成的世界：先停下
      if (info.exists && conflict === 'overwrite') genesis.cancel(info.id);
      const r = await engine.call('importWorldPackage', {
        path: file,
        ...(info.exists && conflict ? { conflict, ...(conflict === 'new' ? { title } : {}) } : {}),
      });
      navigate({ page: 'world', worldId: r.world.id, reload: Date.now() });
      const issues = r.issues ? `，检查出 ${r.issues} 个问题，世界页上能看到` : '';
      if (r.problems.length || r.skipped.length) setResult(r);
      else {
        toast('ok', `已导入「${r.world.title}」${issues}`);
        onClose();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const close = busy ? () => {} : onClose;

  if (result) {
    return (
      <Modal onClose={close} testId="package-import-result">
        <h2 className="text-base font-semibold">已导入「{result.world.title}」</h2>
        {result.issues > 0 && <p className="mt-1.5 text-sm text-muted">检查出 {result.issues} 个问题，世界页上能看到。</p>}
        {result.problems.length > 0 && (
          <FileList tone="warn" title={`${result.problems.length} 个文件有问题`} hint="校验不过的没有导入，其余照常导入了。" items={result.problems} testId="package-import-problems" />
        )}
        {result.skipped.length > 0 && (
          <FileList title={`${result.skipped.length} 个文件没有导入`} hint="它们不是世界格式里的文件。" items={result.skipped} />
        )}
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={onClose} data-testid="package-import-close">
            好
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={close} testId="package-import-dialog">
      <h2 className="text-base font-semibold">导入世界</h2>
      <p className="mt-1 truncate text-xs text-faint" title={file}>
        {baseName(file)}
      </p>
      {error && (
        <p className="mt-4 rounded-lg bg-err/10 px-4 py-3 text-sm leading-relaxed text-err" data-testid="package-import-error">
          {error}
        </p>
      )}
      {!info && !error && (
        <div className="mt-6 flex items-center gap-2 text-sm text-muted">
          <Spinner /> 正在检查这个包
        </div>
      )}
      {info && (
        <>
          <div className="panel-sunken mt-4 rounded-lg px-4 py-3">
            <div className="text-base font-semibold tracking-tight" data-testid="package-title">
              {info.title}
            </div>
            <div className="mt-1 text-xs text-faint">
              {info.files} 个文件 · 解压后 {formatBytes(info.bytes)}
              {info.exportedAt && ` · ${new Date(info.exportedAt).toLocaleString()} 导出`}
              {info.appVersion && `（Auto-ADV ${info.appVersion}）`}
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5" data-testid="package-parts">
              <Badge tone="ok">世界本身</Badge>
              {partsFor(info.fanfic).map((id) =>
                info.parts[id] ? (
                  <Badge key={id} tone="ok">
                    {EXPORT_PART_NAMES[id].name}
                  </Badge>
                ) : (
                  <span key={id} className="inline-flex h-5 items-center rounded-md px-1.5 text-[11px] text-faint line-through decoration-faint/60">
                    {EXPORT_PART_NAMES[id].name}
                  </span>
                ),
              )}
            </div>
          </div>
          {info.skipped.length > 0 && <FileList title={`${info.skipped.length} 个文件不会导入`} hint="它们不是世界格式里的文件。" items={info.skipped} />}
          {info.exists && (
            <div className="mt-4 space-y-2" data-testid="package-conflict">
              <p className="text-sm text-warn">这台电脑上已经有这个世界（「{info.exists.title}」），选一下怎么办：</p>
              <Choice
                checked={conflict === 'new'}
                onSelect={() => setConflict('new')}
                testId="package-conflict-new"
                title="另存为一个新世界"
                hint="两个都留着，互不影响。"
              >
                {conflict === 'new' && (
                  <Input className="mt-2" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={`${info.title}（2）`} data-testid="package-new-title" />
                )}
              </Choice>
              <Choice
                checked={conflict === 'overwrite'}
                onSelect={() => setConflict('overwrite')}
                testId="package-conflict-overwrite"
                title={`覆盖原来的「${info.exists.title}」`}
                hint="用包里的内容替换。改之前的内容存进历史版本，可以退回去；包里没带的（周目存档、图片、音乐、语音缓存）留着这台电脑上的。这个世界正在做的事（生成、画素材）会先停下。"
              />
            </div>
          )}
        </>
      )}
      <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {error && !info ? '关闭' : '取消'}
        </Button>
        {info && (
          <Button
            variant="primary"
            loading={busy}
            disabled={info.exists !== null && (!conflict || (conflict === 'new' && !title.trim()))}
            onClick={() => void go()}
            data-testid="package-import-go"
          >
            {busy ? '正在导入' : info.exists && conflict === 'overwrite' ? '覆盖导入' : '导入'}
          </Button>
        )}
      </div>
    </Modal>
  );
}

function Choice({
  checked,
  onSelect,
  title,
  hint,
  testId,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  title: string;
  hint: string;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <div className="choice-card rounded-xl px-4 py-3" data-on={checked}>
      <label className="flex cursor-pointer items-start gap-3">
        <input type="radio" className="mt-1" checked={checked} onChange={onSelect} data-testid={testId} />
        <span className="min-w-0">
          <span className="block text-sm font-medium">{title}</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-faint">{hint}</span>
        </span>
      </label>
      {children && <div className="pl-7">{children}</div>}
    </div>
  );
}

function FileList({ title, hint, items, tone, testId }: { title: string; hint: string; items: string[]; tone?: 'warn'; testId?: string }) {
  const shown = items.slice(0, 50);
  return (
    <details className="panel mt-4 rounded-lg px-4 py-2.5" data-testid={testId}>
      <summary className={cx('cursor-pointer text-sm', tone === 'warn' ? 'text-warn' : 'text-muted')}>{title}</summary>
      <p className="mt-1.5 text-xs text-faint">{hint}</p>
      <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto font-mono text-[11px] leading-relaxed text-muted">
        {shown.map((x) => (
          <li key={x} className="break-all">
            {x}
          </li>
        ))}
        {items.length > shown.length && <li className="text-faint">……还有 {items.length - shown.length} 个</li>}
      </ul>
    </details>
  );
}
