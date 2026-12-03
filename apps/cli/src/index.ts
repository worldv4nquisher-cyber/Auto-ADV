#!/usr/bin/env node
/**
 * Auto-ADV 命令行工具。直接用 Node 运行 TypeScript 源码（Node 22.18+）：
 *   pnpm cli <命令> [参数]
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  analyzeOffscreen,
  analyzeRun,
  Engine,
  type SourceIndexView,
  type LearnedStyle,
  MemorySecretStore,
  type PathEvent,
  type PlayRef,
  runTranscript,
  type SourceDetail,
  type SourceStyleView,
  totalCost,
} from '@auto-adv/engine';
import {
  computeCost,
  createTextClient,
  PROBE_STEP_LABELS,
  probeCapabilities,
  type TextClient,
} from '@auto-adv/providers';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import { EndpointKind, FANFIC_ENTRY_LABELS, FanficEntry, type FanficInput, type FanficPoint, type FanficProtagonist } from '@auto-adv/schema';
import { advCommand, checkPlotCommand } from './plot.ts';

const HELP = `Auto-ADV 命令行工具

用法：pnpm cli <命令> [参数]

命令：
  mock-server              启动本地模拟 OpenAI 兼容服务（没有 API Key 时开发调试用）
      --port <端口>        默认 11435
      --key <密钥>         要求请求携带这个密钥（可选）
  models                   列出服务上的模型
  probe                    能力探测
  chat <消息>              流式对话，结束后打印用量
  genesis [灵感]           不开界面跑一遍一键创世，打印结果（调提示词用）
      --preset <题材>      random / romance / fantasy / mystery / horror / cyberpunk / wuxia / scifi / slice，或者设置里你自己的题材预设的 id
      --source <原作 id>   建同人世界：从 --data-dir 原作库里这部（读过的）原作分出来
      --entry <方式>       whatif 如果……（默认）、follow 沿原作走、parallel 平行世界
      --point <事件 id>    分歧点（source timeline 里方括号中的 id），不给是读到的最后（沿原作走是开头）
      --before             在这件事之前分出来，默认之后
      --change <一句话>    如果……：改变了什么
      --setting <一句话>   平行世界：新的世界设定
      --protagonist <谁>   原作人物的名字、none（没有固定主角，默认）或者"原创:名字:一句话"
      --people <名字,...>  带进世界的原作人物，不给按出场次数取前几个
      --later              原作后面的剧情给导演看（演员看不到），默认不给
      --probe              先做能力探测（支持 json_schema 的模型会用上）
      --data-dir <目录>    世界写到哪里，默认系统临时目录下的 auto-adv-cli
  observe [灵感]           无人值守跑观察模式，打印质量报告并写出全文记录（调导演和演员的提示词用）
      --beats <N>          跑多少拍，默认 30
      --world <世界 id>    用 --data-dir 里已有的世界；不给就先创世
      --split              分演模式（旁白 + 各演员分开生成），默认合并模式
      --ensemble           群像视角，默认围绕主角
      --budget-tokens <N>  token 预算，默认 2000000
      --rpm <N>            每分钟最多几拍，默认不限
      --out <文件>         全文记录写到哪里，默认 <data-dir>/observe-<时间>.md

genesis / observe 都可以加 --mock：用内置模拟服务跑通流程，不需要 API Key。

  check-plot <世界>        剧情图的结构检查：死路、走不到的幕、走不到结局、条件引用、手写剧本……
  adv <世界>               在命令行里玩剧情 ADV（手写剧本 + 剧情图，不调模型），每次开一个新周目
      --choose <1,2,1>     按顺序使用的选项编号；用完后在终端里交互选择，不是终端就选第一个能选的
      --db <文件>          周目数据放在哪里，默认 <世界>/playthroughs/play.db（跨周目的结局进度也记在这里）
  <世界> 是世界文件夹的路径（例如 examples/worlds/old_library），或者 --data-dir 里的世界 id。

  export <世界>            把一个世界导出成 .advworld（<世界> 和 check-plot 一样：文件夹路径或者 --data-dir 里的 id）
      --out <文件>         默认 ./<世界文件夹名>.advworld
      --parts <列表>       除了世界本身还带哪些，逗号分隔：images,bgm,voice,playthroughs,progress,history；
                           none 表示都不带；不给按设置里的默认（图片、BGM）
  import <文件>            把 .advworld 导入到 --data-dir
      --conflict <方式>    已经有这个世界时：new 另存为新世界，overwrite 覆盖原来的；不给按设置里的
      --title <名字>       另存为新世界时用的名字，默认在原来的后面加（2）

  card import <文件...>    把 SillyTavern 角色卡（PNG / JSON / CharX，可以几张，可以夹着世界书 JSON）导入到 --data-dir
      --world <世界 id>    加进这个世界；不给就新建一个世界
      --title <名字>       新世界的名字，默认用卡片的名字
      --user <名字>        新世界里你的名字（卡片里的 {{user}}），默认"你"
      --greeting <N>       新世界的开场用第几句开场白，默认 1
      --image <方式>       卡片的图：reference 当参考图（默认）、sprite 直接当立绘、none 不用
                           加 --mock 或者 --base-url / --model 时用 AI 把卡片整理成字段，不加就按原文导入
  card export <世界> <角色>  把一个角色导出成角色卡（<角色> 是角色 id 或者名字）
      --out <文件>         默认 ./<角色名>.png
      --format <格式>      png（V2 + V3，默认）或者 json
      --lore <范围>        卡片里带哪些设定：all 这个角色的和全局的（默认）、character 只带这个角色的、none 不带
  lorebook import <文件>   把世界书 JSON（或者角色卡里内嵌的世界书）并进 --world 那个世界的设定集
  lorebook export <世界>   设定集导出成 SillyTavern 的世界书 JSON
      --out <文件>         默认 ./<世界 id>.lorebook.json

  source import <文件...>  把原作（txt / epub / Markdown / HTML，几个文件按顺序接起来）导入 --data-dir 的原作库
      --title <书名>       默认从第一个文件猜
      --author <作者>
      --encoding <编码>    txt 等文本文件的编码：utf-8、gb18030、big5、utf-16le、utf-16be；不给自动认
      --reference          这几个文件是设定资料（不是正文）
      --source <原作 id>   接在这部原作后面，不新建
  source name <作品名>     只有作品名的原作（--note 写一句是哪一部、什么版本）
  source list              列出原作库
  source show <原作 id>    看一部原作的章节和切块
  source read <原作 id>    读原作：逐块抽人物、地点、术语、事件和台词（要 --mock 或者 --base-url / --model）
      --until <章节>       读到这一章为止（章节名或 id），不给是整本
      --budget-tokens <n>  这一次最多用多少 token，到了就停（之后再跑一次接着读）
      --reread             用别的模型读过的块也重读
  source people <原作 id>  读完以后的人物表
  source timeline <原作 id> 读完以后的时间线（重要和关键的事），方括号里是事件 id
  source moment <原作 id>  分歧点那一刻：谁在场、谁已经不在了、主要的关系（--entry / --point / --before 同 genesis）
  source whatif <原作 id>  让 AI 想几个"如果"（--point / --before 同 genesis；要 --mock 或者 --base-url / --model）
  source style <原作 id>   文风画像（不调模型）和学到的文风、说话方式
      --learn              学文风：挑例段、写文风说明（要 --mock 或者 --base-url / --model）
      --speech             学各人的说话方式（读过才能学）
  style <文件>             从一段文字（txt、epub、Markdown、HTML）学文风，打印画像、说明和例段（要 --mock 或者 --base-url / --model）

models / probe / chat 的通用参数：
  --base-url <地址>        例如 https://api.deepseek.com/v1
  --api <格式>             openai（默认）、anthropic 或 gemini；genesis / observe 等用 --base-url 的命令也认
  --key <密钥>             也可以用环境变量 AUTO_ADV_API_KEY
  --model <模型名>         probe / chat 必填
  --system <提示词>        chat 的系统提示词
  --price-in <价格>        每百万输入 token 价格，用来估算花费
  --price-out <价格>       每百万输出 token 价格
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string' },
    api: { type: 'string' },
    key: { type: 'string' },
    model: { type: 'string' },
    system: { type: 'string' },
    port: { type: 'string' },
    'price-in': { type: 'string' },
    'price-out': { type: 'string' },
    preset: { type: 'string' },
    probe: { type: 'boolean' },
    'data-dir': { type: 'string' },
    mock: { type: 'boolean' },
    beats: { type: 'string' },
    world: { type: 'string' },
    split: { type: 'boolean' },
    ensemble: { type: 'boolean' },
    'budget-tokens': { type: 'string' },
    rpm: { type: 'string' },
    out: { type: 'string' },
    choose: { type: 'string' },
    db: { type: 'string' },
    parts: { type: 'string' },
    conflict: { type: 'string' },
    title: { type: 'string' },
    user: { type: 'string' },
    greeting: { type: 'string' },
    image: { type: 'string' },
    format: { type: 'string' },
    lore: { type: 'string' },
    author: { type: 'string' },
    encoding: { type: 'string' },
    reference: { type: 'boolean' },
    source: { type: 'string' },
    until: { type: 'string' },
    reread: { type: 'boolean' },
    learn: { type: 'boolean' },
    speech: { type: 'boolean' },
    note: { type: 'string' },
    entry: { type: 'string' },
    point: { type: 'string' },
    before: { type: 'boolean' },
    change: { type: 'string' },
    setting: { type: 'string' },
    protagonist: { type: 'string' },
    people: { type: 'string' },
    later: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [command, ...rest] = positionals;

function fail(msg: string): never {
  console.error(`错误：${msg}`);
  process.exit(1);
}

/** --api：接口格式（openai 是 openai-compatible 的简写）。 */
function kindOf(): EndpointKind {
  const v = values.api ?? 'openai';
  const r = EndpointKind.safeParse(v === 'openai' ? 'openai-compatible' : v);
  return r.success ? r.data : fail('--api 只能是 openai、anthropic、gemini');
}

