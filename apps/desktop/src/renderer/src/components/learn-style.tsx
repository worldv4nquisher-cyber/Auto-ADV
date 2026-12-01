/**
 * 编辑器的「从文字学习」（M6 第 4 步，23.6）：
 * - 文风：贴一段、选一个文件、或者原作库里的一部，学文风说明、例段和叙述人称；
 * - 说话方式：贴几句一个角色说的话，学一句说话方式和几句台词例句。
 * 学完放进表单，看过再保存（和「AI 重写」一样）。
 */
import type { LearnedSpeech, LearnedStyle, LearnStyleFrom, SourceSummary } from '@auto-adv/engine/api';
import type { Pov } from '@auto-adv/schema';
import { FileText, Library, Sparkles, Type } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import { POV_LABEL, ProfileGrid } from './source-style.tsx';
import { Button, Modal, Segmented, Select, Textarea, useToast } from './ui.tsx';

type From = 'text' | 'file' | 'source';

export interface StylePick {
  description: string;
  pov: Pov;
  samples: string[];
  profile: LearnedStyle['profile'];
}

export function LearnStyleDialog({ onClose, onApply }: { onClose: () => void; onApply: (r: StylePick) => void }) {
  const toast = useToast();
  const [from, setFrom] = useState<From>('text');
  const [text, setText] = useState('');
  const [file, setFile] = useState<string | null>(null);
  const [sources, setSources] = useState<SourceSummary[] | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [chars, setChars] = useState<number | null>(null);
  const [result, setResult] = useState<LearnedStyle | null>(null);
  const [description, setDescription] = useState('');
  const [pov, setPov] = useState<Pov>('third');
  const [keep, setKeep] = useState<boolean[]>([]);
  const ctrl = useRef<AbortController | null>(null);

  useEffect(() => {
    engine
      .call('listSources')
      .then((list) => {
        const ok = list.filter((s) => s.kind === 'novel');
        setSources(ok);
        setSourceId((cur) => cur || ok[0]?.id || '');
      })
      .catch(() => setSources([]));
    return () => ctrl.current?.abort();
  }, []);

  const pick = async () => {
    const files = await window.autoAdv?.pickSources('选一个文件学文风');
    if (files?.[0]) setFile(files[0]);
  };

  const params = (): LearnStyleFrom | null => {
    if (from === 'text') return text.trim() ? { kind: 'text', text } : null;
    if (from === 'file') return file ? { kind: 'file', path: file } : null;
    return sourceId ? { kind: 'source', sourceId } : null;
  };

  const run = async (relearn = false) => {
    const p = params();
    if (!p) return;
    ctrl.current = new AbortController();
    setChars(0);
    try {
      const r = await engine.stream(
        'learnStyle',
        { from: p.kind === 'source' && relearn ? { ...p, relearn: true } : p },
        (c) => setChars(c.chars),
        ctrl.current.signal,
      );
      setResult(r);
      setDescription(r.description);
      setPov(r.pov);
      setKeep(r.samples.map(() => true));
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
    } finally {
      setChars(null);
    }
  };

  const busy = chars !== null;
  const ready = !!params();
  return (
    <Modal onClose={() => !busy && onClose()} testId="learn-style-dialog" wide>
      <div className="mb-1 text-base font-semibold">从文字学文风</div>
      <p className="mb-4 text-xs leading-relaxed text-faint">
        引擎先数句长、对话占比、人称和标点习惯，再让模型从里面挑几段最有代表性的当例段、写一段文风说明。学完放进表单，看过再保存。
      </p>
      {!result ? (
        <>
          <Segmented
            value={from}
            onChange={setFrom}
            testIdPrefix="learn-from"
            items={[
              { value: 'text', label: <span className="inline-flex items-center gap-1.5"><Type className="size-3.5" />贴一段</span> },
              { value: 'file', label: <span className="inline-flex items-center gap-1.5"><FileText className="size-3.5" />选文件</span> },
              { value: 'source', label: <span className="inline-flex items-center gap-1.5"><Library className="size-3.5" />原作库</span> },
            ]}
          />
          <div className="mt-3 min-h-[180px]">
            {from === 'text' && (
              <Textarea
                rows={9}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="贴几段想学的文字（几百字以上，越多越准）。"
                data-testid="learn-text"
              />
            )}
            {from === 'file' && (
              <div className="panel-dashed flex flex-col items-center gap-3 rounded-2xl px-6 py-10 text-center">
                <div className="text-sm text-muted">{file ? file.split(/[\\/]/).pop() : 'txt、epub、Markdown、HTML 都行'}</div>
                <Button size="sm" variant="ghost" onClick={() => void pick()} data-testid="learn-pick-file">
                  {file ? '换一个' : '选文件'}
                </Button>
              </div>
            )}
            {from === 'source' &&
              (sources && !sources.length ? (
                <p className="py-10 text-center text-sm text-faint">原作库里还没有带正文的原作。</p>
              ) : (
                <div className="space-y-2">
                  <Select value={sourceId} onChange={(e) => setSourceId(e.target.value)} data-testid="learn-source">
                    {(sources ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                        {s.author ? ` · ${s.author}` : ''}
                      </option>
                    ))}
                  </Select>
                  <p className="text-xs text-faint">原作页「文风」里学过的直接用，不再调模型；原文变了会重新学。</p>
                </div>
              ))}
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            {busy && <span className="mr-auto text-xs text-faint">正在学…… 收到 {chars} 字</span>}
            <Button variant="ghost" onClick={() => (busy ? ctrl.current?.abort() : onClose())}>
              {busy ? '停下' : '取消'}
            </Button>
            <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void run()} data-testid="learn-style-go">
              <Sparkles className="size-3.5" strokeWidth={2} />
              学
            </Button>
          </div>
        </>
      ) : (
        <div className="space-y-4" data-testid="learn-style-result">
          <div className="text-xs text-faint">从{result.from}学的</div>
          <ProfileGrid profile={result.profile} compact />
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-muted">文风说明</span>
              <Select className="h-7 w-32 text-xs" value={pov} onChange={(e) => setPov(e.target.value as Pov)} data-testid="learn-pov">
                {Object.entries(POV_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </div>
            <Textarea rows={5} value={description} onChange={(e) => setDescription(e.target.value)} data-testid="learn-description" />
          </div>
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted">例段（勾掉不要的）</div>
            <div className="space-y-2">
              {result.samples.map((s, i) => (
                <label key={s} className="src-quote flex cursor-pointer gap-3" data-testid="learn-sample">
                  <input
                    type="checkbox"
                    className="mt-1.5 shrink-0"
                    checked={keep[i] ?? true}
                    onChange={(e) => setKeep(keep.map((k, j) => (j === i ? e.target.checked : k)))}
                  />
                  <blockquote className="max-h-40 overflow-y-auto text-[14px] whitespace-pre-wrap">{s}</blockquote>
                </label>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <Button variant="ghost" className="mr-auto" onClick={() => setResult(null)}>
              换一段重学
            </Button>
            <Button variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => onApply({ description: description.trim(), pov, samples: result.samples.filter((_, i) => keep[i] ?? true), profile: result.profile })}
              data-testid="learn-style-apply"
            >
              放进表单
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** 从几句台词学说话方式：小浮层，学完放进表单。 */
export function LearnSpeechPopover({ name, onApply, onClose }: { name: string; onApply: (r: LearnedSpeech) => void; onClose: () => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [chars, setChars] = useState<number | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const run = async () => {
    ctrl.current = new AbortController();
    setChars(0);
    try {
      const r = await engine.stream('learnSpeech', { name, text }, (c) => setChars(c.chars), ctrl.current.signal);
      onApply(r);
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
    } finally {
      setChars(null);
    }
  };
  const busy = chars !== null;
  return (
    <div className="glass glass-solid absolute top-5 left-0 z-30 w-96 rounded-xl p-3 shadow-2xl" data-testid="learn-speech-popover">
      <div className="mb-1 text-xs text-muted">从台词学「{name || '这个角色'}」的说话方式</div>
      <p className="mb-2 text-[11px] leading-relaxed text-faint">贴几句这个角色说的话：一行一句，或者带引号的一段原文。会挑出最有特点的几句当台词例句，再写一句说话方式。</p>
      <Textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="「今晚的潮水来得早。」" data-testid="learn-speech-text" autoFocus />
      <div className="mt-2 flex items-center justify-end gap-2">
        {busy && <span className="mr-auto text-xs text-faint">正在学…… {chars} 字</span>}
        <Button size="sm" variant="ghost" onClick={() => (busy ? ctrl.current?.abort() : onClose())}>
          {busy ? '停止' : '取消'}
        </Button>
        <Button size="sm" variant="primary" loading={busy} disabled={!text.trim()} onClick={() => void run()} data-testid="learn-speech-go">
          学
        </Button>
      </div>
    </div>
  );
}
