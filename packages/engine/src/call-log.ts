import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ToolCall, Usage } from '@auto-adv/providers';
import type { CallDetail, CallSummary, UsageSummary, WorldUsageRow } from './api.ts';
import type { UsageCategory } from './llm/scope.ts';

export interface CallInsert {
  ts: number;
  role: string;
  /** 更细的用途标记，例如 "genesis:cast"、"play:reply"。 */
  tag: string | null;
  endpointId: string;
  endpointName: string;
  model: string;
  kind: string;
  status: 'ok' | 'error' | 'aborted';
  httpStatus: number | null;
  url: string;
  attempt: number;
  latencyMs: number;
  ttftMs: number | null;
  usage: Usage | null;
  cost: number | null;
  currency: string;
  error: string | null;
  request: unknown;
  responseText: string;
  reasoning: string;
  toolCalls: ToolCall[];
  /** 记在哪个世界名下（20.8）；不属于哪个世界的调用（测试、调试台）为 null。 */
  worldId?: string | null;
  category?: UsageCategory | null;
  /** 语音念了多少字（算语音的花费用）。 */
  chars?: number;
  /** 这次是主模型失败后换的备用模型（25.2）。 */
  fallback?: boolean;
}

const SCHEMA_VERSION = 4;

/** 调用日志，存在 SQLite 里（Node / Electron 自带的 node:sqlite，不需要编译原生模块）。 */
export class CallLog {
  private readonly db: DatabaseSync;
  private readonly maxRows: number;
  private insertsSincePrune = 0;

  /** file 传 ':memory:' 用于测试。maxRows 是保留的最大条数，超出后删最旧的。 */
  constructor(file: string, maxRows = 5000) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.maxRows = maxRows;
    this.db.exec('PRAGMA journal_mode = WAL;');
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (row.user_version < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS calls (
          id TEXT PRIMARY KEY,
          ts INTEGER NOT NULL,
          role TEXT NOT NULL,
          endpoint_id TEXT NOT NULL,
          endpoint_name TEXT NOT NULL,
          model TEXT NOT NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          http_status INTEGER,
          url TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          latency_ms INTEGER NOT NULL,
          ttft_ms INTEGER,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0,
          reasoning_tokens INTEGER NOT NULL DEFAULT 0,
          estimated INTEGER NOT NULL DEFAULT 0,
          cost REAL,
          currency TEXT NOT NULL,
          error TEXT,
          request_json TEXT NOT NULL,
          response_text TEXT NOT NULL,
          reasoning TEXT NOT NULL,
          tool_calls_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS calls_ts ON calls (ts DESC);
        PRAGMA user_version = 1;
      `);
    }
    if ((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version < 2) {
      this.db.exec('ALTER TABLE calls ADD COLUMN tag TEXT; PRAGMA user_version = 2;');
    }
    if ((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version < 3) {
      // 调用记在哪个世界名下；每个世界的累计另放一张表，调用日志删旧的时候它不跟着删（20.8）
      this.db.exec(`
        ALTER TABLE calls ADD COLUMN world_id TEXT;
        CREATE TABLE IF NOT EXISTS world_usage (
          world_id TEXT NOT NULL,
          category TEXT NOT NULL,
          currency TEXT NOT NULL,
          calls INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cost REAL NOT NULL DEFAULT 0,
          priced INTEGER NOT NULL DEFAULT 0,
          images INTEGER NOT NULL DEFAULT 0,
          music INTEGER NOT NULL DEFAULT 0,
          voice_chars INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (world_id, category, currency)
        );
        PRAGMA user_version = 3;
      `);
    }
    if ((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version < 4) {
      // 缓存写入的 token（Anthropic 的缓存断点）和是否用了备用模型（25.2）
      this.db.exec(`
        ALTER TABLE calls ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE calls ADD COLUMN fallback INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = ${SCHEMA_VERSION};
      `);
    }
  }

  insert(c: CallInsert): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO calls (id, ts, role, tag, endpoint_id, endpoint_name, model, kind, status, http_status, url, attempt,
          latency_ms, ttft_ms, input_tokens, output_tokens, cached_tokens, reasoning_tokens, estimated, cost, currency,
          error, request_json, response_text, reasoning, tool_calls_json, world_id, cache_write_tokens, fallback)
         VALUES (:id, :ts, :role, :tag, :endpoint_id, :endpoint_name, :model, :kind, :status, :http_status, :url, :attempt,
          :latency_ms, :ttft_ms, :input_tokens, :output_tokens, :cached_tokens, :reasoning_tokens, :estimated, :cost,
          :currency, :error, :request_json, :response_text, :reasoning, :tool_calls_json, :world_id, :cache_write_tokens, :fallback)`,
      )
      .run({
        id,
        ts: c.ts,
        role: c.role,
        tag: c.tag,
        endpoint_id: c.endpointId,
        endpoint_name: c.endpointName,
        model: c.model,
        kind: c.kind,
        status: c.status,
        http_status: c.httpStatus,
        url: c.url,
        attempt: c.attempt,
        latency_ms: Math.round(c.latencyMs),
        ttft_ms: c.ttftMs === null ? null : Math.round(c.ttftMs),
        input_tokens: c.usage?.inputTokens ?? 0,
        output_tokens: c.usage?.outputTokens ?? 0,
        cached_tokens: c.usage?.cachedInputTokens ?? 0,
        reasoning_tokens: c.usage?.reasoningTokens ?? 0,
        estimated: c.usage?.estimated ? 1 : 0,
        cost: c.cost,
        currency: c.currency,
        error: c.error,
        request_json: JSON.stringify(c.request),
        response_text: c.responseText,
        reasoning: c.reasoning,
        tool_calls_json: JSON.stringify(c.toolCalls),
        world_id: c.worldId ?? null,
        cache_write_tokens: c.usage?.cacheWriteTokens ?? 0,
        fallback: c.fallback ? 1 : 0,
      });
    if (c.worldId && c.category) this.addWorldUsage(c.worldId, c.category, c);
    if (++this.insertsSincePrune >= 50) this.prune();
    return id;
  }