function client(): TextClient {
  const baseURL = values['base-url'] ?? fail('缺少 --base-url');
  return createTextClient(kindOf(), { baseURL, apiKey: values.key ?? process.env.AUTO_ADV_API_KEY });
}

async function main() {
  if (!command || values.help) {
    console.log(HELP);
    return;
  }
  switch (command) {
    case 'mock-server': {
      const server = await startMockServer({ port: Number(values.port ?? 11435), apiKey: values.key, chunkDelayMs: 30 });
      console.log(`模拟服务已启动：${server.baseURL}`);
      console.log('在应用里添加接入点时把它填进 Base URL，模型选 mock-chat。按 Ctrl+C 退出。');
      process.on('SIGINT', () => void server.close().then(() => process.exit(0)));
      return;
    }
    case 'models': {
      for (const m of await client().listModels()) console.log(m);
      return;
    }
    case 'probe': {
      const model = values.model ?? fail('缺少 --model');
      const caps = await probeCapabilities(client(), model, {
        onStep: (step, ok, note) => console.log(`${ok ? '✓' : '✕'} ${PROBE_STEP_LABELS[step]}${note ? `：${note}` : ''}`),
      });
      for (const n of caps.notes) console.log(`· ${n}`);
      return;
    }
    case 'chat': {
      const model = values.model ?? fail('缺少 --model');
      const text = rest.join(' ') || fail('缺少消息内容');
      const messages = [
        ...(values.system ? [{ role: 'system' as const, content: values.system }] : []),
        { role: 'user' as const, content: text },
      ];
      const gen = client().chatStream({ model, messages });
      let next = await gen.next();
      let inReasoning = false;
      while (!next.done) {
        const e = next.value;
        if (e.type === 'reasoning') {
          if (!inReasoning) process.stdout.write('\x1b[2m');
          inReasoning = true;
          process.stdout.write(e.delta);
        } else if (e.type === 'text') {
          if (inReasoning) process.stdout.write('\x1b[0m\n\n');
          inReasoning = false;
          process.stdout.write(e.delta);
        }
        next = await gen.next();
      }
      const r = next.value;
      const pricing =
        values['price-in'] || values['price-out']
          ? { input: Number(values['price-in'] ?? 0), output: Number(values['price-out'] ?? 0) }
          : undefined;
      const cost = computeCost(r.usage, pricing);
      console.log(
        `\n\n— 输入 ${r.usage.inputTokens} · 输出 ${r.usage.outputTokens}${r.usage.estimated ? '（估算）' : ''}` +
          ` · 首字 ${r.ttftMs ?? '—'} ms · 总耗时 ${r.latencyMs} ms${cost !== null ? ` · 花费 ${cost}` : ''}`,
      );
      return;
    }
    case 'genesis': {
      await genesis();
      return;
    }
    case 'observe': {
      await observe();
      return;
    }
    case 'check-plot': {
      process.exitCode = await checkPlotCommand(rest[0], { dataDir: values['data-dir'] });
      return;
    }
    case 'adv': {
      process.exitCode = await advCommand(rest[0], { dataDir: values['data-dir'], choose: values.choose, db: values.db });
      return;
    }
    case 'export': {
      await exportCommand();
      return;
    }
    case 'import': {
      await importCommand();
      return;
    }
    case 'card': {
      await cardCommand();
      return;
    }
    case 'lorebook': {
      await lorebookCommand();
      return;
    }
    case 'style': {
      await styleFromFile(rest[0] ?? fail('缺少文件'));
      return;
    }
    case 'source': {
      await sourceCommand();
      return;
    }
    default:
      fail(`未知命令：${command}\n\n${HELP}`);
  }
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const megabytes = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** 不连模型的引擎：导出导入用。 */
function plainEngine(): Engine {
  const dataDir = path.resolve(values['data-dir'] ?? path.join(os.tmpdir(), 'auto-adv-cli'));
  mkdirSync(dataDir, { recursive: true });
  return new Engine({ dataDir, secrets: new MemorySecretStore() });
}

async function exportCommand() {
  const target = rest[0] ?? fail('缺少要导出的世界（文件夹路径或者 --data-dir 里的 id）');
  // 给的是世界文件夹：先导入到一个临时的数据目录再导出
  const folder = existsSync(path.join(path.resolve(target), 'world.json')) ? path.resolve(target) : null;
  const tmp = folder ? mkdtempSync(path.join(os.tmpdir(), 'auto-adv-export-')) : null;
  const engine = tmp ? new Engine({ dataDir: tmp, secrets: new MemorySecretStore() }) : plainEngine();
  try {
    const id = folder ? (await engine.importWorld(folder)).id : target;
    let parts: Record<string, boolean> | undefined;
    if (values.parts !== undefined) {
      const known = Object.keys((await engine.getSettingsView()).share.export);
      const list = values.parts
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x && x !== 'none');
      for (const x of list) if (!known.includes(x)) fail(`不认识的部分：${x}（可以用 ${known.join(',')}）`);
      parts = Object.fromEntries(known.map((k) => [k, list.includes(k)]));
    }
    const out = values.out ?? `${folder ? path.basename(folder) : id}.advworld`;
    const r = await engine.exportWorld({ worldId: id, file: path.resolve(out), ...(parts ? { parts } : {}) });
    console.log(`已导出：${r.file}（${r.files} 个文件，${megabytes(r.bytes)}）`);
  } finally {
    engine.close();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

async function importCommand() {
  const file = path.resolve(rest[0] ?? fail('缺少要导入的 .advworld 文件'));
  const conflict = values.conflict;
  if (conflict !== undefined && conflict !== 'new' && conflict !== 'overwrite') fail('--conflict 只能是 new 或 overwrite');
  const engine = plainEngine();
  try {
    const info = await engine.inspectWorldPackage(file);
    const parts = Object.entries(info.parts)
      .filter(([, on]) => on)
      .map(([k]) => k);
    console.log(`「${info.title}」：${info.files} 个文件，解压后 ${megabytes(info.bytes)}，${parts.length ? `还带了 ${parts.join(',')}` : '只有世界本身'}`);
    const r = await engine
      .importWorldPackage({ path: file, ...(conflict ? { conflict } : {}), ...(values.title ? { title: values.title } : {}) })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        fail(msg.includes('还是覆盖原来的') ? `${msg}（加上 --conflict new 或者 --conflict overwrite）` : msg);
      });
    console.log(`已导入「${r.world.title}」（id：${r.world.id}${r.replaced ? '，覆盖了原来的' : ''}）`);
    for (const p of r.problems) console.log(`  ! ${p}`);
    if (r.skipped.length) console.log(`  有 ${r.skipped.length} 个不是世界格式里的文件，没有导入`);
    if (r.issues) console.log(`  检查出 ${r.issues} 个问题（pnpm cli check-plot ${r.world.id} 看剧情图的）`);
  } finally {
    engine.close();
  }
}

