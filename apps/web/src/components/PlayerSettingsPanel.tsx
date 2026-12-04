'use client';

import type { PlayerPreferences } from '@/lib/types';

/**
 * 播放设置面板（纯展示）。
 *
 * 只做两件事：把当前 preferences 渲染成行、把用户操作折算成
 * `onChange({ ...preferences, key: value })`。不持有状态、不做副作用，
 * 因此既可以被播放页的底部弹层（PlayerSettingsModal）复用，
 * 也可以被 /settings 页直接嵌入。
 *
 * `compact` 只压缩纵向留白（40px 行高），不改变任何控件、取值与上下限。
 */
const GLOSS_VOICES = [
  { id: 'xiaoxiao', label: '晓晓 · 温和女声' },
  { id: 'xiaoyi', label: '晓伊 · 活泼女声' },
  { id: 'yunxi', label: '云希 · 年轻男声' },
  { id: 'yunyang', label: '云扬 · 播报男声' },
];

export function PlayerSettingsPanel({
  preferences,
  onChange,
  compact = false,
}: {
  preferences: PlayerPreferences;
  onChange: (next: PlayerPreferences) => void;
  compact?: boolean;
}) {
  const patch = (partial: Partial<PlayerPreferences>) => {
    onChange({ ...preferences, ...partial });
  };

  const rowClass = compact
    ? 'flex min-h-10 items-center justify-between gap-3 py-2'
    : 'flex min-h-11 items-center justify-between gap-3 py-2.5';
  const blockClass = compact ? 'py-2' : 'py-2.5';
  const descClass = compact
    ? 'mt-0.5 text-[11px] leading-4 text-ink-3'
    : 'mt-0.5 text-xs leading-4 text-ink-3';
  const labelClass = 'text-[13px] font-medium leading-5 text-ink';
  const selectClass =
    'h-10 shrink-0 rounded-control border border-line-strong bg-panel px-2.5 text-xs font-normal tabular-nums text-ink';
  const segWrapClass = 'flex shrink-0 rounded-control bg-ink/5 p-0.5';
  const segBtnBase = 'h-9 rounded-control px-3 text-xs font-medium';
  const rangeClass = 'h-9 w-full accent-accent';

  return (
    <div className="divide-y divide-line text-sm">
      {/* 点击单词自动暂停 */}
      <label className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>点击单词自动暂停</div>
          <div className={descClass}>查词时暂停播放，关闭弹窗后可继续</div>
        </div>
        <input
          type="checkbox"
          checked={preferences.tabPause}
          onChange={(e) => patch({ tabPause: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-accent"
        />
      </label>

      {/* 查词自动发音（单词真人发音） */}
      <label className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>查词自动发音</div>
          <div className={descClass}>点击字幕单词时自动播放真人单词读音</div>
        </div>
        <input
          type="checkbox"
          checked={preferences.wordAutoPlay}
          onChange={(e) => patch({ wordAutoPlay: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-accent"
        />
      </label>

      {/* 跟读首遍读中文释义 */}
      <label className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>跟读首遍读中文</div>
          <div className={descClass}>
            按住单词复读时，第一遍英文后读一次该词在本句中的中文意思（之后只读英文）
          </div>
        </div>
        <input
          type="checkbox"
          checked={preferences.wordGlossFirst}
          onChange={(e) => patch({ wordGlossFirst: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-accent"
        />
      </label>

      {/* 生词飘卡（辅助功能：可关闭，默认开） */}
      <label className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>生词飘卡</div>
          <div className={descClass}>
            播放到含生词本单词的句子时，右上角飘出「词 + 释义」，按释义长短停留 4–6 秒后自动消失
          </div>
        </div>
        <input
          type="checkbox"
          checked={preferences.savedWordPop}
          onChange={(e) => patch({ savedWordPop: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-accent"
        />
      </label>

      {/* 中文释义音色（预生成音频，切了立即生效） */}
      <div className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>中文释义音色</div>
          <div className={descClass}>跟读首遍读释义时用哪个声音</div>
        </div>
        <select
          aria-label="中文释义音色"
          className={selectClass}
          value={preferences.glossVoice}
          onChange={(e) => patch({ glossVoice: e.target.value })}
        >
          {GLOSS_VOICES.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </div>

      {/* 释义语速 */}
      <div className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>释义语速</div>
          <div className={descClass}>释义比单词略慢，听不清时可再放慢</div>
        </div>
        <div className={segWrapClass} role="group" aria-label="释义语速">
          {[
            { v: 1, label: '正常' },
            { v: 0.85, label: '慢' },
          ].map((o) => (
            <button
              key={o.v}
              type="button"
              onClick={() => patch({ glossSpeed: o.v })}
              aria-pressed={preferences.glossSpeed === o.v}
              className={`${segBtnBase} ${
                preferences.glossSpeed === o.v ? 'bg-accent text-white' : 'text-ink-2'
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {/* 默认词典口音 */}
      <div className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>默认词典口音</div>
          <div className={descClass}>美音 / 英音发音偏好</div>
        </div>
        <div className={segWrapClass} role="group" aria-label="默认词典口音">
          {(['us', 'uk'] as const).map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => patch({ accent: a })}
              aria-pressed={preferences.accent === a}
              className={`${segBtnBase} ${
                preferences.accent === a ? 'bg-accent text-white' : 'text-ink-2'
              }`}
            >
              {a === 'us' ? '美音' : '英音'}
            </button>
          ))}
        </div>
      </div>

      {/* 字幕内高亮生词本单词 */}
      <label className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>字幕内高亮生词本单词</div>
          <div className={descClass}>已收藏单词以醒目橘黄色高亮标注</div>
        </div>
        <input
          type="checkbox"
          checked={preferences.highlightSavedWords}
          onChange={(e) => patch({ highlightSavedWords: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-accent"
        />
      </label>

      {/* 显示字幕序号与时间戳 */}
      <label className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>显示字幕序号与时间戳</div>
          <div className={descClass}>在视频浮层和右侧列表中展示句号</div>
        </div>
        <input
          type="checkbox"
          checked={preferences.showSubtitleIndex}
          onChange={(e) => patch({ showSubtitleIndex: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-accent"
        />
      </label>

      {/* 逐句复读次数 */}
      <div className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>逐句复读次数</div>
          <div className={descClass}>开启「逐句复读」时的单句循环遍数</div>
        </div>
        <select
          value={preferences.singleLoopCount}
          onChange={(e) => patch({ singleLoopCount: Number(e.target.value) })}
          className={selectClass}
        >
          <option value={0}>无限循环</option>
          <option value={2}>2 遍后下一句</option>
          <option value={3}>3 遍后下一句</option>
          <option value={5}>5 遍后下一句</option>
        </select>
      </div>

      {/* 单词模式说明（只读信息） */}
      <div className={blockClass}>
        <div className={labelClass}>单词模式（跟读内长按）</div>
        <div className={`mt-1 ${descClass}`}>
          跟读时按住画面 0.24 秒进入单词模式并锁存，松手不退出：进入/切词都立刻读一遍，之后按上面的「逐句复读次数 / 句间停顿」循环。
          音量键切换单词（音量+ 上一个 / 音量− 下一个），点一下屏幕退出并回到该词的播放进度。
        </div>
      </div>

      {/* 句间跟读停顿 */}
      <div className={rowClass}>
        <div className="min-w-0">
          <div className={labelClass}>句间跟读停顿</div>
          <div className={descClass}>逐句复读模式下每句结束后的停顿秒数</div>
        </div>
        <select
          value={preferences.sentencePauseSec}
          onChange={(e) => patch({ sentencePauseSec: Number(e.target.value) })}
          className={selectClass}
        >
          <option value={0}>不停顿</option>
          <option value={1.5}>1.5 秒</option>
          <option value={3}>3 秒</option>
          <option value={5}>5 秒</option>
        </select>
      </div>

      {/* 字号 */}
      <div className={`space-y-1 ${blockClass}`}>
        <div className="flex items-center justify-between text-xs">
          <span className={labelClass}>主字幕字号</span>
          <span className="font-mono tabular-nums text-accent-ink">{preferences.primaryFontSize}px</span>
        </div>
        <input
          type="range"
          min={14}
          max={34}
          value={preferences.primaryFontSize}
          onChange={(e) => patch({ primaryFontSize: Number(e.target.value) })}
          aria-label="主字幕字号"
          className={rangeClass}
        />
        <div className="flex items-center justify-between pt-1 text-xs">
          <span className={labelClass}>译文字号</span>
          <span className="font-mono tabular-nums text-accent-ink">{preferences.secondaryFontSize}px</span>
        </div>
        <input
          type="range"
          min={12}
          max={26}
          value={preferences.secondaryFontSize}
          onChange={(e) => patch({ secondaryFontSize: Number(e.target.value) })}
          aria-label="译文字号"
          className={rangeClass}
        />
      </div>

      {/* 视频字幕位置 */}
      <div className={rowClass}>
        <span className={labelClass}>视频字幕位置</span>
        <div className={segWrapClass} role="group" aria-label="视频字幕位置">
          {(
            [
              ['bottom', '底部'],
              ['middle', '居中'],
              ['top', '顶部'],
            ] as const
          ).map(([pos, label]) => (
            <button
              key={pos}
              type="button"
              onClick={() => patch({ subtitlePosition: pos })}
              aria-pressed={preferences.subtitlePosition === pos}
              className={`${segBtnBase} ${
                preferences.subtitlePosition === pos ? 'bg-accent text-white' : 'text-ink-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
