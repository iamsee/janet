# 架构

## 分层

```
客户端    浏览器 (PWA)          Android App (Capacitor 8 远程壳)
              │ HTTPS                │ WebView 加载同一站点 + 原生桥
接入      Caddy / Nginx（TLS、反代、大文件上传）
应用      Next.js 15 App Router
          · 页面：/ /watch /wordbook /patterns /read /me /notes /settings /offline
          · API ：/api/media /api/words /api/learn /api/subtitles ...
数据      PostgreSQL 16（27 张表）   MinIO / S3（上传、转码产物、外挂字幕）
          library/（本地媒体，Node 直读 + Range）
旁路      ASR 服务（可选）  TTS 服务（可选）  任务执行器（可选）
```

## 一条视频的生命周期

1. **入库**：扫描 `library/` 或上传 → 写 `media_assets`（标题、系列、时长、编码、字幕键）
2. **配对**：按同名前缀找字幕 → 写 `custom_subtitles` / `media_assets.subtitle_s3_key`
3. **转码（按需）**：播放页请求 480p → 没有就返回 409 + 进度 → 后台 ffmpeg 产出写 `media_renditions`
4. **播放**：`<video>` + 自绘控制条；本地文件走 Node 流，S3 对象 302 到预签名 URL
5. **学习**：点词 → 词典 → `user_words`；进度 30s 心跳 → `watch_progress`
6. **统计**：`learn_events` 流水 → `learn_sessions` / `learn_daily` 聚合（90s 空档切会话）

## 模块地图

```
apps/web/src
├─ app/            页面与 Route Handler（薄层）
├─ components/     播放器、词卡、文档阅读器、设置面板
└─ lib/
   ├─ db.ts           连接池 + 幂等建表（27 张表）
   ├─ media.ts        目录扫描、配对、目录服务、流式输出  ← 过大，待拆
   ├─ subtitle*.ts    SRT/VTT/ASS 解析、双语合并、跟随状态机
   ├─ learn.ts        心跳、会话切分、日聚合、目标
   ├─ dictionary.ts   本地词表 + 在线补全 + 词形还原
   ├─ oxford.ts       牛津 3000/5000
   ├─ pattern-library.ts  句式抽取与排序
   ├─ s3.ts           MinIO 客户端（内网/公网双 endpoint）
   ├─ ai.ts           LLM 调用（释义、翻译、句式说明）
   └─ asr.ts          字幕识别与切窗
```

## 关键设计

**为什么用 Next.js 一个进程当 BFF**
播放页与生词本都需要服务端算好再下发（字幕 cues、进度、词汇增益），
Route Handler 直接当 BFF，省掉一层独立后端和一次跨服务调用。

**为什么不用 ORM**
查询以多表 JOIN + 位运算聚合为主（覆盖率、去重词、进度位图），手写 SQL 更直观；
建表用 `CREATE TABLE IF NOT EXISTS`，部署即迁移。

**为什么 App 是远程壳**
网页迭代频率远高于发版频率。远程加载让 Web 改动即时生效；代价是站点挂了 App 也挂，
所以有本地兜底页 + 已下载内容离线播放。

**离线下载**
6 分片 Range 并发、每片 offset 落盘、前台服务保活、进度回传 WebView。
没有用现成库，是因为还要和「480p 是否已转码」联动。

## 已知技术债

| 位置 | 问题 | 计划 |
|---|---|---|
| `lib/media.ts` 42KB | 扫描/配对/流式/目录混在一起 | P3 拆 `media/{repo,scan,stream}` |
| `lib/learn.ts` 24KB | 聚合逻辑与 SQL 交织 | P3 拆 `learn/{events,daily,goal}` |
| `lib/db.ts` 20KB | 27 张表 DDL 内联 | P3 迁到 `db/migrations/*.sql` |
| `app/api/**` 77 个路由 | 业务逻辑内联，难测 | P3 抽 service 层 |
| `apps/web/offline-app` | 第二个 Vite 应用，与 `mobile/www` 重复 | P3 合并为独立 workspace 包 |
| 测试 | 仅 1 个 vitest 文件 | P3 补字幕解析、配对、聚合 |

## 质量门禁

```bash
cd apps/web
npx tsc --noEmit
node scripts/ui-slop-gate.mjs        # 设计规范：4px 栅格 / 圆角嵌套 / 字重 / Emoji / 过渡
npm run build
```

移动端断点：320 / 360 / 375 / 390 / 768 / 1024 / 1440，验收标准是
`document.documentElement.scrollWidth === window.innerWidth`。