// ───────────── 角色卡和世界书（23.7） ─────────────

const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[], flag: string): T | undefined => {
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v)) fail(`${flag} 只能是 ${allowed.join(' / ')}`);
  return v as T;
};

async function cardCommand() {
  const [sub, ...args] = rest;
  if (sub === 'import') {
    if (!args.length) fail('缺少要导入的角色卡文件');
    const files = args.map((f) => path.resolve(f));
    const image = oneOf(values.image, ['reference', 'sprite', 'none'] as const, '--image');
    const greeting = values.greeting === undefined ? 0 : Number(values.greeting) - 1;
    if (!Number.isInteger(greeting) || greeting < 0) fail('--greeting 是从 1 开始的数字');
    const ai = !!(values.mock || values['base-url']);
    const env = ai ? await makeEngine() : { engine: plainEngine(), close: async () => {} };
    try {
      for (const f of files) {
        const info = await env.engine.cards.inspect(f);
        if (info.kind === 'card') {
          console.log(`角色卡「${info.name}」（${info.format}，${info.spec}）：${info.greetings.length} 句开场白，世界书 ${info.lore} 条${info.image ? '，带图' : ''}`);
          if (info.hasPrompt) console.log('  卡片自带系统提示词：不会自动用，角色页上可以放进「附加说明」');
        } else console.log(`世界书「${info.name}」：${info.entries} 条`);
      }
      const gen = env.engine.importCards(
        {
          files,
          ...(values.world ? { worldId: values.world } : {}),
          ...(values.title ? { title: values.title } : {}),
          ...(values.user ? { userName: values.user } : {}),
          greeting,
          structure: ai ? 'ai' : 'raw',
          ...(image ? { image } : {}),
        },
        { signal: new AbortController().signal },
      );
      let n = await gen.next();
      for (; !n.done; n = await gen.next()) if (n.value.name) console.log(`… ${n.value.name}${ai ? '（AI 整理中）' : ''}`);
      const r = n.value;
      console.log(`${r.created ? '新建了世界' : '加进了世界'}「${r.world.title}」（id：${r.worldId}）：${r.characterIds.length} 个角色，设定 ${r.lore} 条${r.skipped ? `（${r.skipped} 条重复，跳过）` : ''}${r.structured ? `，AI 整理了 ${r.structured} 张` : ''}`);
      for (const note of r.notes) console.log(`  ! ${note}`);
    } finally {
      await env.close();
    }
    return;
  }
  if (sub === 'export') {
    const worldId = args[0] ?? fail('缺少世界 id');
    const who = args[1] ?? fail('缺少角色（id 或者名字）');
    const format = oneOf(values.format, ['png', 'json'] as const, '--format');
    const lore = oneOf(values.lore, ['all', 'character', 'none'] as const, '--lore');
    const engine = plainEngine();
    try {
      const w = await engine.getWorld(worldId);
      const c = w.characters.find((x) => x.id === who) ?? w.characters.find((x) => x.name === who) ?? fail(`世界里没有「${who}」`);
      const out = path.resolve(values.out ?? `${c.name}.${format ?? (await engine.getSettingsView()).compat.exportFormat}`);
      const r = await engine.cards.exportCard({ worldId, characterId: c.id, file: out, ...(format ? { format } : {}), ...(lore ? { lore } : {}), greeting: false }, new AbortController().signal);
      console.log(`已导出：${r.file}`);
    } finally {
      engine.close();
    }
    return;
  }
  fail('用法：card import <文件...> 或者 card export <世界> <角色>');
}

