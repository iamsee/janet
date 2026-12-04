import { describe, expect, it } from 'vitest';
import {
  formatMsToTimestamp,
  parseSubtitleContent,
  parseTimestampToMs,
  serializeToVtt,
} from './subtitle';

describe('时间轴解析与格式化', () => {
  it('SRT 的逗号毫秒与 VTT 的点号毫秒等价', () => {
    expect(parseTimestampToMs('00:01:02,500')).toBe(62_500);
    expect(parseTimestampToMs('00:01:02.500')).toBe(62_500);
  });

  it('缺省小时段按 mm:ss 解析，小时段按 hh:mm:ss 解析', () => {
    expect(parseTimestampToMs('02:03')).toBe(123_000);
    expect(parseTimestampToMs('01:00:00.000')).toBe(3_600_000);
  });

  it('格式化对负数/超界毫秒做钳制', () => {
    expect(formatMsToTimestamp(-10)).toBe('00:00:00.000');
    expect(formatMsToTimestamp(3_723_456)).toBe('01:02:03.456');
    expect(formatMsToTimestamp(1_500, true)).toBe('00:00:01,500');
  });
});

describe('SRT 解析', () => {
  const srt = [
    '1',
    '00:00:01,500 --> 00:00:04,000',
    'Hello there',
    '你好',
    '',
    '2',
    '00:00:05,000 --> 00:00:07,250',
    'Second line one',
    'Second line two',
    '第二行',
    '',
  ].join('\n');

  it('双语行拆成 primary/secondary，多行英文合并', () => {
    const cues = parseSubtitleContent(srt, 'srt');
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({
      index: 0,
      startMs: 1500,
      endMs: 4000,
      primaryText: 'Hello there',
      secondaryText: '你好',
    });
    expect(cues[1].primaryText).toBe('Second line one Second line two');
    expect(cues[1].secondaryText).toBe('第二行');
  });

  it('时间轴为 0 或倒置的 cue 被丢弃，index 连续', () => {
    const broken = [
      '1',
      '00:00:05.000 --> 00:00:05.000',
      'same timestamp',
      '',
      '2',
      '00:00:06.000 --> 00:00:05.000',
      'reverse',
      '',
      '3',
      '00:00:08.000 --> 00:00:09.000',
      'valid',
      '',
    ].join('\n');
    const cues = parseSubtitleContent(broken, 'srt');
    expect(cues.map((c) => c.primaryText)).toEqual(['valid']);
    expect(cues[0].index).toBe(0);
  });

  it('去掉 SRTX 之外的内联标签与 HTML 实体', () => {
    const cues = parseSubtitleContent(
      '1\n00:00:01,000 --> 00:00:02,000\n<i>Tom &amp; Jerry</i>\n汤姆和杰瑞\n',
      'srt'
    );
    expect(cues[0].primaryText).toBe('Tom & Jerry');
    expect(cues[0].secondaryText).toBe('汤姆和杰瑞');
  });
});

describe('WebVTT 解析', () => {
  const vtt = [
    'WEBVTT',
    'Kind: captions',
    'Language: en',
    '',
    '00:00:00.000 --> 00:00:02.000',
    'Line A',
    'Line B',
    '',
    'NOTE 这是注释块，应被跳过',
    '',
    '00:00:02.000 --> 00:00:03.999',
    '中文两行',
    '第二行中文',
    '',
    '01:00:00.000 --> 01:00:01.000',
    'After one hour',
    '一小时后',
    '',
  ].join('\n');

  it('跳过 WEBVTT/NOTE 头，保留多行 cue', () => {
    const cues = parseSubtitleContent(vtt, 'vtt');
    expect(cues).toHaveLength(3);
    expect(cues[0].startMs).toBe(0);
    expect(cues[0].primaryText).toBe('Line A Line B');
  });

  it('纯中文 cue 回退：第一行主字幕，其余拼次字幕', () => {
    const cues = parseSubtitleContent(vtt, 'vtt');
    expect(cues[1].primaryText).toBe('中文两行');
    expect(cues[1].secondaryText).toBe('第二行中文');
  });

  it('小时级时间轴不丢精度', () => {
    const cues = parseSubtitleContent(vtt, 'vtt');
    expect(cues[2].startMs).toBe(3_600_000);
    expect(cues[2].endMs).toBe(3_601_000);
  });

  it('serializeToVtt 输出可被再次解析（往返一致）', () => {
    const cues = parseSubtitleContent(vtt, 'vtt');
    const roundTrip = parseSubtitleContent(serializeToVtt(cues), 'vtt');
    expect(roundTrip.map((c) => [c.startMs, c.endMs, c.primaryText])).toEqual(
      cues.map((c) => [c.startMs, c.endMs, c.primaryText])
    );
  });
});

describe('ASS 解析', () => {
  const ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\i1}Hello\\Nworld{\\i0}',
    'Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,你好\\N世界',
    'Dialogue: 0,0:00:09.00,0:00:11.00,Default,,0,0,0,,Comma, inside text',
    '',
  ].join('\n');

  it('\\N 换行、花括号特效标签与文本内逗号都能正确处理', () => {
    const cues = parseSubtitleContent(ass, 'ass');
    expect(cues).toHaveLength(3);
    expect(cues[0].startMs).toBe(1000);
    expect(cues[0].endMs).toBe(3500);
    expect(cues[0].primaryText).toBe('Hello world');
    expect(cues[2].primaryText).toBe('Comma, inside text');
  });

  it('中文两行按「首行主字幕、其余次字幕」处理', () => {
    const cues = parseSubtitleContent(ass, 'ass');
    expect(cues[1].primaryText).toBe('你好');
    expect(cues[1].secondaryText).toBe('世界');
  });

  it('Dialogue 顺序错乱时按开始时间重排', () => {
    const shuffled = [
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,second',
      'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,first',
      '',
    ].join('\n');
    const cues = parseSubtitleContent(shuffled, 'ass');
    expect(cues.map((c) => c.primaryText)).toEqual(['first', 'second']);
    expect(cues.map((c) => c.index)).toEqual([0, 1]);
  });
});
