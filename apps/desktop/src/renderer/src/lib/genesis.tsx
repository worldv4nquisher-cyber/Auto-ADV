import type { CreateWorldParams, GenesisChunk, WorldSummary } from '@auto-adv/engine/api';
import { GENESIS_STEPS, type GenesisStepId, type GenesisStepState } from '@auto-adv/schema';
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react';
import { useToast } from '../components/ui.tsx';
import { engine, errorMessage, isAborted } from './engine.ts';

/** 一次正在进行的创世（在应用层面保存，切换页面不会中断）。 */
export interface GenesisJob {
  worldId: string;
  steps: Partial<Record<GenesisStepId, GenesisStepState>>;
  /** 每一步已收到的字数。 */
  progress: Partial<Record<GenesisStepId, number>>;
  controller: AbortController;
  /** 同人世界（多一步「原作」）：新建时知道；续跑时收到「原作」这一步的进度才知道。 */
  fanfic: boolean;
}

interface GenesisState {
  jobs: Record<string, GenesisJob>;
  /** 每次有世界生成结束（成功或失败）就加一，页面据此刷新。 */
  finished: number;
  /** 开始创世；拿到世界 id 后就返回，生成在后台继续。 */
  create: (p: CreateWorldParams) => Promise<string>;
  /**
   * 续跑；给了 from 从这一步起（含下游）重新生成；给了 steps 只重新生成这几步，note 是附给它们的一句说明。
   * 向导里：confirm 是「继续」，finish 是「剩下的一口气生成完」（20.3）。
   */
  run: (worldId: string, opts?: RunOptions) => void;
  cancel: (worldId: string) => void;
}

export interface RunOptions {
  from?: GenesisStepId;
  steps?: GenesisStepId[];
  note?: string;
  confirm?: boolean;
  finish?: boolean;
}

const GenesisContext = createContext<GenesisState | null>(null);

export function GenesisProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [jobs, setJobs] = useState<Record<string, GenesisJob>>({});
  const [finished, setFinished] = useState(0);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  const patch = useCallback((worldId: string, fn: (j: GenesisJob) => GenesisJob) => {
    setJobs((all) => {
      const j = all[worldId];
      return j ? { ...all, [worldId]: fn(j) } : all;
    });
  }, []);

  const onChunk = useCallback(
    (worldId: string, c: GenesisChunk) => {
      if (c.type === 'step') patch(worldId, (j) => ({ ...j, steps: { ...j.steps, [c.step]: c.state }, fanfic: j.fanfic || c.step === 'canon' }));
      if (c.type === 'progress') patch(worldId, (j) => ({ ...j, progress: { ...j.progress, [c.step]: c.chars } }));
    },
    [patch],
  );

  const settle = useCallback(
    (worldId: string, p: Promise<WorldSummary>) => {
      p.then(
        (w) => {
          const of = (status: string) => GENESIS_STEPS.filter((s) => w.steps[s.id]?.status === status).map((s) => `「${s.name}」`);
          // 手动建的世界一直是建好的：只在没写成时说一声
          if (w.mode === 'manual') {
            if (of('failed').length) toast('err', `${of('failed').join('')}没写成，可以在世界页面重试`);
          } else if (w.status === 'ready') toast('ok', `「${w.title}」生成完成`);
          else if (of('review').length) toast('ok', `「${w.title}」写好了${of('review').join('')}，看一下再继续`);
          else if (w.status === 'failed') toast('err', `「${w.title}」有步骤生成失败，可以在世界页面重试`);
        },
        (err) => {
          if (!isAborted(err)) toast('err', `创世出错：${errorMessage(err)}`);
        },
      ).finally(() => {
        setJobs((all) => {
          const { [worldId]: _, ...rest } = all;
          return rest;
        });
        setFinished((n) => n + 1);
      });
    },
    [toast],
  );

  const create = useCallback(
    (params: CreateWorldParams) =>
      new Promise<string>((resolve, reject) => {
        const controller = new AbortController();
        let worldId: string | null = null;
        const p = engine.stream(
          'createWorld',
          params,
          (c) => {
            if (c.type === 'world') {
              worldId = c.worldId;
              setJobs((all) => ({ ...all, [c.worldId]: { worldId: c.worldId, steps: {}, progress: {}, controller, fanfic: !!params.fanfic } }));
              resolve(c.worldId);
              return;
            }
            if (worldId) onChunk(worldId, c);
          },
          controller.signal,
        );
        p.catch((err) => {
          if (!worldId) reject(err);
        });
        p.then(
          () => {},
          () => {},
        ).finally(() => {
          if (worldId) settle(worldId, p);
        });
      }),
    [onChunk, settle],
  );

  const run = useCallback(
    (worldId: string, opts: RunOptions = {}) => {
      if (jobsRef.current[worldId]) return;
      const controller = new AbortController();
      setJobs((all) => ({ ...all, [worldId]: { worldId, steps: {}, progress: {}, controller, fanfic: false } }));
      settle(worldId, engine.stream('runGenesis', { worldId, ...opts }, (c) => onChunk(worldId, c), controller.signal));
    },
    [onChunk, settle],
  );

  const cancel = useCallback((worldId: string) => jobsRef.current[worldId]?.controller.abort(), []);

  return (
    <GenesisContext.Provider value={{ jobs, finished, create, run, cancel }}>{children}</GenesisContext.Provider>
  );
}

export function useGenesis(): GenesisState {
  const ctx = useContext(GenesisContext);
  if (!ctx) throw new Error('GenesisProvider 缺失');
  return ctx;
}