async function lorebookCommand() {
  const [sub, arg] = rest;
  const engine = plainEngine();
  try {
    if (sub === 'import') {
      const file = path.resolve(arg ?? fail('缺少要导入的世界书文件'));
      const worldId = values.world ?? fail('缺少 --world（并进哪个世界）');
      const r = await engine.importLorebook({ worldId, file });
      console.log(`并进了「${r.world.manifest.title}」：新加 ${r.added} 条${r.skipped ? `，${r.skipped} 条重复，跳过` : ''}`);
      return;
    }
    if (sub === 'export') {
      const worldId = arg ?? fail('缺少世界 id');
      const r = await engine.cards.exportLorebook({ worldId, file: path.resolve(values.out ?? `${worldId}.lorebook.json`) });
      console.log(`已导出：${r.file}（${r.entries} 条）`);
      return;
    }
    fail('用法：lorebook import <文件> --world <世界 id> 或者 lorebook export <世界>');
  } finally {
    engine.close();
  }
}

const TEXT_ENCODINGS = ['utf-8', 'gb18030', 'big5', 'utf-16le', 'utf-16be'] as const;
const SOURCE_KINDS = { novel: '长篇', reference: '设定资料', name: '只有作品名' } as const;

async function sourceCommand() {
  const [sub, ...args] = rest;
  if (sub === 'read') {
    await sourceRead(args[0] ?? fail('缺少原作 id'));
    return;
  }
  if (sub === 'whatif') {
    await whatIfs(args[0] ?? fail('缺少原作 id'));
    return;
  }
  if (sub === 'style' && (values.learn || values.speech)) {
    await styleLearn(args[0] ?? fail('缺少原作 id'));
    return;
  }
  const engine = plainEngine();
  const show = (d: SourceDetail) => {
    const s = d.summary;
    console.log(`「${s.title}」${s.author ? ` ${s.author}` : ''}（id：${s.id}）：${SOURCE_KINDS[s.kind]}，${s.chars} 字，${s.chapters} 章${s.skipped ? `（跳过 ${s.skipped} 章）` : ''}，切成 ${d.chunks.count} 块`);
  };
  try {
    if (sub === 'import') {
      if (!args.length) fail('缺少要导入的文件');
      const encoding = oneOf(values.encoding, TEXT_ENCODINGS, '--encoding');
      const files = args.map((f) => path.resolve(f));
      for (const info of await engine.sources.inspect(files, encoding ? Object.fromEntries(files.map((f) => [f, encoding])) : {})) {
        if (info.error) fail(`「${info.name}」：${info.error}`);
        console.log(
          `${info.name}：${info.format}${info.encoding ? `，${info.encoding}` : ''}，${info.chars} 字，${info.chapters} 章${info.volumes ? `、${info.volumes} 卷` : ''}${info.garbled ? '（看起来像乱码，用 --encoding 换个编码试试）' : ''}`,
        );
      }
      const role = values.reference ? 'reference' : 'story';
      const d = await engine.sources.import({
        ...(values.source ? { sourceId: values.source } : {}),
        ...(values.title ? { title: values.title } : {}),
        ...(values.author ? { author: values.author } : {}),
        ...(values.note ? { note: values.note } : {}),
        files: files.map((file) => ({ file, role, ...(encoding ? { encoding } : {}) })),
      });
      show(d);
      return;
    }
    if (sub === 'name') {
      const title = args.join(' ').trim() || fail('缺少作品名');
      show(await engine.sources.import({ title, ...(values.author ? { author: values.author } : {}), ...(values.note ? { note: values.note } : {}) }));
      return;
    }
    if (sub === 'list') {
      const list = await engine.sources.list();
      if (!list.length) console.log('原作库是空的');
      for (const s of list) console.log(`${s.id}  「${s.title}」${s.author ? ` ${s.author}` : ''}  ${SOURCE_KINDS[s.kind]}  ${s.chars} 字  ${s.chapters} 章`);
      return;
    }
    if (sub === 'show') {
      const d = await engine.sources.get(args[0] ?? fail('缺少原作 id'));
      show(d);
      let volume = '';
      for (const c of d.chapters) {
        if (c.volume && c.volume !== volume) console.log(`  ${(volume = c.volume)}`);
        console.log(`    ${c.skip ? '（跳过）' : ''}${c.title}  ${c.end - c.start} 字${c.role === 'reference' ? '  设定资料' : ''}`);
      }
      return;
    }
    if (sub === 'people') {
      const id = args[0] ?? fail('缺少原作 id');
      const idx = await engine.reader.indexView(id);
      if (!idx.people.length) console.log('还没有人物（先 source read 读一遍）');
      const title = new Map(idx.chapters.map((c) => [c.id, c.title]));
      for (const p of idx.people) {
        console.log(`${p.name}${p.aliases.length ? `（${p.aliases.join('、')}）` : ''}  出现 ${p.mentions} 块${p.first.chapter ? `  从「${title.get(p.first.chapter) ?? ''}」起` : ''}${p.edited ? '  改过' : ''}`);
        if (p.line) console.log(`    ${p.line}`);
      }
      if (idx.review) console.log(`AI 复核：并了 ${idx.review.merges} 处、拆了 ${idx.review.splits} 处${idx.review.stale ? '（人物名单变了，该再复核）' : ''}`);
      return;
    }
    if (sub === 'timeline') {
      const id = args[0] ?? fail('缺少原作 id');
      const idx = await engine.reader.indexView(id);
      const names = new Map(idx.people.map((p) => [p.id, p.name]));
      const title = new Map(idx.chapters.map((c) => [c.id, c.title]));
      let chapter = '';
      for (const e of idx.events.filter((x) => x.weight >= 2)) {
        if (e.chapter !== chapter) console.log(`  ${title.get((chapter = e.chapter)) ?? ''}`);
        const who = e.who.map((w) => names.get(w)).filter(Boolean).join('、');
        console.log(`    ${e.weight === 3 ? '★' : '·'} [${e.id}] ${e.text}${who ? `（${who}）` : ''}${e.fork ? '  ← 岔路口' : ''}`);
      }
      return;
    }
    if (sub === 'style') {
      printSourceStyle(await engine.style.view(args[0] ?? fail('缺少原作 id')));
      return;
    }
    if (sub === 'moment') {
      const id = args[0] ?? fail('缺少原作 id');
      const entry = entryOf();
      const m = await engine.fanfic.moment({ sourceId: id, entry, ...pointOf() });
      const at = m.event ? `「${m.chapter?.title ?? ''}」${m.side === 'before' ? '这件事之前' : '这件事之后'}：${m.event.text}` : entry === 'follow' ? '从开头' : '读到的最后';
      console.log(`${FANFIC_ENTRY_LABELS[entry].name} · ${at}${m.memory ? '（凭 AI 的记忆读的，可能不准）' : ''}`);
      console.log(`之前有 ${m.eventsBefore} 件事、${m.chaptersBefore} 章`);
      for (const p of m.people) {
        const mark = m.defaults.includes(p.id) ? '●' : '○';
        console.log(`  ${mark} ${p.name}  出场 ${p.presence} 章${p.here ? '  在场' : ''}${p.gone ? `  不在了：${p.gone}` : ''}`);
      }
      for (const r of m.relations) console.log(`  ${r.from} → ${r.to}：${r.relation}`);
      console.log('● 是默认带进世界的人物');
      return;
    }
    fail('用法：source import <文件...>、source name <作品名>、source list、source show / read / people / timeline / moment / whatif / style <原作 id>');
  } finally {
    engine.close();
  }
}

