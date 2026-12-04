'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * 句子级朗读流水线（Kokoro-82M / GPU，经 /api/read-aloud 代理）。
 *
 * 设计要点：
 * 1) 按句切分后**逐句请求**：播放一句（约 3s）远长于合成一句（实测约 120ms），
 *    只要预取 2 句就能做到句间无缝；
 * 2) 预取用 blob URL，播放用 <audio>（WebView 里最稳，不走 Web Audio 的重采样坑）；
 * 3) 结果在服务端还有磁盘缓存，重复朗读同一句 0 延迟。
 */

export interface ReadAloudOptions {
  voice?: string;
  speed?: number;
}

export interface ReadAloudState {
  /** 当前正在读的块（段落）索引，-1 = 未开始 */
  blockIndex: number;
  /** 当前句子文本（用于 PDF 画框） */
  sentence: string;
  playing: boolean;
  loading: boolean;
  index: number;
  total: number;
}

interface Chunk {
  blockIndex: number;
  text: string;
}

/** 句子切分：英文按 . ! ? 分，中文按 。！？分；过短的句子并到上一句，避免碎片化 */
export function splitSentences(paragraph: string): string[] {
  const raw = paragraph.replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const parts = raw.match(/[^.!?。！？;；]+[.!?。！？;；]?/g) || [raw];
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    if (!t) continue;
    if (out.length > 0 && (t.length < 24 || out[out.length - 1].length < 24)) {
      out[out.length - 1] = `${out[out.length - 1]} ${t}`.trim();
    } else {
      out.push(t);
    }
  }
  return out;
}

export function useReadAloud(blocks: string[], options: ReadAloudOptions = {}) {
  const [state, setState] = useState<ReadAloudState>({
    blockIndex: -1,
    sentence: '',
    playing: false,
    loading: false,
    index: 0,
    total: 0,
  });

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const chunksRef = useRef<Chunk[]>([]);
  const urlsRef = useRef<Map<number, string>>(new Map());
  const inflightRef = useRef<Map<number, Promise<string | null>>>(new Map());
  const cursorRef = useRef(0);
  const playingRef = useRef(false);
  const genRef = useRef(0);

  const voice = options.voice || 'af_heart';
  const speed = options.speed || 1;

  const chunks = useMemo(() => {
    const out: Chunk[] = [];
    blocks.forEach((block, blockIndex) => {
      for (const s of splitSentences(block)) out.push({ blockIndex, text: s });
    });
    return out;
  }, [blocks]);

  chunksRef.current = chunks;

  const fetchChunk = useCallback(
    (i: number): Promise<string | null> => {
      const known = urlsRef.current.get(i);
      if (known) return Promise.resolve(known);
      const pending = inflightRef.current.get(i);
      if (pending) return pending;
      const chunk = chunksRef.current[i];
      if (!chunk) return Promise.resolve(null);

      const task = fetch('/api/read-aloud', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunk.text, voice, speed }),
      })
        .then((r) => (r.ok ? r.blob() : null))
        .then((blob) => {
          if (!blob) return null;
          const url = URL.createObjectURL(blob);
          urlsRef.current.set(i, url);
          return url;
        })
        .catch(() => null)
        .finally(() => inflightRef.current.delete(i));
      inflightRef.current.set(i, task);
      return task;
    },
    [voice, speed]
  );

  const prefetch = useCallback(
    (from: number) => {
      for (let i = from; i < from + 2; i += 1) {
        if (i < chunksRef.current.length) void fetchChunk(i);
      }
    },
    [fetchChunk]
  );

  const playAt = useCallback(
    async (i: number) => {
      const gen = genRef.current;
      const chunk = chunksRef.current[i];
      if (!chunk) {
        playingRef.current = false;
        setState((s) => ({ ...s, playing: false, loading: false, blockIndex: -1, sentence: '' }));
        return;
      }
      cursorRef.current = i;
      setState((s) => ({
        ...s,
        index: i,
        blockIndex: chunk.blockIndex,
        sentence: chunk.text,
        loading: true,
        playing: true,
        total: chunksRef.current.length,
      }));

      const url = await fetchChunk(i);
      if (gen !== genRef.current) return;
      if (!url) {
        // 单句失败就跳过，别卡住整篇
        setState((s) => ({ ...s, loading: false }));
        void playAt(i + 1);
        return;
      }

      let audio = audioRef.current;
      if (!audio) {
        audio = new Audio();
        audio.preload = 'auto';
        audioRef.current = audio;
      }
      audio.src = url;
      audio.playbackRate = speed;
      audio.onended = () => {
        if (gen !== genRef.current) return;
        prefetch(i + 1);
        void playAt(i + 1);
      };
      try {
        await audio.play();
        if (gen !== genRef.current) return;
        setState((s) => ({ ...s, loading: false }));
        prefetch(i + 1);
      } catch {
        setState((s) => ({ ...s, loading: false, playing: false }));
      }
    },
    [fetchChunk, prefetch, speed]
  );

  const start = useCallback(
    (fromBlock?: number) => {
      genRef.current += 1;
      playingRef.current = true;
      let index = 0;
      if (typeof fromBlock === 'number' && fromBlock >= 0) {
        const found = chunksRef.current.findIndex((c) => c.blockIndex === fromBlock);
        if (found >= 0) index = found;
      }
      void playAt(index);
    },
    [playAt]
  );

  const pause = useCallback(() => {
    playingRef.current = false;
    audioRef.current?.pause();
    setState((s) => ({ ...s, playing: false }));
  }, []);

  const resume = useCallback(() => {
    playingRef.current = true;
    const audio = audioRef.current;
    if (audio && audio.src) {
      void audio.play();
      setState((s) => ({ ...s, playing: true }));
    } else {
      void playAt(cursorRef.current);
    }
  }, [playAt]);

  const stop = useCallback(() => {
    genRef.current += 1;
    playingRef.current = false;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.onended = null;
      audio.removeAttribute('src');
    }
    setState({ blockIndex: -1, sentence: '', playing: false, loading: false, index: 0, total: 0 });
  }, []);

  const jump = useCallback(
    (delta: number) => {
      const next = Math.max(0, Math.min(chunksRef.current.length - 1, cursorRef.current + delta));
      genRef.current += 1;
      playingRef.current = true;
      void playAt(next);
    },
    [playAt]
  );

  // 诊断：window.__janetRead 反映当前朗读状态（排查"没声音/不走句"时直接读）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__janetRead = state;
  }, [state]);

  // 换音色/语速后旧 blob 失效
  useEffect(() => {
    genRef.current += 1;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.onended = null;
    }
    urlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    urlsRef.current.clear();
    inflightRef.current.clear();
    setState((s) => ({ ...s, playing: false, loading: false }));
  }, [voice, speed]);

  useEffect(
    () => () => {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.onended = null;
      }
      urlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    },
    []
  );

  return { ...state, total: chunks.length, start, pause, resume, stop, jump, blocks: chunks };
}
