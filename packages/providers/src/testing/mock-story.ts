/**
 * 模拟服务里的"故事模型"：认出创世和游玩的各类请求，返回格式正确的固定内容。
 * 只用于测试和没有 API Key 时把整个流程走通，内容本身没有意义。
 */

export interface MockMessage {
  role: string;
  content: string;
}

export interface MockRequestInfo {
  messages: MockMessage[];
  /** response_format.json_schema.name，或提示词里写明的 schema 名。 */
  schemaName: string | null;
  /** 这是第几次请求（从 1 开始），用来让重抽的结果不一样。 */
  count: number;
}

const NPC_NAMES = ['林夕', '白鸦', '顾长风', '苏芷', '老陈', '米拉', '夜枭', '阿澈'];
const LOCATIONS = [
  { name: '雾港码头', description: '终年笼罩在薄雾里的旧码头，汽笛声和海鸥声混在一起，货箱堆成迷宫。' },
  { name: '灯塔', description: '废弃多年的灯塔，最近却在午夜重新亮起。螺旋楼梯的尽头锁着一扇铁门。' },
  { name: '鲸骨酒馆', description: '用鲸骨做梁的老酒馆，水手和情报贩子在这里交换消息。' },
  { name: '钟楼档案馆', description: '收藏港口百年记录的档案馆，有一整排被人撕掉的卷宗。' },
];

export function schemaNameOf(body: Record<string, unknown>, messages: MockMessage[]): string | null {
  const rf = body.response_format as { type?: string; json_schema?: { name?: string } } | undefined;
  if (rf?.type === 'json_schema' && rf.json_schema?.name) return rf.json_schema.name;
  for (const m of [...messages].reverse()) {
    const hit = /schema 名：(\w+)/.exec(m.content);
    if (hit?.[1]) return hit[1];
  }
  return null;
}

/** 模拟的演出素材：按请求序号轮换，让相邻几拍的文字不一样（重复检测不会误报）。 */
const NARRATION = [
  '雾从海面上漫过来，煤气灯的光晕被揉成一团团昏黄。',
  '码头上的木板吱呀作响，有人在远处收起了渔网。',
  '一阵冷风灌进门缝，桌上的蜡烛晃了晃，差点熄灭。',
  '钟楼敲了十一下，声音在湿漉漉的石板路上滚出很远。',
  '酒馆里的喧闹忽然低了下去，几个水手交换了一下眼色。',
  '灯塔的光扫过窗户，在墙上留下一道转瞬即逝的白痕。',
  '档案馆的书架之间弥漫着纸张发霉的气味，脚步声被吸得很轻。',
  '潮水退了，礁石上露出一串新鲜的脚印，一直通向灯塔。',
];
/** 括号里第一个词是表情（18.6），后面是动作。 */
const ACTIONS = [
  '平静，压低声音',
  '微笑，把杯子推到一边',
  '难过，盯着窗外',
  '惊讶，从怀里掏出一张旧照片',
  '笑了一下',
  '生气，停下脚步',
  '害羞，摸了摸口袋里的钥匙',
  '愣了一下，回头看了一眼',
];
const LINES = [
  '昨晚我又看见那道光了，比上次亮。',
  '守灯人的日志少了最后三页，你知道是谁拿走的吗？',
  '港务局的人今天来过，问了很多奇怪的问题。',
  '别在雾潮之夜靠近礁石，这是老规矩。',
  '我答应过你父亲，要替他守住这件事。',
  '如果你真想知道，明晚跟我去档案馆。',
  '有人在灯塔的铁门上换了一把新锁。',
  '那艘没有名字的船，又在港外停了一夜。',
];
const pick = <T>(arr: T[], i: number): T => arr[((i % arr.length) + arr.length) % arr.length] as T;