function printProfile(p: LearnedStyle['profile']) {
  const QUOTES = { corner: '「」', curly: '“”', straight: '""', mixed: '混着用', none: '几乎没有对话' } as const;
  const POV = { first: '第一人称', second: '第二人称', third: '第三人称' } as const;
  console.log(`文风画像（数了 ${p.chars} 字）：平均句长 ${p.sentence} 字，平均段长 ${p.paragraph} 字，对话占 ${Math.round(p.dialogue * 100)}%，看起来是${POV[p.pov]}，引号 ${QUOTES[p.quotes]}`);
  console.log(`  每千字：省略号 ${p.marks.ellipsis}、破折号 ${p.marks.dash}、感叹号 ${p.marks.exclaim}、问号 ${p.marks.question}${p.verbs.length ? `；说话动词：${p.verbs.join('、')}` : ''}`);
}

function printSourceStyle(v: SourceStyleView) {
  if (v.profile) printProfile(v.profile);
  else console.log('没有正文，没有文风画像');
  if (v.style) {
    console.log(`学到的文风${v.style.stale ? '（原文变了，学的是改之前的）' : ''}：${v.style.description}`);
    for (const [i, s] of v.style.samples.entries()) console.log(`  〔例 ${i + 1}〕${s.text.replace(/\s+/g, ' ').slice(0, 80)}……`);
  } else console.log('还没学文风（source style <id> --learn）');
  const learned = v.people.filter((p) => p.learned);
  for (const p of learned) console.log(`${p.name}${p.stale ? '（台词变了）' : ''}：${p.style}\n  ${p.examples.map((e) => `「${e.text}」`).join(' ')}`);
  if (v.people.length > learned.length) console.log(`还有 ${v.people.length - learned.length} 个人没学说话方式（source style <id> --speech）`);
}

