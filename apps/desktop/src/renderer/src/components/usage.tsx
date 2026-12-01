/**
 * 花了多少（20.8）：世界页上"这个世界一共花了多少"，周目上"每拍大约多少"。
 */
import type { PlayUsage, WorldUsage } from '@auto-adv/engine/api';
import { useEffect, useState } from 'react';
import { engine } from '../lib/engine.ts';
import { formatCost, formatTokens } from '../lib/format.ts';
import { Card } from './ui.tsx';

const CATEGORY_NAMES = { genesis: '创世和编辑', assets: '素材', play: '游玩' } as const;

const costsText = (costs: Record<string, number>) =>
  Object.entries(costs)
    .filter(([, v]) => v > 0)
    .map(([c, v]) => formatCost(v, c))
    .join(' + ');

/** 周目上的一行：最近几拍平均每拍多少。 */
export function perBeatText(u: PlayUsage): string | null {
  const p = u.perBeat;
  if (!p) return null;
  const cost = costsText(p.costs);
  return `每拍约 ${formatTokens(p.tokens)} tokens${cost ? ` · ${cost}` : ''}（最近 ${p.window} 拍平均）`;
}

/** 世界页右边：这个世界一共花了多少，创世和编辑、素材、游玩分开。version 变了就重新读。 */
export function WorldUsageCard({ worldId, version }: { worldId: string; version: unknown }) {
  const [usage, setUsage] = useState<WorldUsage | null>(null);
  useEffect(() => {
    let live = true;
    engine.call('worldUsage', { worldId }).then(
      (u) => live && setUsage(u),
      () => live && setUsage(null),
    );
    return () => {
      live = false;
    };
  }, [worldId, version]);
  if (!usage?.rows.length) return null;
  const total: Record<string, number> = {};
  for (const r of usage.rows) for (const [c, v] of Object.entries(r.costs)) total[c] = (total[c] ?? 0) + v;
  if (usage.media) total[usage.media.currency] = (total[usage.media.currency] ?? 0) + usage.media.value;
  const sum = costsText(total);
  return (
    <Card className="p-4" data-testid="world-usage">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-xs font-medium text-muted">这个世界花了多少</span>
        {sum && (
          <span className="text-sm" data-testid="world-usage-total">
            {sum}
          </span>
        )}
      </div>
      <ul className="space-y-1.5 text-xs">
        {usage.rows.map((r) => {
          const media = [r.images && `${r.images} 张图`, r.music && `${r.music} 首曲子`, r.voiceChars && `念了 ${r.voiceChars} 字`].filter(Boolean).join('，');
          const cost = costsText(r.costs);
          return (
            <li key={r.category} className="flex justify-between gap-3" data-usage={r.category}>
              <span className="shrink-0 whitespace-nowrap text-muted">{CATEGORY_NAMES[r.category]}</span>
              <span className="text-right text-faint">
                {r.inputTokens + r.outputTokens > 0 && `${formatTokens(r.inputTokens + r.outputTokens)} tokens`}
                {media && `${r.inputTokens + r.outputTokens > 0 ? '，' : ''}${media}`}
                {cost && ` · ${cost}`}
                {!cost && r.inputTokens + r.outputTokens === 0 && !media && `${r.calls} 次调用`}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[11px] leading-relaxed text-faint">
        文本按接入点里填的模型单价算{usage.media ? '，图、音乐、语音按设置里"用量估算"的单价算' : '；图、音乐、语音在设置的"用量估算"里填了单价也能折成钱'}。没填单价的不算钱。
      </p>
    </Card>
  );
}

/** 周目里（剧情 ADV 的设置面板）：打开时读一次这个周目用了多少。 */
export function PlaythroughUsageLine({ worldId, playthroughId }: { worldId: string; playthroughId: string }) {
  const [u, setU] = useState<PlayUsage | null>(null);
  useEffect(() => {
    let live = true;
    engine.call('listPlaythroughs', { worldId }).then(
      (list) => live && setU(list.find((p) => p.id === playthroughId)?.usage ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [worldId, playthroughId]);
  if (!u || !u.calls) return null;
  const cost = costsText(u.costs);
  return (
    <p className="text-xs leading-relaxed text-faint" data-testid="playthrough-usage">
      这个周目已用 {formatTokens(u.inputTokens + u.outputTokens)} tokens{cost ? `（${cost}）` : ''}
      {perBeatText(u) && <span className="block">{perBeatText(u)}</span>}
    </p>
  );
}
