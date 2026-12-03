import type { ModelPricing } from '@auto-adv/schema';
import type { Usage } from './types.ts';

/** 按每百万 token 价格计算一次调用的费用；没有价格时返回 null。 */
export function computeCost(usage: Usage, pricing: ModelPricing | undefined): number | null {
  if (!pricing) return null;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  const written = Math.min(usage.cacheWriteTokens ?? 0, usage.inputTokens - cached);
  const uncached = usage.inputTokens - cached - written;
  const cachedPrice = pricing.cachedInput ?? pricing.input;
  const writePrice = pricing.cacheWrite ?? pricing.input * 1.25;
  const cost =
    (uncached * pricing.input + cached * cachedPrice + written * writePrice + usage.outputTokens * pricing.output) / 1_000_000;
  return Math.round(cost * 1e8) / 1e8;
}
