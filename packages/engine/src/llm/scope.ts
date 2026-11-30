/**
 * 调用记在哪个世界名下（20.8"创建后"）。处理一个世界的请求、画这个世界的素材时用 inWorld 包起来，
 * 网关写调用日志时取 currentWorld()，不用把世界 id 一层层传下去。
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<string>();

export function inWorld<T>(worldId: string, fn: () => T): T {
  return scope.run(worldId, fn);
}

export function currentWorld(): string | null {
  return scope.getStore() ?? null;
}

/** 世界的花费分三类：创世和编辑、素材（图、音乐、语音）、游玩。 */
export type UsageCategory = 'genesis' | 'assets' | 'play';

/** 按调用的用途标记分类；测试、探测、调试台这类不算进世界。 */
export function categoryOf(tag: string | null): UsageCategory | null {
  if (!tag) return null;
  const head = tag.split('.')[0];
  switch (head) {
    case 'genesis':
    case 'rewrite':
    case 'add':
      return 'genesis';
    case 'assets':
    case 'voice':
      return tag === 'assets.test' || tag === 'voice.test' ? null : 'assets';
    case 'adv':
    case 'observer':
    case 'play':
      return 'play';
    default:
      return null;
  }
}

/** 一个处理函数返回的异步生成器：每次取下一项都在这个世界名下（生成器的函数体是取第一项时才开始跑的）。 */
export async function* inWorldGen<T, R>(worldId: string, gen: AsyncGenerator<T, R, void>): AsyncGenerator<T, R, void> {
  let done = false;
  try {
    while (true) {
      const r = await inWorld(worldId, () => gen.next());
      if (r.done) {
        done = true;
        return r.value;
      }
      yield r.value;
    }
  } finally {
    // 外面提前不要了（return / throw）：里面的生成器也收尾
    if (!done) await inWorld(worldId, () => gen.return(undefined as R)).catch(() => {});
  }
}
