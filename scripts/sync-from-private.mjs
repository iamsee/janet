#!/usr/bin/env node
/**
 * 从私有主线**按文件**拾取更新到开源仓。
 *
 * 为什么不是整目录镜像：开源仓已经结构性分叉（拆包、删模块、本地存储驱动），
 * 整目录 rsync 会把旧的 media.ts / db.ts 灌回来，还会复活已删的社区与 B 站模块。
 * 所以这里只接受显式路径，且永不带 --delete。
 *
 *   node scripts/sync-from-private.mjs \
 *     --web /path/to/polly-web \
 *     --paths src/lib/subtitle.ts,src/components/JanetPlayer.tsx
 *
 *   node scripts/sync-from-private.mjs \
 *     --mobile /path/to/polly-mobile \
 *     --mobile-paths android/app/src/main/java/com/isvbytes/janet/JanetOfflinePlugin.java
 *
 * 拷贝完自动跑：apply-oss-profile（私有值清洗）→ scan-leaks（泄漏门禁）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : '';
}

const web = arg('web');
const mobile = arg('mobile');
const paths = arg('paths').split(',').map((s) => s.trim()).filter(Boolean);
const mobilePaths = arg('mobile-paths').split(',').map((s) => s.trim()).filter(Boolean);
const force = process.argv.includes('--force');

if ((!web || !paths.length) && (!mobile || !mobilePaths.length)) {
  console.error(`用法:
  node scripts/sync-from-private.mjs --web <polly-web> --paths <a,b,c>
  node scripts/sync-from-private.mjs --mobile <polly-mobile> --mobile-paths <a,b,c>
可选：--force 允许覆盖「开源仓自有」文件（慎用）`);
  process.exit(2);
}

/**
 * 这些文件由开源仓维护，主线版本不能直接覆盖：
 * 删掉的模块、接入本地驱动/AUTH_MODE 的文件、入口导航、构建配置。
 */
const OSS_OWNED = [
  'src/app/layout.tsx',
  'src/app/notes/page.tsx',
  'src/app/settings/page.tsx',
  'src/app/api/preferences/route.ts',
  'src/components/TopNav.tsx',
  'src/components/MobileTabBar.tsx',
  'src/components/MeView.tsx',
  'src/components/NotesView.tsx',
  'src/components/MediaLibraryView.tsx',
  'src/components/ResourceSourcesModal.tsx',
  'src/components/SettingsClient.tsx',
  'src/lib/logto.ts',
  'src/lib/downloader.ts',
  'src/lib/s3.ts',
  'src/lib/duty.ts',
  'src/lib/rendition.ts',
  'next.config.ts',
  'package.json',
  'package-lock.json',
];

const REMOVED_IN_OSS = [
  'src/app/community', 'src/app/publish', 'src/app/talk',
  'src/app/api/community', 'src/app/api/bili-auth', 'src/app/api/bili-upload',
  'src/app/api/channels', 'src/app/api/conversation', 'src/app/api/ga', 'src/app/api/tasks',
  'src/components/CommunityView.tsx', 'src/components/BiliUploadModal.tsx',
  'src/components/BiliAccountCard.tsx', 'src/components/ChannelsModal.tsx',
  'src/components/JanetFloatingTalk.tsx', 'src/components/MeTasks.tsx',
  'src/components/GaPageView.tsx', 'src/components/UmamiAnalytics.tsx',
  'src/components/PublishView.tsx',
  'src/lib/community.ts', 'src/lib/bili-auth.ts', 'src/lib/channels.ts',
  'src/lib/tasks.ts', 'src/lib/task-types.ts', 'src/lib/features.ts',
];

function guard(list, label, srcRoot) {
  for (const p of list) {
    const normalized = p.replace(/^\.\//, '').replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.includes('..')) {
      console.error(`[sync] 非法路径：${p}`);
      process.exit(2);
    }
    const owned = OSS_OWNED.some((o) => normalized === o || normalized.startsWith(o + '/'));
    const removed = REMOVED_IN_OSS.some((o) => normalized === o || normalized.startsWith(o + '/'));
    if ((owned || removed) && !force) {
      console.error(`[sync] ${normalized} 是开源仓自有/已删除的路径，拒绝覆盖（确需覆盖加 --force）`);
      process.exit(3);
    }
    if (!fs.existsSync(path.join(srcRoot, normalized))) {
      console.error(`[sync] 源文件不存在：${path.join(srcRoot, normalized)}`);
      process.exit(4);
    }
  }
  console.log(`[sync] ${label}: ${list.length} 个路径通过检查`);
}

function copy(srcRoot, destRoot, list, label) {
  for (const rel of list) {
    const normalized = rel.replace(/^\.\//, '').replace(/\\/g, '/');
    const from = path.join(srcRoot, normalized);
    const to = path.join(destRoot, normalized);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    console.log(`  ← ${label}/${normalized}`);
  }
}

if (web && paths.length) {
  if (!fs.existsSync(web)) {
    console.error(`[sync] --web 不存在：${web}`);
    process.exit(2);
  }
  guard(paths, 'web', web);
  copy(web, path.join(REPO, 'apps/web'), paths, 'web');
}

if (mobile && mobilePaths.length) {
  if (!fs.existsSync(mobile)) {
    console.error(`[sync] --mobile 不存在：${mobile}`);
    process.exit(2);
  }
  copy(mobile, path.join(REPO, 'apps/mobile'), mobilePaths, 'mobile');
}

// 私有值清洗 → 泄漏门禁
execFileSync(process.execPath, [path.join(REPO, 'scripts/apply-oss-profile.mjs')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(REPO, 'scripts/scan-leaks.mjs')], { stdio: 'inherit' });

const state = {
  syncedAt: new Date().toISOString(),
  web: web || null,
  mobile: mobile || null,
  paths,
  mobilePaths,
};
fs.writeFileSync(path.join(REPO, 'SYNC_STATE.json'), JSON.stringify(state, null, 2) + '\n');

console.log('\n[sync] 完成。请人工 review：');
console.log('  git diff --stat && git diff -- apps/web/src');
