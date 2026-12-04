/**
 * 常用句式库。
 *
 * 为什么不用 n-gram：n-gram 抽出来的是「词」，不是「句式」。
 * 真正的句式是「带占位的框架」，例如 `It takes sb some time to do sth`、
 * `What do you think of ...?`、`The more ..., the more ...`。
 *
 * 每条：
 *   id       唯一标识
 *   canonical 展示用（用 sb/sth/doing 做占位）
 *   zh       中文意思
 *   re       匹配用正则（不带 flags，统一 gi）
 *   tag      分类：口语 / 结构 / 连接 / 时态
 */
export interface PatternDef {
  id: string;
  canonical: string;
  zh: string;
  re: string;
  tag: '口语' | '结构' | '连接' | '时态' | '礼貌';
}

export const PATTERN_LIBRARY: PatternDef[] = [
  // ---------- 口语高频 ----------
  { id: 'what-do-you-think', canonical: 'What do you think of / about sth?', zh: '你觉得……怎么样？', re: '\\bwhat do you think(?: of| about)?\\b', tag: '口语' },
  { id: 'how-about', canonical: 'How about + n. / doing?', zh: '……怎么样？（提建议）', re: '\\bhow about\\b', tag: '口语' },
  { id: 'what-about', canonical: 'What about + n. / doing?', zh: '那……呢？', re: '\\bwhat about\\b', tag: '口语' },
  { id: 'why-dont-you', canonical: "Why don't you + do?", zh: '你为什么不……？（建议）', re: "\\bwhy don'?t you\\b", tag: '口语' },
  { id: 'would-you-mind', canonical: 'Would you mind + doing?', zh: '你介意……吗？', re: '\\bwould you mind\\b', tag: '礼貌' },
  { id: 'do-you-mind', canonical: 'Do you mind if ...?', zh: '你介意……吗？', re: '\\bdo you mind\\b', tag: '礼貌' },
  { id: 'could-you', canonical: 'Could you + do?', zh: '你能……吗？', re: '\\bcould you\\b', tag: '礼貌' },
  { id: 'would-you-like', canonical: 'Would you like + n. / to do?', zh: '你想要……吗？', re: '\\bwould you like\\b', tag: '礼貌' },
  { id: 'i-wonder', canonical: 'I wonder + if / whether ...', zh: '我想知道……', re: '\\bi wonder\\b', tag: '口语' },
  { id: 'you-know-what', canonical: 'You know what?', zh: '你知道吗（引起注意）', re: '\\byou know what\\b', tag: '口语' },
  { id: 'by-the-way', canonical: 'By the way, ...', zh: '顺便说一下', re: '\\bby the way\\b', tag: '口语' },
  { id: 'to-be-honest', canonical: 'To be honest, ...', zh: '老实说', re: '\\bto be honest\\b', tag: '口语' },
  { id: 'how-come', canonical: 'How come + 陈述句?', zh: '怎么会……？', re: '\\bhow come\\b', tag: '口语' },
  { id: 'whats-up', canonical: "What's up?", zh: '怎么了 / 最近怎样', re: "\\bwhat'?s up\\b", tag: '口语' },
  { id: 'no-wonder', canonical: 'No wonder + 陈述句', zh: '难怪……', re: '\\bno wonder\\b', tag: '口语' },
  { id: 'it-depends', canonical: 'It depends (on sth)', zh: '要看情况', re: '\\bit depends\\b', tag: '口语' },
  { id: 'make-sense', canonical: 'make sense', zh: '讲得通 / 有道理', re: '\\bmake(?:s|ing)? sense\\b', tag: '口语' },
  { id: 'take-care', canonical: 'Take care.', zh: '保重', re: '\\btake care\\b', tag: '口语' },
  { id: 'good-luck', canonical: 'Good luck (with sth)', zh: '祝你好运', re: '\\bgood luck\\b', tag: '口语' },
  { id: 'long-time-no-see', canonical: 'Long time no see.', zh: '好久不见', re: '\\blong time no see\\b', tag: '口语' },
  { id: 'thank-you-for', canonical: 'Thank you for + n. / doing', zh: '谢谢你……', re: '\\bthank(?:s| you) for\\b', tag: '礼貌' },
  { id: 'sorry-for', canonical: 'Sorry for + n. / doing', zh: '抱歉……', re: '\\bsorry for\\b', tag: '礼貌' },
  { id: 'it-seems', canonical: 'It seems (that) ...', zh: '看起来……', re: '\\bit seems\\b', tag: '结构' },
  { id: 'it-turns-out', canonical: 'It turns out (that) ...', zh: '结果是……', re: '\\bit turns out\\b', tag: '结构' },

  // ---------- 表达观点 / 连接 ----------
  { id: 'i-think', canonical: 'I think (that) ...', zh: '我认为……', re: '\\bi think\\b', tag: '口语' },
  { id: 'in-my-opinion', canonical: 'In my opinion, ...', zh: '在我看来', re: '\\bin my opinion\\b', tag: '连接' },
  { id: 'as-far-as-concerned', canonical: "As far as I'm concerned, ...", zh: '就我而言', re: "\\bas far as i(?:'m| am) concerned\\b", tag: '连接' },
  { id: 'the-thing-is', canonical: 'The thing is, ...', zh: '问题是……', re: '\\bthe thing is\\b', tag: '口语' },
  { id: 'on-the-other-hand', canonical: 'On the other hand, ...', zh: '另一方面', re: '\\bon the other hand\\b', tag: '连接' },
  { id: 'as-a-result', canonical: 'As a result, ...', zh: '结果', re: '\\bas a result\\b', tag: '连接' },
  { id: 'thats-why', canonical: "That's why ...", zh: '这就是为什么……', re: "\\bthat'?s why\\b", tag: '连接' },
  { id: 'the-reason-why', canonical: 'The reason why ... is that ...', zh: '……的原因是', re: '\\bthe reason (?:why|is)\\b', tag: '连接' },
  { id: 'in-terms-of', canonical: 'In terms of + n.', zh: '就……而言', re: '\\bin terms of\\b', tag: '连接' },
  { id: 'according-to', canonical: 'According to + n.', zh: '根据……', re: '\\baccording to\\b', tag: '连接' },
  { id: 'instead-of', canonical: 'Instead of + n. / doing', zh: '而不是……', re: '\\binstead of\\b', tag: '连接' },
  { id: 'rather-than', canonical: 'rather than + do', zh: '而不是', re: '\\brather than\\b', tag: '连接' },
  { id: 'compared-to', canonical: 'Compared to / with + n.', zh: '与……相比', re: '\\bcompared (?:to|with)\\b', tag: '连接' },
  { id: 'what-if', canonical: 'What if + 从句?', zh: '如果……怎么办？', re: '\\bwhat if\\b', tag: '结构' },

  // ---------- 结构句型（带占位） ----------
  { id: 'it-takes-to', canonical: 'It takes sb some time to do sth', zh: '某人花多久做某事', re: '\\bit takes\\b[^.?!]{0,40}\\bto\\b', tag: '结构' },
  { id: 'spend-doing', canonical: 'spend time (in) doing sth', zh: '花时间做某事', re: '\\bspend\\b[^.?!]{0,30}\\b(?:doing|in)\\b', tag: '结构' },
  { id: 'have-hard-time', canonical: 'have a hard time doing sth', zh: '做某事很吃力', re: '\\bhave\\b[^.?!]{0,20}\\b(?:hard|difficult|tough) time\\b', tag: '结构' },
  { id: 'have-trouble', canonical: 'have trouble / difficulty doing sth', zh: '做某事有困难', re: '\\bhave\\b[^.?!]{0,15}\\b(?:trouble|difficulty)\\b', tag: '结构' },
  { id: 'get-around-to', canonical: 'get around to doing sth', zh: '终于抽出时间做某事', re: '\\bget(?:s|ting)? around to\\b', tag: '结构' },
  { id: 'look-forward-to', canonical: 'look forward to doing sth', zh: '期待做某事', re: '\\blook(?:ing)? forward to\\b', tag: '结构' },
  { id: 'cant-help', canonical: "can't help doing sth", zh: '忍不住做某事', re: "\\bcan'?t help\\b", tag: '结构' },
  { id: 'feel-like', canonical: 'feel like doing sth', zh: '想做某事', re: '\\bfeel(?:s|ing)? like\\b', tag: '结构' },
  { id: 'end-up', canonical: 'end up doing sth', zh: '最终变成 / 最后做了', re: '\\bend(?:s|ed|ing)? up\\b', tag: '结构' },
  { id: 'be-worth', canonical: 'be worth doing sth', zh: '值得做', re: '\\b(?:is|are|was|were|be) worth\\b', tag: '结构' },
  { id: 'be-supposed-to', canonical: 'be supposed to do sth', zh: '本应该做', re: '\\b(?:am|is|are|was|were|be) supposed to\\b', tag: '结构' },
  { id: 'be-about-to', canonical: 'be about to do sth', zh: '即将做', re: '\\b(?:am|is|are|was|were|be) about to\\b', tag: '时态' },
  { id: 'be-going-to', canonical: 'be going to do sth', zh: '打算做', re: '\\b(?:am|is|are|was|were) going to\\b', tag: '时态' },
  { id: 'used-to', canonical: 'used to do sth', zh: '过去常常做', re: '\\bused to\\b', tag: '时态' },
  { id: 'be-used-to', canonical: 'be used to doing sth', zh: '习惯于做', re: '\\b(?:am|is|are|was|were|be|been) used to\\b', tag: '时态' },
  { id: 'would-rather', canonical: 'would rather do A than do B', zh: '宁愿……也不……', re: '\\bwould rather\\b', tag: '结构' },
  { id: 'had-better', canonical: "had better do sth (you'd better)", zh: '最好做', re: "\\bhad better\\b|\\byou'?d better\\b", tag: '结构' },
  { id: 'in-order-to', canonical: 'in order to do sth', zh: '为了做', re: '\\bin order to\\b', tag: '结构' },
  { id: 'so-that', canonical: 'so ... that ...', zh: '如此……以至于', re: '\\bso\\b[^.?!]{0,40}\\bthat\\b', tag: '结构' },
  { id: 'such-that', canonical: 'such ... that ...', zh: '如此……以至于', re: '\\bsuch\\b[^.?!]{0,40}\\bthat\\b', tag: '结构' },
  { id: 'not-only-but-also', canonical: 'not only ... but also ...', zh: '不仅……而且……', re: '\\bnot only\\b[^.?!]{0,60}\\bbut also\\b', tag: '结构' },
  { id: 'the-more-the-more', canonical: 'the more ..., the more ...', zh: '越……越……', re: '\\bthe (?:more|less|better|worse)\\b[^.?!]{0,50}\\bthe (?:more|less|better|worse)\\b', tag: '结构' },
  { id: 'as-as', canonical: 'as ... as ...', zh: '和……一样', re: '\\bas\\b[^.?!]{2,25}\\bas\\b', tag: '结构' },
  { id: 'too-to', canonical: 'too ... to do', zh: '太……以至于不能', re: '\\btoo\\b[^.?!]{2,25}\\bto\\b', tag: '结构' },
  { id: 'enough-to', canonical: 'adj. enough to do', zh: '足够……去做', re: '\\benough\\b[^.?!]{0,20}\\bto\\b', tag: '结构' },
  { id: 'remind-of', canonical: 'remind sb of sth', zh: '让某人想起', re: '\\bremind(?:s|ed|ing)?\\b[^.?!]{0,30}\\bof\\b', tag: '结构' },
  { id: 'in-charge-of', canonical: 'be in charge of sth', zh: '负责……', re: '\\bin charge of\\b', tag: '结构' },
  { id: 'make-sb-do', canonical: 'make sb do sth', zh: '让某人做', re: '\\bmake\\b\\s+\\w+\\s+(?:do|feel|think|go|work|stay|say)\\b', tag: '结构' },
  { id: 'let-sb-do', canonical: 'let sb do sth', zh: '让某人做', re: '\\blet\\b\\s+\\w+\\s+\\w+', tag: '结构' },
  { id: 'keep-doing', canonical: 'keep doing sth', zh: '一直做', re: '\\bkeep(?:s|ing)?\\b\\s+\\w+ing\\b', tag: '结构' },
  { id: 'stop-doing', canonical: 'stop doing sth', zh: '停止做', re: '\\bstop(?:s|ped|ping)?\\b\\s+\\w+ing\\b', tag: '结构' },

  // ---------- 让步 / 条件 ----------
  { id: 'even-though', canonical: 'even though + 从句', zh: '尽管', re: '\\beven though\\b', tag: '连接' },
  { id: 'as-long-as', canonical: 'as long as + 从句', zh: '只要', re: '\\bas long as\\b', tag: '连接' },
  { id: 'as-soon-as', canonical: 'as soon as + 从句', zh: '一……就……', re: '\\bas soon as\\b', tag: '连接' },
  { id: 'no-matter', canonical: 'no matter + wh- 从句', zh: '无论……', re: '\\bno matter\\b', tag: '连接' },
  { id: 'unless', canonical: 'unless + 从句', zh: '除非', re: '\\bunless\\b', tag: '连接' },
  { id: 'as-if', canonical: 'as if + 从句', zh: '好像', re: '\\bas if\\b', tag: '结构' },

  // ---------- 疑问 / 数量 ----------
  { id: 'how-long', canonical: 'How long ...?', zh: '多久 / 多长', re: '\\bhow long\\b', tag: '口语' },
  { id: 'how-often', canonical: 'How often ...?', zh: '多久一次', re: '\\bhow often\\b', tag: '口语' },
  { id: 'how-much', canonical: 'How much ...?', zh: '多少（不可数）', re: '\\bhow much\\b', tag: '口语' },
  { id: 'how-many', canonical: 'How many ...?', zh: '多少（可数）', re: '\\bhow many\\b', tag: '口语' },
];

export const PATTERN_TAG_ORDER = ['口语', '结构', '连接', '时态', '礼貌'] as const;
