export interface SinglePredicateAnalysis {
  subject: string;
  predicate: string;
  objectOrComplement: string;
  modifiers: string[];
  clauses: Array<{ type: string; connector: string; text: string }>;
  nonPredicates: Array<{ form: string; text: string; role: string }>;
  explanation: string;
  structureFormula: string;
}

export interface RootAffixAnalysis {
  word: string;
  lemma: string;
  prefix?: { raw: string; meaning: string; assimilationNote?: string };
  root?: { raw: string; origin: string; meaning: string };
  suffix?: { raw: string; partOfSpeech: string; meaning: string };
  etymologyStory: string;
  familyWords: Array<{ word: string; meaning: string }>;
  cccMemoryHook: string;
}

export interface ContextRepetition {
  word: string;
  sentences: Array<{
    scenario: string;
    en: string;
    zh: string;
    targetWordHighlight: string;
  }>;
}

/**
 * LLM 统一走 opencode 当前的 main-model 中转：
 * base 由 LLM_BASE 指定 · model 由 LLM_MODEL 指定
 * 旧 deepseek-* / glm-* 配置已下线，不要回退。
 */
const AI_ENDPOINT =
  process.env.OPENAI_BASE_URL ||
  process.env.LLM_BASE ||
  '';

// 开源版不内置任何 key：未配置时相关接口直接报错，由上层提示「未配置 AI」。
const AI_API_KEY =
  process.env.LLM_KEY ||
  process.env.OPENAI_API_KEY ||
  '';

const AI_MODEL = process.env.AI_MODEL || process.env.LLM_MODEL || 'main-model';

/** 备用通道：同一中转重试（主通道限流/抖动的兜底），不再是 deepseek 老网关 */
const AI_FALLBACK_ENDPOINT = process.env.AI_FALLBACK_BASE_URL || AI_ENDPOINT;
const AI_FALLBACK_MODEL = process.env.AI_FALLBACK_MODEL || AI_MODEL;
const AI_FALLBACK_KEY = process.env.AI_FALLBACK_API_KEY || AI_API_KEY;

function parseLlmResponse(rawText: string): string {
  if (rawText.startsWith('data:') || rawText.includes('\ndata:')) {
    let full = '';
    for (const l of rawText.split('\n')) {
      const trimmed = l.trim();
      if (trimmed.startsWith('data: ') && trimmed !== 'data: [DONE]') {
        try {
          const chunk = JSON.parse(trimmed.slice(6));
          full += chunk.choices?.[0]?.delta?.content || '';
        } catch {
          // ignore
        }
      }
    }
    if (full) return full;
  }
  try {
    const data = JSON.parse(rawText) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content || '';
  } catch {
    return rawText;
  }
}

