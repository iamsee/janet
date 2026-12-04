import { describe, expect, it } from 'vitest';
import {
  exactSidecarCandidates,
  makeMediaId,
  parseEpisodeInfo,
  rankLanguageSidecars,
  sidecarFormatFromName,
} from './pairing';

describe('同名字幕侧车候选', () => {
  it('精确同名按 srtx → vtt → srt → ass → ssa → lrc 的顺序查找', () => {
    const candidates = exactSidecarCandidates('/library/show/ep01');
    expect(candidates.map((c) => c.format)).toEqual(['srtx', 'vtt', 'srt', 'ass', 'ssa', 'lrc']);
    expect(candidates[0].path).toBe('/library/show/ep01.srtx');
  });
});

describe('带语言后缀的字幕匹配', () => {
  it('格式优先 vtt → srt → ass，同格式按文件名字典序（en 在 zh 前）', () => {
    const siblings = [
      'ep01.mp4',
      'ep01.en.srt',
      'ep01.ai-zh.srt',
      'ep01.en.vtt',
      'ep01.zh.vtt',
      'ep01.ass',
      'other.vtt',
    ];
    expect(rankLanguageSidecars('ep01', siblings)).toEqual([
      'ep01.en.vtt',
      'ep01.zh.vtt',
      'ep01.ai-zh.srt',
      'ep01.en.srt',
      'ep01.ass',
    ]);
  });

  it('不会被前缀相同但更长的文件名误伤（ep01 与 ep010）', () => {
    const siblings = ['ep010.zh.vtt', 'ep01.zh.vtt'];
    expect(rankLanguageSidecars('ep01', siblings)).toEqual(['ep01.zh.vtt']);
  });

  it('精确同名字幕也会命中前缀规则，但扫描器会先走精确同名分支', () => {
    expect(rankLanguageSidecars('ep01', ['ep01.vtt', 'ep01.srt'])).toEqual([
      'ep01.vtt',
      'ep01.srt',
    ]);
  });

  it('从文件名提取格式，取不到时回退 vtt', () => {
    expect(sidecarFormatFromName('ep01.zh.srt')).toBe('srt');
    expect(sidecarFormatFromName('ep01.ai-zh.vtt')).toBe('vtt');
    expect(sidecarFormatFromName('ep01.unknown')).toBe('vtt');
  });
});

describe('同名文件在不同文件夹', () => {
  it('相同 basename 但路径不同 → id 不同（不会互相覆盖）', () => {
    expect(makeMediaId('10-video/series/A/ep01.mp4')).not.toBe(
      makeMediaId('10-video/series/B/ep01.mp4')
    );
  });

  it('同一路径在 default-download 下保持历史 id 稳定', () => {
    expect(makeMediaId('10-video/series/A/ep01.mp4')).toBe(
      makeMediaId('10-video/series/A/ep01.mp4', 'default-download')
    );
    expect(makeMediaId('10-video/series/A/ep01.mp4')).toMatch(/^10-video-series-a-ep01-[0-9a-f]{6}$/);
  });

  it('非默认 source 的 id 与 default-download 不同', () => {
    expect(makeMediaId('ep01.mp4', 'user-assets')).not.toBe(makeMediaId('ep01.mp4'));
  });
});

describe('集号与标题解析', () => {
  it('SxxExx 命名提取集号，E 号之后的部分作为集标题', () => {
    expect(parseEpisodeInfo('Modern.Family.S01E03.The.Bike.mkv', 'video')).toEqual({
      title: 'E03 · .The.Bike',
      episodeNumber: 3,
    });
  });

  it('纯 SxxExx（无标题）保留原文件名作标题', () => {
    expect(parseEpisodeInfo('S02E10.mp4', 'video')).toEqual({
      title: 'S02E10',
      episodeNumber: 10,
    });
  });

  it('编号_别名命名走历史标题映射', () => {
    expect(parseEpisodeInfo('01_ellison.mp4', 'video').title).toBe(
      '01 · Larry Ellison: Win at All Costs'
    );
    expect(parseEpisodeInfo('07_unknown.mp4', 'video')).toEqual({
      title: '07 · unknown',
      episodeNumber: 7,
    });
  });

  it('文档类不做集号解析', () => {
    expect(parseEpisodeInfo('S01E03.pdf', 'pdf')).toEqual({ title: 'S01E03', episodeNumber: null });
  });
});