/** 从提示词里抠出 "## 名字" 形式的角色列表（某个标题之下）。 */
function namesUnder(text: string, heading: string): string[] {
  const at = text.indexOf(`# ${heading}`);
  if (at < 0) return [];
  const block = text.slice(at).split(/\n# /)[0] ?? '';
  return [...block.matchAll(/^## ([^\s（\n]+)/gm)].map((m) => m[1] as string);
}

function directorPlan(user: string, count: number): string {
  const now = /# 现在\n地点：([^；\n]*)；在场：([^；\n]*)/.exec(user);
  const allNames = namesUnder(user, '角色（全部信息，包括秘密）');
  let present = (now?.[2] ?? '').split('、').filter((n) => n && n !== '无');
  if (!present.length) present = allNames.slice(0, 2);
  // 每隔几拍让一个没在场的角色登场
  const absent = allNames.filter((n) => !present.includes(n));
  if (count % 4 === 0 && absent[0]) present = [...present, absent[0]];
  const locBlock = user.slice(user.indexOf('# 地点')).split(/\n# /)[0] ?? '';
  const locations = [...locBlock.matchAll(/^- ([^：\n]+)：/gm)].map((m) => m[1] as string);
  const here = now?.[1] && now[1] !== '未指定' ? now[1] : (locations[0] ?? '');
  const location = count % 5 === 0 && locations.length > 1 ? pick(locations.filter((l) => l !== here), count) : here;

  const report = plotReport(user);
  const directive = /# 观众的导演指令（尽量满足）\n- (.+)/.exec(user)?.[1];
  const card = /事件卡来打破僵局：「(.+?)」/.exec(user)?.[1];
  const plan = directive
    ? `按观众的要求：${directive}`
    : card
      ? `用事件卡打破僵局：${card}`
      : `（模拟导演 #${count}）${present[0] ?? '众人'}和${present[1] ?? '自己'}围绕灯塔的线索交换情报，气氛逐渐紧张。`;
  // 轮流让不同的人开口
  const order = [...present.slice(count % Math.max(1, present.length)), ...present.slice(0, count % Math.max(1, present.length))];
  const speakers = order.slice(0, 2).map((name, i) => ({ name, intent: i ? '回应，但有所保留' : '抛出新线索' }));
  return JSON.stringify({
    plan,
    location,
    present,
    time: count % 3 === 0 ? `第 ${Math.ceil(count / 3)} 天夜里` : '',
    speakers,
    reveals: count % 6 === 0 && present.length >= 2 ? [{ owner: present[1], to: [present[0]] }] : [],
    // 有「音乐情绪」一节时报一个情绪：每三拍换一个（测换曲要持续几拍）
    mood: moodOf(user, count),
    // 有「CG」一节（还能标）时每一拍都标一张，测引擎按每幕、每章的上限驳回
    cg: user.includes('# CG（可选）')
      ? { title: `灯塔下的约定 ${count}`, description: `（模拟 CG #${count}）${present[0] ?? '众人'}站在雾里的灯塔下，回头看向镜头，远处的灯光穿过雾气。`, cast: present.slice(0, 2) }
      : null,
    ...report,
    check: directive?.includes('检定') ? { var: report.attribute ?? '', dc: 12, label: '仔细观察' } : null,
  });
}

function moodOf(user: string, count: number): string {
  const block = (user.split('# 音乐情绪')[1] ?? '').split(/\n# /)[0] ?? '';
  const ids = [...block.matchAll(/^- ([a-z][a-z0-9_]*)（/gm)].map((m) => m[1] as string);
  return ids.length ? (ids[Math.floor((count - 1) / 3) % ids.length] as string) : '';
}

/**
 * 剧情 ADV 的导演：和观察模式一样报告进度，再给玩家三个选项（其中一个带检定）。
 * 岔路演完时引擎会弹出出口菜单，这里不替玩家选路。
 * 玩家输入里有"跑题"就报告偏离了这一幕、不推进（测跑偏时的四个选项）；剧情图暂停时不报告进度。
 */
function advBeat(user: string, count: number): string {
  const plan = JSON.parse(directorPlan(user, count)) as Record<string, unknown> & { present: string[] };
  const action = /# 玩家这一次的行动\n(.+)/.exec(user)?.[1] ?? '';
  const paused = user.includes('玩家暂停了剧情图');
  const drifting = action.includes('跑题') && !user.includes('玩家想回到这一幕');
  const report = paused || drifting ? { ...plotReport(user), points: [], sceneDone: false, exit: '', offTrack: drifting && !paused } : plotReport(user);
  const ending = user.includes('这是结局幕');
  const who = plan.present[0] ?? '对方';
  const options = ending
    ? []
    : [
        { label: `追问${who}灯塔的事`, exit: '', check: null },
        { label: '仔细观察四周', exit: '', check: { var: report.attribute ?? '', dc: 12, label: '仔细观察四周' } },
        { label: '先把话题岔开', exit: '', check: null },
      ];
  return JSON.stringify({ ...plan, ...report, options });
}

/** 剧情 ADV 跑偏时"就这样走"：把跑偏的这一段写成一幕，接回列出的最后一个幕。 */
function advDetour(user: string): string {
  const block = (name: string) => (user.split(`# ${name}`)[1] ?? '').split(/\n# /)[0] ?? '';
  const targets = [...block('演完之后可以接回的幕').matchAll(/^- (sc_\d+)「/gm)].map((m) => m[1] as string);
  const location = /^- (\S+)/m.exec(block('地点'))?.[1] ?? '';
  const who = /^- ([^：\n]+)/m.exec(block('角色'))?.[1] ?? '';
  return JSON.stringify({
    title: '酒馆里的插曲',
    what: '主角在酒馆里打听消息，意外听到了一段传闻。',
    points: ['在酒馆里听到传闻', '有人注意到了主角'],
    done: '主角离开酒馆',
    location,
    cast: who ? [who] : [],
    rejoin: targets.at(-1) ?? '',
  });
}

/**
 * 从导演提示词里的「# 剧情图」读出当前幕：每拍报告一个还没演到的要点，最后一个要点演到时说演完了、走第一个出口；
 * 有关系类数值就每拍 +3。ADV 的岔路不替玩家选（提示词里写了"由玩家决定"）。
 */
function plotReport(user: string) {
  const at = user.indexOf('# 剧情图');
  const block = at >= 0 ? (user.slice(at).split(/\n# /)[0] ?? '') : '';
  const undone = [...block.matchAll(/^- \[ \] (\S+)：/gm)].map((m) => m[1] as string);
  const exits = [...(block.split('## 出口')[1] ?? '').matchAll(/^- (sc_\d+)「/gm)].map((m) => m[1] as string);
  const fork = block.includes('由玩家决定');
  const sceneDone = !!block && !block.includes('这是结局幕') && undone.length <= 1;
  const relation = /^- (affinity\.\S+|trust\.\S+)（/m.exec(block)?.[1];
  const attribute = /^- (skill\.\S+)（/m.exec(block)?.[1];
  return {
    points: undone.slice(0, 1),
    sceneDone,
    exit: sceneDone && !fork ? (exits[0] ?? '') : '',
    offTrack: false,
    set: relation ? [{ var: relation, op: '+', value: 3 }] : [],
    ...(attribute ? { attribute } : {}),
  };
}

/** 剧情图：创世时 6 幕（一个岔路、一个看好感的结局分歧），续写时 3 幕。 */
/** 沿原作走（23.5）：给了原作事件，前两幕标上对应的事件编号。 */
function followCanon(user: string, graph: string): string {
  if (!user.includes('## 原作接下来的关键事件')) return graph;
  const g = JSON.parse(graph) as { scenes: { canon?: string[] }[] };
  g.scenes.forEach((sc, i) => {
    if (i < 2 && user.includes(`\nE${i + 1} `)) sc.canon = [`E${i + 1}`];
  });
  return JSON.stringify(g);
}

function plotGraph(user: string, sequel: boolean, count: number): string {
  const cast = [...user.matchAll(/^- (char_\d+)：([^\s（\n]+)(（主角)?/gm)].map((m) => ({ id: m[1] as string, name: m[2] as string, hero: !!m[3] }));
  const heroine = cast.find((c) => !c.hero) ?? cast[0] ?? { id: 'char_02', name: '林夕' };
  const locBlock = user.slice(user.indexOf('# 地点')).split(/\n# /)[0] ?? '';
  const locs = [...locBlock.matchAll(/^- ([^：\n（]+)[：（]/gm)].map((m) => (m[1] as string).trim());
  const loc = (i: number) => locs[i % Math.max(1, locs.length)] ?? '';
  if (sequel) {
    const t = `续篇 ${count}`;
    return JSON.stringify({
      premise: '',
      chapters: [{ title: `${t}：新的潮汐` }],
      variables: [],
      scenes: [
        { id: 'n1', chapter: 1, title: `${t}：余波`, what: '平静之下，新的异常出现了', points: ['新的线索', '旧日的约定'], done: '主角决定追查', location: loc(0), cast: [heroine.name], exits: [{ to: 'n2' }] },
        { id: 'n2', chapter: 1, title: `${t}：风暴前夜`, what: '风暴逼近雾港', points: ['风暴逼近', '众人做出选择'], done: '风暴来临', location: loc(1), exits: [{ to: 'n3' }] },
        { id: 'n3', chapter: 1, title: `${t}：潮汐归来`, what: '风暴过去，雾港迎来新的早晨', ending: { kind: 'good', text: '写出风暴过后的清晨' } },
      ],
      threads: [],
    });
  }
  const aff = `affinity.${heroine.id}`;
  // 选了不用数值（20.2）：没有数值，出口不带条件
  if (user.includes('这个故事不用数值')) {
    const g = JSON.parse(plotGraph(user.replace(/这个故事不用数值/g, ''), false, count)) as {
      variables: unknown[];
      scenes: { exits?: { if?: unknown; check?: unknown }[]; default?: string }[];
    };
    g.variables = [];
    for (const s of g.scenes) for (const e of s.exits ?? []) delete e.if, delete e.check;
    return JSON.stringify(g);
  }
  return JSON.stringify({
    premise: '灯塔重新亮起，牵出十年前守灯人失踪的真相，以及整个雾港守护的秘密。',
    chapters: [{ title: '归乡' }, { title: '雾潮之夜' }],
    variables: [
      { id: aff, label: `${heroine.name}的好感`, type: 'number', initial: 30, min: 0, max: 100, category: 'relationship' },
      { id: 'flag.found_log', label: '找到了守灯人日志', type: 'boolean', initial: false, category: 'other' },
      { id: 'skill.insight', label: '洞察', type: 'number', initial: 1, min: -2, max: 5, category: 'attribute' },
    ],
    scenes: [
      {
        id: 'sc_01', chapter: 1, title: '归乡', what: '主角回到雾港，察觉所有人都在隐瞒灯塔的事', points: ['码头重逢', '灯塔又亮了'],
        done: '主角决定怎么调查灯塔', location: loc(0), cast: [heroine.name],
        exits: [
          { to: 'sc_02', label: `和${heroine.name}一起去灯塔`, when: '主角邀请同伴同行' },
          { to: 'sc_03', label: '独自去档案馆', when: '主角决定一个人查' },
        ],
      },
      { id: 'sc_02', chapter: 1, title: '同行', what: `主角和${heroine.name}在雾里走向灯塔`, points: ['并肩走过栈桥', '她说出那晚看到的人影'], done: '两人到了灯塔下', location: loc(1), cast: [heroine.name], exits: [{ to: 'sc_04' }] },
      { id: 'sc_03', chapter: 1, title: '档案馆', what: '主角独自翻查港口的旧档案', points: ['被撕掉的卷宗', '守灯人日志的线索'], done: '找到通往灯塔的线索', location: loc(3), exits: [{ to: 'sc_04' }] },
      {
        id: 'sc_04', chapter: 2, title: '雾潮之夜', what: '在雾潮之夜登上灯塔，直面真相', points: ['登上灯塔', '真相的一角'], done: '真相揭开', location: loc(1),
        exits: [
          { to: 'sc_05', label: '告诉她真相', when: '两人彼此信任', if: { gte: [aff, 40] } },
          { to: 'sc_06', label: '独自承担', when: '其他情况' },
        ],
        default: 'sc_06',
      },
      { id: 'sc_05', chapter: 2, title: '守望', what: '主角留下，成为新的守灯人', ending: { kind: 'good', text: '两人一起点亮灯塔' } },
      { id: 'sc_06', chapter: 2, title: '离港', what: '主角公开真相后离开雾港', ending: { kind: 'normal', text: '渡船离开时灯塔熄灭' } },
    ],
    threads: [{ text: '日志缺失的最后三页', payoff: '在灯塔顶层找到' }],
  });
}

/** 合演的写手：刚回到场上的人说一句自己不在场时做的事（25.3）。 */
function returningLines(system: string): string[] {
  const at = system.indexOf('# 刚回到场上的人不在场时做了什么');
  if (at < 0) return [];
  const block = system.slice(at).split(/\n# /)[0] ?? '';
  return [...block.matchAll(/^- ([^：\n]+)：([^；\n]+)/gm)].slice(0, 1).map((m) => `【${m[1]}】（压低声音）我这几天没闲着——${(m[2] as string).replace(/（模拟推演 #\d+）/, '')}`);
}

/** 返回 undefined 表示不是故事相关的请求。 */
export function storyReply(info: MockRequestInfo): string | undefined {
  const system = info.messages.find((m) => m.role === 'system')?.content ?? '';
  const firstUser = info.messages.find((m) => m.role === 'user')?.content ?? '';
  const lastUser = [...info.messages].reverse().find((m) => m.role === 'user')?.content ?? '';

  switch (info.schemaName) {
    case 'world_brief':
      return JSON.stringify({
        title: '雾港谜灯',
        logline: '废弃的灯塔在午夜重新亮起，刚回到故乡雾港的你，发现所有人都在对灯塔的事守口如瓶。',
        genre: '海港悬疑',
        tone: '阴郁中带着温情',
        era: '蒸汽与电灯交替的年代',
        themes: ['归乡', '秘密', '守望'],
        proseStyle: '短句为主，多写声音和气味，对话简洁有留白。',
        artStyle: '水彩质感的日系插画，雾气朦胧，冷色调里点缀昏黄的灯光',
        artNegative: '写实照片感',
        musicStyle: '钢琴和大提琴，慢节奏，带一点海风般的回响',
      });
    case 'world_cast': {
      // 重抽角色这一步、有锁住的角色（M5，20.4）：要补全的照填 id，另外写几个新的
      if (firstUser.includes('# 已经定了的角色')) return castReroll(firstUser, info.count);
      const n = Number(/加上 (\d+) 个其他角色/.exec(firstUser)?.[1] ?? 3);
      const pName = /名字是「(.+?)」/.exec(firstUser)?.[1] ?? '沈默';
      const npcs = NPC_NAMES.slice(0, n);
      return JSON.stringify({ characters: [heroOf(pName, npcs), ...npcs.map((name, i) => npcOf(name, i, pName))] });
    }
    case 'world_locations':
      if (firstUser.includes('# 已经定了的地点')) return locationsReroll(firstUser, info.count);
      return JSON.stringify({
        locations: LOCATIONS.map((l, i) => ({
          ...l,
          connections: [LOCATIONS[(i + 1) % LOCATIONS.length]?.name],
        })),
      });
    case 'world_character': {
      const fixedName = /- 名字：(.+)/.exec(firstUser)?.[1]?.trim();
      const was = /# 要重写的角色（原来的样子）\n## ([^\s（\n]+)/.exec(firstUser)?.[1] ?? '';
      // 「让 AI 加一个」（20.3）：新角色
      const added = firstUser.includes('# 要新加的角色');
      const name = fixedName ?? (added ? `新角色 #${info.count}` : `${was || '无名'}·改`);
      return JSON.stringify({
        name,
        role: firstUser.includes('这是主角') ? 'protagonist' : 'npc',
        gender: '女',
        age: '27',
        summary: `${name}，重写过的角色（模拟 #${info.count}）`,
        appearance: '换了一身深色的长外套',
        imagePrompt: '黑色长发，灰色眼睛，深色长外套',
        traits: ['冷静', '多疑'],
        speechStyle: '话很少，句尾常带问号',
        speechExamples: ['你确定？'],
        background: `${name}的经历被重新写过一遍（模拟 #${info.count}）。`,
        goals: ['弄清灯塔的秘密'],
        secret: `${name}藏着一封没寄出的信`,
        relationships: [],
      });
    }
    case 'card_character': {
      // 整理角色卡（23.7）：名字照卡片的
      const name = /^名字：(.+)$/m.exec(firstUser)?.[1]?.trim() ?? '无名';
      return JSON.stringify({
        name,
        role: 'heroine',
        gender: '女',
        age: '',
        summary: `${name}，从角色卡整理来的角色（模拟 #${info.count}）`,
        appearance: '',
        imagePrompt: '',
        traits: ['温柔', '固执'],
        speechStyle: '说话轻声细语',
        speechExamples: [],
        background: `${name}的经历，从卡片整理（模拟 #${info.count}）。`,
        goals: [],
        secret: '',
        relationships: [],
      });
    }
    case 'world_location': {
      const fixedName = /- 名字：(.+)/.exec(firstUser)?.[1]?.trim();
      return JSON.stringify({
        name: fixedName ?? (firstUser.includes('# 要新加的地点') ? `新地点 #${info.count}` : `新码头（模拟 #${info.count}）`),
        description: `重写过的地点：潮水拍打着新修的石阶（模拟 #${info.count}）。`,
        connections: [],
      });
    }
    case 'world_lore_entry': {
      const fixedTitle = /- 条目名：(.+)/.exec(firstUser)?.[1]?.trim();
      return JSON.stringify({
        title: fixedTitle ?? (firstUser.includes('# 要新加的设定条目') ? `新设定 #${info.count}` : `重写的设定 #${info.count}`),
        category: '传说',
        content: `重写过的设定正文（模拟 #${info.count}）。`,
        keys: ['传说'],
      });
    }
    case 'world_lore':
      return JSON.stringify({
        entries: [
          { title: '雾潮', category: '规则', content: '每月朔日雾港会被浓雾吞没，持续一整夜，渔船一律不出海。', keys: ['雾潮', '浓雾'], always: true },
          { title: '午夜灯光', category: '事件', content: '废弃十年的灯塔最近三次在午夜亮起，每次都在雾潮之夜。', keys: ['灯塔', '灯光'] },
          { title: '守灯人', category: '历史', content: '灯塔最后一任守灯人十年前失踪，留下一本残缺的日志。', keys: ['守灯人', '日志'] },
        ],
      });
    case 'plot_graph':
      // 观察模式续写新篇章时，系统提示是导演
      return followCanon(firstUser, plotGraph(firstUser, system.includes('导演'), info.count));
    case 'plot_scene':
      return plotScene(firstUser, info.count);
    case 'plot_branch': {
      // 剧情图编辑器的「加一条支线」（20.6）：两幕，最后回到主线或者以结局收尾
      const back = /支线最后一幕的出口指向 (\w+)「/.exec(firstUser)?.[1];
      return JSON.stringify({
        label: `走另一条路（模拟 #${info.count}）`,
        when: '主角想先弄清楚别的事',
        oldLabel: '照原来的打算',
        oldWhen: '其他情况',
        scenes: [
          { id: 'b1', title: `支线 #${info.count}`, what: '主角绕到码头背面，发现一艘没登记的小船', points: ['没登记的小船'], done: '记下船名', location: LOCATIONS[0]?.name, exits: [{ to: 'b2' }] },
          back
            ? { id: 'b2', title: `支线尾声 #${info.count}`, what: '带着船名回到主线', points: ['船名的含义'], done: '想通船名的含义', exits: [{ to: back }] }
            : { id: 'b2', title: `支线结局 #${info.count}`, what: '主角坐上小船离开雾港', ending: { kind: 'bad', text: '雾里再也看不见灯塔' } },
        ],
      });
    }
    case 'bgm_moods': {
      // 本地曲库按文件名挑情绪：第 i 个文件挑情绪表里的第 i 个情绪
      const ids = [...lastUser.matchAll(/^- ([a-z][a-z0-9_]*)（/gm)].map((m) => m[1] as string);
      const files = [...lastUser.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
      return JSON.stringify({ files: files.map((index) => ({ index, mood: ids[index % Math.max(1, ids.length)] ?? '' })) });
    }
    case 'voice_cast': {
      // 分配音色：按性别挑描述里有"女声 / 男声"的，主要角色不重复
      const section = (title: string) => lastUser.split(/^# /m).find((b) => b.startsWith(title)) ?? '';
      const rows = (block: string) => [...block.matchAll(/^- ([^｜\n]+)｜([^\n]*)$/gm)].map((m) => [m[1] as string, m[2] as string] as const);
      const chars = rows(section('要挑音色的角色'));
      const voices = rows(section('音色表'));
      const used = new Set<string>();
      const out = chars.map(([id, rest]) => {
        const female = /｜女/.test(`｜${rest}`);
        const want = female ? '女声' : '男声';
        const v = voices.find(([vid, d]) => d.includes(want) && !used.has(vid)) ?? voices.find(([vid]) => !used.has(vid)) ?? voices[0];
        if (v) used.add(v[0]);
        return { characterId: id, voiceId: v?.[0] ?? '' };
      });
      return JSON.stringify({ voices: out });
    }
    case 'director_plan':
      return directorPlan(lastUser, info.count);
    case 'adv_beat':
      return advBeat(lastUser, info.count);
    case 'adv_detour':
      return advDetour(lastUser);
    case 'extra_character': {
      const name = /# 这个人\n名字：(.+)/.exec(lastUser)?.[1] ?? '路人';
      return JSON.stringify({
        sameAs: '',
        gender: '男',
        age: '50 多岁',
        summary: `${name}，在港口开了二十年小酒馆，消息灵通。`,
        appearance: '矮胖，花白的短发，围着一条洗得发白的帆布围裙，袖子挽到手肘。',
        imagePrompt: '男性，50 多岁，矮胖，花白短发，帆布围裙，挽起的袖子',
        traits: ['精明', '爱打听'],
        speech: '说话慢吞吞的，爱用反问句',
      });
    }
    case 'offscreen_sim': {
      // 离屏推演（25.3）：每个人去一个不是主线所在的地点；第一个人标值得一看、带一件找上门的事
      const names = namesUnder(firstUser, '要推演的角色');
      const locBlock = firstUser.slice(firstUser.indexOf('# 地点')).split(/\n# /)[0] ?? '';
      const locations = [...locBlock.matchAll(/^- ([^：\n]+)：/gm)].map((m) => m[1] as string);
      const here = /主线在「(.+?)」/.exec(firstUser)?.[1];
      const away = locations.filter((l) => l !== here);
      return JSON.stringify({
        characters: names.map((name, i) => ({
          name,
          where: away[(info.count + i) % Math.max(1, away.length)] ?? '不明',
          did: `${name}去码头打听那艘没有名字的船，问到了一个陌生的名字（模拟推演 #${info.count}）`,
          mood: '心事重重',
          condition: '',
          goal: '离真相近了一步',
          relations: [],
          learned: ['码头的人说那艘船每逢雾潮就会出现'],
          hook: i === 0 ? { what: `${name}托人送来一张字条，约人在灯塔下见面`, inBeats: 2, target: '', place: '' } : null,
          major: false,
          show: i === 0,
        })),
        world: `雾越来越浓，港务局贴出告示：今晚禁止出海（模拟 #${info.count}）。`,
      });
    }
    case 'story_memory': {
      const names = [...firstUser.slice(0, firstUser.indexOf('# 之前的前情提要')).matchAll(/^- (\S+)/gm)].map((m) => m[1]);
      return JSON.stringify({
        summary: `前情提要：众人围绕灯塔的线索各怀心事。（模拟记忆 #${info.count}）`,
        characters: names.map((name) => ({ name, knows: `${name}记得最近发生的几件事（模拟 #${info.count}）` })),
      });
    }
    case 'source_chunk':
    case 'source_reference':
      return sourceChunk(firstUser, info.schemaName === 'source_reference', info.count);
    case 'source_memory_people':
    case 'source_memory_world':
    case 'source_memory_events':
      return sourceMemory(firstUser, info.schemaName);
    case 'source_volume': {
      const v = /# 「(.+?)」各章的摘要/.exec(firstUser)?.[1] ?? '';
      return JSON.stringify({ summary: `「${v}」的摘要：雾港里的人围着旧信和灯塔打转（模拟 #${info.count}）。` });
    }
    case 'source_review': {
      // 名单里"老周"和"周叔"分成了两个人：建议合并
      const names = [...firstUser.matchAll(/^\d+\. ([^（：\n]+)/gm)].map((m) => m[1]?.trim() ?? '');
      const merges = names.includes('老周') && names.includes('周叔') ? [{ names: ['老周', '周叔'], reason: '周叔就是老周（模拟）' }] : [];
      return JSON.stringify({ merges, splits: [] });
    }
    case 'style_learn': {
      // 候选段落按〔n〕编号：挑第 1、3、5 段（有几段挑几段）
      const n = [...firstUser.matchAll(/^〔(\d+)〕$/gm)].length;
      const picks = [1, 3, 5].filter((i) => i <= n);
      return JSON.stringify({
        picks,
        description: `（模拟文风 #${info.count}）短句多，节奏平稳；叙述贴着人物的动作和眼前的景物写，少写心理；对话用引号，说话动词多用"说"；常用比喻写雾和海，不用网络用语。`,
        pov: 'third',
      });
    }
    case 'speech_learn': {
      // 每个人：挑第 1、2 句，写一句说话方式
      const people: { name: string; style: string; picks: number[] }[] = [];
      for (const block of firstUser.split(/^## /m).slice(1)) {
        const name = /^([^（：\n]+)/.exec(block)?.[1]?.trim() ?? '';
        const n = [...block.matchAll(/^〔(\d+)〕/gm)].length;
        if (name) people.push({ name, style: `${name}说话简短直接，爱用反问（模拟 #${info.count}）`, picks: [1, 2].filter((i) => i <= n) });
      }
      return JSON.stringify({ people });
    }
    case 'fanfic_character': {
      // 同人的「原作」这一步（23.5）：照原作写一个人物，台词例句挑第 1、2 句
      const name = /# 要写的原作人物：([^（\n]+)/.exec(firstUser)?.[1]?.trim() ?? '无名';
      const n = [...firstUser.matchAll(/^〔(\d+)〕/gm)].length;
      const others = [...firstUser.slice(firstUser.indexOf('# 世界里还有这些原作人物')).matchAll(/^- ([^：\n]+)/gm)].map((m) => m[1]?.trim() ?? '');
      return JSON.stringify({
        aliases: [],
        role: firstUser.includes('role 写 protagonist') ? 'protagonist' : 'npc',
        gender: '女',
        age: '二十出头',
        summary: `${name}，原作里的人（模拟同人 #${info.count}）`,
        appearance: `${name}穿着旧外套，头发被海风吹乱。`,
        imagePrompt: '旧外套，被风吹乱的黑发',
        traits: ['沉默', '固执'],
        values: ['承诺'],
        fears: ['被遗忘'],
        speechStyle: `${name}说话不多，句子短（照原文台词，模拟）`,
        picks: [1, 2].filter((i) => i <= n),
        background: `${name}到这一刻为止的经历（照原作，模拟 #${info.count}）`,
        goals: ['弄清灯塔的事'],
        secret: '',
        relationships: others[0] ? [{ to: others[0], type: '旧识', affinity: 20 }] : [],
      });
    }
    case 'fanfic_world': {
      const heads = (title: string) => {
        const at = firstUser.indexOf(title);
        if (at < 0) return [];
        const rest = firstUser.slice(at + title.length);
        const end = rest.search(/^# /m);
        return [...(end < 0 ? rest : rest.slice(0, end)).matchAll(/^## ([^（\n]+)/gm)].map((m) => m[1]?.trim() ?? '');
      };
      const places = heads('# 原作的地点');
      const terms = heads('# 原作的术语');
      return JSON.stringify({
        locations: places.slice(0, 3).map((name, i) => ({ name, description: `${name}：照原作写的地点（模拟 #${info.count}）`, connections: places[(i + 1) % places.length] ? [places[(i + 1) % places.length]] : [] })),
        lore: terms.slice(0, 3).map((title) => ({ title, category: '物品', content: `${title}：照原作写的设定（模拟 #${info.count}）`, keys: [title] })),
      });
    }
    case 'fanfic_whatif':
      return JSON.stringify({
        ideas: [
          { text: `如果林夕那天没有离开雾港（模拟 #${info.count}）`, why: '她留下来，旧信的事就会提前揭开' },
          { text: '如果灯塔那一夜没有亮', why: '没人会注意到雾里的汽笛' },
          { text: '如果老周把信交给了别人', why: '秘密落到了不该知道的人手里' },
        ],
      });
    case 'story_opening': {
      const loc = /# 地点\n- ([^：\n]+)：/.exec(firstUser)?.[1] ?? LOCATIONS[0]?.name;
      const first = /# 其他角色\n## ([^\s（\n]+)/.exec(firstUser)?.[1] ?? '林夕';
      return JSON.stringify({
        location: loc,
        present: [first],
        narration: '汽笛声穿过薄雾。你拎着旧皮箱走下渡船，码头上的煤气灯一盏接一盏亮起。\n远处，那座废弃十年的灯塔，正一明一暗地闪着光。',
        lines: [{ speaker: first, text: '（站在栈桥尽头）……你还是回来了。灯塔的事，你也看见了吧？' }],
      });
    }
  }

  // 只重写一个字段（M5，20.4）：直接给新的文字
  const field = /请只重写「(.+?)」这一项/.exec(lastUser);
  if (field) return `重写过的${(field[1] ?? '').replace(/（.*$/, '')}（模拟 #${info.count}）`;

  if (lastUser.includes('写一篇「原作前情」')) {
    return `原作前情：雾港的雨一直没停。林夕在码头收到一封没有署名的旧信，信里提到十年前熄灭的灯塔；老周劝她别再追问，可她还是去了灯塔下面。那一夜，灯塔第一次重新亮了起来，所有人都在装作没有看见。（模拟前情 #${info.count}）`;
  }

  if (lastUser.includes('世界观正文')) {
    return [
      '## 概况',
      '雾港是一座建在海湾里的旧港口城市，蒸汽机和电灯刚刚开始取代煤油灯。',
      '## 历史',
      '百年前，第一任守灯人在礁石上建起灯塔，从此雾港再没有船只触礁。',
      '## 社会与势力',
      '港务局、渔民行会和走私商人三方维持着脆弱的平衡。',
      '## 规则',
      '每逢雾潮之夜，雾中会传来不属于任何船只的汽笛声。',
      '## 当前局势',
      '废弃十年的灯塔突然在午夜亮起，港务局封锁了消息，渔民行会开始暗中调查。',
    ].join('\n');
  }

  if (system.includes('书记员')) {
    return `前情提要：主角回到雾港，与在场的人谈起了灯塔。（模拟摘要 #${info.count}）`;
  }

  // 「与此同时」插叙（25.3）：旁白两句，中间那个人自言自语一句
  if (system.includes('写一小段「与此同时」')) {
    const who = /［人物］\n- ([^\s（：\n]+)/.exec(lastUser)?.[1] ?? '林夕';
    const where = /［地点］([^：\n]+)/.exec(lastUser)?.[1] ?? '雾里';
    return [`与此同时，${where}。${who}独自站在潮湿的石阶上，手里攥着一张折了又折的纸条。`, `${who}：……再等一晚就好。`, '远处的灯塔闪了一下，又暗了下去。'].join('\n');
  }

  // 观察模式：合并模式的编剧（一次写出整拍）。每拍大约两次请求，按拍数轮换素材
  if (system.includes('演员兼旁白') && system.includes('没有玩家')) {
    const present = namesUnder(system, '在场角色');
    const n = Math.floor(info.count / 2);
    const a = present[n % Math.max(1, present.length)] ?? '林夕';
    const b = present[(n + 1) % Math.max(1, present.length)] ?? a;
    return [
      pick(NARRATION, n),
      `【${a}】（${pick(ACTIONS, n)}）${pick(LINES, n)}`,
      `【${b}】（${pick(ACTIONS, n + 3)}）${pick(LINES, n + 5)}`,
      ...returningLines(system),
    ].join('\n');
  }

  // 剧情 ADV：演员兼旁白演出玩家的行动和检定结果
  if (system.includes('剧情 ADV（视觉小说）的「演员兼旁白」')) {
    const present = namesUnder(system, '在场角色');
    const a = present[info.count % Math.max(1, present.length)] ?? '林夕';
    const act = /［玩家(?:选择|输入的行动（[^）]*）)：([^］\n]+)］/.exec(lastUser)?.[1];
    const check = /［检定］(.+?)：掷出[^，]*，难度 \d+，([^。]+)。/.exec(lastUser);
    const ending = /［结局］(.+?)：/.exec(lastUser)?.[1];
    return [
      act ? `你决定：${act}。` : pick(NARRATION, info.count),
      check ? `（${check[1]}——${check[2]}）` : '',
      `【${a}】（${pick(ACTIONS, info.count)}）${pick(LINES, info.count)}`,
      // 玩家去找码头老板：世界里没有这个人，演员让他临时出场（测临时人物）
      act?.includes('码头老板') ? '【码头老板】（擦着杯子）这几天雾大，船都不出港了。' : '',
      ending ? `故事在这里落下帷幕：${ending}。` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // 观察模式：分演模式的旁白和演员
  if (system.startsWith('你是互动故事的旁白')) {
    return pick(NARRATION, Math.floor(info.count / 3));
  }
  const actor = /^你是演员，在一部互动故事里扮演「(.+?)」/.exec(system)?.[1];
  if (actor) {
    // 刚回到场上：说一句自己不在场时做的事（25.3）
    const off = /# 你不在场时做的事[^\n]*\n- ([^\n]+)/.exec(system)?.[1];
    if (off) return `（${pick(ACTIONS, info.count)}）我这几天没闲着——${off.replace(/（模拟推演 #\d+）/, '')}`;
    return `（${pick(ACTIONS, info.count)}）${pick(LINES, info.count)}`;
  }

  if (system.includes('演员兼旁白')) {
    const present = /# 在场角色\n## ([^\s（\n]+)/.exec(system)?.[1] ?? '林夕';
    const action = /的行动］\n([\s\S]*)$/.exec(lastUser)?.[1]?.trim();
    const variants = ['沉默了一会儿', '轻轻叹了口气', '把目光移向灯塔', '攥紧了衣角'];
    const v = variants[info.count % variants.length];
    if (action) {
      return `海风把你的话吹散了一半。\n【${present}】（${v}）「${action}」……你真的想知道？\n远处又传来一声汽笛。`;
    }
    return `雾越来越浓了。\n【${present}】（${v}）我们不能一直站在这里。`;
  }

  return undefined;
}

/** 读原作（23.3）用的人物、地点、术语：原文里出现了才写。 */
const SOURCE_PEOPLE = ['沈遥', '老周', '周叔', '林夕', '白鸦', '顾长风', '苏芷', '阿澈'];
const SOURCE_PLACES = ['雾港', '旧邮局', '灯塔', '码头', '钟楼'];
const SOURCE_TERMS = [
  { name: '旧信', kind: '物品', description: '没有人来取的旧信（模拟）' },
  { name: '守灯会', kind: '组织', description: '守着灯塔的人（模拟）' },
];

/** 模拟读一块原文：按原文里出现的名字写人物、地点、事件，台词从"某某说：「……」"里抄，再故意编一句原文里没有的（引擎应当丢掉）。 */
function sourceChunk(prompt: string, reference: boolean, count: number): string {
  const body = /# 原文\n([\s\S]*?)\n\n# 要写的/.exec(prompt)?.[1] ?? '';
  const parts = body.split(/^〔\d+〕$/m).slice(1);
  const heading = (t: string) => t.trim().split('\n')[0]?.trim() ?? '';
  const present = SOURCE_PEOPLE.filter((n) => body.includes(n));
  const people = present.map((name) => ({
    name,
    aliases: name === '沈遥' && body.includes('小遥') ? ['小遥'] : [],
    facts: [`${name}出现在「${heading(parts[0] ?? body)}」`],
    relations: name === '沈遥' && present.includes('老周') ? [{ to: '老周', relation: '邻居' }] : [],
    // 正文里状态变化写上发生在第几章（〔〕里的数字）
    changes:
      name === '林夕' && body.includes('离开')
        ? [reference ? '离开了雾港' : { text: '离开了雾港', part: Math.max(1, parts.findIndex((t) => t.includes('离开')) + 1) }]
        : [],
  }));
  const places = SOURCE_PLACES.filter((n) => body.includes(n)).map((name) => ({ name, description: `${name}（模拟）` }));
  const terms = SOURCE_TERMS.filter((t) => body.includes(t.name));
  if (reference) return JSON.stringify({ people, places, terms });
  const events = parts.flatMap((t, i) => {
    const who = SOURCE_PEOPLE.filter((n) => t.includes(n));
    return [{ text: `「${heading(t)}」里发生的事`, who, where: SOURCE_PLACES.find((n) => t.includes(n)) ?? '', weight: (i % 3) + 1, fork: t.includes('决定'), part: i + 1 }];
  });
  const quotes = [...body.matchAll(/(\S{2,3})说：[「“]([^」”]+)[」”]/g)].map((m) => ({ speaker: m[1] ?? '', text: m[2] ?? '' }));
  if (present[0]) quotes.push({ speaker: present[0], text: '这句话原文里没有（模拟）' });
  return JSON.stringify({
    people,
    places,
    terms,
    events,
    quotes,
    parts: parts.map((t, i) => ({ part: i + 1, summary: `「${heading(t)}」的摘要（模拟 #${count}）` })),
  });
}

/** 模拟凭记忆说一部作品：说明里写了"不知道"就说不知道。 */
function sourceMemory(prompt: string, schema: string | null): string {
  // 书名那一行的说明（括号里）写了"不知道这部"
  if (/（[^）]*不知道这部[^）]*）/.test(prompt.split('\n')[1] ?? '')) return JSON.stringify({ known: false });
  if (schema === 'source_memory_people') {
    return JSON.stringify({
      known: true,
      people: [
        { name: '星野', aliases: ['小星'], facts: ['主角，凭记忆写的（模拟）'], relations: [{ to: '月岛', relation: '搭档' }], changes: [] },
        { name: '月岛', aliases: [], facts: ['星野的搭档（模拟）'], relations: [], changes: ['后来离开了队伍'] },
      ],
    });
  }
  if (schema === 'source_memory_world') {
    return JSON.stringify({ known: true, places: [{ name: '天空城', description: '浮在云上的城（模拟）' }], terms: [{ name: '星核', kind: '物品', description: '城的动力（模拟）' }] });
  }
  return JSON.stringify({
    known: true,
    events: [
      { text: '星野来到天空城', who: ['星野'], where: '天空城', weight: 2, fork: false },
      { text: '星野决定和月岛组队', who: ['星野', '月岛'], where: '天空城', weight: 3, fork: true },
    ],
  });
}

/** 第一次写角色时的主角。 */
function heroOf(name: string, npcs: readonly string[]) {
  return {
    name,
    role: 'protagonist',
    gender: '男',
    age: '24',
    summary: '离开雾港多年后回乡的年轻记者',
    appearance: '风衣、旧相机，眼神总在找什么',
    imagePrompt: '黑色短发，深棕色眼睛，瘦高，灰色长风衣，脖子上挂着旧相机',
    traits: ['好奇', '固执'],
    speechStyle: '简短直接',
    background: '十年前父亲在灯塔失踪，此后离开雾港。',
    goals: ['查清灯塔重新亮起的原因'],
    relationships: npcs[0] ? [{ to: npcs[0], type: '青梅竹马', affinity: 40 }] : [],
  };
}

/** 第一次写角色时的其他角色（第一个是女主角）。 */
function npcOf(name: string, i: number, hero: string) {
  return {
    name,
    role: i === 0 ? 'heroine' : 'npc',
    gender: i % 2 ? '男' : '女',
    age: String(20 + i * 7),
    summary: `${name}，雾港的居民，似乎知道些什么`,
    appearance: '被海风吹得有些凌乱的头发',
    imagePrompt: i === 0 ? '栗色及肩长发，琥珀色眼睛，深蓝色呢子大衣，白色围巾' : `${i % 2 ? '短发' : '马尾'}，灰色眼睛，粗布外套`,
    traits: ['谨慎', '善良'],
    values: ['家人'],
    fears: ['大雾'],
    speechStyle: '说话前总要停顿一下',
    speechExamples: ['……你还是回来了。'],
    background: `${name}一直住在雾港。`,
    goals: ['守住一个秘密'],
    secret: `${name}在灯塔亮起那晚见过一个人影`,
    relationships: [{ to: hero, type: i === 0 ? '青梅竹马' : '旧识', affinity: 20 }],
  };
}

/** 重抽角色这一步、有锁住的角色：要补全的照填 id，新角色用没出现过的名字。 */
function castReroll(prompt: string, count: number): string {
  const partial = [...prompt.matchAll(/## 要补全的角色（id：(\w+)）\n[^\n]*\n((?:- .+\n?)*)/g)].map((m) => ({
    id: m[1] as string,
    name: /- 名字：(.+)/.exec(m[2] ?? '')?.[1]?.trim(),
    hero: /- 定位（role）：protagonist/.test(m[2] ?? ''),
  }));
  const fresh = Number(/另外再写 (\d+) 个新角色/.exec(prompt)?.[1] ?? 0);
  const used = new Set([...prompt.matchAll(/^## ([^\s（\n]+)/gm)].map((m) => m[1]));
  const pool = NPC_NAMES.filter((n) => !used.has(n));
  // 新建世界时选项里定了主角（或者指定了几个角色）：和第一次写角色一样写，定了的照填 id
  if (!NPC_NAMES.some((n) => used.has(n) || partial.some((p) => p.name === n))) {
    const npcs = pool.slice(0, fresh);
    const hero = partial.find((p) => p.hero)?.name ?? '沈默';
    return JSON.stringify({
      characters: [
        ...partial.map((p, i) =>
          // 指定的角色补一个别称：世界观里正好有这个词，测"这一步自己补的别称不算上游改过"
          p.hero ? { ...heroOf(hero, npcs), id: p.id } : { ...npcOf(p.name ?? `补全的角色${i}`, npcs.length + i, hero), aliases: ['守灯人'], id: p.id },
        ),
        ...npcs.map((name, i) => ({ ...npcOf(name, i, hero), id: '' })),
      ],
    });
  }
  const pick = (i: number) => pool[(count + i) % Math.max(1, pool.length)] ?? `新角色${i}`;
  const one = (name: string, i: number, id = '') => ({
    id,
    name,
    role: prompt.includes('主角已经定了') ? 'npc' : i === 0 && !id ? 'protagonist' : 'npc',
    gender: i % 2 ? '男' : '女',
    age: String(22 + i * 5),
    summary: `${name}，重抽出来的角色（模拟 #${count}）`,
    appearance: '雨衣和旧靴子',
    imagePrompt: '短发，深色雨衣，旧靴子',
    traits: ['沉默'],
    speechStyle: '说话很慢',
    speechExamples: ['……雾又来了。'],
    background: `${name}在雾港长大（模拟 #${count}）。`,
    goals: ['找到失踪的人'],
    secret: '',
    relationships: [],
  });
  return JSON.stringify({
    characters: [
      ...partial.map((p, i) => one(p.name ?? pick(100 + i), i + 1, p.id)),
      ...Array.from({ length: fresh }, (_, i) => one(pick(i), i)),
    ],
  });
}

/** 重抽地点这一步、有锁住的地点。 */
function locationsReroll(prompt: string, count: number): string {
  const partial = [...prompt.matchAll(/## 要补全的地点（id：(\w+)）\n[^\n]*\n((?:- .+\n?)*)/g)].map((m) => ({
    id: m[1] as string,
    name: /- 名字：(.+)/.exec(m[2] ?? '')?.[1]?.trim(),
  }));
  const range = /另外再写 (\d+)(?:～(\d+))? 个新地点/.exec(prompt);
  const fresh = Number(range?.[1] ?? 0);
  return JSON.stringify({
    locations: [
      ...partial.map((p, i) => ({ id: p.id, name: p.name ?? `补全的地点${i}`, description: `补全过的描述（模拟 #${count}）`, connections: [] })),
      ...Array.from({ length: fresh }, (_, i) => ({ name: `新地点${count}-${i + 1}`, description: `重抽出来的地点（模拟 #${count}）`, connections: [] })),
    ],
  });
}

/** 剧情图编辑器的「重写一幕」「插一幕」（20.6）。重写时出口照原来的写。 */
function plotScene(prompt: string, count: number): string {
  const insertTo = /exits 只写一个：\{"to": "(\w+)"\}/.exec(prompt)?.[1];
  if (insertTo) {
    return JSON.stringify({
      id: 'new',
      title: `过渡 #${count}`,
      what: '两件事之间，主角在路上遇到了一个熟人',
      points: ['熟人带来的消息'],
      done: '听完消息',
      location: LOCATIONS[2]?.name,
      exits: [{ to: insertTo }],
    });
  }
  const id = /id 填 (\w+)。/.exec(prompt)?.[1] ?? 'sc_01';
  const block = /# 要重写的幕（原来的样子）\n(\{[\s\S]*?\n\})/.exec(prompt)?.[1];
  let old: { title?: string; exits?: unknown[]; default?: string; ending?: { kind?: string; text?: string } } = {};
  try {
    old = block ? JSON.parse(block) : {};
  } catch {
    old = {};
  }
  return JSON.stringify({
    id,
    title: `${old.title || id}·改`,
    what: `重写过的这一幕（模拟 #${count}）`,
    points: ['重写过的要点'],
    done: '演完重写过的要点',
    location: LOCATIONS[1]?.name,
    exits: old.exits ?? [],
    default: old.default ?? '',
    ...(old.ending ? { ending: { ...old.ending, text: `重写过的收场（模拟 #${count}）` } } : {}),
  });
}