async function callOnce(
  endpoint: string,
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const resp = await fetch(`${endpoint.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'x-opencode-session': 'janet-web',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
      stream: false,
    }),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`LLM Gateway Error (${resp.status}): ${text.slice(0, 300)}`);
  }
  const content = parseLlmResponse(await resp.text());
  if (!content) throw new Error('LLM returned empty content');
  return content;
}

/** 主通道优先，失败自动降级到备用通道 */
export async function callLlmChat(systemPrompt: string, userPrompt: string): Promise<string> {
  const errors: string[] = [];
  try {
    return await callOnce(AI_ENDPOINT, AI_API_KEY, AI_MODEL, systemPrompt, userPrompt);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  try {
    return await callOnce(
      AI_FALLBACK_ENDPOINT,
      AI_FALLBACK_KEY,
      AI_FALLBACK_MODEL,
      systemPrompt,
      userPrompt
    );
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  throw new Error(errors.join(' | '));
}


/**
 * 核心方法论 1：单谓语断句法则（Single-Predicate Syntax Analysis）
 * 无论多么复杂的英语句子，核心简单句有且仅有一个谓语动词。其余皆为从句或非谓语修饰。
 */
export async function analyzeSentenceGrammar(sentence: string): Promise<SinglePredicateAnalysis> {
  const systemPrompt = `你是一位精通《自觉君CCC与毕老师侃英语313集》单谓语英语语法教学体系的语言学专家。
根据方法论核心准则：
1. 任何完整英语简单句【有且仅有一个主干谓语动词】。
2. 凡出现的其它动词，必须严格归类为【非谓语动词】（不定式 to do、动名词 doing、分词 done/doing）或【从句从属谓语】。
3. 请严格返回纯 JSON 对象（不要包裹 markdown 格式或反引号）：
{
  "subject": "主语部分",
  "predicate": "★唯一主干谓语动词",
  "objectOrComplement": "宾语或表语",
  "modifiers": ["定语/状语/插入语成分列表"],
  "clauses": [{"type": "定语从句/状语从句/名词性从句", "connector": "引导词", "text": "从句内容"}],
  "nonPredicates": [{"form": "to do / doing / done", "text": "非谓语短语", "role": "充当定语/状语/主语补足语等"}],
  "structureFormula": "公式化主干：[主语] + ★[谓语] + [宾语]",
  "explanation": "毕老师风格通透点拨：一句话点破句型骨架与阅读诀窍"
}`;

  const res = await callLlmChat(systemPrompt, `分析以下英文句子的单谓语骨架：\n"${sentence}"`);
  const jsonStr = res.replace(/^```json/m, '').replace(/```$/m, '').trim();
  try {
    return JSON.parse(jsonStr) as SinglePredicateAnalysis;
  } catch {
    return {
      subject: '',
      predicate: '',
      objectOrComplement: '',
      modifiers: [],
      clauses: [],
      nonPredicates: [],
      structureFormula: sentence,
      explanation: res,
    };
  }
}

/**
 * 核心方法论 2：词根词缀同化律（Root / Affix Assimilation）
 * 前缀（方向/程度）+ 词根（核心意象）+ 后缀（词性）+ 辅音同化音变规律。
 */
export async function analyzeWordRootAffix(word: string, contextSentence?: string): Promise<RootAffixAnalysis> {
  const systemPrompt = `你是一位精通《自觉君CCC与毕老师侃英语313集》词根词缀同化法则与词源演变的英语名师。
请按照“前缀(Prefix) + 词根(Root) + 后缀(Suffix) + 辅音同化法则 + 家族衍生树”进行深度结构拆解。
严格返回纯 JSON 对象（不要包裹 markdown 或反引号）：
{
  "word": "${word}",
  "lemma": "单词原形",
  "prefix": {"raw": "前缀", "meaning": "前缀原意与方向（如 ad- 表示去/向）", "assimilationNote": "同化演变（如 ad- 在 t 前同化为 at-）"},
  "root": {"raw": "词根", "origin": "拉丁语/希腊语原词", "meaning": "词根原始动作意象"},
  "suffix": {"raw": "后缀", "partOfSpeech": "词性", "meaning": "后缀语法与语义功能"},
  "etymologyStory": "从词根意象如何一步步演进到现代释义（通俗形象）",
  "familyWords": [{"word": "同根词1", "meaning": "中文释义"}],
  "cccMemoryHook": "自觉君/毕老师风格一句话过目不忘口诀"
}`;

  const userPrompt = contextSentence
    ? `请拆解单词 "${word}"（出现于语境: "${contextSentence}"）：`
    : `请拆解单词 "${word}"：`;

  const res = await callLlmChat(systemPrompt, userPrompt);
  const jsonStr = res.replace(/^```json/m, '').replace(/```$/m, '').trim();
  try {
    return JSON.parse(jsonStr) as RootAffixAnalysis;
  } catch {
    return {
      word,
      lemma: word,
      etymologyStory: res,
      familyWords: [],
      cccMemoryHook: '',
    };
  }
}

/**
 * 核心方法论 3：7-9 次语境复现记忆环（Context Repetition Loop）
 * 为该单词生成 3 个典型场景（科技/工程师Homelab/职场交流/日常原汁原味）真实例句。
 */
export async function generateWordContextSentences(word: string): Promise<ContextRepetition> {
  const systemPrompt = `你是一位专注 7-9 次情境复现记忆环的英语教学专家。
为单词 "${word}" 生成 3 个高质量、原汁原味、语境贴近工程师/Homelab/职场沟通的例句。
严格返回纯 JSON 对象：
{
  "word": "${word}",
  "sentences": [
    {
      "scenario": "职场沟通 / 技术开发 / 生活口语",
      "en": "包含目标单词的英文完整句子",
      "zh": "精准地道的中文翻译",
      "targetWordHighlight": "句中该词的具体形态"
    }
  ]
}`;

  const res = await callLlmChat(systemPrompt, `为单词 "${word}" 构建 3 个不同语境的高频例句：`);
  const jsonStr = res.replace(/^```json/m, '').replace(/```$/m, '').trim();
  try {
    return JSON.parse(jsonStr) as ContextRepetition;
  } catch {
    return {
      word,
      sentences: [],
    };
  }
}

/**
 * 字幕整段翻译：按行批量送 LLM，保证顺序与行数一致。
 * 用于「只有英文字幕」的视频自动补出中文字幕，形成双语精读。
 * 失败或未真正翻译的行返回空串（宁缺勿错，避免出现「中英同一行」）。
 */
export async function translateSubtitleLines(
  lines: string[],
  target: 'zh' | 'en' = 'zh'
): Promise<string[]> {
  const clean = lines.map((l) => (l || '').replace(/\s+/g, ' ').trim());
  const result: string[] = new Array(clean.length).fill('');
  const BATCH = 30;
  const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
  const LATIN_RE = /[A-Za-z]/;

  for (let i = 0; i < clean.length; i += BATCH) {
    const chunk = clean.slice(i, i + BATCH);
    if (chunk.every((c) => !c)) continue;

    const systemPrompt =
      target === 'zh'
        ? '你是专业影视字幕翻译。把英文逐行翻译成自然、口语化、简洁的中文。严格输出 JSON 字符串数组，元素数量与输入完全一致，只输出 JSON，不要任何解释。'
        : 'You are a professional subtitle translator. Translate each line into concise natural English. Output only a JSON array of strings with exactly the same number of elements, no explanation.';

    const userPrompt = JSON.stringify(chunk);

    try {
      const raw = await callLlmChat(systemPrompt, userPrompt);
      const jsonStr = raw.replace(/^```json/m, '').replace(/```$/m, '').trim();
      const start = jsonStr.indexOf('[');
      const end = jsonStr.lastIndexOf(']');
      const jsonPart = start >= 0 && end > start ? jsonStr.slice(start, end + 1) : jsonStr;
      const parsed = JSON.parse(jsonPart) as unknown;
      if (Array.isArray(parsed)) {
        for (let k = 0; k < chunk.length; k++) {
          const src = chunk[k];
          const v = typeof parsed[k] === 'string' ? (parsed[k] as string).trim() : '';
          if (!src || !v) continue;
          // 校验：中文目标必须真的含中文；且不能与原文完全一致
          const looksTranslated =
            target === 'zh'
              ? CJK_RE.test(v) && v !== src
              : LATIN_RE.test(v) && v !== src;
          result[i + k] = looksTranslated ? v : '';
        }
        continue;
      }
    } catch {
      // 保持空串，后续由调用方判定「无译文」
    }
  }

  return result;
}

/**
 * 该词在给定句子里的中文意思（跟读首遍朗读用）。
 * 只取一个最短义项：不带词性、不带例句、不带引号。
 */
export async function analyzeWordGloss(word: string, sentence?: string): Promise<{ gloss: string }> {
  const systemPrompt = `你是英语学习助手。用户会给出一个英文单词和它所在的句子，请只输出该词在该句中的中文意思。
要求：
1) 只输出中文，不要词性、不要括号、不要解释、不要例句、不要引号；
2) 最多 14 个汉字，只给一个最贴合该句的义项；
3) 如果是专有名词或无需翻译的功能词，输出“（无实义）”或最接近的中文。`;
  const userPrompt = sentence?.trim()
    ? `单词：${word}\n句子：${sentence.trim()}\n只输出该词在这句话里的中文意思。`
    : `单词：${word}\n只输出最常用的中文意思。`;
  const raw = await callLlmChat(systemPrompt, userPrompt);
  const gloss = raw
    .split('\n')[0]
    .replace(/^[\s"'“”‘’《》()（）]+|[\s"'“”‘’《》()（）]+$/g, '')
    .replace(/^(意思|释义|中文)[:：]\s*/, '')
    .slice(0, 24)
    .trim();
  return { gloss };
}