/** 学原作的文风或者说话方式（23.6）。 */
async function styleLearn(id: string) {
  const env = await makeEngine();
  try {
    const signal = new AbortController().signal;
    const progress = (p: { done?: number; total?: number }) => {
      if (p.total) process.stdout.write(`\r  第 ${p.done ?? 0}/${p.total} 批`);
    };
    if (values.learn) await env.engine.style.learnSource({ sourceId: id, what: 'style' }, progress, signal);
    if (values.speech) {
      await env.engine.style.learnSource({ sourceId: id, what: 'speech' }, progress, signal);
      process.stdout.write('\n');
    }
    printSourceStyle(await env.engine.style.view(id));
  } finally {
    await env.close();
  }
}

/** 从一个文件学文风，只打印，不存。 */
async function styleFromFile(file: string) {
  const env = await makeEngine();
  try {
    const r = await env.engine.style.learnStyle({ kind: 'file', path: path.resolve(file) }, () => {}, new AbortController().signal);
    printProfile(r.profile);
    console.log(`文风（${r.pov}）：${r.description}`);
    for (const [i, s] of r.samples.entries()) console.log(`〔例 ${i + 1}〕\n${s}`);
  } finally {
    await env.close();
  }
}

/** 读原作（23.3）：先估一下，然后读，打印进度。 */
async function sourceRead(id: string) {
  const env = await makeEngine();
  const { engine } = env;
  try {
    const d = await engine.sources.get(id);
    const ch = values.until ? (d.chapters.find((c) => c.id === values.until || c.title === values.until) ?? fail(`没有这一章：${values.until}`)) : null;
    const params = {
      sourceId: id,
      ...(ch ? { until: ch.id } : {}),
      ...(values.reread ? { rereadOtherModel: true } : {}),
      ...(values['budget-tokens'] ? { budgetTokens: Number(values['budget-tokens']) } : {}),
    };
    const est = await engine.reader.estimate(params);
    const range = (r: [number, number]) => `${r[0]}～${r[1]}`;
    console.log(`要读 ${est.chunks} 块（${est.chars} 字），调用约 ${est.calls} 次，输入约 ${range(est.input)} token，输出约 ${range(est.output)} token`);
    const started = Date.now();
    await engine.reader.start(params);
    let shown = -1;
    for (;;) {
      const v = await engine.reader.view(id);
      if (v.run && v.run.done !== shown) {
        shown = v.run.done;
        console.log(`  读了 ${v.run.done}/${v.run.total} 块，用了 ${v.run.input + v.run.output} token`);
      }
      if (v.state === 'idle') {
        const last = v.last;
        const END = { done: '读完了', paused: '暂停了', budget: '到了预算，停下了', failed: '读完了，有块没读成', error: '出错停下了' } as const;
        console.log(`${last ? END[last.end] : '读完了'}：一共 ${v.done}/${v.total} 块，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒${last?.message ? `；${last.message}` : ''}`);
        for (const c of v.chunks.filter((x) => x.status === 'failed')) console.log(`  ! ${c.title}：${c.error ?? ''}`);
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    const idx = await engine.reader.indexView(id);
    console.log(`人物 ${idx.people.length} 个，地点 ${idx.places.length} 个，术语 ${idx.terms.length} 个，事件 ${idx.events.length} 件`);
  } finally {
    await env.close();
  }
}

/** 起一个引擎并配好接入点（--mock 时连内置模拟服务）。 */
async function makeEngine() {
  let mock: MockServer | null = null;
  let baseURL = values['base-url'];
  let model = values.model;
  if (values.mock) {
    mock = await startMockServer({ chunkDelayMs: 0 });
    baseURL = mock.baseURL;
    model = 'mock-chat';
  }
  if (!baseURL) fail('缺少 --base-url（或者加 --mock 用模拟服务）');
  if (!model) fail('缺少 --model');
  const dataDir = path.resolve(values['data-dir'] ?? path.join(os.tmpdir(), 'auto-adv-cli'));
  mkdirSync(dataDir, { recursive: true });
  const engine = new Engine({ dataDir, secrets: new MemorySecretStore(), timeoutMs: 180_000 });
  const priced = values['price-in'] || values['price-out'];
  const ep = await engine.saveEndpoint({
    name: 'cli',
    kind: values.mock ? 'openai-compatible' : kindOf(),
    baseURL,
    models: [model],
    currency: 'CNY',
    pricing: priced ? { [model]: { input: Number(values['price-in'] ?? 0), output: Number(values['price-out'] ?? 0) } } : {},
    apiKey: values.key ?? process.env.AUTO_ADV_API_KEY ?? null,
  });
  await engine.setRole('default', { endpointId: ep.id, model });
  if (values.probe) {
    const probe = engine.probe(ep.id, model, { signal: new AbortController().signal });
    for (let n = await probe.next(); !n.done; n = await probe.next()) {
      console.log(`${n.value.ok ? '✓' : '✕'} 探测 ${PROBE_STEP_LABELS[n.value.step]}`);
    }
  }
  return {
    engine,
    dataDir,
    async close() {
      engine.close();
      await mock?.close();
    },
  };
}

function entryOf(): FanficEntry {
  const r = FanficEntry.safeParse(values.entry ?? 'whatif');
  return r.success ? r.data : fail('--entry 只能是 whatif、follow、parallel');
}

function pointOf(): { point?: FanficPoint } {
  if (!values.point) return {};
  return { point: { event: values.point, side: values.before ? 'before' : 'after', text: '', chapter: '', chapterTitle: '', at: -1 } };
}

/** --protagonist：原作人物的名字、none，或者"原创:名字:一句话"。 */
function protagonistOf(idx: SourceIndexView): FanficProtagonist {
  const v = values.protagonist?.trim() ?? 'none';
  if (v === 'none' || !v) return { kind: 'none' };
  const original = /^(?:原创|new)[:：](.*)$/.exec(v);
  if (original) {
    const [name = '', ...desc] = (original[1] ?? '').split(/[:：]/);
    return { kind: 'original', name: name.trim(), description: desc.join('：').trim() };
  }
  const p = idx.people.find((x) => x.name === v || x.aliases.includes(v)) ?? fail(`原作的人物表里没有「${v}」`);
  return { kind: 'canon', person: p.id, name: p.name };
}

/** 命令行参数 → 同人世界的选项（给了 --source 才有）。 */
async function fanficOf(engine: Engine): Promise<FanficInput | undefined> {
  if (!values.source) return undefined;
  const idx = await engine.reader.indexView(values.source);
  const people = values.people
    ? values.people.split(/[,，、]/).map((n) => n.trim()).filter(Boolean).map((n) => (idx.people.find((x) => x.name === n || x.aliases.includes(n)) ?? fail(`原作的人物表里没有「${n}」`)).id)
    : undefined;
  return {
    sourceId: values.source,
    entry: entryOf(),
    ...pointOf(),
    change: values.change ?? '',
    setting: values.setting ?? '',
    protagonist: protagonistOf(idx),
    ...(people ? { people } : {}),
    ...(values.later ? { later: 'director' as const } : {}),
  };
}

/** 让 AI 想几个"如果"（23.5）。 */
async function whatIfs(id: string) {
  const env = await makeEngine();
  try {
    const r = await env.engine.fanfic.whatIfs({ sourceId: id, ...pointOf() }, (n) => process.stdout.write(`\r  收到 ${n} 字`), new AbortController().signal);
    process.stdout.write('\n');
    for (const x of r.ideas) console.log(`· ${x.text}${x.why ? `\n    ${x.why}` : ''}`);
  } finally {
    await env.close();
  }
}

async function createWorld(engine: Engine, seed: string): Promise<string> {
  const started = Date.now();
  // 命令行里不停下来等人看：总是一键。题材预设（内置的或设置里你自己的）填的选项先合进来，和新建世界页一样
  const preset = values.preset ? (await engine.getSettingsView()).presets.find((p) => p.id === values.preset && p.kind === 'genre') : undefined;
  if (values.preset && !preset) throw new Error(`没有这个题材预设：${values.preset}`);
  const fanfic = await fanficOf(engine);
  const gen = engine.createWorld(
    { seed, ...(preset ? { preset: preset.id, options: preset.options } : { options: {} }), mode: 'oneClick', ...(fanfic ? { fanfic } : {}) },
    { signal: new AbortController().signal },
  );
  let worldId = '';
  for (let n = await gen.next(); !n.done; n = await gen.next()) {
    const c = n.value;
    if (c.type === 'world') worldId = c.worldId;
    if (c.type === 'step' && c.state.status !== 'pending') {
      const mark = { running: '…', done: '✓', review: '◇', failed: '✕' }[c.state.status];
      console.log(`${mark} ${c.step}${c.state.error ? `：${c.state.error}` : ''}  (${seconds(Date.now() - started)})`);
    }
  }
  const w = await engine.getWorld(worldId);
  if (w.summary.status !== 'ready') fail('创世没有完成，见上面的错误');
  return worldId;
}

async function genesis() {
  const { engine, dataDir, close } = await makeEngine();
  try {
    const worldId = await createWorld(engine, rest.join(' '));
    const w = await engine.getWorld(worldId);
    console.log(`\n《${w.manifest.title}》${w.manifest.logline}`);
    const f = w.manifest.fanfic;
    if (f) console.log(`  《${f.source.title}》的同人 · ${FANFIC_ENTRY_LABELS[f.entry].name}${f.point ? ` · ${f.point.text}` : ''}`);
    const tag = (m: { origin?: string }) => (m.origin === 'canon' ? '［原作］' : m.origin === 'adapted' ? '［改编］' : '');
    for (const c of w.characters) console.log(`  · ${tag(c._meta)}${c.name}（${c.role}）${c.summary}`);
    console.log(`  地点：${w.locations.map((l) => l.name).join('、')}`);
    console.log(`  设定集：${w.lore.map((l) => l.title).join('、')}`);
    if (w.graph) {
      console.log(`  剧情图：${w.graph.scenes.length} 幕，${w.graph.scenes.filter((s) => s.ending).length} 个结局，${w.variables.length} 个变量`);
      for (const s of w.graph.scenes) {
        const exits = s.exits.map((e) => `${e.to}${e.if ? '*' : ''}`).join(' / ');
        console.log(`  [${s.id}] ${s.title}${s.ending ? `（结局：${s.ending.kind}）` : `：${s.what}${exits ? ` → ${exits}` : ''}`}`);
      }
      if (w.plotCheck && !w.plotCheck.ok) console.log(`  ⚠ 结构检查：${w.plotCheck.errors.map((e) => e.message).join('；')}`);
    }
    if (w.opening) console.log(`\n${w.opening.narration}`);
    const usage = engine.calls.summary();
    console.log(
      `\n— ${usage.calls} 次调用 · 输入 ${usage.inputTokens} · 输出 ${usage.outputTokens}` +
        `${usage.costs.map((x) => ` · 花费 ${x.total.toFixed(4)} ${x.currency}`).join('')}`,
    );
    console.log(`世界文件夹：${path.join(dataDir, 'worlds', worldId)}`);
  } finally {
    await close();
  }
}

/** 无人值守跑观察模式：观众"读"得和生成一样快，跑够 N 拍或被安全阀叫停后打印质量报告。 */
async function observe() {
  const { engine, dataDir, close } = await makeEngine();
  try {
    const worldId = values.world ?? (await createWorld(engine, rest.join(' ')));
    const target = Math.max(1, Number(values.beats ?? 30));
    const started = Date.now();
    const view = await engine.play.start({
      worldId,
      mode: 'observer',
      title: `cli ${new Date().toLocaleString()}`,
      observer: {
        strategy: values.split ? 'split' : 'merged',
        focus: values.ensemble ? 'ensemble' : 'protagonist',
        bufferAhead: 1,
        maxBeatsPerMinute: Number(values.rpm ?? 0),
        ...(values['budget-tokens'] ? { budgetTokens: Number(values['budget-tokens']) } : {}),
      },
    });
    const ref: PlayRef = { worldId, playthroughId: view.playthrough.id };
    const world = await engine.worlds.load(worldId);
    const ac = new AbortController();
    let count = 0;
    let beatStart = Date.now();
    let stopReason: string | null = null;
    let lastError: string | null = null;
    const latencies: number[] = [];

    const printBeat = (e: PathEvent, ms: number) => {
      const b = e.beat;
      const flags = [b?.arc ? '新篇章' : '', b?.card ? `事件卡：${b.card.split('：')[0]}` : '', b?.done?.length ? `完成 ${b.done.length} 个节拍` : '']
        .filter(Boolean)
        .join(' · ');
      console.log(`\n#${count}（${seconds(ms)}）${b?.time ? `［${b.time}］` : ''}${flags ? `［${flags}］` : ''}`);
      console.log(`  导演：${b?.plan ?? ''}`);
      for (const s of e.segments ?? []) console.log(`  ${s.kind === 'line' ? `【${s.name}】` : ''}${s.text}`);
    };

    const finished = new Promise<void>((resolve) => {
      const onSigint = () => {
        stopReason = '手动中止';
        resolve();
      };
      process.once('SIGINT', onSigint);
      void engine.play
        .observerWatch(
          ref,
          (c) => {
            if (c.type === 'beat-start') beatStart = Date.now();
            if (c.type === 'event' && c.event.kind === 'meanwhile') {
              const who = world.characters.find((x) => x.id === c.event.meanwhile?.characterId)?.name ?? '';
              console.log(`\n— 与此同时${who ? ` · ${who}` : ''} —`);
              for (const s of c.event.segments ?? []) console.log(`  ${s.kind === 'line' ? `【${s.name}】` : ''}${s.text}`);
            }
            if (c.type === 'event' && c.event.kind === 'ai') {
              count++;
              latencies.push(Date.now() - beatStart);
              printBeat(c.event, Date.now() - beatStart);
              // 够数了就不再"读"，生成器会停在缓冲上
              if (count >= target) resolve();
              else engine.play.observerRead(ref, c.event.id);
            }
            if (c.type === 'status' && !c.status.running && c.status.stopReason) {
              stopReason = { budget: '达到预算上限', errors: '连续失败', takeover: '接管' }[c.status.stopReason];
              lastError = c.status.lastError;
              resolve();
            }
            if (c.type === 'status' && c.status.activity === 'backoff' && c.status.lastError) {
              console.log(`  ✕ 失败（第 ${c.status.failures} 次）：${c.status.lastError}`);
            }
          },
          ac.signal,
        )
        .finally(() => process.off('SIGINT', onSigint));
    });
    await engine.play.observerControl(ref, 'play');
    await finished;
    await engine.play.observer.halt(ref);
    ac.abort();

    const v = await engine.play.view(ref);
    const r = analyzeRun(world, v.path);
    const records = engine.play.offscreenRecords(ref);
    const off = analyzeOffscreen(world, v.path, records);
    const u = v.playthrough.usage;
    const calls = engine.calls
      .list(100_000)
      .items.filter((c) => c.ts >= started);
    const byTag = new Map<string, { n: number; ms: number; failed: number }>();
    for (const c of calls) {
      const k = c.tag ?? c.role;
      const t = byTag.get(k) ?? { n: 0, ms: 0, failed: 0 };
      t.n++;
      t.ms += c.latencyMs;
      if (c.status === 'error') t.failed++;
      byTag.set(k, t);
    }
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const out = path.resolve(values.out ?? path.join(dataDir, `observe-${new Date().toISOString().replace(/[:.]/g, '-')}.md`));
    writeFileSync(out, runTranscript(world, v.path, records), 'utf8');

    const rows: [string, string][] = [
      ['拍数', `${r.beats}（目标 ${target}）${stopReason ? `，${stopReason}${lastError ? `：${lastError}` : ''}` : ''}`],
      ['用时', `${seconds(Date.now() - started)}，平均每拍 ${seconds(avg(latencies))}，最慢 ${seconds(Math.max(0, ...latencies))}`],
      ['篇幅', `平均每拍 ${r.avgChars} 字`],
      ['重复', `平均相似度 ${r.similarity.avg}，最高 ${r.similarity.max}，超过阈值 ${r.similarity.repeated} 拍`],
      ['停滞', `最长连续 ${r.longestStall} 拍没有推进，抽了 ${r.cards} 张事件卡`],
      [
        '剧情',
        `走过 ${r.plot.scenes} 幕，演到要点 ${r.plot.points}/${r.plot.total}，续写篇章 ${r.plot.arcs} 次，达成结局：${r.plot.endings.join('、') || '无'}，当前幕：${r.plot.currentScene ?? '（走完了）'}${r.time ? `，故事时间：${r.time}` : ''}`,
      ],
      ['场景', `换了 ${r.sceneChanges} 次地点：${r.locations.join('、')}`],
      ['台词', r.speakers.map((s) => `${s.name} ${s.lines}`).join(' · ') || '（无）'],
      ['秘密', `揭开 ${r.reveals} 次；导演被驳回 ${r.rejected} 个动作`],
      [
        '离屏',
        `推演 ${off.runs} 次，写了 ${off.entries} 段，驳回 ${off.rejected} 处；「与此同时」${off.meanwhile} 段；回到场上开口的 ${off.returned} 人次，其中大概提起了不在场时的事 ${off.mentioned} 人次`,
      ],
      [
        '用量',
        `${u.calls} 次调用 · 输入 ${u.inputTokens} · 输出 ${u.outputTokens}${
          Object.keys(u.costs).length ? ` · 花费 ${totalCost(u).toFixed(4)} ${Object.keys(u.costs).join('/')}` : ''
        }`,
      ],
    ];
    console.log('\n— 质量报告 —');
    for (const [k, val] of rows) console.log(`${k.padEnd(4, '　')}  ${val}`);
    for (const [tag, t] of [...byTag.entries()].sort()) {
      console.log(`      ${tag.padEnd(20)} ${String(t.n).padStart(4)} 次  平均 ${seconds(t.ms / t.n)}${t.failed ? `  失败 ${t.failed}` : ''}`);
    }
    console.log(`\n全文记录：${out}`);
    console.log(`世界文件夹：${path.join(dataDir, 'worlds', worldId)}`);
  } finally {
    await close();
  }
}

main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
