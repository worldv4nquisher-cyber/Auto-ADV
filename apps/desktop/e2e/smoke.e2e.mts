/**
 * 端到端冒烟测试：真正启动 Electron 应用，连一个本地模拟的 OpenAI 兼容服务，走一遍完整流程：
 * 添加接入点 → 拉取模型 → 能力探测 → 设置职责路由 → 调试台对话 → 查看调用日志（M0）
 * → 一键创世 → 开始周目 → 对话 → 重抽 / 切换分支 → 存档 → 继续 → 读档（M1）
 * → 观察模式：在 VN 舞台上自动演出（M3 第 4 步）→ 切到文本看法 → 导演指令 → 暂停 → 接管角色 → 交还（M2）→ 回想里有导演指令
 * → 剧情 ADV（生成的世界，每一幕由 AI 演出）：AI 给的选项 → 跑偏 → 自由输入 → 重抽一拍 → 岔路 → 带检定的选项（M3 第 3 步）
 * → 剧情 ADV：导入手写的示例世界 → VN 舞台上快进、自动、点击推进 → 选项和检定 → 存档 → 好结局
 *   → 回到上一个选择走普通结局 → 读档 → 回想（M3 第 2 步）
 * → 素材：配好图像职责 → 素材页里每个地点和剧本里的背景画好 → 重抽 → 改世界的背景尺寸后全部重画 → 换成自己的图
 *   → 剧情 ADV 舞台上换成真背景（M4 第 1 步）
 *   → 每个角色的基础立绘和表情差分画好、抠成透明 → 给一个角色多加一个表情 → 舞台上换成真立绘（M4 第 2 步）
 *   → BGM：内置曲库、音乐模型、本地曲库（M4 第 3 步）→ 图像职责改成自定义接口
 *   → 配音：语音职责、拉取音色表 → 素材页的配音表（试听、换音色锁定、重新分配）→ 舞台上念台词、回想里重播、缓存（M4 第 4 步）
 * → 世界编辑器：改角色（自动加锁）、没保存先问、历史版本、加角色、删地点连引用、关掉自动锁、JSON 视图（M5 第 1 步）
 *   → 整个锁住角色、单独重抽一个角色、重抽一整步（锁住的留下）、过期提示和更新、AI 重写一个字段、改名换掉正文里的旧名字、
 *   找回被换掉的角色、"上游改了以后"的设置（M5 第 2 步）
 * → 剧情图编辑器：剧本预览、剧本写错时标红、双击加一幕、拉线连出口、右键设成结局、出口的条件积木、拖动位置、
 *   保存时手改的字段上锁、AI 重写一幕 / 插一幕 / 加支线、从某一幕试玩、删掉当前幕后周目里选跳到哪、删数值前列出引用（M5 第 3 步）
 * → 设置里的创世 → 向导（停下、重抽、继续、剩下的一口气生成完）带着更多世界选项 → 手动建空世界、让 AI 写一块、
 *   让 AI 加一个角色 → 世界自己的编辑器设置（M5 第 4 步）
 * → 世界花了多少 → 设置里复制内置预设、改 → 新建世界选题材和风格（换题材时手改的留着）、创世的文本用量估算、
 *   把选项存成预设 → 预设导出、导入、删掉（M5 第 5 步）
 * → 设置里的分享 → 世界页导出 .advworld → 首页导入（已经有了，另存为新世界）→ 双击打开再导入（覆盖原来的）（M5 第 6 步）
 * → 命令面板 → 设置里的「角色卡」「剧情」→ 首页导入 SillyTavern 角色卡和世界书建成新世界（AI 整理、图当参考图）
 *   → 编辑器里导入角色卡、改设定集的新字段、导出角色卡 / 世界书 / 所有角色卡、重复的世界书条目跳过、世界自己的剧情设置（M6 第 1 步）
 * → 设置里的「原作」→ 导入 GBK 编码的长篇 txt（换编码看乱码提示）→ 原作页改名、拆开、合并、跳过、改卷名、重新认章节
 *   → 贴一段设定资料接在后面 → 导入 epub → 只写作品名 → 命令面板找到原作 → 删掉一部（M6 第 2 步）
 * → 设置里的读取和合并人物 → 导入一部两卷的小说 → 读取页的预估 → 读（两块同时读）→ 读完：人物（AI 复核并了两个人）、台词跳到原文、
 *   改名 / 合并 / 拆开 / 撤销 → 地点和术语 → 时间线（卷的摘要、岔路口）→ 重读一块 → 原作卡片上"读完了"（M6 第 3 步）
 * → 设置里的例段、例句条数 → 原作的「文风」：画像、学文风、学说话方式 → 编辑器的「从文字学习」「从台词学」→ 世界另设（M6 第 4 步）
 * → 设置里的「同人」→ 原作页「建同人世界」→ 分歧点、那一刻的人物（离开了的不默认带）、AI 想的"如果"、原作人物当主角
 *   → 同人创世（多一步「原作」）→ 概览的同人信息、角色的原作标记和出处、按来历筛、改了变成改编 → 原作前情、后来的发展、
 *   世界设置里给导演参考 → 点出处打开原作 → 导出时不带原作摘录（M6 第 5 步）。
 *
 * 用法：先 `pnpm build`，再 `pnpm e2e`。Linux 无显示环境用 `xvfb-run -a pnpm e2e`。
 * 设置 E2E_SCREENSHOTS=目录 可以保存各步骤截图。
 * 设置 E2E_APP_PATH=打包后的可执行文件 可以测试安装包里的应用（例如 release/win-unpacked/Auto-ADV.exe）。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CardData, parseLorebookJson, readPngCard, writePngCard } from '@auto-adv/compat';
import { ZipReader, ZipWriter } from '@auto-adv/engine/zip';
import { decodePng } from '@auto-adv/providers';
import { encodePng, mockMusic, startMockServer, storyReply } from '@auto-adv/providers/testing';
import { StorySettings } from '@auto-adv/schema';
import { _electron as electron, type Page } from 'playwright-core';

const appDir = path.resolve(import.meta.dirname, '..');
const shotsDir = process.env.E2E_SCREENSHOTS;
const API_KEY = 'sk-e2e-secret-key';

/** 点舞台（避开文本框里的按钮），一直到出现选项、跑偏的提示、选跳到哪一幕的提示或周目结束。 */
async function advUntil(page: Page, what: 'menu' | 'ending' | 'drift' | 'lost', max = 300) {
  const sel = `[data-testid="adv-${what}"]`;
  for (let i = 0; i < max; i++) {
    if (await page.$(sel)) return;
    // AI 在演这一拍：等它演完再点
    if (await page.$('[data-testid="adv-stage"][data-busy="1"]')) {
      await page.waitForSelector('[data-testid="adv-stage"][data-busy="0"]', { timeout: 60_000 });
      continue;
    }
    if (what === 'ending' && (await page.$('[data-testid="adv-menu"]'))) throw new Error('还没到结局就出现了选项');
    await page.click('[data-testid="adv-stage"]', { position: { x: 12, y: 12 } });
    await page.waitForTimeout(15);
  }
  await shot(page, 'zz-adv-stuck');
  const where = await page.textContent('[data-testid="adv-stage"]').catch(() => '');
  throw new Error(`点了 ${max} 次还没有${what === 'menu' ? '出现选项' : what === 'drift' ? '出现跑偏的提示' : what === 'lost' ? '提示选跳到哪一幕' : '到结局'}（舞台上：${where?.slice(0, 200)}）`);
}

async function choose(page: Page, index: number, label: string) {
  const opt = page.locator(`[data-testid="adv-option-${index}"]`);
  assert.match((await opt.textContent()) ?? '', new RegExp(label));
  await page.waitForTimeout(450); // 选项刚弹出时不接受点击（防止连点误选）
  await opt.click();
  await page.waitForSelector('[data-testid="adv-menu"]', { state: 'detached' });
}

async function shot(page: Page, name: string) {
  if (!shotsDir) return;
  // 面板、选项、标题卡都有入场动画：等它们走完再截，截图才看得清（只在要截图时等）
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
}

function step(msg: string) {
  console.log(`▸ ${msg}`);
}

