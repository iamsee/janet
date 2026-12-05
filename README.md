# Janet

**[线上实例](https://janet.isvbytes.com/)** · **[功能演示](https://iamsee.github.io/janet/demo/)** · **[98 秒宣传片](https://iamsee.github.io/janet/)** · **[自托管](docs/SELF-HOST.md)** · **[模型配置](docs/PROVIDERS.md)**

一个可自托管的英语精读工具：把视频和文档变成能逐句跟读、点词即查、可以复习的学习材料。

> 当前状态：`v0.1.0` 开源骨架。播放、字幕、词汇、句式、文档阅读可用；存储、队列、认证默认零外部依赖。
> 不内置任何模型密钥，AI 功能需要自己配（见 [docs/PROVIDERS.md](docs/PROVIDERS.md)）。

[![Stars](https://img.shields.io/github/stars/iamsee/janet?style=flat-square&logo=github)](https://github.com/iamsee/janet/stargazers)
[![Forks](https://img.shields.io/github/forks/iamsee/janet?style=flat-square)](https://github.com/iamsee/janet/forks)
[![Issues](https://img.shields.io/github/issues/iamsee/janet?style=flat-square)](https://github.com/iamsee/janet/issues)
[![Last commit](https://img.shields.io/github/last-commit/iamsee/janet?style=flat-square)](https://github.com/iamsee/janet/commits/main)
[![License](https://img.shields.io/github/license/iamsee/janet?style=flat-square)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=flat-square&logo=nextdotjs)](https://nextjs.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Capacitor](https://img.shields.io/badge/Capacitor-8-119EFF?style=flat-square&logo=capacitor&logoColor=white)](https://capacitorjs.com)

[![Janet 98 秒演示](docs/assets/poster.png)](https://iamsee.github.io/janet/)

![Janet 界面演示](docs/assets/hero.gif)

<sub>98 秒演示片：[MP4](https://iamsee.github.io/janet/promo.mp4) · 分镜与脱敏自检见 [docs/assets/shotlist.md](docs/assets/shotlist.md)</sub>

在线演示（GitHub Pages，含成片与真实截图）：**https://iamsee.github.io/janet/**

可交互静态演示（无需后端）：**https://iamsee.github.io/janet/demo/** —— 用**真站的 `JanetPlayer` / `MediaLibraryView` 组件**构建，不是另写一套 UI；片源为 CC-BY 开放电影《Elephants Dream》，字幕为其官方英文字幕 + 项目自译中文。上传/扫描/ASR/同步会提示去自部署。

## 线上实例

作者正在使用的一个实例：**<https://janet.isvbytes.com/>**

- 登录后是真实的精读环境：逐句字幕、点词、生词本、句式库、文档精读都在跑
- 内容来自作者自己的学习库，注册门槛与数据策略由实例维护者决定
- 想用自己的视频和字幕，按下面 [60 秒快速开始](#60-秒快速开始) 自托管；也可以先看[功能演示](https://iamsee.github.io/janet/demo/)（无需登录）

## 它做什么

普通播放器让你「看完」，Janet 让你「看懂并记住」：

- 字幕按句高亮，点任意一句回跳；支持 AB 复读、遮挡板、0.5–2x 倍速。
- 点单词直接看释义、音标、例句，一键进生词本；词卡可以展开词根词缀和语境例句。
- 每部片子算出「去重词数 / 占目标词表比例」，难度可复核，不给「学完提升 30%」这类假指标。
- 只有英文字幕时，可以调用 LLM 补中文对照；没有字幕时，可以接 ASR 生成。
- 同一份媒体库，浏览器和 Android App 都能用。

## 功能

| 功能 | 入口 | 需要 LLM / ASR |
|---|---|---|
| 媒体库：扫描本地目录、按系列聚合、难度与词汇增益 | `/` | 否 |
| 精读播放器：逐句高亮、回跳、AB 复读、遮挡板、倍速、480p 按需转码 | `/watch/[id]` | 基础播放否；点词释义与句型剖析需要 LLM |
| 双语字幕：读取同名 `.srt` / `.vtt`；只有英文时补中文 | 播放页「字幕」 | 补中文需要 LLM |
| 词汇与生词本：牛津 3000 / 5000、掌握度、闪卡、词族 | `/wordbook` | 本地词典否；AI 词根 / 语境例句需要 LLM |
| 句式库：从全库字幕抽句法框架，按出现次数排序，回跳原片 | `/patterns` | 浏览否；重建索引需要后台索引服务（可选） |
| 文档精读：PDF / Office / EPUB / TXT，词级高亮，扫描件 OCR | `/read/[id]` | 阅读否；句型剖析需要 LLM |
| 学习统计：90 秒空档重算时长、日 / 年视图、导出 | `/me` | 否 |
| Android：Capacitor 远程壳，分片断点离线下载、应用内更新 | `apps/mobile` | 否 |

截图（暗色主题，1440×900）：

| 媒体库 | 播放页点词 |
|---|---|
| ![媒体库](docs/assets/screens/01-library.png) | ![播放页点词](docs/assets/screens/02-player-word.png) |
| **生词本** | **句式库** |
| ![生词本](docs/assets/screens/03-wordbook.png) | ![句式库](docs/assets/screens/04-patterns.png) |

![文档精读](docs/assets/screens/05-doc-reader.png)


## 60 秒快速开始

前置：Docker 24+，4 GB 内存。首次构建约 5–8 分钟。

```bash
git clone https://github.com/<you>/janet.git
cd janet
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml up -d --build
```

打开 <http://localhost:3000>。

默认只启动 `db` 和 `web` 两个容器：

- 认证：`AUTH_MODE=local`，单用户，不需要注册登录。
- 对象存储：`STORAGE_DRIVER=local`，上传与转码产物落在 `DATA_DIR/objects`，通过 `/api/objects/...` 读取。
- 任务队列：`QUEUE_DRIVER=inline`，480p 转码在 web 进程内跑，不依赖外部任务平台。

需要 MinIO / S3 时才启用 profile：

```bash
# deploy/.env 里改 STORAGE_DRIVER=s3，并填 S3_* 变量
docker compose -f deploy/docker-compose.yml --profile s3 up -d --build
```

1. 把视频和字幕放进 `library/10-video/`（命名规则见 [docs/IMPORT.md](docs/IMPORT.md)）。仓库自带一段 30 秒示例课程 `library/10-video/single/janet-demo-lesson.mp4`（中英双语 `.srt`），clone 后可直接扫。
2. 页面右上「资源空间」→「扫描入库」。
3. 回到首页，点开即可播放。

**不要直接把 `AUTH_MODE=local` 暴露到公网。** 需要公网访问时，在反向代理上加一层认证，或改用 `AUTH_MODE=logto`。

## 目录约定

```
library/
├─ 10-video/
│  ├─ single/        # 单片
│  └─ series/        # 剧集，建议 <剧名>/S01E01.mp4
├─ 20-audio/
├─ 30-doc/           # pdf / office / epub / txt
├─ 40-import/        # 抓取与导入的落点
└─ .janet/           # 系统目录，不要放东西
```

字幕匹配规则是**同名前缀**。`S01E01.mp4` 会依次找 `S01E01.srt`、`S01E01.vtt`、`S01E01.en.srt`、`S01E01.zh-en.vtt`、`S01E01.ass`，也支持放进同名文件夹。多份字幕同时存在时，优先带 `zh-en` / `bilingual` 的。

## 配置

完整环境变量见 [docs/SELF-HOST.md](docs/SELF-HOST.md)；模型服务怎么选、免费额度、离线接入，见 **[docs/PROVIDERS.md](docs/PROVIDERS.md)**。

| 变量 | 默认 | 说明 |
|---|---|---|
| `AUTH_MODE` | `local` | `local` 单用户；`logto` 走 OIDC |
| `STORAGE_DRIVER` | `local` | `local` 落 `DATA_DIR/objects`；`s3` 用 MinIO / S3 |
| `QUEUE_DRIVER` | `inline` | `inline` 进程内转码；`duty` 提交到外部任务平台 |
| `LIBRARY_ROOT` | `/library` | 媒体库根目录（容器内路径） |
| `DATA_DIR` | `/data` | 运行数据与本地对象 |
| `DATABASE_URL` | compose 内置 | PostgreSQL |
| `LLM_BASE` / `LLM_KEY` / `LLM_MODEL` | 空 | 点词释义、翻译、句型说明；不配则这些功能降级。`LLM_MODEL` 未设时回落到 `main-model`，公开服务上没有这个模型，必须显式填 |
| `ASR_ENDPOINT` / `ASR_API_KEY` / `ASR_MODEL` | 空 / `SenseVoiceSmall` | OpenAI 兼容转写；只有 sidecar 也能生成字幕 |
| `ASR_SIDECAR_URL` | 空 | faster-whisper sidecar 根地址，返回词级时间戳，优先级高于 `ASR_ENDPOINT` |

AI 功能不配也能用：媒体库、播放、自带字幕、本地词典、学习统计都不依赖模型。

## 本地开发

```bash
# 1. 开发用数据库（compose 默认不暴露 5432）
docker run --name janet-dev-db -d \
  -e POSTGRES_USER=janet -e POSTGRES_PASSWORD=janet -e POSTGRES_DB=janet \
  -p 5432:5432 postgres:16-alpine

# 2. web
cd apps/web
cp .env.example .env       # DATABASE_URL / LIBRARY_ROOT / DATA_DIR
npm ci
npm run dev                # http://localhost:3000
```

其他命令：

```bash
cd apps/web
npm run typecheck
npm test                   # vitest，纯函数测试，不连库
npm run build
```

Docker 镜像构建见 `apps/web/Dockerfile`；本地对象默认写 `DATA_DIR/objects`，不需要先起 MinIO。

## Android

Capacitor 8 远程壳，WebView 加载你的站点：

```bash
cd apps/mobile
npm ci
JANET_SERVER_URL=https://your.domain npm run apk
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

手动构建：

```bash
JANET_SERVER_URL=https://your.domain npx cap sync android
cd android && ./gradlew assembleDebug
```

签名、版本号、允许导航域名与发布清单见 [docs/APK.md](docs/APK.md)。

## 架构

Next.js 15（App Router）+ React 19 + Tailwind v4 + PostgreSQL 16。默认单进程同时承担页面、BFF 和 480p 转码；上传与转码产物走本地对象目录，需要时切换 S3。

分层、模块边界、一条视频从入库到播放的路径，见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 功能与宣传片镜头对照

| 功能 | 镜头 | 时间点 | 画面要点 |
|---|---|---|---|
| 媒体库与难度 | 2 | 8.4–16.7s | 首页素材网格，推近「继续精读」卡与难度信息 |
| 逐句精读 | 4 | 19.5–28.2s | 字幕跟随高亮，当前句居中 |
| 点词即查 | 4 | 约 23s 起 | 同机位交叉淡入词卡：音标、释义、加生词本 |
| 跟读模式 | 5 | 28.2–33.2s | 整屏遮罩、字幕-only、「跟读中 · 1x」、重复本句 |
| A-B 复读 | 6 | 33.2–38.8s | 起止两句已选，循环区间高亮 |
| 遮挡板盲听 | 7 | 38.8–43.2s | 色块盖住画面硬字幕，右侧保留逐句列表 |
| 生词本与闪卡 | 9 | 46.0–54.3s | 725 词与核心词覆盖；闪卡 3D 翻转、三档掌握度 |
| 句式库 | 11 | 57.1–65.5s | 按出现次数倒序，朱砂框落在 TOP1 框架 |
| 主题三态 | 12 | 65.5–70.5s | 跟随系统 / 亮色 / 暗色 切换 |
| 文档精读 | 13 | 70.5–76.8s | PDF 与精读栏并排，关键词高亮 |
| 学习统计 | 14 | 76.8–82.7s | 学习时长、跟读占比、学习年轮 |
| 移动端 | 15 | 82.7–88.5s | 390×844 首页与播放页，同一套界面 |

## 路线图

- [x] P0 开源骨架：脱敏、目录约定、Docker、文档
- [x] P1 零外部依赖：`AUTH_MODE=local`、`STORAGE_DRIVER=local`、`QUEUE_DRIVER=inline`
- [ ] P2 导入体验：目录监听、同名匹配、字幕生成任务
- [ ] P3 质量：补字幕解析、配对、学习统计的测试；拆分剩余大文件
- [ ] P4 Android 一键构建与发布清单
- [ ] P5 演示数据与宣传片
- [ ] 可选模块（不进主干）：B 站投稿、社区需求板、口语对话、站点统计

## 参与

见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请走 [SECURITY.md](SECURITY.md)，不要开公开 issue。

## Star 趋势

[![Star History Chart](https://api.star-history.com/svg?repos=iamsee/janet&type=Date)](https://star-history.com/#iamsee/janet&Date)

如果这个项目对你有用，点个 Star 是最直接的支持。

## License

[MIT](LICENSE)

---

## Overview (English)

Janet is a self-hosted intensive reading tool for English learners. It turns videos and documents into sentence-by-sentence study material: synced subtitles, click-to-look-up words, a personal wordbook, a pattern library, and document reading with word-level highlighting. One media library serves both the web app and an Android shell.

**Core features**

- Media library with series grouping, difficulty, and vocabulary coverage.
- Player with per-sentence highlighting, jump-to-line, A/B repeat, subtitle masking, and 0.5–2x speed.
- Bilingual subtitles from sidecar files; optional LLM translation when only English exists, optional ASR when there are none.
- Dictionary and wordbook with Oxford 3000/5000, mastery levels, flashcards, and word families.
- Pattern library mined from the whole library, sortable by frequency, with links back to the source line.
- PDF / Office / EPUB / TXT reading with word-level lookup and OCR for scans.
- Study time tracking and daily/yearly reports.
- Capacitor 8 Android shell with resumable offline downloads.

**Quick start**

```bash
git clone https://github.com/<you>/janet.git
cd janet
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml up -d --build
```

Open <http://localhost:3000>. By default only PostgreSQL and the web app start; authentication is single-user local mode, objects are stored on local disk, and 480p transcoding runs in-process. MinIO is optional behind `--profile s3`.

Model access is not bundled. To enable AI lookups, subtitle translation, and transcription, configure any OpenAI-compatible provider; see [docs/PROVIDERS.md](docs/PROVIDERS.md) for tested endpoints, free tiers, and a fully offline setup with Ollama and faster-whisper.

License: [MIT](LICENSE).
