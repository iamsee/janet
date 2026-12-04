# 导入规则

## 支持的格式

| 类型 | 扩展名 |
|---|---|
| 视频 | `mp4` `mkv` `webm` `mov` `m4v` `avi` |
| 音频 | `mp3` `m4a` `aac` `flac` `wav` `ogg` |
| 字幕 | `srt` `vtt` `ass` `ssa` `srtx` |
| 文档 | `pdf` `docx` `epub` `txt` `md` |

## 命名规则：同名前缀

视频 `S01E01.mp4` 会按顺序匹配：

```
S01E01.srt
S01E01.vtt
S01E01.ass
S01E01.en.srt
S01E01.zh.srt
S01E01.zh-en.srt
S01E01.bilingual.vtt
```

也支持放进同名文件夹：

```
S01E01/
├─ video.mp4
└─ subtitles.srt
```

判定逻辑：先精确同名，再匹配「文件名以视频名开头」的字幕，多份时优先带 `zh-en` / `bilingual` 的。

## 推荐目录

```
library/
├─ 10-video/
│  ├─ single/
│  │  └─ 2024-06 访谈.mp4
│  └─ series/
│     └─ Friends/
│        ├─ S01E01.mp4
│        └─ S01E01.srt
├─ 20-audio/
├─ 30-doc/
└─ 40-import/
```

系列识别依赖父目录名，所以「一部剧一个文件夹」是最省事的结构。

## 扫描

「资源来源 → 扫描入库」会：

1. 遍历 `LIBRARY_ROOT`（忽略 `.janet/` 与隐藏目录）
2. 按扩展名分类，媒体与字幕做前缀配对
3. 文档抽文本（PDF 走文本层，扫描件走 OCR）
4. 写入 `system_catalog` 与 `media_assets`

扫描是幂等的：文件没变就复用已有记录；文件改名会被识别为新资源。

## 字幕时间轴

字幕按「句」工作，一句一条 cue。超过 12 秒的长 cue 会被前端按标点二次切分，
但**不会改写你的文件**。若发现字幕整体偏移，先检查源字幕的时间轴，而不是播放器。

## 不想自动生成字幕

不配置 `ASR_ENDPOINT` / `LLM_*` 即可。系统只读自带字幕；缺字幕的视频仍可播放，
只是没有逐句功能。

## 常见问题

| 现象 | 原因 |
|---|---|
| 扫描后列表为空 | `LIBRARY_ROOT` 指错，或目录不在 `EXTRA_ROOTS` 内 |
| 有视频没字幕 | 前缀不一致；检查大小写与空格 |
| 文档打不开 | 扫描版 PDF 需要 OCR，首次抽取较慢 |
| 480p 一直转码中 | 未安装 ffmpeg，或 `FFMPEG_PATH` 不可执行 |