/** 等测试进程这边的条件成立（例如模拟服务收到了请求）。 */
async function until(cond: () => boolean, what: string, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-e2e-'));
/**
 * 离屏模拟（25.3）那一段用：导演前 keep 拍照常让这个角色在场，之后把他从在场名单里拿掉，好让世界推演有人可推。
 * 平时为 null，模拟服务照常回复。
 */
let offscreenDrop: { name: string; keep: number; calls: number } | null = null;
const server = await startMockServer({
  apiKey: API_KEY,
  chunkDelayMs: 15,
  reasoning: '先想一下场景和人物。',
  blockIf: '【拒答测试】',
  reply: (_last, info) => {
    const drop = offscreenDrop;
    if (!drop || info.schemaName !== 'director_plan') return undefined;
    const plan = JSON.parse(storyReply(info) ?? '{}') as { present?: string[] };
    const present = (plan.present ?? []).filter((n) => n !== drop.name);
    plan.present = ++drop.calls <= drop.keep ? [...present, drop.name] : present;
    return JSON.stringify(plan);
  },
});
/** 第二个模拟服务，用 Anthropic 格式接，当备用模型（25.2）。 */
const backupServer = await startMockServer({ apiKey: API_KEY, chunkDelayMs: 5 });
const packaged = process.env.E2E_APP_PATH;
const executablePath = packaged
  ? path.resolve(packaged)
  : ((await import('electron')).default as unknown as string);
const args = [
  ...(packaged ? [] : [path.join(appDir, 'out/main/index.js')]),
  ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
];
console.log(`启动：${packaged ? `打包后的应用 ${executablePath}` : '开发构建 out/'}`);

const app = await electron.launch({
  executablePath,
  args,
  env: { ...process.env, AUTO_ADV_DATA_DIR: dataDir },
  cwd: appDir,
});

/** 出错时截图、打出页面上的提示用。 */
let currentPage: Page | null = null;
const pageErrors: string[] = [];

try {
  const page = await app.firstWindow();
  currentPage = page;
  // 界面里的报错（React 渲染出错、没接住的异常）：失败时打出来
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text().slice(0, 500));
  });
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`.slice(0, 500)));
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.waitForSelector('text=引擎 v');
  step('应用启动，引擎已连接');
  await shot(page, '01-home');

  // ── 添加接入点
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="add-endpoint"]');
  await page.selectOption('[data-testid="preset"]', 'deepseek');
  await page.fill('input[name="name"]', '本地模拟服务');
  await page.fill('input[name="baseURL"]', server.baseURL);
  await page.fill('input[name="apiKey"]', API_KEY);
  await page.click('[data-testid="fetch-models"]');
  await page.click('button:has-text("＋ mock-chat")');
  await page.fill('input[placeholder="0"] >> nth=0', '2');
  await page.fill('input[placeholder="0"] >> nth=1', '8');
  await shot(page, '02-endpoint-editor');
  await page.click('[data-testid="save-endpoint"]');
  await page.waitForSelector('text=已保存密钥');
  step('接入点已保存');

  // ── 能力探测
  await page.click('[data-testid="probe-mock-chat"]');
  await page.waitForSelector('text=重新探测', { timeout: 20_000 });
  await page.waitForSelector('text=✓ 工具调用');
  step('能力探测完成');
  await shot(page, '03-endpoints');

  // ── 职责路由
  await page.click('button:has-text("职责路由")');
  const endpointId = await page.$eval(
    '[data-testid="role-endpoint-default"] option:nth-child(2)',
    (o) => (o as HTMLOptionElement).value,
  );
  await page.selectOption('[data-testid="role-endpoint-default"]', endpointId);
  await page.click('[data-testid="role-save-default"]');
  await page.waitForSelector('text=已保存「默认」');
  step('默认职责已设置');
  await shot(page, '04-roles');

  // ── 调试台
  await page.click('[data-nav="playground"]');
  await page.fill('[data-testid="pg-input"]', '写一段雨夜车站重逢的开场');
  await page.click('[data-testid="pg-send"]');
  await page.waitForSelector('[data-testid="pg-meta"]', { timeout: 20_000 });
  const reply = await page.textContent('[data-testid="pg-assistant"]');
  assert.ok(reply?.includes('雨夜车站'), `回复里应包含用户输入，实际：${reply}`);
  const meta = await page.textContent('[data-testid="pg-meta"]');
  assert.ok(meta?.includes('¥'), `应显示人民币花费，实际：${meta}`);
  step(`调试台对话成功：${meta}`);
  await shot(page, '05-playground');

  // ── 调用日志
  await page.click('[data-nav="logs"]');
  await page.waitForSelector('[data-testid="logs-table"]');
  const rows = await page.$$('[data-testid="logs-table"] tbody tr');
  assert.equal(rows.length, 6, '应有 5 条探测记录 + 1 条对话记录');
  await rows[0]?.click();
  await page.waitForSelector('[data-testid="log-detail"] >> text=请求');
  const detailText = (await page.textContent('[data-testid="log-detail"]')) ?? '';
  assert.ok(!detailText.includes(API_KEY), '日志里不能出现 API Key');
  step('调用日志正常，且不含密钥');
  await shot(page, '06-logs');

  // ── 密钥不进设置文件
  const settingsFile = await readFile(path.join(dataDir, 'settings.json'), 'utf8');
  assert.ok(!settingsFile.includes(API_KEY), 'settings.json 里不能出现 API Key');
  const secretsFile = await readFile(path.join(dataDir, 'secrets.json'), 'utf8');
  const encrypted = !secretsFile.includes(API_KEY);
  step(`密钥保存方式：${encrypted ? '系统加密' : '明文（当前系统不支持加密）'}`);
  if (process.platform === 'win32') assert.ok(encrypted, 'Windows 上密钥必须加密保存');

  // ── Anthropic 格式的接入点，当「默认」职责的备用模型（25.2）
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("模型接入")');
  await page.click('[data-testid="add-endpoint"]');
  await page.selectOption('[data-testid="preset"]', 'anthropic');
  assert.equal(await page.inputValue('[data-testid="endpoint-kind"]'), 'anthropic');
  await page.waitForSelector('[data-testid="endpoint-prompt-cache"][aria-checked="true"]');
  await page.fill('input[name="name"]', '备用 Anthropic');
  await page.fill('input[name="baseURL"]', `${backupServer.rootURL}/v1/messages`);
  await page.fill('input[name="apiKey"]', API_KEY);
  await page.click('[data-testid="fetch-models"]');
  await page.click('button:has-text("＋ mock-chat")');
  await page.waitForSelector('text=缓存写入');
  await page.click('[data-testid="save-endpoint"]');
  await page.waitForSelector('text=Anthropic 格式');
  const savedAnthropic = (await page.textContent('body')) ?? '';
  assert.ok(savedAnthropic.includes(backupServer.rootURL) && !savedAnthropic.includes(`${backupServer.rootURL}/v1/messages`), '地址应去掉 /v1/messages');
  await page.click('button:has-text("职责路由")');
  await page.click('[data-testid="role-more-default"]');
  assert.ok((await page.textContent('[data-testid="role-effort-default"]'))?.includes('默认（不发）'), 'OpenAI 兼容格式默认不发思考强度');
  const backupId = await page.$eval('[data-testid="role-fallback-endpoint-default"] option:nth-child(3)', (o) => (o as HTMLOptionElement).value);
  await page.selectOption('[data-testid="role-fallback-endpoint-default"]', backupId);
  await page.click('[data-testid="role-save-default"]');
  await page.waitForSelector('text=已保存「默认」');
  await page.click('[data-testid="role-more-default"]');
  await page.waitForSelector('[data-testid="role-row-default"] >> text=备用：mock-chat');
  await shot(page, '06b-fallback-role');

  // 主模型被内容审查拦下：这一次换备用模型，调试台显示的是备用的接入点
  await page.click('[data-nav="playground"]');
  await page.fill('[data-testid="pg-input"]', '【拒答测试】写一段雨夜');
  await page.click('[data-testid="pg-send"]');
  await page.waitForSelector('[data-testid="pg-meta"] >> text=备用 Anthropic', { timeout: 20_000 });
  assert.equal(backupServer.requestMeta[0]?.format, 'anthropic');
  await page.click('[data-nav="logs"]');
  await page.waitForSelector('[data-testid="logs-table"] [data-testid="call-fallback"]');
  step('Anthropic 格式的接入点当备用模型：主模型被拦下后自动换备用，日志里标着「备用」');

  // ── 一键创世
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="new-world"]');
  await page.fill('[data-testid="seed"]', '雾中的灯塔');
  await page.click('button:has-text("悬疑推理")');
  await shot(page, '07-create-world');
  await page.click('[data-testid="create-world"]');
  await page.waitForSelector('[data-testid="genesis-steps"]');
  await page.waitForSelector('[data-step="worldview"][data-status="running"], [data-step="worldview"][data-status="done"]', {
    timeout: 30_000,
  });
  await shot(page, '08-genesis-running');
  await page.waitForSelector('[data-step="opening"][data-status="done"]', { timeout: 60_000 });
  assert.equal(await page.getAttribute('[data-step="plot"]', 'data-status'), 'done');
  await page.waitForSelector('[data-testid="start-play"]:not([disabled])');
  await page.waitForSelector('text=雾港谜灯');
  step('一键创世完成：雾港谜灯');
  await page.click('[data-testid="tab-characters"]');
  await page.waitForSelector('text=主角（你）');
  await shot(page, '09-world-characters');
  await page.click('[data-testid="tab-plot"]');
  await page.waitForSelector('[data-node="sc_01"]');
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=检查通过');
  await shot(page, '09b-world-plot');
  await page.click('button:has-text("概览")');

  // ── 游玩：对话、重抽、分支
  await page.click('[data-testid="start-play"]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="play-event"][data-kind="opening"]');
  await page.fill('[data-testid="play-input"]', '灯塔是谁点亮的？');
  await page.click('[data-testid="play-send"]');
  await page.waitForSelector('[data-testid="play-event"][data-kind="ai"]', { timeout: 30_000 });
  await page.waitForSelector('[data-testid="play-streaming"]', { state: 'detached' });
  const replyText = (await page.textContent('[data-testid="play-event"][data-kind="ai"]')) ?? '';
  assert.ok(replyText.includes('灯塔是谁点亮的？'), `回复应回应玩家，实际：${replyText}`);
  step('对话成功');

  await page.hover('[data-testid="play-event"][data-kind="ai"]');
  await page.click('[data-testid="regenerate"]');
  await page.waitForSelector('[data-testid="pager-label"]:has-text("2/2")', { timeout: 30_000 });
  await page.click('[data-testid="pager-prev"]');
  await page.waitForSelector('[data-testid="pager-label"]:has-text("1/2")');
  step('重抽出新分支，并能切回原来的回复');

  // ── 存档 → 继续 → 读档
  await page.click('[data-testid="save-slot"]');
  await page.waitForSelector('[data-testid="save"]');
  await page.click('[data-testid="play-send"]'); // 输入为空 = 继续
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="play-event"][data-kind="ai"]').length === 2,
    undefined,
    { timeout: 30_000 },
  );
  await page.waitForSelector('[data-testid="play-streaming"]', { state: 'detached' });
  await shot(page, '10-play');
  await page.click('[data-testid="load-save"]');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="play-event"][data-kind="ai"]').length === 1,
  );
  step('存档、继续、读档正常');

  // ── 观察模式：AI 自己演
  await page.click('button:has-text("‹ 雾港谜灯")');
  await page.click('[data-testid="start-play"]');
  await page.click('[data-testid="mode-observer"]');
  await shot(page, '11-start-observer');
  await page.click('[data-testid="start-confirm"]');
  // 默认是舞台看法：开场停在最后一句上，上面盖着"开始自动演出"
  await page.waitForSelector('[data-testid="observe-stage"]');
  await page.waitForSelector('[data-testid="observe-stopped"]');
  await page.waitForSelector('[data-testid="observe-bg"]');
  await page.selectOption('[data-testid="observe-speed"]', '1');
  await page.click('[data-testid="observe-play"]');
  // 新的一拍在舞台上播：标题卡、立绘、名字牌和逐字显示的台词
  await page.waitForSelector('[data-testid="observe-card"]', { timeout: 60_000 });
  await page.waitForSelector('[data-testid="observe-name"]', { timeout: 60_000 });
  assert.ok((await page.$$('[data-testid="observe-sprite"]')).length >= 1, '舞台上应该有立绘');
  await shot(page, '11b-observer-stage');
  step('观察模式在 VN 舞台上自动演出（标题卡、立绘、台词）');

  // 切到文本看法：接着从舞台播到的地方往下，像视觉小说一样逐字播放
  await page.click('[data-testid="observe-view-text"]');
  await page.waitForSelector('[data-testid="observe-current"]', { timeout: 60_000 });
  await shot(page, '11c-observer-typing');
  await page.selectOption('[data-testid="observe-speed"]', '0'); // 即时，不等打字
  const aiCount = () => page.$$eval('[data-testid="play-event"][data-kind="ai"]', (els) => els.length);
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="play-event"][data-kind="ai"]').length >= 2,
    undefined,
    { timeout: 60_000 },
  );
  const plotText = (await page.textContent('[data-testid="observe-plot"]')) ?? '';
  assert.match(plotText, /✓|走过 [2-9] 幕/, `剧情进度应该在推进：${plotText}`);
  step('观察模式自动演出，按剧情图一幕一幕推进');

  await page.fill('[data-testid="observe-input"]', '让白鸦突然出现');
  await page.click('[data-testid="observe-send"]');
  await page.waitForSelector('[data-testid="play-event"][data-kind="directive"]', { timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const kinds = [...document.querySelectorAll('[data-testid="play-event"]')].map((e) => e.getAttribute('data-kind'));
      return kinds.lastIndexOf('ai') > kinds.indexOf('directive');
    },
    undefined,
    { timeout: 60_000 },
  );
  step('导演指令写进故事，之后继续演出');
  await shot(page, '12-observer');

  await page.click('[data-testid="observe-toggle"]');
  await page.waitForSelector('[data-testid="observe-status"][data-activity="idle"]', { timeout: 30_000 });
  step('暂停自动演出');

  await page.click('[data-testid="takeover"] >> nth=1');
  await page.waitForSelector('[data-testid="handback"]');
  const before = await aiCount();
  await page.fill('[data-testid="observe-input"]', '其实我一直在等你回来');
  await page.click('[data-testid="observe-send"]');
  await page.waitForSelector('[data-testid="play-event"][data-kind="player"] >> text=其实我一直在等你回来', {
    timeout: 30_000,
  });
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="play-event"][data-kind="ai"]').length > n, before, {
    timeout: 30_000,
  });
  await shot(page, '13-takeover');
  await page.click('[data-testid="handback"]');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="play-event"][data-kind="ai"]').length > n + 1, before, {
    timeout: 60_000,
  });
  await page.click('[data-testid="observe-toggle"]');
  step('接管角色说话，交还后继续自动演出');

  // 回到舞台看法：回想里有导演指令和刚才以角色身份说的话
  await page.click('[data-testid="observe-view-stage"]');
  await page.waitForSelector('[data-testid="observe-stage"]');
  await page.click('[data-testid="observe-backlog"]');
  await page.waitForSelector('[data-testid="observe-backlog-note"] >> text=让白鸦突然出现');
  await page.waitForSelector('[data-testid="observe-backlog-panel"] >> text=其实我一直在等你回来');
  await shot(page, '13a-observer-backlog');
  await page.click('[data-testid="observe-panel-close"]');
  step('舞台的回想里有导演指令和接管时说的话');

  // ── 剧情 ADV：生成的世界没有手写剧本，每一幕由 AI 演出
  await page.click('button:has-text("‹ 雾港谜灯")');
  await page.click('[data-testid="start-play"]');
  await page.click('[data-testid="mode-adv"]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await advUntil(page, 'menu');
  const aiMenu = (await page.textContent('[data-testid="adv-menu"]')) ?? '';
  assert.match(aiMenu, /仔细观察四周.*难度 12/, `AI 应该给出带检定的选项：${aiMenu}`);
  await shot(page, '13b-adv-ai-menu');
  step('剧情 ADV：AI 演出第一幕，给出选项');

  // 跑偏：连续两拍离开这一幕要讲的事，停下来问玩家（模拟导演看到"跑题"就报告偏离）
  for (const [text, until] of [
    ['跑题：先去码头边的酒馆坐坐', 'menu'],
    ['跑题：再要一杯热茶', 'drift'],
  ] as const) {
    await page.fill('[data-testid="adv-input"] input', text);
    await page.press('[data-testid="adv-input"] input', 'Enter');
    await page.waitForSelector(`[data-testid="adv-text"] >> text=你决定：${text}`, { timeout: 60_000 });
    await advUntil(page, until);
  }
  assert.match((await page.textContent('[data-testid="adv-drift"]')) ?? '', /离开了「归乡」要讲的事[\s\S]*拉回来[\s\S]*就这样走[\s\S]*暂停剧情图[\s\S]*不用管/);
  assert.equal(await page.$('[data-testid="adv-menu"]'), null, '跑偏的提示先于选项');
  await shot(page, '13b2-adv-drift');
  await page.click('[data-testid="adv-drift-pause"]');
  await page.waitForSelector('[data-testid="adv-paused"]');
  await page.waitForSelector('[data-testid="adv-menu"]');
  await page.click('[data-testid="adv-resume"]');
  await page.waitForSelector('[data-testid="adv-paused"]', { state: 'detached' });
  await page.click('[data-testid="adv-backlog"]');
  assert.match((await page.textContent('[data-testid="adv-backlog-panel"]')) ?? '', /暂停剧情图[\s\S]*恢复剧情图/);
  await page.click('[data-testid="adv-panel-close"]');
  step('跑偏时停下来问玩家；暂停剧情图、再恢复');

  await page.fill('[data-testid="adv-input"] input', '问她那晚看到了什么');
  await page.press('[data-testid="adv-input"] input', 'Enter');
  await page.waitForSelector('[data-testid="adv-text"] >> text=你决定：问她那晚看到了什么', { timeout: 60_000 });
  await advUntil(page, 'menu');
  assert.match((await page.textContent('[data-testid="adv-menu"]')) ?? '', /接下来去哪里/);
  step('自由输入行动，演完这一幕后在岔路停下');

  // 重抽 AI 演的这一拍：在同一个位置重新演，从新的一拍开头播
  assert.doesNotMatch((await page.textContent('[data-testid="adv-text"]')) ?? '', /你决定：问她那晚看到了什么/);
  await page.click('[data-testid="adv-regenerate"]');
  await page.waitForSelector('[data-testid="adv-text"] >> text=你决定：问她那晚看到了什么', { timeout: 60_000 });
  await advUntil(page, 'menu');
  assert.match((await page.textContent('[data-testid="adv-menu"]')) ?? '', /接下来去哪里/);
  step('重抽 AI 演的一拍，从新的一拍开头重新播');

  await choose(page, 0, '一起去灯塔');
  await page.waitForSelector('[data-testid="adv-card"] >> text=同行', { timeout: 60_000 });
  await advUntil(page, 'menu');
  await choose(page, 1, '仔细观察四周');
  await page.waitForSelector('[data-testid="adv-check"] >> text=仔细观察四周', { timeout: 60_000 });
  await shot(page, '13c-adv-ai-check');
  step('岔路由玩家选；AI 给的选项也能掷骰检定');
  await page.click('[data-testid="adv-exit"]');

  // ── 世界文件夹
  const worlds = await readdir(path.join(dataDir, 'worlds'));
  assert.equal(worlds.length, 1);
  const worldJson = JSON.parse(await readFile(path.join(dataDir, 'worlds', worlds[0] as string, 'world.json'), 'utf8'));
  assert.equal(worldJson.status, 'ready');
  step(`世界文件夹已写入：worlds/${worlds[0]}`);

  // ── 剧情 ADV：导入手写的示例世界（系统的选文件夹对话框换成直接返回示例目录）
  const example = path.resolve(appDir, '../../examples/worlds/old_library');
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as unknown as typeof dialog.showOpenDialog;
  }, example);
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="import-world-folder"]');
  await page.waitForSelector('text=已导入「旧书库的约定」');
  await page.click('[data-testid="tab-plot"]');
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=检查通过');
  await shot(page, '14-adv-world');
  await page.click('[data-testid="start-play"]');
  // 没有开场的手写世界只能玩剧情 ADV，默认就选中了
  await page.waitForSelector('[data-testid="mode-chat"][disabled]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await page.waitForSelector('[data-testid="adv-card"] >> text=图书馆的偶遇');
  await shot(page, '15-adv-title-card');
  step('导入示例世界，开始剧情 ADV 周目（标题卡）');

  // 自动播放：不点也会往下走
  await page.click('[data-testid="adv-auto"]');
  await page.waitForFunction(() => Number(document.querySelector('[data-testid="adv-stage"]')?.getAttribute('data-step')) >= 2, undefined, {
    timeout: 20_000,
  });
  await page.click('[data-testid="adv-auto"]');
  await page.waitForSelector('[data-testid="adv-sprite"][data-char="char_lin"][data-x="50"]');
  await shot(page, '16-adv-stage');
  // 快进：一直播到选项停下
  await page.click('[data-testid="adv-skip"]');
  await page.waitForSelector('[data-testid="adv-menu"]', { timeout: 20_000 });
  assert.equal(await page.textContent('[data-testid="adv-name"]'), '林夕');
  await shot(page, '17-adv-menu');
  step('自动播放、快进到第一个选项');

  await choose(page, 1, '随便看看');
  await advUntil(page, 'menu');
  assert.match((await page.textContent('[data-testid="adv-menu"]')) ?? '', /接下来去哪里/);
  await choose(page, 0, '一起去旧书库');
  await advUntil(page, 'menu');
  assert.match((await page.textContent('[data-testid="adv-scene"]')) ?? '', /旧书库的门/);
  await page.waitForSelector('[data-testid="adv-sprite"][data-char="char_lin"][data-x="28"]');
  assert.match((await page.textContent('[data-testid="adv-option-0"]')) ?? '', /难度 12/);
  // 存档：记住舞台播到哪一句
  await page.click('[data-testid="adv-save"]');
  await page.fill('[data-testid="adv-save-name"]', '门前');
  await page.click('[data-testid="adv-save-confirm"]');
  await page.waitForSelector('[data-testid="adv-save-slot"] >> text=旧书库的门');
  await shot(page, '18-adv-save');
  await page.click('[data-testid="adv-panel-close"]');
  step('换幕、立绘站位、带检定的选项，存档');

  await choose(page, 1, '去找管理员老周借钥匙');
  await advUntil(page, 'menu');
  await choose(page, 0, '把字条念给她听');
  await advUntil(page, 'menu');
  await shot(page, '19-adv-fork');
  await choose(page, 0, '陪她去海堤找姐姐');
  await page.waitForSelector('[data-testid="adv-cg"]', { timeout: 20_000 });
  await advUntil(page, 'ending');
  assert.equal(await page.textContent('[data-testid="adv-ending-title"]'), '潮汐归来');
  assert.equal(await page.textContent('[data-testid="adv-progress-endings"]'), '1 / 3');
  await shot(page, '20-adv-ending');
  step('手写剧本玩到好结局「潮汐归来」，CG 显示');

  await page.click('[data-testid="adv-ending-rewind"]');
  await page.waitForSelector('[data-testid="adv-menu"]');
  await choose(page, 1, '送她回家');
  await advUntil(page, 'ending');
  assert.equal(await page.textContent('[data-testid="adv-ending-title"]'), '各自的路');
  assert.equal(await page.textContent('[data-testid="adv-progress-endings"]'), '2 / 3');
  await page.click('[data-testid="adv-panel-close"]');
  step('回到上一个选择，走到普通结局，跨周目进度 2 / 3');

  await page.click('[data-testid="adv-load"]');
  await page.click('[data-testid="adv-load-slot"]');
  await page.waitForSelector('[data-testid="adv-menu"]');
  assert.match((await page.textContent('[data-testid="adv-scene"]')) ?? '', /旧书库的门/);
  assert.match((await page.textContent('[data-testid="adv-text"]')) ?? '', /试了一个星期都没打开/);
  await page.click('[data-testid="adv-backlog"]');
  await page.waitForSelector('[data-testid="adv-backlog-panel"] >> text=你选了：随便看看');
  await shot(page, '21-adv-backlog');
  await page.click('[data-testid="adv-panel-close"]');
  step('读档回到门前那一句，回想里有之前的选择');

  // 检定：选"研究门锁的机关"，引擎掷骰，舞台上单独一步显示结果
  await choose(page, 0, '研究门锁的机关');
  await page.waitForSelector('[data-testid="adv-check"] >> text=难度 12', { timeout: 20_000 });
  await shot(page, '22-adv-check');
  step('带检定的选项：舞台显示掷骰结果');

  // 收集：结局和 CG 画廊跨周目累计
  await page.click('[data-testid="adv-exit"]');
  await page.click('button:has-text("收集")');
  await page.waitForSelector('[data-testid="collection"]');
  assert.equal(await page.textContent('[data-testid="collection-endings"]'), '达成 2 / 3');
  assert.equal(await page.textContent('[data-testid="collection-cgs"]'), '1 / 2');
  assert.equal((await page.$$('[data-testid="collection-cg-locked"]')).length, 1);
  await page.click('[data-testid="collection-cg"]');
  await page.waitForSelector('[data-testid="collection-cg-view"] >> text=潮汐归来');
  await shot(page, '23-collection-cg');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="collection-cg-view"]', { state: 'detached' });
  await shot(page, '24-collection');
  step('收集：结局 2 / 3，CG 画廊里能看已经解锁的 CG');

  // ── 素材（M4 第 1、2 步）：没配图像模型时用占位图；配好以后每个地点画一张背景，
  // 手写剧本里自己起名的背景（不是地点 id 的）也各画一张：3 个地点 + 5 张剧本背景；
  // 每个角色一张基础立绘加表情差分：沈默、林夕是主要角色各 6 张，老周是其他角色 3 张，一共 8 + 15 张；
  // 剧本里的 2 张 CG（第 5 步）拿林夕的基础立绘当参考图改图
  // 只数这个世界的请求（前面生成的世界打开过，配好图像模型后它也会开始画）
  const isCg = (r: Record<string, unknown>) => String(r.prompt).includes('事件 CG');
  const libImages = () => server.imageRequests.filter((r) => /旧书库|阅览室|海堤|书中人/.test(String(r.prompt)) && !isCg(r));
  const libSprites = () => server.imageRequests.filter((r) => /志愿者工牌|一本旧书|铜钥匙/.test(String(r.prompt)) && !isCg(r));
  const libCgs = () => server.imageRequests.filter((r) => isCg(r) && /潮水漫过了堤岸|文字组成的海/.test(String(r.prompt)));
  await page.click('[data-testid="tab-assets"]');
  await page.waitForSelector('[data-testid="assets-needs-model"]');
  assert.equal(await page.textContent('[data-testid="assets-progress"]'), '素材 0 / 25');
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("职责路由")');
  await page.selectOption('[data-testid="role-endpoint-image"]', endpointId);
  await page.fill('[data-testid="role-model-image"]', 'mock-image');
  await page.click('[data-testid="role-save-image"]');
  await page.waitForSelector('text=已保存「图像」');
  await page.click('[data-testid="tab-assets"]');
  await page.waitForSelector('[data-testid="asset-settings-global"] [data-testid="asset-template-background"]');
  await page.waitForSelector('[data-testid="asset-settings-global"] [data-testid="asset-expressions"]');
  await shot(page, '25-asset-settings');
  step('设置里配好图像模型；素材的全局设置');

  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.click('[data-testid="tab-assets"]');
  await page.waitForSelector('[data-testid="assets-progress"] >> text=素材 25 / 25', { timeout: 30_000 });
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-testid="asset-image"]')].filter((i) => (i as HTMLImageElement).naturalWidth > 0).length === 25,
  );
  assert.equal(libImages().length, 8);
  // 基础立绘是生成的（提示词里有外貌），表情差分拿基础立绘当参考图改图
  assert.equal(libSprites().length, 3);
  // 剧本里的 CG：拿林夕的基础立绘当参考图
  assert.equal(libCgs().length, 2);
  assert.ok(libCgs().every((r) => r.edit === true));
  assert.equal((await page.$$('[data-testid="asset-character"]')).length, 3);
  assert.equal(await page.locator('[data-testid="asset-character"][data-character="char_zhou"] [data-testid="asset-slot"]').count(), 3);
  assert.equal(await page.locator('[data-testid="asset-review"]').count(), 0);
  await shot(page, '26-assets');
  step('每个地点、剧本里的每张背景，每个角色的立绘和表情差分都画好了，素材页里看得到');

  // 重抽一张：旧的进"之前的图"
  const sea = page.locator('[data-testid="asset-slot"][data-slot="bg/loc_seaside"]');
  await sea.locator('[data-testid="asset-regenerate"]').click();
  await sea.locator('text=之前的图').waitFor();
  await page.waitForSelector('[data-testid="asset-slot"][data-slot="bg/loc_seaside"][data-status="done"]');
  assert.equal(libImages().length, 9);
  // 这个世界的设置：改背景尺寸 → 标成过期，不自动重画 → 点"全部重画"
  await page.click('[data-testid="world-asset-settings-toggle"]');
  await page.fill('[data-testid="asset-size-background"]', '1024x576');
  await page.click('[data-testid="asset-settings-save"]');
  await page.waitForSelector('[data-testid="assets-stale"]');
  assert.equal(libImages().length, 9);
  await page.click('[data-testid="assets-redraw-stale"]');
  await page.waitForSelector('[data-testid="assets-stale"]', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="asset-slot"][data-status="done"]').length === 25);
  assert.deepEqual(
    libImages()
      .slice(9)
      .map((r) => r.size),
    Array(8).fill('1024x576'),
  );
  step('重抽一张；改了这个世界的背景尺寸以后，点"全部重画"才重画');

  // 换成自己的图（系统的选文件对话框换成直接返回一张图）
  const mine = path.join(dataDir, 'mine.png');
  await writeFile(mine, encodePng(32, 18, () => [200, 120, 40, 255]));
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof dialog.showOpenDialog;
  }, mine);
  const reading = page.locator('[data-testid="asset-slot"][data-slot="bg/loc_reading"]');
  await reading.locator('button:has-text("换成自己的图")').click();
  await reading.locator('[data-testid="asset-unlock"]').waitFor();
  await shot(page, '27-assets-upload');
  step('换成自己的图，自动锁定');

  // 立绘：抠成透明的（角上透明，人物身上不透明）
  const linSrc = await page.getAttribute('[data-testid="asset-slot"][data-slot="sprite/char_lin/neutral"] [data-testid="asset-image"]', 'src');
  const linPng = decodePng(await readFile(path.join(dataDir, 'worlds', ...decodeURIComponent(new URL(linSrc ?? '').pathname).split('/').filter(Boolean))));
  const alphaAt = (x: number, y: number) => linPng.data[(y * linPng.width + x) * 4 + 3];
  assert.deepEqual([alphaAt(0, 0), alphaAt(linPng.width >> 1, linPng.height >> 1)], [0, 255], '立绘的角上应该是透明的，人物身上不透明');
  // 给老周单独多加一个"难过"：只画这一张，用基础立绘改图
  const editsBefore = server.imageRequests.filter((r) => r.edit === true).length;
  const zhou = page.locator('[data-testid="asset-character"][data-character="char_zhou"]');
  await zhou.locator('[data-testid="char-expressions-toggle"]').click();
  await zhou.locator('[data-testid="char-expression"][data-expr="sad"]').click();
  await zhou.locator('[data-testid="char-expressions-save"]').click();
  await page.waitForSelector('[data-testid="asset-slot"][data-slot="sprite/char_zhou/sad"][data-status="done"]', { timeout: 20_000 });
  assert.equal(await page.textContent('[data-testid="assets-progress"]'), '素材 26 / 26');
  assert.equal(libSprites().length, 3, '加表情不重画基础立绘');
  assert.ok(server.imageRequests.filter((r) => r.edit === true).length > editsBefore);
  assert.equal(await zhou.locator('text=之前的图').count(), 0, '老周别的立绘不重画');
  await shot(page, '27b-assets-sprites');
  step('立绘抠成透明；给一个角色多加一个表情，只画这一张');

  // ── BGM（M4 第 3 步）：配好音乐模型，每种情绪生成一首；本地曲库排在前面，曲库里有的情绪用曲库
  /** 在页面里用 <audio> 读一下这个地址，返回时长（读不了就报错）。 */
  const audioDuration = (src: string) =>
    page.evaluate(
      (url) =>
        new Promise<number>((resolve, reject) => {
          const a = new Audio(url);
          a.onloadedmetadata = () => resolve(a.duration);
          a.onerror = () => reject(new Error(`读不了 ${url}`));
        }),
      src,
    );
  // 还没配音乐模型、也没有本地曲库：用内置曲库（公有领域乐谱渲染的 Opus）
  await page.waitForSelector('[data-testid="asset-mood"][data-mood="tense"][data-source="builtin"]');
  const builtinSrc = await page.getAttribute('[data-testid="asset-mood"][data-mood="tense"] [data-testid="asset-mood-audio"]', 'src');
  assert.match(builtinSrc ?? '', /^adv-asset:\/\/builtin\/[\w.-]+\.opus$/);
  assert.ok((await audioDuration(builtinSrc ?? '')) > 60, '内置曲库的曲子应该能放');
  await page.click('[data-nav="settings"]');
  // 「关于」里列出内置曲目和授权
  await page.click('button:has-text("关于")');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="about-builtin-track"]').length === 12);
  assert.match((await page.textContent('[data-testid="about-builtin-bgm"]')) ?? '', /公有领域/);
  await page.locator('[data-testid="about-builtin-bgm"]').scrollIntoViewIfNeeded();
  await shot(page, '27b2-about-bgm');
  await page.click('button:has-text("职责路由")');
  await page.selectOption('[data-testid="role-endpoint-music"]', endpointId);
  await page.fill('[data-testid="role-model-music"]', 'mock-music');
  await page.click('[data-testid="role-save-music"]');
  await page.waitForSelector('text=已保存「音乐」');
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.click('[data-testid="tab-assets"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="asset-mood"][data-source="model"]').length === 6, null, { timeout: 20_000 });
  assert.equal(await page.textContent('[data-testid="assets-progress"]'), '素材 32 / 32');
  const generated = await page.getAttribute('[data-testid="asset-mood"][data-mood="daily"] [data-testid="asset-mood-audio"]', 'src');
  assert.ok((await audioDuration(generated ?? '')) > 1, '生成的 BGM 应该能放');

  const lib = path.join(dataDir, 'my-music');
  await mkdir(path.join(lib, '紧张'), { recursive: true });
  await writeFile(path.join(lib, '紧张', '追逐.wav'), mockMusic('追逐', 3));
  await page.click('[data-testid="world-asset-settings-toggle"]');
  await page.fill('[data-testid="asset-bgm-library"]', lib);
  await page.click('[data-testid="asset-settings-save"]');
  await page.waitForSelector('[data-testid="asset-mood"][data-mood="tense"][data-source="library"]');
  const fromLib = await page.getAttribute('[data-testid="asset-mood"][data-mood="tense"] [data-testid="asset-mood-audio"]', 'src');
  assert.match(fromLib ?? '', /^adv-asset:\/\/library\//);
  assert.ok((await audioDuration(fromLib ?? '')) > 2, '本地曲库里的曲子应该能放');
  await page.locator('[data-testid="asset-bgm"]').scrollIntoViewIfNeeded();
  await shot(page, '27c-assets-bgm');
  step('没配音乐时放内置曲库；配好音乐模型，每种情绪生成一首；本地曲库里有的情绪改用曲库');

  // 舞台上换成真背景
  await page.click('[data-testid="playthrough"] >> button:has-text("继续")');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-testid="adv-bg-image"]') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  });
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-testid="adv-sprite-image"]') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  });
  // 手写剧本的 bgm 指令认成情绪（reunion → 温馨），放音乐模型生成的那首
  await page.waitForSelector('[data-testid="stage-bgm"][data-src^="adv-asset://world/"]');
  assert.ok(await page.getAttribute('[data-testid="stage-bgm"]', 'data-mood'));
  await shot(page, '28-adv-real-bg');
  step('剧情 ADV 的舞台上换成了画好的背景和立绘，放着 BGM');
  // 剧场是沉浸的（侧栏收起来了）：先退出舞台再去设置
  await page.click('[data-testid="adv-exit"]');

  // ── 自定义接口（通用 HTTP 适配器）：图像职责改成自定义，从「异步任务」模板开始，测试画一张
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("职责路由")');
  await page.selectOption('[data-testid="role-api-image"]', 'custom');
  await page.waitForSelector('[data-testid="custom-api-image"]');
  // 起点是 OpenAI 风格的模板（和内置接口一样的写法）
  assert.equal(await page.inputValue('[data-testid="custom-image-request-url"]'), '/images/generations');
  await page.click('[data-testid="custom-preset-image-async"]');
  assert.equal(await page.inputValue('[data-testid="custom-image-request-poll-url"]'), '/jobs/{{id}}');
  await page.fill('[data-testid="custom-image-request-url"]', '/jobs?x={{oops}}');
  await page.waitForSelector('[data-testid="custom-problem-image"] >> text={{oops}}');
  await page.fill('[data-testid="custom-image-request-url"]', '/jobs');
  await page.waitForSelector('[data-testid="custom-problem-image"]', { state: 'detached' });
  await page.fill('[data-testid="custom-image-request-poll-interval"]', '0.2');
  const jobsBefore = server.jobRequests.length;
  await page.click('[data-testid="role-test-image"]');
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-testid="role-test-image-image"]') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 20_000 });
  assert.equal(server.jobRequests.length, jobsBefore + 1);
  assert.equal(server.jobRequests.at(-1)?.model, 'mock-image');
  await page.locator('[data-testid="role-image"]').scrollIntoViewIfNeeded();
  await shot(page, '29-custom-api');
  await page.click('[data-testid="role-save-image"]');
  // 存好以后「保存」按钮消失（前面的「已保存」提示可能还在，不能拿它判断）
  await page.waitForSelector('[data-testid="role-save-image"]', { state: 'detached' });
  const saved = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as {
    media: { image?: { api: string; custom?: { request: { url: string; poll?: { intervalSeconds: number } } } } };
  };
  assert.equal(saved.media.image?.api, 'custom');
  assert.equal(saved.media.image?.custom?.request.url, '/jobs');
  assert.equal(saved.media.image?.custom?.request.poll?.intervalSeconds, 0.2);
  // 自定义接口的调用日志里看不到密钥
  for (const f of (await readdir(dataDir)).filter((n) => n.startsWith('logs.db'))) {
    assert.ok(!(await readFile(path.join(dataDir, f))).includes(API_KEY), `调用日志（${f}）里不能有密钥`);
  }
  step('图像职责改成自定义接口：从模板开始改，写错的占位符马上提示，测试画一张，保存');

  // ── 配音（M4 第 4 步）：语音职责用 MiniMax 风格的接口，音色表从服务拉取，试念一句
  const voiceRole = page.locator('[data-testid="role-voice"]');
  await page.selectOption('[data-testid="role-endpoint-voice"]', endpointId);
  await page.fill('[data-testid="role-model-voice"]', 'mock-speech');
  await page.selectOption('[data-testid="role-api-voice"]', 'minimax');
  await page.click('[data-testid="role-voices-toggle"]');
  await page.click('[data-testid="role-voices-fetch"]');
  await page.waitForFunction(() =>
    (document.querySelector('[data-testid="role-voices-text"]') as HTMLTextAreaElement | null)?.value.includes('mock_girl_bright｜明亮少女'),
  );
  const speechBefore = server.speechRequests.length;
  await page.click('[data-testid="role-test-voice"]');
  await voiceRole.locator('[data-testid="role-test-audio"]').waitFor();
  assert.equal(server.speechRequests.length, speechBefore + 1);
  assert.equal(server.speechRequests.at(-1)?.api, 'minimax');
  assert.equal(server.speechRequests.at(-1)?.model, 'mock-speech');
  await voiceRole.scrollIntoViewIfNeeded();
  await shot(page, '30-voice-role');
  await page.click('[data-testid="role-save-voice"]');
  await page.waitForSelector('[data-testid="role-save-voice"]', { state: 'detached' });
  step('语音职责：MiniMax 风格的接口，从服务拉取音色表，试念一句，保存');

  // 素材页的配音表：第一次打开时由文本模型分配音色（女角色用女声，主要角色不重复），主角默认不配
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.click('[data-testid="tab-assets"]');
  const voiceRow = (id: string) => `[data-testid="voice-row"][data-char="${id}"]`;
  await page.waitForSelector(`${voiceRow('char_lin')}[data-voice="mock_girl_bright"]`, { timeout: 30_000 });
  const zhouVoice = await page.getAttribute(voiceRow('char_zhou'), 'data-voice');
  const shenVoice = await page.getAttribute(voiceRow('char_01'), 'data-voice');
  assert.ok(zhouVoice && !zhouVoice.startsWith('mock_girl'), `老周应该是男声，分到的是 ${zhouVoice}`);
  assert.notEqual(shenVoice, 'mock_girl_bright');
  assert.equal(await page.isChecked(`${voiceRow('char_01')} [data-testid="voice-enabled"]`), false, '主角默认不配音');
  assert.equal(await page.isChecked(`${voiceRow('char_lin')} [data-testid="voice-enabled"]`), true);
  // 试听：用这个角色的音色念一句
  const beforePreview = server.speechRequests.length;
  await page.click(`${voiceRow('char_lin')} [data-testid="voice-preview"]`);
  await until(() => server.speechRequests.length === beforePreview + 1, '试听的请求');
  assert.equal((server.speechRequests.at(-1)?.voice_setting as { voice_id?: string } | undefined)?.voice_id, 'mock_girl_bright');
  // 换音色：锁定，重新分配时不会被改掉
  const pick = zhouVoice === 'mock_elder' ? 'mock_man_deep' : 'mock_elder';
  await page.selectOption(`${voiceRow('char_zhou')} [data-testid="voice-select"]`, pick);
  await page.waitForSelector(`${voiceRow('char_zhou')}[data-voice="${pick}"] >> text=🔒`);
  await page.click('[data-testid="voice-recast"]');
  await page.click('[data-testid="voice-recast"]');
  await page.waitForSelector('text=重新分配好了');
  assert.equal(await page.getAttribute(voiceRow('char_zhou'), 'data-voice'), pick);
  const worldDirs = await readdir(path.join(dataDir, 'worlds'));
  const castFile = (
    await Promise.all(
      worldDirs.map((d) =>
        readFile(path.join(dataDir, 'worlds', d, 'assets', 'voices.json'), 'utf8').then(
          (t) => ({ d, t }),
          () => null,
        ),
      ),
    )
  ).find((x) => x?.t.includes('char_zhou'));
  assert.ok(castFile, '配音表应该存在世界的 assets/voices.json 里');
  const cast = JSON.parse(castFile.t) as { characters: Record<string, { voiceId: string; locked: boolean }> };
  assert.deepEqual(cast.characters.char_zhou, { voiceId: pick, locked: true });
  await page.locator('[data-testid="asset-voice"]').scrollIntoViewIfNeeded();
  await shot(page, '31-assets-voice');
  step('素材页的配音表：按性别分配音色、主角默认不配、试听、换音色后锁定、重新分配不改锁定的');

  // 舞台上：读档回到门前林夕那一句，念出来（MiniMax 的 voice_setting 用林夕的音色）
  await page.click('[data-testid="playthrough"] >> button:has-text("继续")');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await page.click('[data-testid="adv-load"]');
  await page.click('[data-testid="adv-load-slot"]');
  await page.waitForSelector('[data-testid="adv-text"] >> text=试了一个星期都没打开');
  await page.waitForSelector('[data-testid="adv-voice"][data-status="playing"], [data-testid="adv-voice"][data-status="ended"]', { state: 'attached', timeout: 20_000 });
  const spoken = server.speechRequests.filter((r) => String(r.text).includes('试了一个星期都没打开'));
  assert.equal(spoken.length, 1, '这一句应该只生成一次');
  assert.equal((spoken[0]?.voice_setting as { voice_id?: string } | undefined)?.voice_id, 'mock_girl_bright');
  await page.waitForSelector('[data-testid="adv-voice-toggle"]');
  await shot(page, '32-adv-voice');
  await page.waitForSelector('[data-testid="adv-voice"][data-status="ended"]', { state: 'attached', timeout: 20_000 });
  // 回想里重播：之前的台词第一次重播时生成，再点一次用缓存
  await page.click('[data-testid="adv-backlog"]');
  const replay = page.locator('[data-testid="adv-backlog-voice"]').first();
  await replay.waitFor();
  const beforeReplay = server.speechRequests.length;
  await replay.click();
  await until(() => server.speechRequests.length === beforeReplay + 1, '回想里重播的请求');
  await page.waitForTimeout(300);
  await replay.click();
  await page.waitForTimeout(500);
  assert.equal(server.speechRequests.length, beforeReplay + 1, '重播同一句不再生成');
  await shot(page, '33-adv-backlog-voice');
  await page.click('[data-testid="adv-panel-close"]');
  // 退出再进来：念过的句子从世界的缓存里拿，不再请求
  await page.click('[data-testid="adv-exit"]');
  await page.click('[data-testid="playthrough"] >> button:has-text("继续")');
  await page.waitForSelector('[data-testid="adv-text"] >> text=试了一个星期都没打开');
  await page.waitForSelector('[data-testid="adv-voice"][data-status="playing"], [data-testid="adv-voice"][data-status="ended"]', { state: 'attached', timeout: 20_000 });
  assert.equal(server.speechRequests.filter((r) => String(r.text).includes('试了一个星期都没打开')).length, 1, '念过的句子用缓存');
  const voiceFiles = await readdir(path.join(dataDir, 'worlds', castFile.d, 'assets', 'voice'));
  assert.ok(voiceFiles.length >= 3, `assets/voice 里应该有念过的句子，现在有 ${voiceFiles.length} 个`);
  // 工具栏的「配音」关掉：这台电脑上不念
  await page.click('[data-testid="adv-voice-toggle"]');
  await page.waitForSelector('[data-testid="adv-voice"][data-status="off"]', { state: 'attached' });
  await page.click('[data-testid="adv-voice-toggle"]');
  step('舞台上念台词（读档后的那一句），回想里能重播，念过的句子存在世界里，工具栏能关掉配音');
  await page.click('[data-testid="adv-exit"]');

  // ── M4 第 5 步：CG、时段背景、临时人物、创世前的用量估算
  // 带参考图的 CG、改光线的时段背景要「改图」：自定义接口勾上改图请求（从 OpenAI 风格的写法开始）
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("职责路由")');
  await page.click('[data-testid="role-template-image"]');
  await page.check('[data-testid="custom-image-edit-toggle"]');
  assert.equal(await page.inputValue('[data-testid="custom-image-edit-url"]'), '/images/edits');
  await page.click('[data-testid="role-save-image"]');
  await page.waitForSelector('[data-testid="role-save-image"]', { state: 'detached' });
  await page.click('[data-testid="tab-assets"]');
  const globalForm = page.locator('[data-testid="asset-settings-global"]');
  await globalForm.locator('[data-testid="asset-tod-variants"]').waitFor();
  await globalForm.locator('[data-testid="asset-extras-silhouette"]').waitFor();
  await globalForm.locator('[data-testid="asset-toggle-cg"]').scrollIntoViewIfNeeded();
  await shot(page, '34-asset-settings-cg');
  step('素材设置里有 CG（每幕、每章最多几张、参考图）、时段背景（时段表）、临时人物');

  // 用量估算是可选的：默认关着，新建世界页上不显示；打开、填上单价（每张图 0.2 元、每一万字语音 2 元）
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="new-world"]');
  await page.waitForSelector('[data-testid="create-world"]');
  await page.waitForTimeout(300);
  assert.equal(await page.$('[data-testid="usage-estimate"]'), null, '估算没打开时不显示');
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-assets"]');
  await globalForm.locator('[data-testid="asset-estimate-enabled"]').check();
  await globalForm.locator('[data-testid="asset-estimate-image"]').fill('0.2');
  await globalForm.locator('[data-testid="asset-estimate-voice"]').fill('2');
  await globalForm.locator('[data-testid="asset-estimate-voice"]').scrollIntoViewIfNeeded();
  await shot(page, '34b-asset-settings-estimate');
  await globalForm.locator('[data-testid="asset-settings-save"]').click();
  await page.waitForSelector('text=已保存素材设置');

  // 新建世界页：按素材设置估算用量（4 个角色 × 3～6 张立绘，加 4～6 张背景），按单价折成钱
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="new-world"]');
  await page.waitForSelector('[data-testid="usage-images"] >> text=开局画 16～30 张');
  assert.match((await page.textContent('[data-testid="usage-cost"]')) ?? '', /开局约 ¥3\.20～¥6\.00/);
  assert.match((await page.textContent('[data-testid="usage-voice"]')) ?? '', /每拍约 70～180 字[\s\S]*每 100 拍约 ¥1\.40～¥3\.60/);
  await shot(page, '35-create-estimate');
  step('用量估算在设置里打开、填上单价以后，新建世界前估算素材用量和花费：开局画多少张、CG 和时段背景、音乐、每拍念多少字');

  // 生成的世界开一个新的剧情 ADV 周目：导演标的 CG 画好就在舞台上出来，回想里能看大图
  await page.click('button:has-text("返回")');
  await page.click('[data-testid="world-card"] >> text=雾港谜灯');
  let fogWorld = '';
  for (const d of await readdir(path.join(dataDir, 'worlds'))) {
    const m = JSON.parse(await readFile(path.join(dataDir, 'worlds', d, 'world.json'), 'utf8')) as { title: string };
    if (m.title === '雾港谜灯') fogWorld = d;
  }
  assert.ok(fogWorld, '找不到雾港谜灯的世界文件夹');
  await page.click('[data-testid="start-play"]');
  await page.click('[data-testid="mode-adv"]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await advUntil(page, 'menu');
  await page.waitForSelector('[data-testid="adv-cg"][data-ready="true"]', { timeout: 60_000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-testid="adv-cg-image"]') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  });
  await shot(page, '36-adv-ai-cg');
  await page.click('[data-testid="adv-backlog"]');
  await page.click('[data-testid="adv-backlog-cg-open"]');
  await page.waitForSelector('[data-testid="adv-cg-view"] >> text=灯塔下的约定');
  await shot(page, '37-adv-backlog-cg');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="adv-cg-view"]', { state: 'detached' });
  await page.click('[data-testid="adv-panel-close"]');
  step('导演标的 CG 画好就在舞台上放出来，回想里能看大图');

  // 临时人物：码头老板开口时剪影上台；故事时间到了夜里换成夜晚的背景；码头老板开口满 3 拍升级成正式角色
  // 不选岔路，一直在这一幕里输入行动（选了会一路演到结局）
  const askOwner = async () => {
    await page.fill('[data-testid="adv-input"] input', '去问码头老板');
    await page.press('[data-testid="adv-input"] input', 'Enter');
    await page.waitForSelector('[data-testid="adv-text"] >> text=你决定：去问码头老板', { timeout: 60_000 });
    await advUntil(page, 'menu');
  };
  await askOwner();
  await page.waitForSelector('[data-testid="adv-text"] >> text=这几天雾大');
  await page.waitForSelector('[data-testid="adv-sprite"][data-char="码头老板"] [data-testid="stage-silhouette"]');
  await shot(page, '38-adv-extra');
  let night = false;
  for (let i = 0; i < 4 && !night; i++) {
    await askOwner();
    night = ((await page.getAttribute('[data-testid="adv-bg"]', 'data-bg')) ?? '').endsWith('@night');
  }
  assert.ok(night, '故事时间到了夜里，背景应该换成夜晚的');
  await page.waitForFunction(
    () => ((document.querySelector('[data-testid="adv-bg-image"]') as HTMLImageElement | null)?.src ?? '').includes('%40night'),
    null,
    { timeout: 30_000 },
  );
  await shot(page, '39-adv-night');
  step('临时人物用剪影上台；故事时间到了夜里，背景换成拿白天那张改出来的夜晚版本');
  // 开口满 3 拍：写进世界成了正式角色，舞台上不再是剪影
  const ownerFile = async () => {
    const dirs = await readdir(path.join(dataDir, 'worlds', fogWorld, 'characters'));
    for (const d of dirs) {
      const c = JSON.parse(await readFile(path.join(dataDir, 'worlds', fogWorld, 'characters', d, 'character.json'), 'utf8')) as { id: string; name: string };
      if (c.name === '码头老板') return c.id;
    }
    return null;
  };
  // 升级在后台写角色卡，等一会儿；还没满 3 拍就再问一次
  const upgraded = async () => {
    for (let i = 0; i < 60; i++) {
      const id = await ownerFile();
      if (id) return id;
      await page.waitForTimeout(50);
    }
    return null;
  };
  let ownerId = await upgraded();
  for (let i = 0; i < 3 && !ownerId; i++) {
    await askOwner();
    ownerId = await upgraded();
  }
  assert.ok(ownerId, '码头老板应该升级成了正式角色');
  await askOwner();
  await page.waitForSelector(`[data-testid="adv-sprite"][data-char="${ownerId}"]`);
  assert.equal(await page.$('[data-testid="stage-silhouette"]'), null);
  step('临时人物开口满 3 拍，升级成正式角色（写进世界），舞台上认得出他');

  // 收集里有导演标的 CG；素材页里有这张 CG 和夜晚的背景
  await page.click('[data-testid="adv-exit"]');
  await page.click('button:has-text("收集")');
  await page.waitForSelector('[data-testid="collection-ai-cg"]');
  await shot(page, '40-collection-ai-cg');
  await page.click('[data-testid="tab-assets"]');
  await page.waitForSelector('[data-testid="asset-slot"][data-slot^="cg/ai_"][data-status="done"]');
  await page.waitForSelector('[data-testid="asset-slot"][data-slot$="@night"][data-status="done"]');
  await page.waitForSelector(`[data-testid="asset-character"][data-character="${ownerId}"]`);
  await page.locator('[data-testid="asset-slot"][data-slot^="cg/ai_"]').first().scrollIntoViewIfNeeded();
  await shot(page, '41-assets-cg');
  step('收集里有导演标的 CG；素材页里有这张 CG、夜晚的背景和升级后的码头老板的立绘');

  // ── M4 第 6 步：本地生图（ComfyUI）。接入点从预设添加（地址换成假的 ComfyUI），图像职责选 ComfyUI
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="add-endpoint"]');
  await page.selectOption('[data-testid="preset"]', 'comfyui');
  assert.equal(await page.inputValue('input[name="baseURL"]'), 'http://127.0.0.1:8188');
  await page.fill('input[name="baseURL"]', server.comfyURL);
  await page.click('[data-testid="save-endpoint"]');
  await page.waitForSelector('text=已保存「ComfyUI（本地生图）」');
  await page.click('button:has-text("职责路由")');
  const comfyId = await page.$eval('[data-testid="role-endpoint-image"] option:last-child', (o) => (o as HTMLOptionElement).value);
  await page.selectOption('[data-testid="role-endpoint-image"]', comfyId);
  await page.selectOption('[data-testid="role-api-image"]', 'comfyui');
  await page.fill('[data-testid="role-model-image"]', '');
  // 读取模型：从 ComfyUI 的 /object_info 读 checkpoint，还没填模型时填第一个
  await page.click('[data-testid="role-comfy-models"]');
  await page.waitForFunction(() => (document.querySelector('[data-testid="role-model-image"]') as HTMLInputElement).value === 'mock-sdxl.safetensors');
  // 工作流：内置的文生图、改图两个；写错的占位符马上提示，恢复内置
  await page.click('[data-testid="role-comfy-workflows"]');
  assert.match(await page.inputValue('[data-testid="comfy-edit"]'), /"LoadImage"[\s\S]*\{\{image\}\}/);
  await page.fill('[data-testid="comfy-generate"]', '{"1": {"class_type": "KSampler", "inputs": {"text": "{{prompt}}", "steps": "{{steps}}"}}}');
  await page.waitForSelector('[data-testid="comfy-problem"] >> text={{steps}}');
  await page.click('[data-testid="comfy-generate-reset"]');
  await page.waitForSelector('[data-testid="comfy-problem"]', { state: 'detached' });
  await page.fill('[data-testid="comfy-pollSeconds"]', '0.1');
  const comfyBefore = server.comfyRequests.length;
  await page.click('[data-testid="role-test-image"]');
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-testid="role-test-image-image"]') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 20_000 });
  assert.equal(server.comfyRequests.length, comfyBefore + 1);
  assert.equal(server.comfyRequests.at(-1)?.model, 'mock-sdxl.safetensors');
  await page.locator('[data-testid="role-image"]').scrollIntoViewIfNeeded();
  await shot(page, '42-comfy-role');
  await page.click('[data-testid="role-save-image"]');
  await page.waitForSelector('[data-testid="role-save-image"]', { state: 'detached' });
  const savedComfy = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as {
    media: { image?: { api: string; model: string; comfy?: { generate: string; pollSeconds: number } } };
  };
  assert.deepEqual(
    { api: savedComfy.media.image?.api, model: savedComfy.media.image?.model, generate: savedComfy.media.image?.comfy?.generate, poll: savedComfy.media.image?.comfy?.pollSeconds },
    { api: 'comfyui', model: 'mock-sdxl.safetensors', generate: '', poll: 0.1 },
  );
  step('图像职责换成本地的 ComfyUI：从预设加接入点、读取模型、看内置的工作流、写错马上提示、测试画一张、保存');

  // 素材页里重抽一张背景、一张表情差分：都走 ComfyUI，表情差分先把基础立绘上传过去再改图
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.click('[data-testid="tab-assets"]');
  for (const slotId of ['bg/loc_seaside', 'sprite/char_lin/smile']) {
    const n = server.comfyRequests.length;
    const target = page.locator(`[data-testid="asset-slot"][data-slot="${slotId}"]`);
    await target.scrollIntoViewIfNeeded();
    await target.locator('[data-testid="asset-regenerate"]').click();
    await until(() => server.comfyRequests.length > n, `ComfyUI 收到 ${slotId} 的工作流`);
    await page.waitForSelector(`[data-testid="asset-slot"][data-slot="${slotId}"][data-status="done"]`, { timeout: 20_000 });
  }
  const [bgReq, smileReq] = server.comfyRequests.slice(-2);
  assert.equal(bgReq?.image, null);
  assert.ok(smileReq?.image && server.comfyUploads.includes(smileReq.image), '表情差分要先上传基础立绘');
  await page.locator('[data-testid="asset-slot"][data-slot="sprite/char_lin/smile"]').scrollIntoViewIfNeeded();
  await shot(page, '43-assets-comfy');
  step('素材页重抽背景和表情差分都走 ComfyUI：背景用文生图工作流，表情差分上传基础立绘后用改图工作流');

  // ── M5 第 1 步：世界编辑器（还在「旧书库的约定」）
  const libDir = path.join(dataDir, 'worlds', 'old_library');
  const libJson = async (rel: string) => JSON.parse(await readFile(path.join(libDir, rel), 'utf8'));
  await page.click('[data-testid="tab-characters"]');
  const linForm = '[data-testid="editing-character:char_lin"]';
  await page.hover('[data-panel="character:char_lin"]');
  await page.click('[data-testid="edit-character:char_lin"]');
  await page.fill(`${linForm} [data-testid="field-summary"]`, '在旧书库里找一本不存在的书。');
  // 改过的字段旁边的锁：保存时会自动锁上
  assert.equal(await page.getAttribute(`${linForm} [data-testid="lock-summary"]`, 'data-state'), 'pending');
  await shot(page, '44-editor-character');
  // 没保存就切标签：先问
  await page.click('[data-testid="tab-locations"]');
  await page.waitForSelector('[data-testid="unsaved-dialog"]');
  await page.click('[data-testid="unsaved-dialog"] >> text=接着改');
  await page.click(`${linForm} [data-testid="save-edit"]`);
  // 等表单关掉（保存完）再看：受控的多行输入框里也有这段文字，光看文字会在保存完之前就对上
  await page.waitForSelector(linForm, { state: 'detached' });
  await page.waitForSelector('[data-panel="character:char_lin"] >> text=在旧书库里找一本不存在的书。');
  assert.deepEqual((await libJson('characters/char_lin/character.json'))._meta.locked, ['summary']);
  await page.hover('[data-panel="character:char_lin"]');
  await page.click('[data-testid="history-character:char_lin"]');
  await page.click('[data-testid="history-item"] >> nth=0');
  await page.waitForSelector('[data-testid="history-dialog"] pre');
  await shot(page, '45-editor-history');
  await page.click('[data-testid="history-dialog"] >> text=关闭');
  step('世界编辑器：改角色的简介，改过的字段自动锁住；没保存就切标签先问；历史里有改之前的版本');

  // 加一个角色：分配 id，填了的字段锁住，素材页里马上有他的立绘槽
  await page.click('[data-testid="add-character"]');
  const newForm = '[data-testid="editing-character-new"]';
  await page.fill(`${newForm} [data-testid="field-name"]`, '守夜人');
  await page.fill(`${newForm} [data-testid="field-summary"]`, '夜里看管旧书库的人');
  await page.click(`${newForm} [data-testid="save-edit"]`);
  await page.waitForSelector('[data-panel="character:char_02"] >> text=守夜人');
  assert.deepEqual((await libJson('characters/char_02/character.json'))._meta.locked, ['name', 'summary']);
  await page.click('[data-testid="tab-assets"]');
  await page.waitForSelector('[data-testid="asset-character"][data-character="char_02"]');
  step('加一个角色「守夜人」：写进世界，素材页里有了他的立绘');

  // 删一个地点：先列出用到它的地方（剧情图的幕），一起去掉
  await page.click('[data-testid="tab-locations"]');
  await page.hover('[data-panel="location:loc_seaside"]');
  await page.click('[data-testid="edit-location:loc_seaside"]');
  await page.click('[data-testid="editing-location:loc_seaside"] [data-testid="delete-entity"]');
  await page.waitForSelector('[data-testid="delete-dialog"] >> text=剧情图');
  await shot(page, '46-editor-delete');
  await page.click('[data-testid="delete-confirm"]');
  await page.waitForSelector('text=已删除「海堤」');
  const outlineAfter = (await libJson('plot/outline.json')) as { scenes: { location?: string }[] };
  assert.ok(!outlineAfter.scenes.some((x) => x.location === 'loc_seaside'), '剧情图里不该再有海堤');
  assert.equal((await readdir(path.join(libDir, '.history', 'locations', 'loc_seaside.json'))).length, 1);
  step('删掉地点「海堤」：列出剧情图里用到它的幕，一起去掉；删掉的文件留在历史里');

  // 设置里关掉自动锁；在 JSON 里改世界的简介，保存后不加锁
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-editor"]');
  await page.uncheck('[data-testid="editor-autolock"]');
  await page.click('[data-testid="editor-settings-save"]');
  await page.waitForSelector('text=已保存编辑器设置');
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).editor.autoLock, false);
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.hover('[data-panel="manifest"]');
  await page.click('[data-testid="edit-manifest"]');
  await page.click('[data-testid="toggle-json"]');
  const manifestJson = JSON.parse(await page.inputValue('[data-testid="json-editor"]')) as Record<string, unknown>;
  await page.fill('[data-testid="json-editor"]', JSON.stringify({ ...manifestJson, logline: '改过的简介' }, null, 2));
  await page.click('[data-testid="save-edit"]');
  await page.waitForSelector('[data-testid="json-editor"]', { state: 'detached' });
  await page.waitForSelector('[data-panel="manifest"] >> text=改过的简介');
  const libManifest = await libJson('world.json');
  assert.equal(libManifest.logline, '改过的简介');
  assert.deepEqual(libManifest.locked, []);
  step('设置里关掉自动锁；在 JSON 里改世界的简介，保存后不加锁');

  // ── M5 第 2 步（回到「雾港谜灯」）：整个锁住一个角色、单独重抽一个角色、重抽角色这一步、
  // 上游改了以后的提示、AI 重写一个字段、改名时把正文里的旧名字换掉、找回被换掉的角色、"上游改了以后"的设置
  const fogDir = path.join(dataDir, 'worlds', fogWorld);
  type FogChar = { id: string; name: string; role: string; summary: string; background: string; _meta: { locked: string[] } };
  const fogChars = async () => {
    const out: FogChar[] = [];
    for (const d of await readdir(path.join(fogDir, 'characters'), { withFileTypes: true })) {
      if (d.isDirectory()) out.push(JSON.parse(await readFile(path.join(fogDir, 'characters', d.name, 'character.json'), 'utf8')) as FogChar);
    }
    return out;
  };
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=雾港谜灯');
  await page.click('[data-testid="tab-characters"]');
  // 周目里升级成正式角色的码头老板不算改了上游：没有过期提示
  assert.equal(await page.$('[data-testid="stale-banner"]'), null);
  const cast0 = await fogChars();
  const fogLin = cast0.find((c) => c.name === '林夕');
  const fogOther = cast0.find((c) => c.role !== 'protagonist' && c.name !== '林夕');
  assert.ok(fogLin && fogOther, '雾港谜灯里要有林夕和另一个配角');
  await page.hover(`[data-panel="character:${fogLin.id}"]`);
  await page.click(`[data-testid="lockall-character:${fogLin.id}"]`);
  await page.waitForSelector(`[data-testid="lockall-character:${fogLin.id}"][data-state="locked"]`, { state: 'attached' });
  assert.deepEqual((await fogChars()).find((c) => c.id === fogLin.id)?._meta.locked, ['*']);
  // 单独重抽另一个角色，写一句要求：id 不变；剧情图、设定集、开场标成过期，世界页上提示
  await page.hover(`[data-panel="character:${fogOther.id}"]`);
  await page.click(`[data-testid="reroll-character:${fogOther.id}"]`);
  await page.fill('[data-testid="reroll-note"]', '更冷淡一点');
  await shot(page, '47-editor-reroll-entity');
  await page.click('[data-testid="reroll-confirm"]');
  await page.waitForSelector(`text=重写好了「${fogOther.name}」`);
  const rerolled = (await fogChars()).find((c) => c.id === fogOther.id);
  assert.ok(rerolled?.summary.includes('重写过的角色'), '重抽的角色没有写回去');
  assert.ok(
    server.requests.some((r) => JSON.stringify(r).includes('world_character') && JSON.stringify(r).includes('更冷淡一点')),
    '重抽的要求没有交给模型',
  );
  await page.waitForSelector('[data-testid="stale-banner"] >> text=剧情图');
  assert.equal(await page.getAttribute('[data-step="plot"]', 'data-stale'), 'true');
  await shot(page, '48-editor-stale');
  await page.click('[data-testid="stale-dismiss"]');
  await page.waitForSelector('[data-testid="stale-banner"]', { state: 'detached' });
  assert.equal(await page.$('[data-step][data-stale]'), null);
  step(`整个锁住林夕；单独重抽「${fogOther.name}」（写了要求，id 不变）；剧情图、设定集、开场标成过期，点「不用了」收起`);

  // 重抽角色这一步（不连带下游）：林夕原样留下，其他角色换成新的（新 id，同名的用回原来的）；下游提示过期，点「更新这几步」
  const linLocked = (await fogChars()).find((c) => c.id === fogLin.id);
  await page.hover('[data-step="cast"]');
  await page.click('[data-testid="reroll-step-cast"]');
  await page.waitForSelector('[data-testid="reroll-step-dialog"]');
  assert.equal(await page.isChecked('[data-testid="reroll-cascade"]'), false);
  await page.click('[data-testid="reroll-confirm"]');
  await page.waitForSelector('[data-testid="stale-banner"]', { timeout: 60_000 });
  const cast1 = await fogChars();
  const linAfter = cast1.find((c) => c.id === fogLin.id);
  assert.equal(linAfter?.name, linLocked?.name);
  assert.equal(linAfter?.summary, linLocked?.summary);
  assert.ok(!cast1.some((c) => c.id === fogOther.id), '没锁的角色应该换成新的');
  assert.ok(!cast1.some((c) => cast0.some((o) => o.id === c.id && o.name !== c.name && c.id !== fogLin.id)), '换上来的角色不能用别人的旧 id');
  assert.equal(cast1.filter((c) => c.role === 'protagonist').length, 1);
  await shot(page, '49-editor-reroll-step');
  await page.click('[data-testid="stale-update"]');
  await page.waitForFunction(
    () => !document.querySelector('[data-step][data-stale]') && document.querySelector('[data-step="opening"]')?.getAttribute('data-status') === 'done',
    undefined,
    { timeout: 120_000 },
  );
  assert.equal(await page.$('[data-testid="stale-banner"]'), null);
  step('重抽「角色」这一步：林夕整个锁着原样留下，其他角色换成新 id 的新角色；点「更新这几步」重写剧情图、设定集、开场');

  // AI 重写主角的经历（写了要求）：只填进表单；顺手改名，保存时问要不要把正文里的旧名字换掉
  const hero = (await fogChars()).find((c) => c.role === 'protagonist');
  assert.ok(hero, '没有主角');
  const heroForm = `[data-testid="editing-character:${hero.id}"]`;
  await page.hover(`[data-panel="character:${hero.id}"]`);
  await page.click(`[data-testid="edit-character:${hero.id}"]`);
  await page.click(`${heroForm} [data-testid="rewrite-background"]`);
  await page.fill('[data-testid="rewrite-note"]', '多写一点童年');
  await page.click('[data-testid="rewrite-go"]');
  await page.waitForFunction(
    (sel) => (document.querySelector(`${sel} [data-testid="field-background"]`) as HTMLTextAreaElement | null)?.value.includes('重写过的'),
    heroForm,
  );
  assert.ok(server.requests.some((r) => JSON.stringify(r).includes('多写一点童年')), '重写的要求没有交给模型');
  const newName = `${hero.name}二`;
  await page.fill(`${heroForm} [data-testid="field-name"]`, newName);
  await page.click(`${heroForm} [data-testid="save-edit"]`);
  await page.waitForSelector('[data-testid="rename-dialog"] [data-testid="rename-hit"]');
  await shot(page, '50-editor-rename');
  await page.click('[data-testid="rename-all"]');
  await page.waitForSelector('[data-testid="rename-dialog"]', { state: 'detached' });
  await page.waitForSelector('[data-toast="ok"] >> text=正文里的旧名字换了');
  const heroAfter = (await fogChars()).find((c) => c.id === hero.id);
  assert.equal(heroAfter?.name, newName);
  assert.ok(heroAfter?.background.includes('重写过的'));
  assert.ok(heroAfter?.summary.includes(newName) && !heroAfter.summary.includes(`${hero.name}，`), '简介里的旧名字没换掉');
  step(`AI 重写主角的经历（写了要求，只填进表单）；改名「${hero.name}」→「${newName}」，正文里的旧名字一起换掉`);

  // 最近删掉的：重抽这一步时被换掉的角色在里面，找回一个（id 没被占，用原来的）
  await page.click('[data-testid="deleted-list"]');
  await page.waitForSelector(`[data-testid="deleted-dialog"] >> text=${rerolled.name}`);
  await shot(page, '51-editor-deleted');
  await page.click(`[data-testid="restore-${fogOther.id}"]`);
  await page.waitForSelector(`text=找回了「${rerolled.name}」`);
  await page.click('[data-testid="deleted-dialog"] >> text=关闭');
  await page.waitForSelector(`[data-panel="character:${fogOther.id}"]`);
  assert.equal((await fogChars()).find((c) => c.id === fogOther.id)?.name, rerolled.name);
  step(`最近删掉的：找回重抽时被换掉的「${rerolled.name}」`);

  // 设置"上游改了以后"选"不管"：不再提示，只在创世步骤上标"过期"
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-editor"]');
  await page.selectOption('[data-testid="editor-downstream"]', 'ignore');
  await page.click('[data-testid="editor-settings-save"]');
  await page.waitForSelector('text=已保存编辑器设置');
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).editor.downstream, 'ignore');
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=雾港谜灯');
  await page.waitForSelector('[data-step="plot"][data-stale="true"]');
  assert.equal(await page.$('[data-testid="stale-banner"]'), null);
  step('设置里"上游改了以后"选"不管"：世界页不提示，创世步骤上标着过期');

  // ── M5 第 3 步：剧情图编辑器（回到「旧书库的约定」）
  // 设置里打开自动锁、新幕最少 3 拍
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-editor"]');
  await page.check('[data-testid="editor-autolock"]');
  await page.fill('[data-testid="editor-scene-min"]', '3');
  await page.click('[data-testid="editor-settings-save"]');
  await page.waitForSelector('text=已保存编辑器设置');
  const edSettings = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).editor;
  assert.equal(edSettings.autoLock, true);
  assert.equal(edSettings.sceneMinBeats, 3);
  type LibScene = {
    id: string;
    title: string;
    minBeats?: number;
    points: { id: string }[];
    exits: { to: string; label: string; if?: unknown }[];
    ending?: { kind: string; text: string };
    _meta?: { locked: string[] };
  };
  const libOutline = async () => (await libJson('plot/outline.json')) as { start: string; scenes: LibScene[] };
  const libScene = async (id: string) => (await libOutline()).scenes.find((x) => x.id === id);
  const nodeBox = async (id: string) => {
    const b = await page.locator(`[data-node="${id}"] rect`).first().boundingBox();
    assert.ok(b, `剧情图上没有 ${id}`);
    return b;
  };
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.click('[data-testid="tab-plot"]');
  await page.waitForSelector('[data-testid="plot-editor"] [data-node="sc_08"]');
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=检查通过');
  await shot(page, '52-plot-editor');

  // 手写剧本：舞台预览一步步播（不调模型）；写错一行，行号和剧情图上的幕标红，改回来就好了
  const callsBefore = server.requests.length;
  await page.click('[data-testid="scene-item-sc_02"]');
  await page.click('[data-testid="scene-page-script"]');
  await page.waitForSelector('[data-testid="script-preview"]');
  const pos0 = await page.textContent('[data-testid="preview-pos"]');
  for (let i = 0; i < 3; i++) await page.click('[data-testid="preview-next"]');
  assert.notEqual(await page.textContent('[data-testid="preview-pos"]'), pos0);
  assert.equal(server.requests.length, callsBefore, '预览不该调模型');
  await shot(page, '53-plot-script-preview');
  const script02 = await page.inputValue('[data-testid="script-text"]');
  await page.fill('[data-testid="script-text"]', `${script02}wobble 不认识的命令\n`);
  await page.waitForSelector('[data-node="sc_02"][data-error="true"]');
  await page.waitForSelector('[data-testid="script-errors"] >> text=看不懂这一行');
  await page.waitForSelector('[data-bad="true"]', { state: 'attached' });
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=个错误');
  await shot(page, '54-plot-script-error');
  await page.fill('[data-testid="script-text"]', script02);
  await page.waitForSelector('[data-node="sc_02"]:not([data-error])');
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=检查通过');
  step('剧情图编辑器：手写剧本在舞台预览里一步步播（不调模型）；写错一行，行号和剧情图上的幕标红');

  // 双击空白处加一幕；从「门外的长夜」拉线连过去，写选项和条件；右键设成结局；拖动位置
  const canvas = await page.locator('[data-testid="plot-canvas"]').boundingBox();
  assert.ok(canvas);
  // 右下角留给提示条（测试里窗口在后台，提示条消失得慢），在左下角加
  await page.mouse.dblclick(canvas.x + 120, canvas.y + canvas.height - 80);
  await page.waitForSelector('[data-testid="scene-side"][data-scene="sc_09"]');
  await page.fill('[data-testid="scene-title"]', '守夜人的巡逻');
  const port = await page.locator('[data-port="sc_04"]').boundingBox();
  assert.ok(port);
  const n9 = await nodeBox('sc_09');
  await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
  await page.mouse.down();
  await page.mouse.move(n9.x + n9.width / 2, n9.y + n9.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('[data-edge="sc_04>sc_09"]', { state: 'attached' });
  await page.waitForSelector('[data-testid="exit-form"]');
  await page.fill('[data-testid="exit-label"]', '跟着守夜人去巡逻');
  await page.fill('[data-testid="exit-when"]', '主角想知道夜里的旧书库是什么样');
  await page.click('[data-testid="exit-cond-add"]');
  await page.fill('[data-testid="exit-cond-b-value"]', '50');
  await page.waitForSelector('[data-testid="exit-cond-text"] >> text=50');
  await shot(page, '55-plot-exit-condition');
  // 填表单时页面可能滚动了：重新量一次
  const n9b = await nodeBox('sc_09');
  await page.mouse.click(n9b.x + n9b.width / 2, n9b.y + n9b.height / 2, { button: 'right' });
  await page.waitForSelector('[data-testid="plot-menu"]');
  await shot(page, '56-plot-menu');
  await page.click('[data-testid="menu-ending"]');
  await page.click('[data-testid="scene-item-sc_09"]');
  await page.fill('[data-testid="scene-ending-text"]', '守夜人把旧书库的钥匙交给了你');
  const n9c = await nodeBox('sc_09');
  await page.mouse.move(n9c.x + 30, n9c.y + 15);
  await page.mouse.down();
  await page.mouse.move(n9c.x + 30, n9c.y - 45, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=检查通过');
  assert.equal(await page.getAttribute('[data-testid="plot-editor"]', 'data-dirty'), 'true');
  await page.click('[data-testid="plot-save"]');
  await page.waitForSelector('text=剧情图已保存');
  const s09 = await libScene('sc_09');
  assert.equal(s09?.title, '守夜人的巡逻');
  assert.equal(s09?.ending?.text, '守夜人把旧书库的钥匙交给了你');
  assert.equal(s09?.minBeats, 3, '新幕的最少拍数要按设置');
  assert.ok(s09?._meta?.locked.includes('title'), '新幕手填的标题要锁住');
  const s04 = await libScene('sc_04');
  const e09 = s04?.exits.find((e) => e.to === 'sc_09') as { label: string; when: string; if?: unknown } | undefined;
  assert.equal(e09?.label, '跟着守夜人去巡逻');
  assert.equal(e09?.when, '主角想知道夜里的旧书库是什么样');
  assert.deepEqual(e09?.if, { gte: ['affinity.char_lin', 50] });
  assert.ok(s04?._meta?.locked.includes('exits'), '改过的出口要锁住');
  const layout = (await libJson('plot/layout.json')) as { scenes: Record<string, { x: number; y: number }> };
  assert.ok(layout.scenes.sc_09, '幕的位置要存下来');
  step('双击加一幕「守夜人的巡逻」，从「门外的长夜」拉线连过去，写了选项和条件，右键设成结局，拖动位置；保存后手改的字段锁住');

  // AI 重写「无名之书」（写了要求）：有手写剧本，要点 id 都留着；保存后模型写的字段不锁
  await page.click('[data-testid="scene-item-sc_03"]');
  await page.click('[data-testid="scene-ai-rewrite"]');
  await page.fill('[data-testid="assist-note"]', '让她在这里第一次说谎');
  await shot(page, '57-plot-assist');
  await page.click('[data-testid="assist-go"]');
  await page.waitForSelector('[data-testid="assist-dialog"]', { state: 'detached', timeout: 60_000 });
  assert.equal(await page.inputValue('[data-testid="scene-title"]'), '无名之书·改');
  const assistReq = server.requests.map((r) => JSON.stringify(r)).find((r) => r.includes('让她在这里第一次说谎'));
  assert.ok(assistReq?.includes('points 也写 2 条'), '有手写剧本的幕要告诉模型要点的条数');
  // 在「图书馆的偶遇」→「旧书库的门」这条路中间插一幕
  await page.click('[data-testid="scene-item-sc_01"]');
  await page.click('[data-testid="scene-page-form"]');
  await page.click('[data-testid="scene-exit-0"]');
  await page.waitForSelector('[data-testid="exit-form"]');
  assert.equal(await page.inputValue('[data-testid="exit-to"]'), 'sc_02');
  await page.click('[data-testid="exit-ai-insert"]');
  await page.click('[data-testid="assist-go"]');
  await page.waitForSelector('[data-testid="assist-dialog"]', { state: 'detached', timeout: 60_000 });
  await page.waitForSelector('[data-edge="sc_01>sc_10"]', { state: 'attached' });
  await page.waitForSelector('[data-edge="sc_10>sc_02"]', { state: 'attached' });
  assert.equal(await page.$('[data-edge="sc_01>sc_02"]'), null);
  // 从「无名之书」加一条支线，回到「各自的路」
  await page.click('[data-testid="scene-item-sc_03"]');
  await page.click('[data-testid="scene-ai-branch"]');
  await page.selectOption('[data-testid="assist-to"]', 'sc_06');
  await page.click('[data-testid="assist-go"]');
  await page.waitForSelector('[data-testid="assist-dialog"]', { state: 'detached', timeout: 60_000 });
  await page.waitForSelector('[data-edge="sc_03>sc_11"]', { state: 'attached' });
  await page.waitForSelector('[data-edge="sc_12>sc_06"]', { state: 'attached' });
  await page.waitForSelector('[data-testid="plot-check-status"] >> text=检查通过');
  await page.evaluate(() => document.querySelector('[data-testid="plot-editor"]')?.scrollIntoView({ block: 'start' }));
  await shot(page, '58-plot-assisted');
  await page.click('[data-testid="plot-save"]');
  await page.waitForSelector('text=剧情图已保存');
  const s03 = await libScene('sc_03');
  assert.equal(s03?.title, '无名之书·改');
  assert.deepEqual(s03?.points.map((x) => x.id).slice(0, 2), ['sc_03_1', 'sc_03_2']);
  assert.ok(!s03?._meta?.locked.includes('title'), 'AI 写的标题不该锁住');
  assert.ok(s03?.exits.some((e) => e.to === 'sc_11'));
  assert.equal((await libScene('sc_01'))?.exits[0]?.to, 'sc_10');
  assert.deepEqual((await libScene('sc_10'))?.exits.map((e) => e.to), ['sc_02']);
  assert.deepEqual((await libScene('sc_12'))?.exits.map((e) => e.to), ['sc_06']);
  assert.ok((await readFile(path.join(libDir, 'plot', 'scenes', 'sc_03.adv'), 'utf8')).includes('sc_03_2'), '手写剧本不动');
  step('AI 重写「无名之书」（手写剧本和要点 id 留着，模型写的字段不锁）、在第一幕后面插一幕、从「无名之书」加一条两幕的支线');

  // 从插进来的那一幕试玩：数值改一下；不进周目列表，结束后回到编辑器的这一幕
  await page.click('[data-testid="tab-overview"]');
  const playsBefore = await page.locator('[data-testid="playthrough"]').count();
  await page.click('[data-testid="tab-plot"]');
  await page.click('[data-testid="scene-item-sc_10"]');
  await page.click('[data-testid="scene-trial"]');
  await page.waitForSelector('[data-testid="trial-dialog"]');
  await page.fill('[data-testid="trial-var-affinity.char_lin"]', '60');
  await shot(page, '59-plot-trial');
  await page.click('[data-testid="trial-start"]');
  await page.waitForSelector('[data-testid="adv-trial"]');
  await page.waitForSelector('[data-testid="adv-stage"]:not([data-busy="1"])', { timeout: 60_000 });
  // 点掉章节标题卡
  await page.click('[data-testid="adv-stage"]', { position: { x: 12, y: 12 } });
  await page.waitForSelector('[data-testid="adv-text"]');
  await page.waitForTimeout(600);
  await shot(page, '60-plot-trial-play');
  await page.click('[data-testid="adv-exit"] >> text=结束试玩');
  await page.waitForSelector('[data-testid="scene-side"][data-scene="sc_10"]');
  await page.click('[data-testid="tab-overview"]');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-testid="playthrough"]').count(), playsBefore, '试玩不该留在周目列表里');
  step('从插进来的一幕试玩（改了林夕的好感）：舞台上标着「试玩」，结束后回到编辑器的这一幕，周目列表里没有它');

  // 开一个普通周目，在第一幕退出；编辑器里删掉第一幕（列出引用，起点换成下一幕）；回到周目里选跳到哪一幕
  await page.click('[data-testid="start-play"]');
  await page.waitForSelector('[data-testid="mode-chat"][disabled]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await page.waitForSelector('[data-testid="adv-text"]');
  await page.click('[data-testid="adv-exit"]');
  await page.click('[data-testid="tab-plot"]');
  await page.click('[data-testid="scene-item-sc_01"]');
  await page.click('[data-testid="scene-delete"]');
  await page.waitForSelector('[data-testid="delete-scene-refs"] >> text=起点');
  await shot(page, '61-plot-delete-scene');
  await page.click('[data-testid="delete-scene-confirm"]');
  await page.waitForSelector('[data-node="sc_01"]', { state: 'detached' });
  await page.click('[data-testid="plot-save"]');
  await page.waitForSelector('text=剧情图已保存');
  assert.equal((await libOutline()).start, 'sc_10');
  await assert.rejects(readFile(path.join(libDir, 'plot', 'scenes', 'sc_01.adv'), 'utf8'), '删掉的幕的剧本文件也要删掉');
  await page.click('[data-testid="tab-overview"]');
  await page.click('[data-testid="playthrough"] >> nth=0 >> button:has-text("继续")');
  // 先重放退出时那一句，点一下才到提示
  await page.waitForSelector('[data-testid="adv-stage"]');
  await advUntil(page, 'lost', 20);
  await shot(page, '62-adv-lost');
  await page.click('[data-testid="adv-lost-sc_10"]');
  await page.waitForSelector('[data-testid="adv-lost"]', { state: 'detached' });
  await page.waitForSelector('[data-testid="adv-stage"]:not([data-busy="1"])', { timeout: 60_000 });
  await page.waitForSelector('[data-testid="adv-text"]');
  await shot(page, '63-adv-jumped');
  await page.click('[data-testid="adv-exit"]');
  step('周目停在第一幕时在编辑器里删掉它：回到周目提示选跳到哪一幕，跳到新的第一幕接着演');

  // 删一个剧情图里用到的数值：先列出用到它的地方，可以先不删
  await page.click('[data-testid="tab-variables"]');
  await page.hover('[data-panel="variables"]');
  await page.click('[data-testid="edit-variables"]');
  await page.click('button[title="去掉这一行"] >> nth=2');
  await page.click('[data-testid="save-edit"]');
  await page.waitForSelector('[data-testid="variable-refs-dialog"] >> text=flags.door_open');
  await shot(page, '64-variable-refs');
  await page.click('[data-testid="variable-refs-dialog"] >> text=先不删');
  await page.waitForSelector('[data-testid="variable-refs-dialog"]', { state: 'detached' });
  await page.click('[data-testid="cancel-edit"]');
  assert.ok(((await libJson('systems/variables.json')) as { variables: { id: string }[] }).variables.some((v) => v.id === 'flags.door_open'));
  step('删「旧书库的门打开了」这个数值：先列出剧情图里用到它的地方，选了先不删');

  // ── M5 第 4 步：设置里的创世、向导、更多世界选项、手动模式、让 AI 加一个、世界自己的设置
  const worldDirOf = async (title: string) => {
    for (const d of await readdir(path.join(dataDir, 'worlds'))) {
      const m = JSON.parse(await readFile(path.join(dataDir, 'worlds', d, 'world.json'), 'utf8')) as { title: string };
      if (m.title === title) return path.join(dataDir, 'worlds', d);
    }
    throw new Error(`找不到「${title}」的世界文件夹`);
  };
  // 设置里默认用向导、给角色这一步一句默认的附加要求
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-genesis"]');
  await page.selectOption('[data-testid="genesis-default-mode"]', 'wizard');
  await page.fill('[data-testid="step-extras-settings"] [data-testid="step-note-cast"]', '每个角色都要有一个小毛病');
  await shot(page, '65-genesis-settings');
  await page.click('[data-testid="genesis-settings-save"]');
  await page.waitForSelector('text=已保存创世设置');
  const genesisSettings = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).genesis;
  assert.equal(genesisSettings.mode, 'wizard');
  assert.equal(genesisSettings.notes.cast, '每个角色都要有一个小毛病');
  step('设置里的「创世」：默认用向导，角色这一步有默认的附加要求');

  // 新建世界页默认选好向导；更多世界选项里定下主角的名字、指定一个角色和一个地点、世界观必须写进去的设定
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="new-world"]');
  await page.waitForSelector('[data-testid="genesis-mode"] [data-mode="wizard"][data-on="true"]');
  await page.fill('[data-testid="seed"]', '雾港的另一个故事');
  await page.click('[data-testid="more-options"]');
  await page.click('[data-testid="opt-worldview-toggle"]');
  await page.fill('[data-testid="opt-worldview-must"]', '每逢雾潮之夜封港');
  await page.click('[data-testid="opt-cast-toggle"]');
  await page.fill('[data-testid="opt-protagonist-name"]', '阿远');
  await page.click('[data-testid="dc-add"]');
  await page.fill('[data-testid="dc-name"]', '灯塔看守');
  await page.fill('[data-testid="dc-summary"]', '守了三十年灯塔的老人');
  await page.click('[data-testid="opt-locations-toggle"]');
  await page.click('[data-testid="dl-add"]');
  await page.fill('[data-testid="dl-name"]', '旧码头');
  await page.locator('[data-testid="opt-cast"]').scrollIntoViewIfNeeded();
  await shot(page, '66-create-wizard-options');
  const beforeWizard = server.requests.length;
  await page.click('[data-testid="create-world"]');
  await page.waitForSelector('[data-testid="wizard-review"] >> text=世界简报', { timeout: 30_000 });
  assert.equal(await page.getAttribute('[data-step="worldview"]', 'data-status'), 'pending');
  assert.equal(server.requests.length, beforeWizard + 1, '向导停在简报：只调了一次模型');
  await shot(page, '67-wizard-brief');
  // 停在这里重抽一次（附一句要求），还是停在简报
  await page.click('[data-testid="wizard-reroll"]');
  await page.fill('[data-testid="reroll-step-dialog"] [data-testid="reroll-note"]', '基调再冷一点');
  await page.click('[data-testid="reroll-step-dialog"] [data-testid="reroll-confirm"]');
  await until(() => server.requests.some((r) => JSON.stringify(r).includes('基调再冷一点')), '重抽简报');
  await page.waitForSelector('[data-step="brief"][data-status="review"]');
  await page.waitForSelector('[data-testid="wizard-review"]');
  // 继续：世界观写完停下
  await page.click('[data-testid="wizard-continue"]');
  await page.waitForSelector('[data-testid="wizard-review"] >> text=世界观', { timeout: 30_000 });
  assert.ok(server.requests.some((r) => JSON.stringify(r).includes('每逢雾潮之夜封港')), '世界观的提示词里带上了必须写进去的设定');
  // 继续：角色和地点一起写、一起停
  await page.click('[data-testid="wizard-continue"]');
  await page.waitForSelector('[data-testid="wizard-review"] >> text=「角色」「地点」', { timeout: 30_000 });
  const castReq = [...server.requests].reverse().find((r) => JSON.stringify(r).includes('已经定了的角色'));
  assert.ok(castReq && JSON.stringify(castReq).includes('每个角色都要有一个小毛病'), '角色这一步带上了设置里的附加要求');
  await page.click('[data-testid="tab-characters"]');
  await page.waitForSelector('text=灯塔看守');
  await page.waitForSelector('text=阿远');
  await shot(page, '68-wizard-cast');
  // 简报写的世界名和第一个世界一样：按建法找向导建的那个
  let wizDir = '';
  for (const d of await readdir(path.join(dataDir, 'worlds'))) {
    const m = JSON.parse(await readFile(path.join(dataDir, 'worlds', d, 'world.json'), 'utf8')) as { genesis?: { mode?: string } };
    if (m.genesis?.mode === 'wizard') wizDir = path.join(dataDir, 'worlds', d);
  }
  assert.ok(wizDir, '找不到向导建的世界');
  const wizManifest = JSON.parse(await readFile(path.join(wizDir, 'world.json'), 'utf8')) as { genesis: { steps: Record<string, { status: string }> } };
  assert.equal(wizManifest.genesis.steps.cast?.status, 'review');
  assert.ok((await readdir(path.join(wizDir, 'characters'))).length >= 2);
  // 剩下的一口气生成完
  await page.click('[data-testid="wizard-finish"]');
  await page.waitForSelector('[data-step="opening"][data-status="done"]', { timeout: 60_000 });
  await page.waitForSelector('[data-testid="wizard-review"]', { state: 'detached' });
  await page.waitForSelector('[data-testid="start-play"]:not([disabled])');
  await shot(page, '69-wizard-done');
  step('向导：停在简报（重抽一次还是停着）→ 继续 → 世界观 → 继续 → 角色和地点（定了的主角、指定的角色都在）→ 剩下的一口气生成完');

  // 手动：不调模型建一个空世界，让 AI 写简报，让 AI 加一个角色
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="new-world"]');
  await page.click('[data-testid="genesis-mode"] [data-mode="manual"]');
  await page.fill('[data-testid="world-title"]', '手写的雾港');
  const beforeManual = server.requests.length;
  await page.click('[data-testid="create-world"]');
  await page.waitForSelector('[data-testid="write-step-brief"]');
  await page.waitForSelector('text=手动建的世界');
  assert.equal(server.requests.length, beforeManual, '手动建的世界不调模型');
  await shot(page, '70-manual-world');
  await page.click('[data-testid="write-step-brief"]');
  await page.click('[data-testid="reroll-step-dialog"] [data-testid="reroll-confirm"]');
  await page.waitForSelector('[data-step="brief"][data-status="done"]', { timeout: 30_000 });
  await page.waitForSelector('[data-step="worldview"] [data-testid="write-step-worldview"]');
  const manualDir = await worldDirOf('手写的雾港');
  const manualManifest = JSON.parse(await readFile(path.join(manualDir, 'world.json'), 'utf8')) as { status: string; locked: string[] };
  assert.equal(manualManifest.status, 'ready');
  assert.deepEqual(manualManifest.locked, ['title']);
  await page.click('[data-testid="tab-characters"]');
  await page.click('[data-testid="ai-add-character"]');
  await page.fill('[data-testid="ai-add-dialog"] [data-testid="reroll-note"]', '一个藏着秘密的反派');
  await page.click('[data-testid="ai-add-dialog"] [data-testid="reroll-confirm"]');
  await page.waitForSelector('[data-testid="ai-add-dialog"]', { state: 'detached', timeout: 30_000 });
  await page.waitForSelector('text=新角色 #');
  await shot(page, '71-manual-ai-add');
  assert.equal((await readdir(path.join(manualDir, 'characters'))).length, 1);
  step('手动：建一个空世界（不调模型，世界名锁住）→ 让 AI 写简报（只写这一块）→ 让 AI 加一个角色');

  // 世界自己的设置：这个世界不自动锁；在 JSON 里改简介，保存后不加锁（全局还是自动锁）
  await page.click('[data-testid="open-world-settings"]');
  await page.selectOption('[data-testid="world-editor-autoLock"]', 'false');
  await shot(page, '72-world-settings');
  await page.click('[data-testid="world-settings-save"]');
  await page.waitForSelector('text=已保存这个世界的设置');
  assert.deepEqual(JSON.parse(await readFile(path.join(manualDir, 'world.json'), 'utf8')).editor, { autoLock: false });
  await page.click('[data-testid="tab-overview"]');
  await page.hover('[data-panel="manifest"]');
  await page.click('[data-testid="edit-manifest"]');
  await page.click('[data-testid="toggle-json"]');
  const manualJson = JSON.parse(await page.inputValue('[data-testid="json-editor"]')) as Record<string, unknown>;
  await page.fill('[data-testid="json-editor"]', JSON.stringify({ ...manualJson, logline: '手写的简介' }, null, 2));
  await page.click('[data-testid="save-edit"]');
  await page.waitForSelector('[data-panel="manifest"] >> text=手写的简介');
  assert.deepEqual(JSON.parse(await readFile(path.join(manualDir, 'world.json'), 'utf8')).locked, ['title']);
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).editor.autoLock, true);
  step('世界自己的设置：这个世界不自动锁，改了简介不加锁；全局设置不变');

  // ── M5 第 5 步：每个世界花了多少、题材和风格预设、自己的预设（导出、导入）、创世的文本用量估算
  // 世界概览：让 AI 写简报、加角色的调用都算在这个世界的"创世和编辑"里，按接入点的单价折成钱
  const usageRow = page.locator('[data-testid="world-usage"] [data-usage="genesis"]');
  await usageRow.waitFor();
  assert.match((await usageRow.textContent()) ?? '', /tokens · ¥/);
  assert.equal(await page.$('[data-testid="world-usage"] [data-usage="play"]'), null, '还没玩过，没有游玩这一行');
  await page.locator('[data-testid="world-usage"]').scrollIntoViewIfNeeded();
  await shot(page, '73-world-usage');
  step('世界概览上显示这个世界花了多少（创世和编辑、素材、游玩分开）');

  // 设置里的「预设」：复制内置的「日系赛璐璐」改文风，复制「悬疑推理」改题材方向
  type SavedPreset = { id: string; name: string; kind: string; from?: string; prompt: string; options: { brief?: Record<string, string>; lore?: { count?: number } } };
  const userPresets = async () => (JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { presets: SavedPreset[] }).presets;
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-presets"]');
  await page.waitForSelector('[data-testid="presets-style"] [data-preset-row="ink"]');
  await page.click('[data-preset-row="anime"] [data-testid="preset-copy"]');
  await page.fill('[data-testid="preset-name"]', '我的赛璐璐');
  await page.fill('[data-testid="preset-prose"]', '短句，多写表情和小动作');
  await shot(page, '74-preset-editor');
  await page.click('[data-testid="preset-save"]');
  await page.waitForSelector('text=已保存预设「我的赛璐璐」');
  await page.click('[data-preset-row="mystery"] [data-testid="preset-copy"]');
  await page.fill('[data-testid="preset-name"]', '雾港悬疑');
  await page.fill('[data-testid="preset-prompt"]', '雾中港口的悬疑，每个人都在等一艘船');
  await page.click('[data-testid="preset-save"]');
  await page.waitForSelector('text=已保存预设「雾港悬疑」');
  let ownPresets = await userPresets();
  const myStyle = ownPresets.find((p) => p.name === '我的赛璐璐');
  assert.equal(myStyle?.kind, 'style');
  assert.equal(myStyle?.from, 'anime');
  assert.equal(myStyle?.options.brief?.prose, '短句，多写表情和小动作');
  assert.match(myStyle?.options.brief?.art ?? '', /赛璐璐/);
  assert.equal(Object.keys(myStyle?.options ?? {}).join(), 'brief', '风格预设只存简报里风格的几项');
  const myGenre = ownPresets.find((p) => p.name === '雾港悬疑');
  assert.equal(myGenre?.prompt, '雾中港口的悬疑，每个人都在等一艘船');
  assert.equal(myGenre?.options.lore?.count, 8, '复制来的带着内置预设的选项');
  await page.waitForSelector(`[data-preset-row="${myGenre?.id}"] >> text=从「悬疑推理」复制`);
  await shot(page, '75-presets');
  step('设置里的预设：复制内置的风格改文风、复制内置的题材改题材方向');

  // 新建世界：选题材「校园恋爱」，更多世界选项里填好它的规模；手改设定集条数，再换「奇幻冒险」，手改的留着
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="new-world"]');
  await page.click('[data-testid="genre-presets"] [data-preset="romance"]');
  await page.waitForSelector('text=题材方向：现代校园恋爱');
  await page.click('[data-testid="more-options"]');
  await page.click('[data-testid="opt-lore-toggle"]');
  await page.click('[data-testid="opt-plot-toggle"]');
  assert.equal(await page.inputValue('[data-testid="opt-lore-count"]'), '6');
  assert.equal(await page.inputValue('[data-testid="opt-endings"]'), '4');
  await page.selectOption('[data-testid="opt-lore-count"]', '9');
  await page.click('[data-testid="genre-presets"] [data-preset="fantasy"]');
  await page.waitForSelector('text=题材方向：剑与魔法');
  assert.equal(await page.inputValue('[data-testid="opt-lore-count"]'), '9', '手改的设定集条数留着');
  assert.equal(await page.inputValue('[data-testid="opt-endings"]'), '3', '结局数换成奇幻的');
  // 风格选自己的「我的赛璐璐」：画风、文风填进简报和风格
  await page.click(`[data-testid="style-presets"] [data-preset="${myStyle?.id}"]`);
  await page.click('[data-testid="opt-brief-toggle"]');
  assert.match(await page.inputValue('[data-testid="opt-art"]'), /赛璐璐/);
  assert.equal(await page.inputValue('[data-testid="opt-prose"]'), '短句，多写表情和小动作');
  // 预计用量：创世每一步的文本按模型单价折成钱（这个模型调用过，知道它会先想多少，不再提示）
  await page.waitForSelector('[data-testid="usage-text-cost"]');
  assert.match((await page.textContent('[data-testid="usage-text"]')) ?? '', /创世的文本约 .+token，约 ¥/);
  assert.equal(await page.$('[data-testid="usage-text-reasoning"]'), null);
  await page.click('[data-testid="usage-text-steps"]');
  await page.waitForSelector('[data-testid="usage-text"] >> text=设定集');
  await page.locator('[data-testid="usage-estimate"]').scrollIntoViewIfNeeded();
  await shot(page, '76-create-presets-estimate');
  // 把现在的选项存成题材预设：存好就选上
  await page.click('[data-testid="options-save-preset"]');
  await page.fill('[data-testid="preset-editor"] [data-testid="preset-name"]', '九条设定的奇幻');
  await page.click('[data-testid="preset-editor"] [data-testid="preset-save"]');
  await page.waitForSelector('text=已存成题材预设「九条设定的奇幻」');
  ownPresets = await userPresets();
  const fromOptions = ownPresets.find((p) => p.name === '九条设定的奇幻');
  assert.equal(fromOptions?.options.lore?.count, 9);
  assert.match(fromOptions?.prompt ?? '', /剑与魔法/, '题材方向带着当时选的题材');
  await page.waitForSelector(`[data-testid="genre-presets"] [data-preset="${fromOptions?.id}"][data-on="true"]`);
  step('新建世界：选题材填好规模，换题材时手改的项留着；选自己的风格预设；创世的文本用量按单价估算；把选项存成题材预设');

  // 导出选中的预设，再导入：重名的加上「（导入）」
  const presetFile = path.join(dataDir, 'my-presets.json');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as unknown as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof dialog.showOpenDialog;
  }, presetFile);
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-presets"]');
  for (const box of await page.$$('[data-testid="preset-pick"]')) await box.check();
  await page.click('[data-testid="presets-export"]');
  await page.waitForSelector('text=导出了 3 个预设');
  const exported = JSON.parse(await readFile(presetFile, 'utf8')) as { format: string; presets: { name: string }[] };
  assert.equal(exported.format, 'auto-adv-presets');
  assert.deepEqual(exported.presets.map((p) => p.name).sort(), ['九条设定的奇幻', '我的赛璐璐', '雾港悬疑'].sort());
  await page.click('[data-testid="presets-import"]');
  await page.waitForSelector('text=导入了 3 个预设');
  await page.waitForSelector('[data-testid="presets-style"] >> text=我的赛璐璐（导入）');
  ownPresets = await userPresets();
  assert.equal(ownPresets.length, 6);
  // 删掉导入的一个（按两下确认）
  const imported = ownPresets.find((p) => p.name === '雾港悬疑（导入）');
  const del = page.locator(`[data-preset-row="${imported?.id}"] [data-testid="preset-delete"]`);
  await del.click();
  await del.click();
  await page.waitForSelector('text=删掉了预设「雾港悬疑（导入）」');
  assert.equal((await userPresets()).length, 5);
  await shot(page, '77-presets-imported');
  step('预设导出成文件、再导入（重名的加上「（导入）」），删掉一个');

  // ── M5 第 6 步：分享世界（.advworld）
  // 设置里的「分享」：导出默认也带周目存档，导入上限调小一点
  await page.click('[data-testid="tab-share"]');
  await page.waitForSelector('[data-testid="share-settings"]');
  assert.equal(await page.isChecked('[data-testid="share-default-images"]'), true);
  assert.equal(await page.isChecked('[data-testid="share-default-voice"]'), false);
  assert.equal(await page.inputValue('[data-testid="share-conflict"]'), 'ask');
  await page.check('[data-testid="share-default-playthroughs"]');
  await page.fill('[data-testid="share-max-mb"]', '1024');
  await shot(page, '78-share-settings');
  await page.click('[data-testid="share-settings-save"]');
  await page.waitForSelector('text=已保存分享设置');
  const shareSaved = (JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { share: { export: Record<string, boolean>; maxImportMB: number } }).share;
  assert.equal(shareSaved.export.playthroughs, true);
  assert.equal(shareSaved.maxImportMB, 1024);
  step('设置里的分享：导出默认带周目存档、导入上限');

  // 世界页「导出」：默认按设置勾好；这次也带上语音缓存（不存成默认）
  const packageFile = path.join(dataDir, 'share', '旧书库的约定.advworld');
  await mkdir(path.dirname(packageFile), { recursive: true });
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as unknown as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof dialog.showOpenDialog;
  }, packageFile);
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  const libraryDir = await worldDirOf('旧书库的约定');
  const libraryFiles = (await readdir(libraryDir, { recursive: true })).map((f) => String(f).split(path.sep).join('/'));
  const worldCount = (await readdir(path.join(dataDir, 'worlds'))).length;
  await page.click('[data-testid="export-world"]');
  await page.waitForSelector('[data-testid="export-dialog"]');
  assert.equal(await page.isChecked('[data-testid="export-part-playthroughs"]'), true, '按设置里的默认勾好');
  assert.equal(await page.isChecked('[data-testid="export-part-history"]'), false);
  assert.equal(await page.locator('[data-testid="export-part-quotes"]').count(), 0, '不是同人世界，没有「原作摘录」');
  await page.check('[data-testid="export-part-voice"]');
  await shot(page, '79-export-dialog');
  await page.click('[data-testid="export-go"]');
  await page.waitForSelector('text=已导出「旧书库的约定」');
  const zip = await ZipReader.open(packageFile);
  const names = zip.entries.map((e) => e.name);
  await zip.close();
  for (const must of ['export.json', 'world.json', 'plot/outline.json', 'playthroughs/play.db']) assert.ok(names.includes(must), `包里有 ${must}`);
  const media = libraryFiles.filter((f) => /^assets\/.+\.(png|webp|jpe?g|mp3|ogg|wav)$/i.test(f));
  assert.ok(media.some((f) => f.startsWith('assets/voice/')), '这个世界念过台词，有语音缓存');
  for (const f of media) assert.ok(names.includes(f), `包里有 ${f}`);
  assert.ok(!names.some((n) => n.startsWith('.history/')), '没带历史版本');
  assert.equal(
    (JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { share: { export: { voice: boolean } } }).share.export.voice,
    false,
    '没勾"以后默认这样选"，设置不变',
  );
  step('世界页导出 .advworld：带上图、BGM、周目存档，这次还带了语音缓存');

  // 首页「导入世界」：这台电脑上已经有了，设置是"每次问"，选另存为新世界，名字后面加（2）
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="import-world"]');
  await page.waitForSelector('[data-testid="package-import-dialog"] [data-testid="package-title"] >> text=旧书库的约定');
  await page.waitForSelector('[data-testid="package-conflict"]');
  assert.equal(await page.isChecked('[data-testid="package-conflict-new"]'), false);
  assert.equal(await page.isDisabled('[data-testid="package-import-go"]'), true, '没选怎么办之前不能导入');
  await page.check('[data-testid="package-conflict-new"]');
  assert.equal(await page.inputValue('[data-testid="package-new-title"]'), '旧书库的约定（2）');
  await shot(page, '80-import-dialog');
  await page.click('[data-testid="package-import-go"]');
  await page.waitForSelector('text=已导入「旧书库的约定（2）」');
  await page.waitForSelector('h1:text-is("旧书库的约定（2）")');
  await page.waitForSelector('[data-testid="playthrough"]');
  assert.equal((await readdir(path.join(dataDir, 'worlds'))).length, worldCount + 1);
  await shot(page, '81-imported-copy');
  step('首页导入：已经有这个世界，另存为「旧书库的约定（2）」，周目存档也在');

  // 双击 .advworld（应用开着时系统再启动一次，把文件路径交过来）：弹出导入，这次覆盖原来的
  await app.evaluate(({ app: electronApp }, file) => {
    electronApp.emit('second-instance', {}, ['Auto-ADV', file], '.', {});
  }, packageFile);
  await page.waitForSelector('[data-testid="package-import-dialog"] [data-testid="package-title"] >> text=旧书库的约定');
  await page.check('[data-testid="package-conflict-overwrite"]');
  await page.waitForSelector('[data-testid="package-import-go"] >> text=覆盖导入');
  await shot(page, '82-import-overwrite');
  await page.click('[data-testid="package-import-go"]');
  await page.waitForSelector('text=已导入「旧书库的约定」');
  await page.waitForSelector('h1:text-is("旧书库的约定")');
  assert.equal((await readdir(path.join(dataDir, 'worlds'))).length, worldCount + 1, '覆盖的不多出一个');
  step('双击打开 .advworld：弹出导入，覆盖原来的世界');

  // 命令面板（22.7）：Ctrl+K 打开，找这个世界里的角色，点一下跳过去并闪一下；标题栏的搜索框也能打开，键盘选到设置里的一页
  await page.keyboard.press('Control+K');
  await page.waitForSelector('[data-testid="palette"]');
  await page.fill('[data-testid="palette-input"]', '林夕');
  const lin = page.locator('[data-testid="palette-item"][data-id^="char:"]', { hasText: '旧书库的约定' }).filter({ hasText: '林夕' });
  await lin.first().waitFor();
  await shot(page, '83-palette');
  await lin.first().click();
  await page.waitForSelector('[data-testid="palette"]', { state: 'detached' });
  await page.waitForSelector('[data-testid="tab-characters"][aria-pressed="true"]');
  await page.waitForSelector('[data-panel^="character:"][data-flash]');
  await page.click('[data-testid="titlebar-search"]');
  await page.fill('[data-testid="palette-input"]', '外观');
  await page.waitForSelector('[data-testid="palette-item"][data-id="cmd:settings:appearance"][data-liquid-active]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="tab-appearance"][aria-pressed="true"]');
  await page.keyboard.press('Control+K');
  await page.waitForSelector('[data-testid="palette"]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="palette"]', { state: 'detached' });
  step('命令面板：Ctrl+K 找到「林夕」跳到角色页；标题栏搜索框打开，回车去「外观」设置；Esc 关上');

  // ── M6 第 1 步：SillyTavern 角色卡和世界书
  // 设置里的「角色卡」：导出卡片的作者名；「剧情」：往回看几条、递归触发
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-cards"]');
  await page.waitForSelector('[data-testid="compat-settings"]');
  assert.equal(await page.inputValue('[data-testid="compat-structure"]'), 'ai');
  assert.equal(await page.inputValue('[data-testid="compat-image"]'), 'reference');
  await page.fill('[data-testid="compat-creator"]', '测试者');
  await shot(page, '84-compat-settings');
  await page.click('[data-testid="compat-settings-save"]');
  await page.waitForSelector('text=已保存角色卡设置');
  await page.click('[data-testid="tab-story"]');
  await page.waitForSelector('[data-testid="story-settings"]');
  await page.fill('[data-testid="story-scan-depth"]', '6');
  await page.check('[data-testid="story-recursion"]');
  await page.click('[data-testid="story-settings-save"]');
  await page.waitForSelector('text=已保存剧情设置');
  const savedSettings = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { compat: { creator: string }; story: { loreScanDepth: number; loreRecursion: boolean } };
  assert.equal(savedSettings.compat.creator, '测试者');
  assert.deepEqual(savedSettings.story, { ...StorySettings.parse({}), loreScanDepth: 6, loreRecursion: true });
  step('设置里的「角色卡」（作者名）和「剧情」（往回看 6 条、递归触发）');

  // 一张 PNG 角色卡（带图、内嵌世界书、两句开场白）和一本单独的世界书
  const cardsDir = path.join(dataDir, 'cards');
  await mkdir(cardsDir, { recursive: true });
  const lilyPng = path.join(cardsDir, 'lily.png');
  await writeFile(
    lilyPng,
    writePngCard(
      encodePng(48, 72, (x, y) => [180, 120 + Math.round((y / 72) * 80), 140 + Math.round((x / 48) * 60), 255]),
      CardData.parse({
        name: '林檎',
        description: '{{char}}是港口小镇图书馆的管理员，银色长发，绿色眼睛，总穿一件墨绿色的开衫。{{char}}和{{user}}从小就认识。',
        personality: '温柔，固执，好奇',
        scenario: '下雨的夜里，{{user}}走进了老图书馆。',
        first_mes: '*林檎从柜台后抬起头。*「啊，{{user}}，你都淋湿了。」',
        alternate_greetings: ['「又来借书了？」*她笑了笑，把一本旧书推过来。*'],
        mes_example: '<START>\n{{user}}：你好\n{{char}}：欢迎来到图书馆。',
        system_prompt: '你是林檎，说话要温柔。',
        tags: ['图书馆', '日常'],
        creator: '原作者',
        character_book: {
          entries: [
            { keys: ['图书馆'], content: '图书馆有两百年历史，地下室锁着。', comment: '图书馆', insertion_order: 10, enabled: true },
            { keys: ['港口'], secondary_keys: ['夜'], selective: true, content: '夜里港口关闭。', comment: '夜港', insertion_order: 5, enabled: true, extensions: { selectiveLogic: 0, probability: 60 } },
          ],
        },
      }),
    ),
  );
  const bookJson = path.join(cardsDir, 'harbor.json');
  await writeFile(
    bookJson,
    JSON.stringify({ name: '港口小镇', entries: { 0: { uid: 0, key: ['钟楼'], keysecondary: [], comment: '钟楼', content: '钟楼每到午夜会响十三下。', order: 50, disable: false, selectiveLogic: 0, depth: 4 } } }),
  );
  const rinJson = path.join(cardsDir, 'rin.json');
  await writeFile(rinJson, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '凛', description: '{{char}}是灯塔看守，沉默寡言。', personality: '冷静', scenario: '{{char}}在灯塔上看着雾。', first_mes: '', mes_example: '', alternate_greetings: [], tags: [], extensions: {} } }));
  const stubOpen = (files: string[]) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: f })) as unknown as typeof dialog.showOpenDialog;
    }, files);
  const stubSave = (file: string) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as unknown as typeof dialog.showSaveDialog;
    }, file);

  // 首页「导入」：选了一张角色卡和一本世界书，预览以后建成新世界（AI 整理，图当参考图，用第二句开场白）
  await stubOpen([lilyPng, bookJson]);
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="import-world"]');
  await page.waitForSelector('[data-testid="card-import-dialog"] [data-testid="card-file-name"] >> text=林檎');
  await page.waitForSelector('[data-testid="card-import-dialog"] [data-testid="card-file-lorebook"] >> text=港口小镇');
  await page.waitForSelector('[data-testid="card-file"] >> text=卡片自带提示词');
  assert.equal(await page.inputValue('[data-testid="card-world-title"]'), '');
  assert.equal(await page.getAttribute('[data-testid="card-world-title"]', 'placeholder'), '林檎');
  await page.fill('[data-testid="card-user-name"]', '阿明');
  await page.check('[data-testid="card-greeting-1"]');
  await page.waitForSelector('[data-testid="card-structure-ai"][aria-pressed="true"]');
  await page.waitForSelector('[data-testid="card-image-reference"][aria-pressed="true"]');
  await shot(page, '85-card-import');
  await page.click('[data-testid="card-import-go"]');
  await page.waitForSelector('text=已建好「林檎」');
  await page.waitForSelector('h1:text-is("林檎")');
  const lilyDir = await worldDirOf('林檎');
  const lilyManifest = JSON.parse(await readFile(path.join(lilyDir, 'world.json'), 'utf8')) as { genesis: { mode: string } };
  assert.equal(lilyManifest.genesis.mode, 'manual');
  const opening = JSON.parse(await readFile(path.join(lilyDir, 'story', 'opening.json'), 'utf8')) as { lines: { text: string }[] };
  assert.match(opening.lines[0]?.text ?? '', /又来借书了/, '用的是第二句开场白');
  await page.click('[data-testid="tab-characters"]');
  const lilyPanel = page.locator('[data-panel^="character:"]', { hasText: '林檎' });
  await lilyPanel.locator('[data-testid="character-reference"]').waitFor();
  await lilyPanel.locator('text=从角色卡整理来的角色').waitFor();
  await lilyPanel.locator('[data-testid="card-info"]').waitFor();
  assert.ok(await page.$('[data-panel^="character:"] >> text=阿明'), '建了主角「阿明」');
  await shot(page, '86-card-world');
  step('首页导入角色卡和世界书：预览、建成「林檎」（主角阿明、AI 整理、图当参考图、第二句开场白）');

  // 编辑这个角色：卡片自带的系统提示词一键放进附加说明
  const lilyId = (await lilyPanel.getAttribute('data-panel'))?.replace('character:', '') ?? '';
  await page.click(`[data-testid="edit-character:${lilyId}"]`);
  await page.waitForSelector('[data-testid="card-prompts"]');
  await page.click('[data-testid="card-prompt-use"]');
  assert.match(await page.inputValue('[data-testid="field-notes"]'), /说话要温柔/);
  await page.click('[data-testid="save-edit"]');
  await page.waitForSelector(`[data-testid="editing-character:${lilyId}"]`, { state: 'detached' });
  await lilyPanel.getByText('附加说明', { exact: true }).waitFor();
  step('角色页：卡片自带的提示词放进「附加说明」');

  // 编辑器里「导入角色卡」：加进这个世界，这次按原文
  await stubOpen([rinJson]);
  await page.click('[data-testid="import-cards"]');
  await page.waitForSelector('[data-testid="card-import-dialog"] [data-testid="card-file-name"] >> text=凛');
  assert.equal(await page.$('[data-testid="card-target-new"]'), null, '编辑器里只能加进这个世界');
  await page.click('[data-testid="card-structure-raw"]');
  await page.click('[data-testid="card-import-go"]');
  await page.waitForSelector('text=已加进「林檎」');
  await page.locator('[data-panel^="character:"]', { hasText: '灯塔看守' }).waitFor();
  step('编辑器里导入角色卡「凛」（按原文）');

  // 导出「林檎」的角色卡：没改过的描述用卡片原文，作者名是设置里的
  const outCard = path.join(cardsDir, 'out', '林檎.png');
  await mkdir(path.dirname(outCard), { recursive: true });
  await stubSave(outCard);
  await lilyPanel.hover();
  await page.click(`[data-testid="export-card-${lilyId}"]`);
  await page.waitForSelector('[data-testid="export-card-dialog"]');
  await page.waitForSelector('[data-testid="export-card-format-png"][aria-pressed="true"]');
  await shot(page, '87-export-card');
  await page.click('[data-testid="export-card-go"]');
  await page.waitForSelector('text=已导出「林檎」的角色卡');
  const exportedCard = readPngCard(await readFile(outCard));
  assert.equal(exportedCard.data.name, '林檎');
  assert.equal(exportedCard.spec, 'chara_card_v3');
  assert.match(exportedCard.data.description, /\{\{user\}\}从小就认识/, '主角的名字换回 {{user}}');
  assert.equal(exportedCard.data.creator, '原作者', '卡片原来有作者就留着');
  assert.equal((exportedCard.data.character_book as { entries: unknown[] }).entries.length, 3, '这个角色的两条和全局的一条');
  step('导出「林檎」的角色卡（PNG，V2 + V3，带世界书）');

  // 设定集：钟楼停用、整词匹配；导出世界书；同一本世界书再导入一次，重复的跳过
  await page.click('[data-testid="tab-lore"]');
  const bell = page.locator('[data-panel^="lore:"]', { hasText: '钟楼' });
  await bell.waitFor();
  const bellKey = (await bell.getAttribute('data-panel')) ?? '';
  await page.click(`[data-testid="edit-${bellKey}"]`);
  await page.fill('[data-testid="field-secondary-keys"]', '午夜');
  await page.selectOption('[data-testid="field-logic"]', 'andAll');
  await page.check('[data-testid="field-whole-word"]');
  await page.check('[data-testid="field-disabled"]');
  await shot(page, '88-lore-form');
  await page.click('[data-testid="save-edit"]');
  await page.waitForSelector(`[data-testid="editing-${bellKey}"]`, { state: 'detached' });
  await bell.getByText('停用', { exact: true }).waitFor();
  const outBook = path.join(cardsDir, 'out', '世界书.json');
  await stubSave(outBook);
  await page.click('[data-testid="export-lorebook"]');
  await page.waitForSelector('text=已导出 3 条设定');
  const book = parseLorebookJson(await readFile(outBook, 'utf8'));
  const bellOut = book.entries.find((e) => e.comment === '钟楼');
  assert.deepEqual(bellOut && { enabled: bellOut.enabled, wholeWords: bellOut.wholeWords, secondaryKeys: bellOut.secondaryKeys, logic: bellOut.logic }, { enabled: false, wholeWords: true, secondaryKeys: ['午夜'], logic: 3 });
  await stubOpen([bookJson]);
  await page.click('[data-testid="import-lorebook"]');
  await page.waitForSelector('text=1 条和已有的重复，跳过');
  step('设定集：次关键词、逻辑、整词、停用；导出世界书；再导入一次重复的跳过');

  // 世界页「导出」→「所有角色卡」
  const outZip = path.join(cardsDir, 'out', '所有角色卡.zip');
  await stubSave(outZip);
  await page.click('[data-testid="export-world"]');
  await page.waitForSelector('[data-testid="export-dialog"]');
  await page.click('[data-testid="export-cards"]');
  await page.waitForSelector('text=已导出 2 张角色卡');
  const cardsZip = await ZipReader.open(outZip);
  const zipNames = cardsZip.entries.map((e) => e.name).sort();
  await cardsZip.close();
  assert.deepEqual(zipNames, ['凛.png', '林檎.lorebook.json', '林檎.png']);
  step('世界页导出「所有角色卡」：每个角色一张卡，全局设定一本世界书');

  // 这个世界自己的剧情设置：递归触发关掉（全局是开）
  await page.click('[data-testid="open-world-settings"]');
  await page.waitForSelector('[data-testid="world-settings"]');
  await page.selectOption('[data-testid="world-story-recursion"]', 'false');
  await page.fill('[data-testid="world-story-depth"]', '2');
  await page.click('[data-testid="world-settings-save"]');
  await page.waitForSelector('text=已保存这个世界的设置');
  const lilyStory = (JSON.parse(await readFile(path.join(lilyDir, 'world.json'), 'utf8')) as { story?: unknown }).story;
  assert.deepEqual(lilyStory, { loreRecursion: false, loreScanDepth: 2 });
  step('世界自己的剧情设置：往回看 2 条、递归触发关掉');

  // ───────────── M6 第 2 步：原作库 ─────────────

  // 设置里的「原作」：分块大小改成 6000 字
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-sources"]');
  await page.fill('[data-testid="source-chunk-size"]', '6000');
  await page.click('[data-testid="source-settings-save"]');
  await page.waitForSelector('text=已保存原作设置');
  step('设置里的「原作」：分块大小改成 6000 字');

  // 一部 GBK 编码的长篇 txt：开头有书名、作者，两卷 32 章，三十多万字
  const srcDir = path.join(dataDir, 'src-files');
  await mkdir(srcDir, { recursive: true });
  const gbkTable = new Map<string, number[]>();
  {
    const dec = new TextDecoder('gbk');
    for (let hi = 0x81; hi <= 0xfe; hi++)
      for (let lo = 0x40; lo <= 0xfe; lo++) {
        if (lo === 0x7f) continue;
        const ch = dec.decode(new Uint8Array([hi, lo]));
        if (ch.length === 1 && ch !== '�' && !gbkTable.has(ch)) gbkTable.set(ch, [hi, lo]);
      }
  }
  const encodeGbk = (text: string) => {
    const out: number[] = [];
    for (const ch of text) {
      const code = ch.codePointAt(0) ?? 0;
      if (code < 0x80) out.push(code);
      else out.push(...(gbkTable.get(ch) ?? assert.fail(`GBK 里没有「${ch}」`)));
    }
    return Buffer.from(out);
  };
  const paras = [
    '雾从海面上漫过来，码头的灯一盏一盏地亮起来。沈遥站在旧邮局的门口，看着远处的灯塔，心里想着那封没有寄出去的信。',
    '老周把最后一箱货搬上船，回头冲她喊了一声，说今天晚上的潮水来得早，让她别在外面待太久。',
    '她点点头，把手里的伞收起来。风里有咸味，也有一点点煤烟的味道，那是从镇子另一头的工厂飘过来的。',
    '邮局里只剩下一盏灯。柜台后面的架子上放着一排排旧信，每一封都写着收信人的名字，却从来没有人来取。',
  ];
  const novelLines = ['书名：潮汐旧信', '作者：灯塔看守', ''];
  const volumes = ['第一卷 潮起', '第二卷 潮落'];
  for (let v = 0; v < 2; v++) {
    novelLines.push(volumes[v] as string, '');
    for (let c = 1; c <= 16; c++) {
      const n = v * 16 + c;
      novelLines.push(`第${n}章 ${n === 1 ? '雾港' : `旧信之${n}`}`, '');
      for (let i = 0; i < 200; i++) novelLines.push(`　　${paras[i % paras.length]}`, '');
    }
  }
  const novelFile = path.join(srcDir, '潮汐旧信.txt');
  await writeFile(novelFile, encodeGbk(novelLines.join('\r\n')));

  await stubOpen([novelFile]);
  await page.click('[data-nav="sources"]');
  await page.waitForSelector('[data-testid="sources"] >> text=原作库还是空的');
  await page.click('[data-testid="source-import"]');
  const novelRow = page.locator('[data-testid="source-file"]');
  await novelRow.locator('[data-testid="source-file-stats"] >> text=33 章 · 2 卷').waitFor();
  assert.equal(await novelRow.locator('[data-testid="source-file-encoding"]').inputValue(), 'gb18030');
  assert.match(await novelRow.locator('[data-testid="source-file-sample"]').innerText(), /书名：潮汐旧信/);
  assert.equal(await page.getAttribute('[data-testid="source-title"]', 'placeholder'), '潮汐旧信');
  // 换成 Big5 读：看起来像乱码；换回来就好了
  await novelRow.locator('[data-testid="source-file-encoding"]').selectOption('big5');
  await novelRow.locator('[data-testid="source-file-garbled"]').waitFor();
  assert.doesNotMatch(await novelRow.locator('[data-testid="source-file-sample"]').innerText(), /潮汐旧信/);
  await novelRow.locator('[data-testid="source-file-encoding"]').selectOption('gb18030');
  await novelRow.locator('[data-testid="source-file-sample"] >> text=书名：潮汐旧信').waitFor();
  assert.equal(await novelRow.locator('[data-testid="source-file-garbled"]').count(), 0);
  await shot(page, '89-source-import');
  await page.click('[data-testid="source-import-go"]');
  await page.waitForSelector('text=已导入「潮汐旧信」');
  await page.waitForSelector('[data-testid="source-page"]');
  const subtitle = () => page.innerText('[data-testid="source-subtitle"]');
  assert.match(await subtitle(), /^灯塔看守 · 长篇 · 3\d\.\d 万字 · 33 章（跳过 1 章） · 读的时候切成 64 块$/);
  assert.equal(await page.locator('[data-testid="chapter-volume"]').count(), 2);
  await page.waitForSelector('[data-testid="chapter-title"] >> text=第1章 雾港');
  assert.match(await page.innerText('[data-testid="chapter-text"]'), /^第一卷 潮起\s+第1章 雾港\s+雾从海面上漫过来/);
  const [novelId] = await readdir(path.join(dataDir, 'sources'));
  const novelDir = path.join(dataDir, 'sources', novelId as string);
  const novelManifest = JSON.parse(await readFile(path.join(novelDir, 'source.json'), 'utf8')) as { kind: string; files: { encoding: string }[] };
  assert.deepEqual([novelManifest.kind, novelManifest.files[0]?.encoding], ['novel', 'gb18030']);
  step('导入 GBK 编码的长篇 txt：认出编码、两卷 33 章（很短的开头跳过），换成 Big5 提示乱码');

  // 改名；在第 1 章中间拆开、再合并回去；跳过第 2 章；改卷名；搜章节
  await page.click('[data-testid="chapter-rename"]');
  await page.fill('[data-testid="chapter-title-input"]', '第1章 雾港的早晨');
  await page.click('[data-testid="chapter-title-save"]');
  await page.waitForSelector('[data-testid="chapter-title"] >> text=第1章 雾港的早晨');
  const cutLine = page.locator('[data-testid="chapter-text"] .ch-line').nth(24);
  const cutAt = Number(await cutLine.getAttribute('data-at'));
  await cutLine.locator('[data-testid="chapter-split"]').click();
  await page.fill('[data-testid="chapter-cut-title"]', '第1章（下）');
  await shot(page, '90-source-split');
  await page.click('[data-testid="chapter-cut-go"]');
  await page.waitForSelector('text=已拆成两章');
  await page.waitForSelector('[data-testid="chapter-title"] >> text=第1章（下）');
  assert.match(await subtitle(), / 34 章（跳过 1 章）/);
  const chaptersFile = async () => JSON.parse(await readFile(path.join(novelDir, 'chapters.json'), 'utf8')) as { chapters: { id: string; title: string; skip: boolean; volume: string }[] };
  assert.ok((await chaptersFile()).chapters.some((c) => c.id === `c${cutAt}` && c.title === '第1章（下）'));
  await page.click('[data-testid="chapter-row"][data-title="第1章 雾港的早晨"]');
  await page.click('[data-testid="chapter-merge"]');
  await page.waitForSelector('text=已把「第1章（下）」并进来');
  assert.match(await subtitle(), / 33 章（跳过 1 章）/);
  await page.locator('[data-testid="chapter-row"][data-title="第2章 旧信之2"] + [data-testid="chapter-skip-toggle"]').click();
  await page.waitForSelector('[data-testid="chapter-row"][data-title="第2章 旧信之2"][data-skip="true"]');
  assert.match(await subtitle(), / 33 章（跳过 2 章） · 读的时候切成 62 块$/);
  await page.locator('[data-testid="chapter-volume"]').nth(1).locator('[data-testid="volume-rename"]').click();
  await page.fill('[data-testid="volume-name"]', '第二卷 归潮');
  await page.click('[data-testid="volume-save"]');
  await page.waitForSelector('text=已改卷名');
  assert.equal((await chaptersFile()).chapters.filter((c) => c.volume === '第二卷 归潮').length, 16);
  await page.fill('[data-testid="chapter-search"]', '第3');
  const found = await page.locator('[data-testid="chapter-row"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-title')));
  assert.deepEqual(found, ['第3章 旧信之3', ...Array.from({ length: 3 }, (_, i) => `第${30 + i}章 旧信之${30 + i}`)]);
  await page.fill('[data-testid="chapter-search"]', '');
  await shot(page, '91-source-chapters');
  step('原作页：改章节名、从一行拆开再合并回去、跳过一章（块跟着少）、改卷名、搜章节');

  // 重新认章节：手改的都丢掉
  await page.click('[data-testid="chapter-reset"]');
  await page.click('[data-testid="chapter-reset"]');
  await page.waitForSelector('text=已按自动认出来的样子重新分章');
  assert.match(await subtitle(), / 33 章（跳过 1 章） · 读的时候切成 64 块$/);
  await page.waitForSelector('[data-testid="chapter-row"][data-title="第1章 雾港"]');
  assert.equal(await page.locator('[data-testid="chapter-reset"]').count(), 0);
  // 贴一段设定资料，接在这部原作后面
  await page.click('[data-testid="source-add-paste"]');
  await page.fill('[data-testid="source-paste-text"]', '守灯会：镇上守着灯塔的人。每年潮水最大的那一夜，他们会把旧信烧掉。');
  await page.fill('[data-testid="source-title"]', '组织');
  await page.click('[data-testid="source-import-go"]');
  await page.waitForSelector('text=已加进「潮汐旧信」');
  await page.waitForSelector('[data-testid="chapter-row"][data-title="组织"] >> text=设定');
  assert.match(await subtitle(), / 34 章（跳过 1 章）/);
  step('重新认章节回到导入时的样子；贴一段设定资料接在后面');

  // 再导入一个 epub：目录里有一卷，第二章指到第一页中间
  const epubFile = path.join(srcDir, 'lighthouse.epub');
  {
    const z = await ZipWriter.create(epubFile);
    const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
    await z.add('mimetype', Buffer.from('application/epub+zip'), { compress: false });
    await z.add('META-INF/container.xml', Buffer.from('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'));
    await z.add(
      'OEBPS/content.opf',
      Buffer.from(
        '<package><metadata><dc:title>灯塔守则</dc:title><dc:creator>海边的人</dc:creator></metadata><manifest>' +
          '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="v" href="v.xhtml" media-type="application/xhtml+xml"/>' +
          '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="v"/><itemref idref="a"/></spine></package>',
      ),
    );
    await z.add(
      'OEBPS/nav.xhtml',
      Buffer.from(xhtml('<nav epub:type="toc"><ol><li><a href="v.xhtml">上卷</a><ol><li><a href="a.xhtml">守则一</a></li><li><a href="a.xhtml#two">守则二</a></li></ol></li></ol></nav>')),
    );
    await z.add('OEBPS/v.xhtml', Buffer.from(xhtml('<h1>上卷</h1>')));
    await z.add('OEBPS/a.xhtml', Buffer.from(xhtml(`<h2>守则一</h2><p>${paras[0]}</p><h2 id="two">守则二</h2><p>${paras[1]}</p>`)));
    await z.close();
  }
  await stubOpen([epubFile]);
  await page.click('[data-nav="sources"]');
  await page.click('[data-testid="source-import"]');
  await page.locator('[data-testid="source-file"] [data-testid="source-file-stats"] >> text=2 章 · 1 卷').waitFor();
  assert.equal(await page.locator('[data-testid="source-file-encoding"]').count(), 0);
  await page.click('[data-testid="source-import-go"]');
  await page.waitForSelector('text=已导入「灯塔守则」');
  assert.match(await subtitle(), /^海边的人 · 长篇 · .+ · 2 章/);
  await page.waitForSelector('[data-testid="chapter-row"][data-title="守则二"]');
  step('导入 epub：书名、作者、目录里的卷和章（锚点指到页中间）');

  // 只写作品名
  await page.click('[data-nav="sources"]');
  await page.click('[data-testid="source-new-name"]');
  await page.fill('[data-testid="source-title"]', '某部动画');
  await page.fill('[data-testid="source-note"]', '2019 年的 TV 动画');
  await page.click('[data-testid="source-import-go"]');
  await page.waitForSelector('text=已加进原作库：「某部动画」（只有作品名）');
  await page.waitForSelector('[data-testid="source-name-only"] >> text=2019 年的 TV 动画');
  await page.click('[data-nav="sources"]');
  await page.waitForSelector('[data-testid="source-card"][data-title="某部动画"]');
  assert.equal(await page.locator('[data-testid="source-card"]').count(), 3);
  await shot(page, '92-sources');
  step('只写作品名；原作库里有三部');

  // 命令面板找到原作；删掉只有作品名的那一部
  await page.keyboard.press('Control+K');
  await page.fill('[data-testid="palette"] input', '灯塔守则');
  await page.waitForSelector('[data-testid="palette"] >> text=海边的人');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="source-page"] >> text=灯塔守则');
  await page.click('[data-nav="sources"]');
  await page.click('[data-testid="source-card"][data-title="某部动画"]');
  await page.click('[data-testid="source-delete"]');
  await page.click('[data-testid="source-delete"]');
  await page.waitForSelector('text=已删除「某部动画」');
  await page.waitForSelector('[data-testid="sources"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="source-card"]').length === 2);
  assert.equal((await readdir(path.join(dataDir, 'sources'))).length, 2);
  step('命令面板找到原作；删掉一部');

  // ───── M6 第 3 步：分块抽取 ─────
  // 设置里的读取和合并人物：同时读 3 块、重试 1 次，泛称加一个
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-sources"]');
  await page.fill('[data-testid="source-concurrency"]', '3');
  await page.fill('[data-testid="source-retries"]', '1');
  await page.waitForSelector('[data-testid="source-review"][aria-checked="true"]');
  const generic = page.locator('[data-testid="source-generic"]');
  await generic.fill(`${await generic.inputValue()}、守夜人`);
  await page.click('[data-testid="source-settings-save"]');
  await page.waitForSelector('text=已保存原作设置');
  {
    const saved = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { sources: { concurrency: number; retries: number; genericNames: string[]; chunkSize: number } };
    assert.equal(saved.sources.concurrency, 3);
    assert.equal(saved.sources.retries, 1);
    assert.ok(saved.sources.genericNames.includes('守夜人') && saved.sources.genericNames.includes('师父'));
  }
  // 职责路由里有「读原作」
  await page.click('[data-testid="tab-roles"]');
  await page.waitForSelector('text=读原作');
  await page.click('[data-testid="tab-sources"]');
  await page.fill('[data-testid="source-chunk-size"]', '2000');
  await page.click('[data-testid="source-settings-save"]');
  await page.waitForSelector('text=已保存原作设置');
  step('设置里的「原作」：同时读几块、重试、泛称；职责路由里有「读原作」');

  // 一部两卷六章的小说：分块 2000 字时两章并成一块，一共四块
  const filler = Array.from({ length: 36 }, () => '　　雨水顺着屋檐滴下来，街上没有什么人，远处传来几声汽笛。').join('\n\n');
  const tideLines = ['书名：雾港旧事', '作者：守灯人', '', '第一卷 潮起', ''];
  const tideCh = (title: string, body: string[]) => tideLines.push(title, '', ...body.map((b) => `　　${b}`), '', filler, '');
  tideCh('第1章 雾港', ['沈遥站在旧邮局的门口，看着远处的灯塔。', '沈遥说：「今晚的潮水来得早。」', '老周把最后一箱货搬上船。', '老周说：「别在外面待太久，小遥。」']);
  tideCh('第2章 旧信', ['小遥打开了一封旧信。', '林夕说：「这封信没有寄出去……」']);
  tideCh('第3章 钟楼', ['林夕在钟楼上等了一夜。']);
  tideLines.push('第二卷 潮落', '');
  tideCh('第4章 修船', ['周叔在码头修船。', '周叔说：「灯塔又亮了！」']);
  tideCh('第5章 决定', ['沈遥决定去灯塔看看。', '林夕离开了雾港。']);
  tideCh('第6章 尾声', ['雾散了。']);
  const tideFile = path.join(srcDir, '雾港旧事.txt');
  await writeFile(tideFile, tideLines.join('\n'));
  await stubOpen([tideFile]);
  await page.click('[data-nav="sources"]');
  await page.click('[data-testid="source-import"]');
  await page.locator('[data-testid="source-file"] [data-testid="source-file-stats"] >> text=7 章 · 2 卷').waitFor();
  await page.click('[data-testid="source-import-go"]');
  await page.waitForSelector('text=已导入「雾港旧事」');
  await page.waitForSelector('[data-testid="source-read-count"] >> text=0/4');
  await page.waitForSelector('text=还没读：人物、时间线要读过才有');

  // 读取页：用的模型、预估
  await page.click('[data-testid="source-tab-read"]');
  await page.waitForSelector('[data-testid="read-model"] >> text=mock-chat');
  await page.waitForSelector('[data-testid="read-estimate"] >> text=要读 4 块');
  assert.match(await page.locator('[data-testid="read-estimate"]').innerText(), /调用约 7 次/);
  assert.equal(await page.locator('[data-testid="read-chunk"]').count(), 4);
  await page.waitForSelector('[data-testid="read-chunk"][data-title="第1章 雾港 ～ 第2章 旧信"] >> text=没读');
  // 只读到第 2 章：只要读一块
  await page.click('[data-testid="read-scope-until"]');
  await page.selectOption('[data-testid="read-until"]', { label: '第一卷 潮起 · 第2章 旧信' });
  await page.waitForSelector('[data-testid="read-estimate"] >> text=要读 1 块');
  await page.click('[data-testid="read-scope-all"]');
  await page.waitForSelector('[data-testid="read-estimate"] >> text=要读 4 块');
  await shot(page, '93-source-read');
  const chunkReqs = () => server.requests.filter((b) => JSON.stringify(b).includes('schema 名：source_chunk')).length;
  const readBefore = chunkReqs();
  await page.click('[data-testid="read-start"]');
  await page.waitForSelector('[data-testid="read-last"] >> text=上次读完了：读了 4 块', { timeout: 60_000 });
  await page.waitForSelector('[data-testid="read-progress"] >> text=4');
  assert.equal(chunkReqs() - readBefore, 4);
  assert.equal(await page.locator('[data-testid="read-chunk"] >> text=读完了').count(), 4);
  await page.waitForSelector('[data-testid="read-estimate"] >> text=这次范围里的都读完了');
  assert.equal(await page.isDisabled('[data-testid="read-start"]'), true);
  assert.match(await page.locator('[data-testid="read-chunks"]').innerText(), /丢掉了 3 句找不到的台词/);
  step('原作「雾港旧事」：读取页的预估（整本 4 块 / 读到第 2 章 1 块），读完 4 块，编出来的台词丢掉');

  // 人物：AI 复核把"周叔"并进了"老周"
  await page.click('[data-testid="source-tab-people"]');
  await page.waitForSelector('[data-testid="person-row"][data-name="沈遥"]');
  assert.equal(await page.locator('[data-testid="person-row"][data-name="周叔"]').count(), 0);
  await page.waitForSelector('[data-testid="people-review-line"] >> text=并了 1 处');
  await page.click('[data-testid="person-row"][data-name="老周"]');
  await page.waitForSelector('[data-testid="person-aliases"] >> text=周叔');
  await page.waitForSelector('[data-testid="person-quotes"] >> text=灯塔又亮了！');
  await page.click('[data-testid="person-row"][data-name="沈遥"]');
  await page.waitForSelector('[data-testid="person-aliases"] >> text=小遥');
  await page.waitForSelector('[data-testid="person-relations"] >> text=邻居');
  await shot(page, '94-source-people');
  // 台词跳到原文：章节页打开那一章，那一行亮一下
  await page.locator('[data-testid="person-quotes"] [data-testid="source-ref"]').first().click();
  await page.waitForSelector('[data-testid="chapter-title"] >> text=第1章 雾港');
  await page.waitForSelector('.ch-line.ch-flash >> text=今晚的潮水来得早');
  step('人物：复核把周叔并进老周；称呼、关系、原文台词；点台词跳到原文那一行');

  // 改名、合并、拆开、撤销
  await page.click('[data-testid="source-tab-people"]');
  await page.click('[data-testid="person-row"][data-name="林夕"]');
  await page.click('[data-testid="person-rename"]');
  await page.fill('[data-testid="person-rename-input"]', '林夕月');
  await page.click('[data-testid="person-rename-save"]');
  await page.waitForSelector('text=已改名为「林夕月」');
  await page.waitForSelector('[data-testid="person-name"] >> text=林夕月');
  await page.waitForSelector('[data-testid="person-aliases"] >> text=林夕');
  await page.click('[data-testid="person-merge"]');
  await page.selectOption('[data-testid="person-merge-with"]', '沈遥');
  await page.click('[data-testid="person-merge-go"]');
  await page.waitForSelector('text=已把「沈遥」并进来');
  assert.equal(await page.locator('[data-testid="person-row"][data-name="沈遥"]').count(), 0);
  await page.click('[data-testid="person-split"]');
  await page.click('[data-testid="person-split-name"] >> text=沈遥');
  await page.click('[data-testid="person-split-name"] >> text=小遥');
  await page.click('[data-testid="person-split-go"]');
  await page.waitForSelector('text=已拆出「沈遥、小遥」');
  await page.waitForSelector('[data-testid="person-row"][data-name="沈遥"]');
  await page.click('[data-testid="people-undo"]');
  await page.waitForSelector('text=已撤销上一步');
  assert.equal(await page.locator('[data-testid="person-row"][data-name="沈遥"]').count(), 0);
  await page.click('[data-testid="people-reset"]');
  await page.click('[data-testid="people-reset"]');
  await page.waitForSelector('text=已清空手动修改');
  await page.waitForSelector('[data-testid="person-row"][data-name="林夕"]');
  await page.waitForSelector('[data-testid="person-row"][data-name="沈遥"]');
  step('人物：改名、合并、拆开、撤销、清空手动修改');

  // 地点和术语
  await page.click('[data-testid="source-tab-things"]');
  await page.waitForSelector('[data-testid="thing-card"][data-name="灯塔"]');
  await page.click('[data-testid="things-terms"]');
  await page.waitForSelector('[data-testid="thing-card"][data-name="旧信"] >> text=物品');
  step('地点和术语');

  // 时间线：卷的摘要，默认只看重要以上；全部里有岔路口
  await page.click('[data-testid="source-tab-timeline"]');
  await page.waitForSelector('[data-testid="volume-summary"] >> text=「第二卷 潮落」的摘要');
  assert.equal(await page.locator('[data-testid="timeline-volume"]').count(), 2);
  await page.click('[data-testid="timeline-weight-1"]');
  assert.equal(await page.locator('[data-testid="timeline-event"]').count(), 6);
  await page.click('[data-testid="timeline-forks"]');
  assert.equal(await page.locator('[data-testid="timeline-event"]').count(), 1);
  await page.waitForSelector('[data-testid="timeline-event"] >> text=岔路口');
  await page.click('[data-testid="timeline-forks"]');
  await shot(page, '95-source-timeline');
  // 点事件里的人名跳到人物
  await page.locator('[data-testid="timeline-event"] button', { hasText: '沈遥' }).first().click();
  await page.waitForSelector('[data-testid="person-name"] >> text=沈遥');
  step('时间线：两卷的摘要、重要程度筛选、只看岔路口、点人名跳到人物');

  // 重读一块
  await page.click('[data-testid="source-tab-read"]');
  const before2 = chunkReqs();
  await page.locator('[data-testid="read-chunk"]').nth(1).hover();
  await page.locator('[data-testid="read-chunk"]').nth(1).locator('[data-testid="read-chunk-again"]').click();
  await page.waitForSelector('[data-testid="read-last"] >> text=上次读完了：读了 1 块', { timeout: 60_000 });
  assert.equal(chunkReqs() - before2, 1);
  // 原作卡片上：读完了
  await page.click('[data-nav="sources"]');
  await page.waitForSelector('[data-testid="source-card"][data-title="雾港旧事"] [data-testid="source-card-read"] >> text=读完了');
  step('重读一块；原作卡片上显示读完了');


  // ───────────── M6 第 4 步：文风学习 ─────────────

  // 设置：演出时带 1 段例段、每个角色 3 句例句；学文风挑 12 段候选
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-story"]');
  await page.fill('[data-testid="story-prose-samples"]', '1');
  await page.fill('[data-testid="story-speech-examples"]', '3');
  await page.click('[data-testid="story-settings-save"]');
  await page.waitForSelector('text=已保存剧情设置');
  await page.click('[data-testid="tab-sources"]');
  await page.fill('[data-testid="source-style-candidates"]', '12');
  await page.click('[data-testid="source-settings-save"]');
  await page.waitForSelector('text=已保存原作设置');
  const styleSettings = JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { story: { proseSamples: number; speechExamples: number }; sources: { styleCandidates: number } };
  assert.equal(styleSettings.story.proseSamples, 1);
  assert.equal(styleSettings.story.speechExamples, 3);
  assert.equal(styleSettings.sources.styleCandidates, 12);
  step('设置：演出时带 1 段文风例段、每个角色 3 句台词例句；学文风挑 12 段候选');

  // 原作的「文风」：画像不调模型；学文风挑出原文的例段；学说话方式
  await page.click('[data-nav="sources"]');
  await page.click('[data-testid="source-card"][data-title="雾港旧事"]');
  await page.click('[data-testid="source-tab-style"]');
  await page.waitForSelector('[data-testid="style-profile"] [data-testid="style-pov"] >> text=第三人称');
  assert.match(await page.innerText('[data-testid="style-dialogue"]'), /^\d+%$/);
  const styleReqs = (schema: string) => server.requests.filter((b) => JSON.stringify(b).includes(`schema 名：${schema}`)).length;
  assert.equal(styleReqs('style_learn'), 0);
  await page.click('[data-testid="style-learn"]');
  await page.waitForSelector('[data-testid="style-description"] >> text=模拟文风');
  assert.equal(styleReqs('style_learn'), 1);
  assert.equal(await page.locator('[data-testid="style-sample"]').count(), 3);
  const tideText = await readFile(tideFile, 'utf8');
  for (const t of await page.locator('[data-testid="style-sample"] blockquote').allInnerTexts()) {
    assert.ok(tideText.replace(/\s+/g, '').includes(t.replace(/\s+/g, '')), `例段要是原文：${t.slice(0, 20)}`);
  }
  await page.waitForSelector('[data-testid="speech-learn"] >> text=学 1 个人');
  await page.click('[data-testid="speech-learn"]');
  await page.waitForSelector('[data-testid="speech-person"][data-name="老周"] [data-testid="speech-style"] >> text=老周说话简短直接');
  assert.equal(await page.locator('[data-testid="speech-person"][data-name="老周"] [data-testid="speech-example"]').count(), 2);
  await page.waitForSelector('[data-testid="speech-learn"] >> text=都学过了');
  await shot(page, '96-source-style');
  // 例段的出处：打开原文那一行
  await page.locator('[data-testid="style-sample"] [data-testid="source-ref"]').first().click();
  await page.waitForSelector('.ch-line.ch-flash');
  // 人物页里也有学到的说话方式
  await page.click('[data-testid="source-tab-people"]');
  await page.click('[data-testid="person-row"][data-name="老周"]');
  await page.waitForSelector('[data-testid="person-speech"] >> text=老周说话简短直接');
  step('原作的「文风」：画像、学文风（例段都是原文，点了跳到原文）、学说话方式，人物页里也看得到');

  // 编辑器的「从文字学习」：贴一段，勾掉一段例段，放进表单再保存
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=旧书库的约定');
  await page.click('[data-testid="tab-overview"]');
  await page.hover('[data-panel="style"]');
  await page.click('[data-testid="edit-style"]');
  await page.click('[data-testid="editing-style"] [data-testid="learn-style"]');
  await page.waitForSelector('[data-testid="learn-style-dialog"]');
  const passage = Array.from({ length: 8 }, (_, i) =>
    i % 2
      ? `　　「书库的门今晚不会开了。」老人说。他把灯放在桌上，灯芯短得只剩一截，火苗在玻璃罩里轻轻地抖。${'窗外的雨一直没有停，檐下的水声一阵紧一阵慢。'.repeat(5)}`
      : `　　走廊很长，两边的书架高得看不到顶，灰尘在灯光里慢慢地落下来。${'她数着脚步往前走，每走一步，地板就响一声，像有人在后面跟着。'.repeat(5)}`,
  ).join('\n\n');
  await page.fill('[data-testid="learn-text"]', passage);
  await page.click('[data-testid="learn-style-go"]');
  await page.waitForSelector('[data-testid="learn-style-result"]');
  assert.equal(await page.locator('[data-testid="learn-sample"]').count(), 3);
  await page.locator('[data-testid="learn-sample"] input').nth(1).uncheck();
  await shot(page, '97-learn-style');
  await page.click('[data-testid="learn-style-apply"]');
  await page.waitForSelector('[data-testid="learn-style-dialog"]', { state: 'detached' });
  assert.equal(await page.locator('[data-testid="editing-style"] [data-testid="field-prose-samples"] textarea').count(), 2);
  await page.click('[data-testid="editing-style"] [data-testid="save-edit"]');
  await page.waitForSelector('[data-testid="editing-style"]', { state: 'detached' });
  await page.waitForSelector('[data-panel="style"] >> text=2 段');
  const libStyle = (await libJson('style/style.json')) as { prose: { description: string; samples: string[]; profile?: { quotes: string } } };
  assert.match(libStyle.prose.description, /模拟文风/);
  assert.equal(libStyle.prose.samples.length, 2);
  for (const x of libStyle.prose.samples) assert.ok(passage.includes(x), '例段要是贴的原文');
  assert.equal(libStyle.prose.profile?.quotes, 'corner');
  step('编辑器的「从文字学习」：贴一段文字，学到文风说明和例段（勾掉一段），放进表单保存');

  // 角色的「从台词学」
  await page.click('[data-testid="tab-characters"]');
  await page.hover('[data-panel="character:char_lin"]');
  await page.click('[data-testid="edit-character:char_lin"]');
  await page.click('[data-testid="editing-character:char_lin"] [data-testid="learn-speech"]');
  await page.fill('[data-testid="learn-speech-text"]', '林夕说：「这本书不在目录里。」\n「你也听见了吗？」\n她笑了笑：「那就明天再来。」');
  await page.click('[data-testid="learn-speech-go"]');
  await page.waitForSelector('[data-testid="learn-speech-popover"]', { state: 'detached' });
  await page.click('[data-testid="editing-character:char_lin"] [data-testid="save-edit"]');
  await page.waitForSelector('[data-testid="editing-character:char_lin"]', { state: 'detached' });
  const linChar = (await libJson('characters/char_lin/character.json')) as { speech: { style: string; examples: string[] } };
  assert.match(linChar.speech.style, /说话简短直接/);
  assert.deepEqual(linChar.speech.examples, ['这本书不在目录里。', '你也听见了吗？']);
  step('角色的「从台词学」：说话方式和台词例句放进表单保存');

  // 世界自己另设：演出时不带例段
  await page.click('[data-testid="open-world-settings"]');
  await page.waitForSelector('[data-testid="world-settings"]');
  await page.fill('[data-testid="world-story-prose"]', '0');
  await page.click('[data-testid="world-settings-save"]');
  await page.waitForSelector('text=已保存这个世界的设置');
  assert.equal(((await libJson('world.json')) as { story?: { proseSamples?: number } }).story?.proseSamples, 0);
  step('世界另设：演出时不带文风例段');

  // ───────────── M6 第 5 步：原作标注、切入方式、同人创世 ─────────────

  // 设置里的「同人」：默认带 2 个原作人物
  await page.click('[data-nav="settings"]');
  await page.click('[data-testid="tab-sources"]');
  await page.locator('[data-testid="fanfic-settings"]').scrollIntoViewIfNeeded();
  await page.fill('[data-testid="fanfic-default-people"]', '2');
  await page.click('[data-testid="fanfic-settings-save"]');
  await page.waitForSelector('text=已保存同人设置');
  assert.equal((JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { fanfic: { people: number } }).fanfic.people, 2);
  await shot(page, '98-fanfic-settings');
  step('设置里的「同人」：默认带 2 个原作人物');

  // 原作页的「建同人世界」：新建页选好「从原作」和这部原作；同人不能手动建
  await page.click('[data-nav="sources"]');
  await page.click('[data-testid="source-card"][data-title="雾港旧事"]');
  await page.click('[data-testid="source-fanfic"]');
  await page.waitForSelector('[data-testid="fanfic-source"][data-title="雾港旧事"][data-on="true"]');
  await page.waitForSelector('[data-testid="fanfic-source"][data-title="潮汐旧信"] >> text=还没读');
  await page.waitForSelector('[data-testid="fanfic-entry"] [data-entry="whatif"][data-on="true"]');
  assert.equal(await page.locator('[data-testid="genesis-mode"] [data-mode="manual"]').count(), 0);
  await page.click('[data-testid="genesis-mode"] [data-mode="oneClick"]');
  // 分歧点：第 5 章之后林夕已经离开了雾港，不默认带；第 2 章之后都在，默认带出场多的 2 个
  await page.click('[data-testid="fanfic-weight-1"]');
  await page.locator('[data-testid="fanfic-event"]', { hasText: '第5章' }).click();
  await page.waitForSelector('[data-testid="fanfic-person"][data-name="林夕"][data-gone="true"] >> text=离开了雾港');
  assert.equal(await page.isChecked('[data-testid="fanfic-person"][data-name="林夕"] input'), false);
  await page.locator('[data-testid="fanfic-event"]', { hasText: '第2章' }).click();
  await page.waitForSelector('[data-testid="fanfic-moment"] >> text=第2章 旧信');
  await page.waitForSelector('[data-testid="fanfic-person"][data-name="林夕"]:not([data-gone])');
  assert.equal(await page.locator('[data-testid="fanfic-person"] input:checked').count(), 2);
  await page.locator('[data-testid="fanfic-person"][data-name="林夕"] input').check();
  await page.locator('[data-testid="fanfic-person"][data-name="老周"] input').check();
  assert.equal(await page.locator('[data-testid="fanfic-person"] input:checked').count(), 3);
  await page.evaluate(() => document.querySelector('[data-testid="fanfic-entry"]')?.scrollIntoView({ block: 'start' }));
  await shot(page, '98b-fanfic-point');
  // 让 AI 想几个"如果"，挑一个；主角是原作人物沈遥
  await page.click('[data-testid="fanfic-suggest"]');
  await page.waitForSelector('[data-testid="fanfic-idea"]');
  assert.equal(await page.locator('[data-testid="fanfic-idea"]').count(), 3);
  await page.locator('[data-testid="fanfic-idea"]').first().click();
  assert.match(await page.inputValue('[data-testid="fanfic-change"]'), /如果林夕那天没有离开雾港/);
  await page.click('[data-testid="fanfic-protagonist-canon"]');
  await page.selectOption('[data-testid="fanfic-protagonist-person"]', { label: '沈遥' });
  await page.locator('[data-testid="fanfic-protagonist-person"]').scrollIntoViewIfNeeded();
  await shot(page, '99-create-fanfic');
  step('新建同人世界：原作页进来选好原作；第 5 章之后林夕已经离开（不默认带），第 2 章之后默认带 2 个、勾上另外的；AI 想的"如果"；主角是沈遥');

  // 创世：多一步「原作」，原作人物不再另写
  const fanBefore = server.requests.length;
  await page.click('[data-testid="create-world"]');
  await page.waitForSelector('[data-testid="genesis-steps"] [data-step="canon"]');
  await page.waitForSelector('[data-step="opening"][data-status="done"]', { timeout: 90_000 });
  assert.equal(await page.getAttribute('[data-step="canon"]', 'data-status'), 'done');
  await page.waitForSelector('[data-testid="start-play"]:not([disabled])');
  const fanReqs = server.requests.slice(fanBefore).map((r) => JSON.stringify(r));
  assert.equal(fanReqs.filter((r) => r.includes('schema 名：fanfic_character')).length, 3, '三个原作人物各写一次');
  assert.ok(fanReqs.some((r) => r.includes('schema 名：world_brief') && r.includes('如果林夕那天没有离开雾港')), '简报的提示词里有这次的改变');
  let fanDir = '';
  for (const d of await readdir(path.join(dataDir, 'worlds'))) {
    const m = JSON.parse(await readFile(path.join(dataDir, 'worlds', d, 'world.json'), 'utf8')) as { fanfic?: unknown };
    if (m.fanfic) fanDir = path.join(dataDir, 'worlds', d);
  }
  assert.ok(fanDir, '找不到同人世界');
  const fanJson = async (rel: string) => JSON.parse(await readFile(path.join(fanDir, rel), 'utf8'));
  const fanManifest = (await fanJson('world.json')) as { fanfic: { entry: string; later: string; protagonist: { kind: string; name?: string }; people: { name: string }[] } };
  assert.equal(fanManifest.fanfic.entry, 'whatif');
  assert.equal(fanManifest.fanfic.protagonist.kind, 'canon');
  assert.equal(fanManifest.fanfic.protagonist.name, '沈遥');
  assert.deepEqual(fanManifest.fanfic.people.map((p) => p.name).sort(), ['林夕', '沈遥', '老周'].sort());
  const fanChars = new Map<string, { id: string; role: string; _meta: { origin?: string } }>();
  for (const id of await readdir(path.join(fanDir, 'characters'))) {
    const c = (await fanJson(`characters/${id}/character.json`)) as { id: string; name: string; role: string; _meta: { origin?: string } };
    fanChars.set(c.name, c);
  }
  assert.equal(fanChars.get('沈遥')?.role, 'protagonist');
  for (const n of ['林夕', '沈遥', '老周']) assert.equal(fanChars.get(n)?._meta.origin, 'canon', `${n}标成原作`);
  await shot(page, '99a-fanfic-genesis');
  step('同人创世：多一步「原作」，三个原作人物照原作写（标成原作），沈遥是主角，简报里有这次的改变');

  // 概览：同人信息；首页卡片上写着是谁的同人
  await page.click('[data-testid="tab-overview"]');
  await page.waitForSelector('[data-testid="fanfic-card"] >> text=《雾港旧事》的同人 · 如果……');
  await page.waitForSelector('[data-testid="fanfic-card"] >> text=原作人物「沈遥」');
  await shot(page, '99b-fanfic-overview');

  // 角色：原作的标记、出处；按来历筛
  const linId = fanChars.get('林夕')?.id as string;
  const linPanel = `[data-panel="character:${linId}"]`;
  await page.click('[data-testid="tab-characters"]');
  await page.waitForSelector(`${linPanel} [data-testid="origin-tag"][data-origin="canon"]`);
  await page.waitForSelector(`${linPanel} [data-testid="canon-refs"] >> text=第2章 旧信`);
  // 出处准到章：林夕和第 1 章在同一块里读的，但第 1 章里没有她
  assert.doesNotMatch(await page.innerText(`${linPanel} [data-testid="canon-refs"]`), /第1章/);
  const allChars = await page.locator('[data-panel^="character:"]').count();
  assert.equal(allChars, fanChars.size);
  await page.click('[data-testid="origin-filter-canon"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-panel^="character:"]').length === 3);
  await page.click('[data-testid="origin-filter-original"]');
  await page.waitForFunction((n) => document.querySelectorAll('[data-panel^="character:"]').length === n, allChars - 3);
  await page.click('[data-testid="origin-filter-all"]');
  await page.waitForFunction((n) => document.querySelectorAll('[data-panel^="character:"]').length === n, allChars);
  await shot(page, '99c-fanfic-characters');
  // 改了原作的字段：变成「原作改编」，这一项不再标原作
  await page.hover(linPanel);
  await page.click(`[data-testid="edit-character:${linId}"]`);
  const linEdit = `[data-testid="editing-character:${linId}"]`;
  await page.waitForSelector(`${linEdit} [data-testid="canon-appearance.text"]`);
  await page.fill(`${linEdit} [data-testid="field-appearance"]`, '剪了短发，换了一件新外套。');
  await page.click(`${linEdit} [data-testid="save-edit"]`);
  await page.waitForSelector(linEdit, { state: 'detached' });
  await page.waitForSelector(`${linPanel} [data-testid="origin-tag"][data-origin="adapted"]`);
  const linSaved = (await fanJson(`characters/${linId}/character.json`)) as { _meta: { origin: string; canon: { fields: string[] } } };
  assert.equal(linSaved._meta.origin, 'adapted');
  assert.ok(!linSaved._meta.canon.fields.includes('appearance.text'));
  assert.ok(linSaved._meta.canon.fields.includes('speech.examples'));
  await page.click('[data-testid="origin-filter-adapted"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-panel^="character:"]').length === 1);
  await page.click('[data-testid="origin-filter-all"]');
  step('角色：原作标记和出处，按原作 / 改编 / 原创筛；改了林夕的外貌就变成「原作改编」');

  // 世界观页：原作前情、原作后来的发展（默认不给 AI 看；世界设置里改成给导演参考）
  await page.click('[data-testid="tab-worldview"]');
  await page.waitForSelector('[data-testid="canon-text-canon"] >> text=原作前情：雾港的雨一直没停');
  await page.waitForSelector('[data-testid="canon-text-canon"] [data-testid="origin-tag"][data-origin="canon"]');
  await page.waitForSelector('[data-testid="canon-text-canonLater"] >> text=现在不给 AI 看');
  await page.click('[data-testid="open-world-settings"]');
  await page.waitForSelector('[data-testid="world-settings"]');
  assert.equal(await page.inputValue('[data-testid="world-fanfic-later"]'), 'hidden');
  await page.selectOption('[data-testid="world-fanfic-later"]', 'director');
  await page.click('[data-testid="world-settings-save"]');
  await page.waitForSelector('text=已保存这个世界的设置');
  assert.equal(((await fanJson('world.json')) as { fanfic: { later: string } }).fanfic.later, 'director');
  // 只改了这一项：「原作」「世界简报」不算过期（改了林夕，剧情图这些才过期）
  assert.equal(await page.getAttribute('[data-step="canon"]', 'data-stale'), null);
  assert.equal(await page.getAttribute('[data-step="brief"]', 'data-stale'), null);
  await page.waitForSelector('[data-testid="canon-text-canonLater"] >> text=交给导演参考');
  await shot(page, '99d-fanfic-worldview');
  step('世界观页：原作前情（标成原作）、原作后来的发展；世界设置里改成给导演参考');

  // 点出处打开原作那一章
  await page.click('[data-testid="tab-characters"]');
  await page.locator(`${linPanel} [data-testid="canon-refs"] button`).first().click();
  await page.waitForSelector('[data-testid="chapter-title"] >> text=第2章 旧信');
  step('点角色的出处打开原作那一章');

  // 导出：同人世界多一项「原作摘录」，不带的话原样的台词例句、文风例段去掉
  const fanPackage = path.join(dataDir, 'share', '同人.advworld');
  await stubSave(fanPackage);
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=《雾港旧事》同人');
  await page.click('[data-testid="export-world"]');
  await page.waitForSelector('[data-testid="export-dialog"]');
  assert.equal(await page.isChecked('[data-testid="export-part-quotes"]'), true);
  await page.uncheck('[data-testid="export-part-quotes"]');
  await shot(page, '99e-fanfic-export');
  await page.click('[data-testid="export-go"]');
  await page.waitForSelector('[data-testid="export-dialog"]', { state: 'detached' });
  {
    const z = await ZipReader.open(fanPackage);
    const read = async (name: string) => {
      const e = z.entries.find((x) => x.name === name);
      return e ? JSON.parse((await z.read(e)).toString('utf8')) : null;
    };
    const style = (await read('style/style.json')) as { prose: { samples: string[] } };
    assert.deepEqual(style.prose.samples, []);
    for (const n of ['林夕', '沈遥', '老周']) {
      const c = (await read(`characters/${fanChars.get(n)?.id}/character.json`)) as { speech: { examples: string[] } };
      assert.deepEqual(c.speech.examples, [], `${n}的原文台词例句没带`);
    }
    await z.close();
  }
  step('导出同人世界：多一项「原作摘录」，不带时原文的台词例句和文风例段去掉');

  // ───────────── M7 第 2 步：离屏世界模拟（25.3） ─────────────

  // 设置：世界推演没配时跟着书记（书记也没配就用默认）；每 2 拍推演一次，「与此同时」最多每 2 拍一次
  await page.click('[data-nav="settings"]');
  await page.click('button:has-text("职责路由")');
  await page.waitForSelector('[data-testid="role-row-simulator"] >> text=世界推演');
  assert.match((await page.textContent('[data-testid="role-inherit-simulator"]')) ?? '', /^用(默认|书记)$/);
  await page.click('[data-testid="tab-story"]');
  await page.waitForSelector('[data-testid="story-off-modes"]');
  assert.equal(await page.isChecked('[data-testid="story-off-observer"]'), true);
  assert.equal(await page.isChecked('[data-testid="story-off-adv"]'), true);
  assert.equal(await page.isChecked('[data-testid="story-off-chat"]'), false);
  assert.equal(await page.isChecked('[data-testid="story-adv-world"]'), false);
  await page.fill('[data-testid="story-off-every"]', '2');
  await page.fill('[data-testid="story-meanwhile-every"]', '2');
  await shot(page, '100-offscreen-settings');
  await page.click('[data-testid="story-settings-save"]');
  await page.waitForSelector('text=已保存剧情设置');
  {
    const story = (JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')) as { story: StorySettings }).story;
    assert.equal(story.offscreenEvery, 2);
    assert.equal(story.meanwhileEvery, 2);
    assert.equal(story.loreScanDepth, 6, '别的剧情设置不变');
  }
  step('设置里的「不在场的角色」：每 2 拍推演一次，「与此同时」最多每 2 拍一次；世界推演没配时跟着书记');

  // 观察模式：林夕演了两拍以后离场，世界推演写下她在做什么；文本里插进「与此同时」，侧栏的世界动态里有她
  offscreenDrop = { name: '林夕', keep: 2, calls: 0 };
  await page.click('[data-nav="home"]');
  await page.click('[data-testid="world-card"] >> text=雾港谜灯');
  await page.click('[data-testid="start-play"]');
  await page.click('[data-testid="mode-observer"]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="observe-stopped"]');
  await page.selectOption('[data-testid="observe-speed"]', '0');
  await page.click('[data-testid="observe-play"]');
  await page.click('[data-testid="observe-view-text"]');
  await page.waitForSelector('[data-testid="play-event"][data-kind="meanwhile"]', { timeout: 120_000 });
  assert.match((await page.textContent('[data-testid="meanwhile-label"] >> nth=0')) ?? '', /^与此同时 · /);
  await page.waitForSelector('[data-testid="observe-world"] [data-testid="world-dynamics-character"] >> text=林夕', { timeout: 30_000 });
  await page.waitForSelector('[data-testid="observe-world"] [data-testid="world-dynamics-world"] >> text=雾越来越浓');
  await page.click('[data-testid="observe-toggle"]');
  await page.waitForSelector('[data-testid="observe-status"][data-activity="idle"]', { timeout: 30_000 });
  await shot(page, '101-offscreen-observer');
  // 舞台看法：「与此同时」单独一幕，回想里标着
  await page.click('[data-testid="observe-view-stage"]');
  await page.waitForSelector('[data-testid="observe-stage"]');
  // 停在标题卡上时工具条被盖着：用快捷键开回想
  await page.keyboard.press('PageUp');
  await page.waitForSelector('[data-testid="observe-backlog-note"] >> text=与此同时');
  await page.click('[data-testid="observe-panel-close"]');
  step('观察模式：林夕离场以后世界推演写下她在做什么；文本里插了「与此同时」，舞台的回想里标着；侧栏「世界动态」里有她');

  // 这个世界另设：剧情 ADV 里能看世界动态；打开先提醒会剧透
  await page.click('button:has-text("‹ 雾港谜灯")');
  await page.click('[data-testid="open-world-settings"]');
  await page.waitForSelector('[data-testid="world-settings"]');
  await page.selectOption('[data-testid="world-story-adv-world"]', 'true');
  await page.fill('[data-testid="world-story-off-max"]', '2');
  await page.click('[data-testid="world-settings-save"]');
  await page.waitForSelector('text=已保存这个世界的设置');
  {
    // 叫「雾港谜灯」的世界不止一个：找另设了的那个
    const stories: unknown[] = [];
    for (const d of await readdir(path.join(dataDir, 'worlds'))) {
      const w = JSON.parse(await readFile(path.join(dataDir, 'worlds', d, 'world.json'), 'utf8')) as { title: string; story?: unknown };
      if (w.title === '雾港谜灯' && w.story) stories.push(w.story);
    }
    assert.deepEqual(stories, [{ advWorldPanel: true, offscreenMax: 2 }]);
  }
  await page.click('[data-testid="start-play"]');
  await page.click('[data-testid="mode-adv"]');
  await page.click('[data-testid="start-confirm"]');
  await page.waitForSelector('[data-testid="adv-stage"]');
  await advUntil(page, 'menu');
  await page.click('[data-testid="adv-world"]');
  await page.waitForSelector('[data-testid="adv-world-spoiler"]');
  await page.click('[data-testid="adv-world-spoiler-ok"]');
  await page.waitForSelector('[data-testid="adv-world-panel"] [data-testid^="world-dynamics"]');
  await shot(page, '102-offscreen-adv');
  await page.click('[data-testid="adv-panel-close"]');
  offscreenDrop = null;
  step('这个世界另设剧情 ADV 能看「世界动态」：第一次打开先提醒会剧透');

  console.log('✓ 端到端冒烟测试通过');
} catch (err) {
  // 失败时留下现场：页面上的提示（错误提示里常常就是原因）和一张截图（CI 里设置 E2E_FAIL_DIR，失败时上传）
  const page = currentPage as Page | null;
  if (page) {
    const toasts = await page.$$eval('[data-toast]', (els) => els.map((e) => `[${e.getAttribute('data-toast')}] ${e.textContent}`)).catch(() => []);
    if (toasts.length) console.error(`页面上的提示：\n${toasts.join('\n')}`);
    if (pageErrors.length) console.error(`界面里的报错（最后 10 条）：\n${pageErrors.slice(-10).join('\n')}`);
    const body = await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => '');
    if (body) console.error(`页面上的文字：\n${body}`);
    const dir = process.env.E2E_FAIL_DIR ?? shotsDir;
    if (dir) {
      await mkdir(dir, { recursive: true }).catch(() => {});
      await page.screenshot({ path: path.join(dir, 'zz-failure.png') }).catch(() => {});
    }
  }
  throw err;
} finally {
  await app.close();
  await server.close();
  await backupServer.close();
  await rm(dataDir, { recursive: true, force: true });
}
