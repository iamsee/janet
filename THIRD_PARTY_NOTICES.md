# 第三方数据与素材

本仓库代码以 MIT 发布，但下列内容有各自的来源与条款，商用或再分发前请自行确认。

## 词表

| 文件 | 来源 | 用途 | 说明 |
|---|---|---|---|
| `apps/web/src/data/oxford.json` | The Oxford 3000 / 5000 by CEFR level（Oxford University Press） | 估算影片难度、计算「占目标词表比例」 | 按词头去重、等级取最容易的义项。Oxford 词表由 OUP 发布，若你的使用场景涉及商业再分发，请先确认授权，或替换为你自有/可商用的词表 |

### 替换方式

`oxford.json` 的结构：

```json
{
  "source": "string",
  "lists": {
    "ox3000": { "total": 2981, "levels": { "a1": 900, "a2": 793, "b1": 690, "b2": 598, "c1": 0 } },
    "ox5000": { "total": 4957, "levels": { "a1": 900, "a2": 793, "b1": 690, "b2": 1298, "c1": 1276 } }
  },
  "words": { "<headword>": { "l": "a1", "n": 1 } }
}
```

替换后执行 `cd apps/web && npx tsc --noEmit` 确认类型仍匹配。
如果不想要词表功能，删除该文件后需同步移除 `src/lib/oxford.ts` 的静态 import。

## 图标与字体

| 文件 | 来源 | 条款 |
|---|---|---|
| `apps/web/public/icons/*` | 项目自制 | MIT |
| `apps/web/public/standard_fonts/*`、`public/cmaps/*` | pdf.js 发行物（构建时从 `pdfjs-dist` 复制） | Apache-2.0 |
| `apps/web/public/pdf.worker.min.mjs` | pdf.js | Apache-2.0 |

## 宣传片

`docs/assets/` 下的截图与 `hero.gif` 来自本项目真实界面；背景音乐与音效若使用第三方素材，来源与许可记录在 `docs/assets/shotlist.md`。

## 示例课程

`library/10-video/single/janet-demo-lesson.mp4`：文本为本项目自写，语音由本地 edge-tts 合成，未使用任何第三方音频或影像素材。字幕为本项目自译。

## 演示片源（GitHub Pages）

`https://iamsee.github.io/janet/demo/` 使用 Blender 开放电影《Elephants Dream》第 7 分钟片段：
© Blender Foundation | www.elephantsdream.org，**CC-BY 3.0**，允许再分发与改编（需署名）。
英文时间轴来自 Wikimedia Commons 的官方字幕，中文为本项目自译。

仓库**不包含任何商业影视片段**。想用自有片源做本地演示，替换 `demo/media/<id>.mp4` 与 `demo/cues/<id>.json` 即可，不需要改代码。