  private addWorldUsage(worldId: string, category: UsageCategory, c: CallInsert): void {
    const ok = c.status === 'ok';
    this.db
      .prepare(
        `INSERT INTO world_usage (world_id, category, currency, calls, input_tokens, output_tokens, cost, priced, images, music, voice_chars)
         VALUES (:w, :cat, :cur, 1, :i, :o, :cost, :priced, :img, :mus, :voice)
         ON CONFLICT (world_id, category, currency) DO UPDATE SET
           calls = calls + 1, input_tokens = input_tokens + :i, output_tokens = output_tokens + :o,
           cost = cost + :cost, priced = priced + :priced, images = images + :img, music = music + :mus, voice_chars = voice_chars + :voice`,
      )
      .run({
        w: worldId,
        cat: category,
        cur: c.currency,
        i: c.usage?.inputTokens ?? 0,
        o: c.usage?.outputTokens ?? 0,
        cost: c.cost ?? 0,
        priced: c.cost === null ? 0 : 1,
        img: ok && c.kind === 'image' ? 1 : 0,
        mus: ok && c.kind === 'music' ? 1 : 0,
        voice: ok && c.kind === 'voice' ? (c.chars ?? 0) : 0,
      });
  }

  /** 一个世界一共用了多少，按类别（创世和编辑、素材、游玩）。 */
  worldUsage(worldId: string): WorldUsageRow[] {
    const rows = this.db.prepare('SELECT * FROM world_usage WHERE world_id = :w').all({ w: worldId }) as unknown as {
      category: UsageCategory;
      currency: string;
      calls: number;
      input_tokens: number;
      output_tokens: number;
      cost: number;
      priced: number;
      images: number;
      music: number;
      voice_chars: number;
    }[];
    const out = new Map<UsageCategory, WorldUsageRow>();
    for (const r of rows) {
      const row = out.get(r.category) ?? { category: r.category, calls: 0, inputTokens: 0, outputTokens: 0, costs: {}, images: 0, music: 0, voiceChars: 0 };
      row.calls += r.calls;
      row.inputTokens += r.input_tokens;
      row.outputTokens += r.output_tokens;
      if (r.priced > 0) row.costs[r.currency] = (row.costs[r.currency] ?? 0) + r.cost;
      row.images += r.images;
      row.music += r.music;
      row.voiceChars += r.voice_chars;
      out.set(r.category, row);
    }
    const order: UsageCategory[] = ['genesis', 'assets', 'play'];
    return order.flatMap((c) => (out.has(c) ? [out.get(c) as WorldUsageRow] : []));
  }

