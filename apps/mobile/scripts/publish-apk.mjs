#!/usr/bin/env node
/**
 * 发布 APK：强制版本单调递增，防止重复发布同一个版本号。
 *
 * 用法：
 *   node scripts/publish-apk.mjs <apk 路径> <versionName> <versionCode> "<更新说明1;更新说明2>"
 *   node scripts/publish-apk.mjs ... --force   # 仅用于修包（同版本重发），会打印警告
 *
 * 规则：
 *  - versionCode 必须 > releases.json 里的 versionCode（除非 --force）
 *  - Janet-<version>.apk 已存在则拒绝（除非 --force）
 *  - 先写临时文件再原子替换 manifest，避免半截 JSON
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = process.env.JANET_RELEASES_DIR || path.join(process.cwd(), 'releases');
const MANIFEST = path.join(ROOT, 'releases.json');

const [apk, versionName, versionCodeRaw, changelogRaw = '', ...rest] = process.argv.slice(2);
const force = rest.includes('--force');
if (!apk || !versionName || !versionCodeRaw) {
  console.error('usage: node scripts/publish-apk.mjs <apk> <version> <versionCode> "<changelog;...>" [--force]');
  process.exit(1);
}
const versionCode = Number(versionCodeRaw);
if (!Number.isFinite(versionCode) || versionCode <= 0) {
  console.error('versionCode 必须是正整数');
  process.exit(1);
}
if (!fs.existsSync(apk)) {
  console.error('APK 不存在:', apk);
  process.exit(1);
}

const manifest = fs.existsSync(MANIFEST)
  ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
  : { latestVersion: '0.0.0', versionCode: 0 };

if (!force && versionCode <= Number(manifest.versionCode || 0)) {
  console.error(
    `拒绝发布：versionCode ${versionCode} <= 清单 ${manifest.versionCode}（${manifest.latestVersion}）。请先递增版本号。`
  );
  process.exit(2);
}

const target = path.join(ROOT, `Janet-${versionName}.apk`);
if (fs.existsSync(target) && !force) {
  console.error(`拒绝发布：${path.basename(target)} 已存在。请递增版本号，或确认要覆盖时加 --force。`);
  process.exit(2);
}

const buf = fs.readFileSync(apk);
const sha = createHash('sha256').update(buf).digest('hex');

fs.copyFileSync(apk, target);
fs.chmodSync(target, 0o644);

const changelog = changelogRaw
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);

const next = {
  latestVersion: versionName,
  versionCode,
  releaseDate: new Date().toISOString().slice(0, 10),
  downloadUrl:
    (process.env.JANET_PUBLIC_BASE || '').replace(/\/+$/, '') + '/Janet-' + versionName + '.apk',
  changelog,
  package: 'com.isvbytes.janet',
  sha256: sha,
  sizeBytes: buf.length,
};

const tmp = `${MANIFEST}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
fs.renameSync(tmp, MANIFEST);

console.log(JSON.stringify({ ok: true, versionName, versionCode, sizeBytes: buf.length, sha256: sha, url: next.downloadUrl }, null, 1));
