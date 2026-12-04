# 参与开发

## 环境

- Node.js 24+
- PostgreSQL 16（或 `docker compose -f deploy/docker-compose.yml up db minio`）
- ffmpeg（转码与音频抽取）

```bash
cd apps/web
cp .env.example .env
npm ci
npm run dev
```

## 改动前

- 先读 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 的「模块地图」与「已知技术债」
- 涉及数据库：只加 `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ... IF NOT EXISTS`，保持幂等
- 涉及 UI：先读 `DESIGN.md` 的规则（4px 栅格、嵌套圆角、400/500 字重、零 Emoji）

## 提交前自检

```bash
cd apps/web
npx tsc --noEmit          # 0 error
node scripts/ui-slop-gate.mjs
npm run build
npm test                  # 有测试时
```

移动端改动涉及原生能力（下载、导出、选择文件）时，必须在真机或模拟器上实点一遍，
桩测通过不代表真机能跑。

## 代码约定

| 项 | 约定 |
|---|---|
| 命名 | 文件名 kebab-case；组件 PascalCase；数据库 snake_case |
| 类型 | 不用 `any` 兜底；跨层数据结构放 `src/types` |
| SQL | 参数化，禁止字符串拼接 |
| 注释 | 写「为什么」，不写「做了什么」 |
| 依赖 | 新增运行时依赖需要说明理由，优先用现有的 |

## PR

- 一个 PR 只做一件事
- 描述里写清：现象 / 根因 / 改法 / 验证方式
- 涉及界面的贴截图（亮色 + 暗色，390 与 1440 两种宽度）
- 涉及迁移的说明回滚方式

## Commit

```
feat(player): 支持 AB 段循环
fix(subtitle): 修复 ASS 样式行被当作 cue
docs(self-host): 补 MinIO 公网 endpoint 说明
```

## 行为准则

讨论对事不对人。不接受：把个人凭据、他人版权内容、抓取到的付费资源提交进仓库。