  /** 删掉世界时一起删掉它的累计（调用日志里的记录留着）。 */
  forgetWorld(worldId: string): void {
    this.db.prepare('DELETE FROM world_usage WHERE world_id = :w').run({ w: worldId });
  }

  /**
   * 这个模型最近的调用里，思考部分是正文的几倍（估算推理模型的输出用，20.8）。
   * 没有调用记录时为 null。
   */
  reasoningRatio(endpointId: string, model: string): number | null {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(reasoning_tokens), 0) AS r, COALESCE(SUM(output_tokens - reasoning_tokens), 0) AS v FROM (
           SELECT reasoning_tokens, output_tokens FROM calls
           WHERE endpoint_id = :e AND model = :m AND status = 'ok' AND kind IN ('chat', 'chat_stream') AND output_tokens > 0
           ORDER BY ts DESC LIMIT 100)`,
      )
      .get({ e: endpointId, m: model }) as { n: number; r: number; v: number };
    if (!r.n) return null;
    return r.v > 0 ? r.r / r.v : 0;
  }

  list(limit = 100, offset = 0): { items: CallSummary[]; total: number } {
    const rows = this.db
      .prepare(
        `SELECT *, substr(response_text, 1, 80) AS preview FROM calls ORDER BY ts DESC, rowid DESC LIMIT :limit OFFSET :offset`,
      )
      .all({ limit, offset }) as unknown as Row[];
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM calls').get() as { n: number };
    return { items: rows.map(toSummary), total: n };
  }

  get(id: string): CallDetail | null {
    const row = this.db
      .prepare('SELECT *, substr(response_text, 1, 80) AS preview FROM calls WHERE id = :id')
      .get({ id }) as unknown as Row | undefined;
    if (!row) return null;
    return {
      ...toSummary(row),
      url: row.url,
      httpStatus: row.http_status,
      attempt: row.attempt,
      request: JSON.parse(row.request_json) as unknown,
      responseText: row.response_text,
      reasoning: row.reasoning,
      toolCalls: JSON.parse(row.tool_calls_json) as ToolCall[],
    };
  }

  clear(): void {
    this.db.exec('DELETE FROM calls');
  }

  summary(): UsageSummary {
    const totals = this.db
      .prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS i, COALESCE(SUM(output_tokens),0) AS o FROM calls')
      .get() as { calls: number; i: number; o: number };
    const costs = this.db
      .prepare('SELECT currency, SUM(cost) AS total FROM calls WHERE cost IS NOT NULL GROUP BY currency ORDER BY currency')
      .all() as { currency: string; total: number }[];
    return {
      calls: totals.calls,
      inputTokens: totals.i,
      outputTokens: totals.o,
      costs: costs.map((c) => ({ currency: c.currency, total: c.total })),
    };
  }

  prune(): void {
    this.insertsSincePrune = 0;
    this.db
      .prepare('DELETE FROM calls WHERE rowid NOT IN (SELECT rowid FROM calls ORDER BY ts DESC, rowid DESC LIMIT :n)')
      .run({ n: this.maxRows });
  }

  close(): void {
    this.db.close();
  }
}

interface Row {
  id: string;
  ts: number;
  role: string;
  tag: string | null;
  endpoint_id: string;
  endpoint_name: string;
  model: string;
  kind: string;
  status: 'ok' | 'error' | 'aborted';
  http_status: number | null;
  url: string;
  attempt: number;
  latency_ms: number;
  ttft_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  reasoning_tokens: number;
  estimated: number;
  cost: number | null;
  currency: string;
  error: string | null;
  request_json: string;
  response_text: string;
  reasoning: string;
  tool_calls_json: string;
  preview: string;
  world_id: string | null;
  cache_write_tokens: number;
  fallback: number;
}

function toSummary(r: Row): CallSummary {
  return {
    id: r.id,
    ts: r.ts,
    role: r.role,
    tag: r.tag,
    endpointId: r.endpoint_id,
    endpointName: r.endpoint_name,
    model: r.model,
    kind: r.kind,
    status: r.status,
    latencyMs: r.latency_ms,
    ttftMs: r.ttft_ms,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cachedInputTokens: r.cached_tokens,
    reasoningTokens: r.reasoning_tokens,
    estimated: r.estimated === 1,
    cost: r.cost,
    currency: r.currency,
    error: r.error,
    preview: r.preview,
    worldId: r.world_id ?? null,
    cacheWriteTokens: r.cache_write_tokens ?? 0,
    fallback: r.fallback === 1,
  };
}