## 目录结构（重构后）

三个 god module 按职责拆成目录 + 桶文件，`src/lib/media.ts` / `src/lib/learn.ts`
保留为 `export *` 兼容入口，既有 `@/lib/media` / `@/lib/learn` 引用零改动；
路由的业务逻辑下沉到 `src/server/services/`，route 只做「解析请求 → 调 service → 返回」。

```
apps/web/
├─ src/
│  ├─ app/                         页面与 Route Handler（薄层：解析请求 + 返回响应）
│  │  └─ api/**/route.ts
│  ├─ server/
│  │  └─ services/
│  │     ├─ media-catalog.ts        资源库列表：资产 + 进度 + 标注 + 词汇增益组装
│  │     ├─ media-stream.ts         视频流策略：源直出 / 480p 转码产物 / 409 等待态
│  │     ├─ media-subtitles.ts      字幕读取与覆盖写入（个人 / 全局，含 ACL）
│  │     ├─ learn-stats.ts          学习汇总：区间口径解析 + 聚合调用
│  │     └─ words.ts                生词本条目的局部更新与删除
│  ├─ db/
│  │  └─ schema.sql                27 张表的幂等 DDL（建表顺序即依赖顺序）
│  ├─ lib/
│  │  ├─ db.ts                     连接池 + 读取并执行 schema.sql + query/withTx
│  │  ├─ media.ts                  → media/index.ts（兼容入口）
│  │  ├─ media/
│  │  │  ├─ index.ts               桶文件：统一导出媒体库全部能力
│  │  │  ├─ paths.ts               根目录/扩展名分类/宿主机路径换算/目录浏览
│  │  │  ├─ pairing.ts             资源 id、集号标题、系列推导、侧车字幕匹配（纯函数）
│  │  │  ├─ catalog.ts             资产 CRUD、可见性 ACL、目录与剧集查询、词汇巡检
│  │  │  ├─ scan.ts                磁盘扫描、ffprobe 探测缓存、重扫写库、词汇补算
│  │  │  └─ stream.ts              本地缓存落地、MKV remux、Node 流 → Web 流
│  │  ├─ learn.ts                  → learn/index.ts（兼容入口）
│  │  ├─ learn/
│  │  │  ├─ index.ts               桶文件：统一导出学习统计能力
│  │  │  ├─ goal.ts                上海时区日历口径、学习日门槛、每日目标
│  │  │  ├─ events.ts              心跳事件写入、时间桶折叠（90 秒空档切会话）
│  │  │  ├─ sessions.ts            会话重算与跨零点日重算
│  │  │  └─ daily.ts               日聚合、区间汇总、连续天数、完成度并集
│  │  ├─ subtitle.ts               SRT/VTT/SRTX/ASS/LRC 解析与序列化
│  │  └─ …                         词典、句式、S3、AI、ASR 等按领域单文件
│  └─ components/                  播放器、词卡、文档阅读器、设置面板
└─ scripts/                        构建辅助与 e2e 脚本
```

**模块边界约定**

| 模块 | 一句话职责 | 允许依赖 |
|---|---|---|
| `lib/media/paths.ts` | 回答「文件在哪、这扩展名算什么资源」 | db、library、types |
| `lib/media/pairing.ts` | 纯函数：命名、id、字幕配对 | 无 IO（便于单测） |
| `lib/media/catalog.ts` | 资产读写的唯一出口（含 ACL） | db、media-vocab |
| `lib/media/scan.ts` | 磁盘 → catalog 的写入管道 | paths、pairing、catalog |
| `lib/media/stream.ts` | 播放所需的本地文件准备 | paths、s3 |
| `lib/learn/events.ts` | 原始事件 → 时间桶 | sessions |
| `lib/learn/sessions.ts` | 会话聚合 | daily、events |
| `lib/learn/daily.ts` | 日/区间聚合与报表数据 | goal |
| `lib/learn/goal.ts` | 时间口径与目标（无副作用） | 无 |
| `server/services/*` | 路由级用例编排 | lib/* |

测试：`src/lib/**/*.test.ts`，只测纯函数（字幕解析、侧车字幕匹配、事件折叠），
不连数据库，`npx vitest run` 即可全部跑完。

> 数据表说明：`community_posts` / `community_votes` / `community_comments`、`bili_upload_jobs` 等表为历史功能保留，仅留在 `db/schema.sql` 与老库中，未在界面或路由暴露。
