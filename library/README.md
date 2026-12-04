# 媒体库

把你的视频、音频、文档和字幕放在这里，然后在页面右上「资源来源」里扫描入库。
`docker-compose` 会把本目录挂到容器的 `/library`。

```
library/
├─ 10-video/
│  ├─ single/       单片：2024-06 访谈.mp4 + 2024-06 访谈.srt
│  └─ series/       剧集：Friends/S01E01.mp4 + Friends/S01E01.srt
├─ 20-audio/
├─ 30-doc/          pdf / docx / epub / txt / md
├─ 40-import/       抓取与导入的落点
└─ .janet/          系统目录，不要手工放东西
```

仓库自带一段 30 秒示例课程 `10-video/single/janet-demo-lesson.mp4`（含中英双语 `.srt`），
扫描后即可体验逐句播放；它由项目自写文本 + 本地 TTS 生成，不含第三方素材。

规则细节见 [../docs/IMPORT.md](../docs/IMPORT.md)。

这个目录里的内容不会被提交进 git（见 `.gitignore`），请自行备份。
