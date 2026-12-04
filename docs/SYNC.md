# 与主线仓库的关系

开源仓是主线的**分叉（fork）**，不是镜像。

主线是私有仓（含个人运营模块、线上配置、集群清单）；开源仓在 P0 之后做了三件会改变结构的事：

1. 拆包：`media.ts` → `media/`、`learn.ts` → `learn/`、DDL → `db/schema.sql`
2. 换运行时：本地磁盘存储 + 进程内转码（默认不依赖 MinIO / Duty）
3. 删模块：社区需求板、B 站投稿与账号、频道抓取、口语对话、统计上报、任务面板

所以**不能整目录 rsync**：那会把旧的 `media.ts` 灌回来，还会复活已删的模块。

## 同步什么、怎么同步

只按文件拾取，显式声明路径：

```bash
node scripts/sync-from-private.mjs \
  --web /path/to/polly-web \
  --paths src/lib/subtitle.ts,src/components/JanetPlayer.tsx

node scripts/sync-from-private.mjs \
  --mobile /path/to/polly-mobile \
  --mobile-paths android/app/src/main/java/com/isvbytes/janet/JanetOfflinePlugin.java
```

脚本只做三件事：

1. 路径检查（禁止 `..`、禁止覆盖下方「开源仓自有」清单，除非 `--force`）
2. 逐文件拷贝，**永不带 `--delete`**
3. 自动跑 `apply-oss-profile.mjs`（私有值清洗）→ `scan-leaks.mjs`（泄漏门禁）

清洗是**值级**而不是补丁级：把已知的密钥、口令、私有域名、内网地址、NAS 路径替换成开源默认值，与文件结构无关。新增私有值时，往 `scripts/apply-oss-profile.mjs` 的 `MAP` 里加一条即可。

## 开源仓自有（主线不能直接覆盖）

| 文件 | 原因 |
|---|---|
| `src/lib/logto.ts` | `AUTH_MODE=local` 分支 |
| `src/lib/s3.ts`、`src/lib/duty.ts`、`src/lib/rendition.ts` | 存储/队列门面 |
| `src/lib/media/**`、`src/lib/learn/**`、`src/db/schema.sql` | 拆包后的结构 |
| `src/app/layout.tsx`、`TopNav`、`MobileTabBar`、`MeView`、`NotesView`、`MediaLibraryView`、`ResourceSourcesModal`、`SettingsClient` | 导航与入口已按精简版改过 |
| `src/app/settings/page.tsx`、`src/app/notes/page.tsx`、`src/app/api/preferences/route.ts` | 删了 B 站/对话相关块 |
| `src/lib/downloader.ts` | 去掉 B 站登录态依赖 |
| `next.config.ts`、`package.json`、`package-lock.json` | 去掉了 Umami 反代与 `qrcode` 依赖 |

## 开源版已删除的模块

社区需求板、B 站投稿与账号、频道抓取、口语对话、GA/Umami 统计、任务面板。
对应数据库表暂时保留在 schema 里（不建会破坏老库），界面与路由不再暴露。

## 主线功能怎么进开源版

1. 在主线改完并验证
2. 判断改动落在哪一类：
   - **纯逻辑**（字幕解析、配对、播放器状态机）→ 直接 `--paths` 拾取
   - **碰了上表自有文件** → 手工把 diff 搬过来，别让脚本覆盖
   - **新功能模块** → 先想清楚它是否属于学习核心；个人运营类不进开源主干
3. 跑 `npx tsc --noEmit`、`npx vitest run`、`npm run build`、`scan-leaks`
4. 一个 commit 只做一次同步，message 写清来源

建议把私有主线也纳入 git（`git init` 即可，`.git` 不影响运行），这样才能用 `git diff` 精确挑改动，而不是靠记忆。

## 反方向

开源仓的修复不会自动回到主线。用 `git format-patch` 或手工 apply，review 后再合。
