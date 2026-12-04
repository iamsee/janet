import { oxfordLookup } from './oxford';

/**
 * 词形归一：缩写 + 不规则变形。
 *
 * 为什么需要：牛津词表只有原形，规则屈折（复数的 -s、-ed、-ing）由 oxford 的
 * surfaceIndex 覆盖，但 don't / went / knew / been 这类查不到 → 会被误判成
 * 「非考纲实词」，把难度虚高。服务端统计与客户端字幕标注共用这一份。
 */
/** 常见缩写：don't → do（映射到功能词，避免被当成「非考纲实词」） */
const CONTRACTIONS: Record<string, string> = {
  "don't": 'do', "doesn't": 'do', "didn't": 'do', "can't": 'can', "couldn't": 'could',
  "won't": 'will', "wouldn't": 'would', "shouldn't": 'should', "isn't": 'is', "aren't": 'are',
  "wasn't": 'was', "weren't": 'were', "haven't": 'have', "hasn't": 'have', "hadn't": 'have',
  "i'm": 'i', "you're": 'you', "we're": 'we', "they're": 'they', "he's": 'he', "she's": 'she',
  "it's": 'it', "that's": 'that', "there's": 'there', "what's": 'what', "who's": 'who',
  "let's": 'let', "i've": 'i', "you've": 'you', "we've": 'we', "they've": 'they',
  "i'll": 'i', "you'll": 'you', "he'll": 'he', "she'll": 'she', "it'll": 'it',
  "we'll": 'we', "they'll": 'they', "i'd": 'i', "you'd": 'you', "he'd": 'he', "she'd": 'she',
  "we'd": 'we', "they'd": 'they', "mustn't": 'must', "needn't": 'need', "shan't": 'shall',
};

/** 常见不规则变形：went → go 之类（牛津词表只有原形，规则屈折覆盖不到） */
const IRREGULAR: Record<string, string> = {
  been: 'be', was: 'be', were: 'be', am: 'be', is: 'be', are: 'be', being: 'be',
  these: 'this', those: 'that', men: 'man', women: 'woman', children: 'child',
  feet: 'foot', teeth: 'tooth', mice: 'mouse', geese: 'goose', oxen: 'ox',
  criteria: 'criterion', phenomena: 'phenomenon', analyses: 'analysis',
  has: 'have', had: 'have', having: 'have', does: 'do', did: 'do',
  went: 'go', gone: 'go', knew: 'know', known: 'know', made: 'make', said: 'say', bought: 'buy',
  brought: 'bring', took: 'take', taken: 'take', came: 'come', built: 'build', done: 'do',
  saw: 'see', seen: 'see', got: 'get', gotten: 'get', gave: 'give', given: 'give', found: 'find',
  thought: 'think', told: 'tell', became: 'become', left: 'leave', felt: 'feel', kept: 'keep',
  began: 'begin', begun: 'begin', wrote: 'write', written: 'write', spoke: 'speak', spoken: 'speak',
  ran: 'run', paid: 'pay', met: 'meet', sent: 'send', grew: 'grow', grown: 'grow', lost: 'lose',
  fell: 'fall', fallen: 'fall', led: 'lead', stood: 'stand', heard: 'hear', held: 'hold',
  sat: 'sit', won: 'win', sold: 'sell', spent: 'spend', rose: 'rise', risen: 'rise', drove: 'drive',
  driven: 'drive', broke: 'break', broken: 'break', chose: 'choose', chosen: 'choose', wore: 'wear',
  worn: 'wear', ate: 'eat', eaten: 'eat', drank: 'drink', drunk: 'drink', sang: 'sing', sung: 'sing',
  swam: 'swim', threw: 'throw', thrown: 'throw', caught: 'catch', taught: 'teach', fought: 'fight',
  sought: 'seek', dealt: 'deal', meant: 'mean', slept: 'sleep', swept: 'sweep', wept: 'weep',
  woke: 'wake', woken: 'wake', rode: 'ride', ridden: 'ride', hid: 'hide', hidden: 'hide',
  bit: 'bite', bitten: 'bite', blew: 'blow', blown: 'blow', flew: 'fly', flown: 'fly',
  forgot: 'forget', forgotten: 'forget', froze: 'freeze', frozen: 'freeze', lay: 'lie', lain: 'lie',
  lent: 'lend', lit: 'light', shot: 'shoot', shut: 'shut', stuck: 'stick', struck: 'strike',
  swung: 'swing', tore: 'tear', torn: 'tear', understood: 'understand', withdrew: 'withdraw',
  arose: 'arise', arisen: 'arise', bore: 'bear', borne: 'bear', beat: 'beat', beaten: 'beat',
  bound: 'bind', bred: 'breed', cast: 'cast', crept: 'creep', dug: 'dig', drew: 'draw',
  drawn: 'draw', fed: 'feed', fled: 'flee', hung: 'hang', knelt: 'kneel', laid: 'lay', leapt: 'leap',
  mistook: 'mistake', mistaken: 'mistake', overcame: 'overcome', rang: 'ring',
  rung: 'ring', sank: 'sink', sunk: 'sink', slid: 'slide', spun: 'spin', split: 'split',
  spread: 'spread', sprang: 'spring', sprung: 'spring', stole: 'steal', stolen: 'steal',
  swore: 'swear', sworn: 'swear', shook: 'shake', shaken: 'shake', shone: 'shine',
  showed: 'show', shown: 'show',
};

/** 缩写/不规则 → 规范形，再查牛津词表 */
export function canonicalWord(norm: string): string {
  return CONTRACTIONS[norm] || IRREGULAR[norm] || norm;
}


/** 是否在牛津 3000/5000（含缩写/不规则/规则屈折），带缓存 */
const cache = new Map<string, boolean>();
export function isOxfordOrVariant(raw: string): boolean {
  const key = raw.toLowerCase().replace(/[’']s$/, '');
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let ok = Boolean(oxfordLookup(key) || oxfordLookup(canonicalWord(key)));
  if (!ok) {
    // 规则屈折的兜底（large→largest / happy→happier / quick→quickly 之类）
    const stems = [
      key.replace(/iest$/, 'y'),
      key.replace(/ier$/, 'y'),
      key.replace(/est$/, ''),
      key.replace(/er$/, ''),
      key.replace(/ly$/, ''),
      key.replace(/ing$/, ''),
      key.replace(/ed$/, ''),
    ];
    ok = stems.some(
      (stem) =>
        stem.length > 1 &&
        stem !== key &&
        Boolean(oxfordLookup(stem) || (stem.length > 2 && oxfordLookup(`${stem}e`)))
    );
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, ok);
  return ok;
}
