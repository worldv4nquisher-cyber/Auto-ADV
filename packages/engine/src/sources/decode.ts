import type { TextEncoding } from '@auto-adv/schema';

/**
 * 认编码（23.2）：有 BOM 按 BOM；能按 UTF-8 严格解码就是 UTF-8；看起来像 UTF-16 就按 UTF-16；
 * 否则 GB18030 和 Big5 各解一遍，乱码少、常用字多的那个。
 */

/** 最常用的简体字（按字频，大约前 500 个）。 */
const COMMON_SIMPLIFIED =
  '的一是了我不人在他有这个上们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动方期它头经长儿回位分爱老因很给名法间斯知世什两次使身者被高已亲其进此话常与活正感见明问力理尔点文几定本公特做外孩相西果走将月十实向声车全信重三机工物气每并别真打太新比才便夫再书部水像眼等体却加电主界门利海受听表德少克代员许先口由死安写性马光白或住难望教命花结乐色更拉东神记处让母父应直字场平报友关放至张认接告入笑内英军候民岁往何度山觉路带万男边风解叫任金快原吃妈变通师立象数四失满战远格士音轻目条呢病始达深完今提求清王化空业思切怎非找片罗钱吗语元喜曾离飞科言干流欢约各即指合反题必该论交终林请医晚制球决窢传画保读运及则房早院量苦火布品近坐产答星精视五连司巴奇管类未朋且婚台夜青北队久乎越观落尽形影红爸百令周吧识步希亚术留市半热送兴造谈容极随演收首根讲整式取照办强石古华拿计您装似足双妻尼转诉米称丽客南领节衣站黑刻统断福城故历惊脸选包紧争另建维绝树系伤示愿持千史谁准联妇纪基买志静阿诗独复痛消社算义竟确酒需单治卡幸兰念举仅钟怕共毛句息功官待究跟穿室易游程号居考突皮哪费倒价图具刚脑永歌响商礼细专黄块脚味灵改据般破引食仍存众注笔甚某沉血备习校默务土微娘须试怀料调广苏显赛查密议底列富梦错座参八除跑亮假印设线温虽掉京初养香停际致阳纸李纳验助激够严证帝饭忘趣支春集丈木研班普导顿睡展跳获艺六波察群皇段急庭创区奥器谢弟店否害草排背止组州朝封睛板角况曲馆育忙质河续哥呼若推境遇雨标姐充围案伦护冷警贝著雪索剧啊船险烟依斗值帮汉慢佛肯闻唱沙局伯族低玩资屋击速顾泪洲团圣旁堂兵七露园牛哭旅街劳型烈姑陈莫鱼异抱宝权鲁简态级票怪寻杀律胜份汽右洋范床舞秘午登楼贵吸责例追较职属渐左录丝牙党继托赶章智冲叶胡吉卖坚喝肉遗救修松临藏担戏善卫药悲敢靠伊村戴词森耳差短祖云规窗散迷油旧适乡架恩投弹铁博雷府压超负勒杂醒洗采毫嘴毕九冰既状乱景席珍童顶派素脱农疑练野按犯拍征坏骨余承置彩灯巨琴免环姆暗换技翻束增忍餐洛塞缺忆判欧层付阵玛批岛项狗休懂武革良恶恋委拥娜妙探呀营退摇弄桌熟诺宣银势奖宫忽套康供优课鸟喊降夏困刘罪亡鞋健模败伴守挥鲜财孤枪禁恐伙杰迹妹遍盖副坦牌江顺秋萨菜划授归浪听凡预奶雄升编典袋莱含盛济蒙棋端腿招释介烧误';

/** 常用字的繁体写法（和简体一样的字已经在上面）。 */
const COMMON_TRADITIONAL =
  '們來時說國對會過後裡經現長點兒樣頭還發從與麼開問動學實這個為關見愛聽讓應覺種邊變親間話員機東體電無氣當總進還樣認車門萬將歲麗書業從親們條歡處師聲傳寫萬兩語連難術區歷團買離錢無間夢樂擊樹場號飛義隊顯舊聖覺題護醫筆衛勢嗎憶記帶鄉報錯優陽禮蘭殺葉滿驚遠緊斷視彈紙聯細單選極導詩歸雖嘆劍廳燈離龍鳳歐顏髮鐘戰視婦術紅亂陳園熱黃漢陰廣層務設論議識講證讀蘇鬥遊誰謝陣師雲狀孫島備營節較';

