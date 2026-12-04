'use client';

/**
 * 单词发音。
 *
 * 策略：**优先系统/WebView 内置语音**（Web Speech API），内置语音不可用或没真正开口时，
 * 才回落到服务端 TTS（会占 GPU）。
 *
 * 为什么需要"有没有真正开口"的判定：
 * - Chrome 的 `speechSynthesis.getVoices()` 在首帧可能还是空数组，直接判断会误判成"没有语音"；
 * - 某些环境（旧 WebView / 缺 TTS 引擎）`speak()` 会静默失败，不报错也不出声；
 * - 所以这里带一个 ~800ms 的启动看门狗，没 `onstart` 就当失败，交给调用方回落。
 */
let currentAudio: HTMLAudioElement | null = null;
let voices: SpeechSynthesisVoice[] = [];
let warmed = false;

/** 提前加载语音列表（voiceschanged 是异步的） */
export function warmUpVoices(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const synth = window.speechSynthesis;
  const load = () => {
    try {
      voices = synth.getVoices() || [];
    } catch {
      voices = [];
    }
  };
  load();
  if (warmed) return;
  warmed = true;
  try {
    synth.addEventListener('voiceschanged', load);
  } catch {
    /* 老实现用 onvoiceschanged */
    try {
      synth.onvoiceschanged = load;
    } catch {
      /* ignore */
    }
  }
}

/** 设备是否有可用语音（按语言前缀过滤） */
export function hasBrowserVoice(lang?: string): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  warmUpVoices();
  const list = voices.length ? voices : window.speechSynthesis.getVoices?.() || [];
  if (list.length === 0) return false;
  if (!lang) return true;
  const prefix = lang.slice(0, 2).toLowerCase();
  return list.some((v) => v.lang?.toLowerCase().startsWith(prefix));
}

/**
 * 用系统语音读一段文本。
 * resolve(true) = 真的读完了；resolve(false) = 没有可用语音 / 静默失败（调用方应回落）。
 */
export function speakWithBrowser(
  text: string,
  lang: 'en-US' | 'en-GB' | 'zh-CN' = 'en-US',
  rate = 0.95
): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve(false);
      return;
    }
    const synth = window.speechSynthesis;
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    try {
      synth.cancel();
      synth.resume();
    } catch {
      /* ignore */
    }

    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang;
    utter.rate = rate;

    const list = voices.length ? voices : synth.getVoices?.() || [];
    const prefix = lang.slice(0, 2).toLowerCase();
    const match =
      list.find((v) => v.lang?.toLowerCase() === lang.toLowerCase() && v.localService) ||
      list.find((v) => v.lang?.toLowerCase() === lang.toLowerCase()) ||
      list.find((v) => v.lang?.toLowerCase().startsWith(prefix));
    if (match) utter.voice = match;

    let started = false;
    const watchdog = window.setTimeout(() => {
      if (!started) finish(false);
    }, 800);
    const hardStop = window.setTimeout(() => {
      if (started) finish(true);
    }, 12000);

    utter.onstart = () => {
      started = true;
    };
    utter.onend = () => {
      window.clearTimeout(watchdog);
      window.clearTimeout(hardStop);
      finish(true);
    };
    utter.onerror = () => {
      window.clearTimeout(watchdog);
      window.clearTimeout(hardStop);
      finish(false);
    };

    try {
      synth.speak(utter);
    } catch {
      window.clearTimeout(watchdog);
      window.clearTimeout(hardStop);
      finish(false);
    }
  });
}

/** 播放单词：先系统语音，失败才请求服务端（服务端才消耗 GPU） */
export async function playWordAudio(word: string, accent: 'us' | 'uk' = 'us'): Promise<void> {
  const clean = word.trim();
  if (!clean) return;
  const lang = accent === 'uk' ? 'en-GB' : 'en-US';

  // 没有系统语音就别先试一次（会白等 800ms 看门狗），直接服务端
  if (hasBrowserVoice(lang)) {
    const spoke = await speakWithBrowser(clean, lang, 0.95);
    if (spoke) return;
  }

  try {
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.currentTime = 0;
    }
    const url = `/api/tts?word=${encodeURIComponent(clean)}&accent=${accent}`;
    const audio = new Audio(url);
    currentAudio = audio;
    await audio.play();
  } catch {
    /* 两边都失败：保持安静，不再抛错 */
  }
}