const COMMON = new Set([...COMMON_SIMPLIFIED, ...COMMON_TRADITIONAL]);

export interface DecodeResult {
  text: string;
  encoding: TextEncoding;
  /** 看起来像乱码（编码多半不对）。 */
  garbled: boolean;
}

/** 按指定编码解码（去掉 BOM）。 */
export function decodeAs(buf: Uint8Array, encoding: TextEncoding): string {
  return new TextDecoder(encoding, { fatal: false, ignoreBOM: false }).decode(buf);
}

/** 认编码并解码。 */
export function decodeText(buf: Uint8Array, encoding?: TextEncoding): DecodeResult {
  const enc = encoding ?? detectEncoding(buf);
  const text = decodeAs(buf, enc);
  return { text, encoding: enc, garbled: looksGarbled(text) };
}

/** 猜编码。 */
export function detectEncoding(buf: Uint8Array): TextEncoding {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  const utf16 = sniffUtf16(buf);
  if (utf16) return utf16;
  // 只拿开头一段来比（几百万字的书不用每种都整本解一遍）；截断处最多坏一个字
  const sample = buf.length > 256 * 1024 ? buf.subarray(0, 256 * 1024) : buf;
  if (isUtf8(sample, sample.length < buf.length)) return 'utf-8';
  // 没有 BOM、又几乎全是汉字的 UTF-16 上面认不出来，也放进来比
  let best: TextEncoding = 'gb18030';
  let top = Number.NEGATIVE_INFINITY;
  for (const enc of ['gb18030', 'big5', 'utf-16le', 'utf-16be'] as const) {
    const s = score(decodeAs(sample, enc));
    if (s > top) {
      top = s;
      best = enc;
    }
  }
  return best;
}

/**
 * 看起来像乱码：解不出来的字（U+FFFD）多，或者汉字里常用字太少。
 * 编码猜错时多半还是"解得出来"，只是解出来的都是生僻字，所以光看 U+FFFD 不够。
 */
export function looksGarbled(text: string): boolean {
  let bad = 0;
  let all = 0;
  let cjk = 0;
  let common = 0;
  const n = Math.min(text.length, 200_000);
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c <= 32 || c === 0x3000) continue;
    all++;
    if (c === 0xfffd) bad++;
    else if (c >= 0x3400 && c <= 0x9fff) {
      cjk++;
      if (COMMON.has(text[i] ?? '')) common++;
    }
  }
  if (all && bad / all > 0.005) return true;
  return cjk >= 30 && common / cjk < COMMON_MIN;
}

/** 正常的中文里常用字至少占这么多（实际一般在六成以上；乱码一般不到一成五）。 */
const COMMON_MIN = 0.3;

/** 常用字占汉字的比例（测试和调参用）。 */
export function commonRatio(text: string): number {
  let cjk = 0;
  let common = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x3400 && c <= 0x9fff) {
      cjk++;
      if (COMMON.has(ch)) common++;
    }
  }
  return cjk ? common / cjk : 1;
}

/** 严格按 UTF-8 解码不出错就是 UTF-8。truncated：样本是从中间截的，末尾不完整的字不算错。 */
function isUtf8(buf: Uint8Array, truncated: boolean): boolean {
  let end = buf.length;
  if (truncated) {
    // 往回退到一个字的开头
    let i = end - 1;
    let back = 0;
    while (i >= 0 && back < 4 && ((buf[i] ?? 0) & 0xc0) === 0x80) {
      i--;
      back++;
    }
    if (i >= 0 && (buf[i] ?? 0) >= 0xc0) end = i;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, end));
    return true;
  } catch {
    return false;
  }
}

/** 没有 BOM 的 UTF-16：中英文混排时，高字节或者低字节里有很多 0。 */
function sniffUtf16(buf: Uint8Array): TextEncoding | null {
  const n = Math.min(buf.length, 4096) & ~1;
  if (n < 16) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (buf[i] === 0) evenZero++;
    if (buf[i + 1] === 0) oddZero++;
  }
  const half = n / 2;
  if (oddZero > half * 0.3 && evenZero < half * 0.05) return 'utf-16le';
  if (evenZero > half * 0.3 && oddZero < half * 0.05) return 'utf-16be';
  return null;
}

/** 常用字越多越像；解不出来的字（U+FFFD）重罚。 */
function score(text: string): number {
  let s = 0;
  for (const ch of text) {
    if (ch === '�') s -= 20;
    else if (COMMON.has(ch)) s += 1;
  }
  return s;
}
