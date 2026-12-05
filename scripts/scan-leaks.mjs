#!/usr/bin/env node
/**
 * 开源仓泄漏扫描：出现任何一条就非 0 退出。
 * 在 CI 与提交前跑；宁可误报，也不要漏一次。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 这两个脚本本身就是「私有值 → 公开值」的替换表，必须跳过 */
const SKIP_FILES = new Set([
  'scripts/apply-oss-profile.mjs',
  'scripts/scan-leaks.mjs',
]);
const SKIP = new Set(['node_modules', '.git', '.next', 'build', 'out', 'dist', 'library', 'assets']);
const EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.yml', '.yaml', '.md', '.properties', '.gradle', '.xml']);

/** 允许出现的地址：只放行「协议示例」与 Android 模拟器宿主机 */
const ALLOW = [
  /10\.0\.2\.2/g,
  /set<[a-z]/gi,
  // 公开 CDN 上的宣传片（发布后建议改成 GitHub Releases 链接）
  /janet\.isvbytes\.com/g,
  /static\.isvbytes\.com\/2026-12-0[56]\/janet-promo(-v3)?\//g,
];

/** 一条都不能出现在源码里（文档里的 examples 允许 example.com / localhost） */
const RULES = [
  { name: 'LLM key', re: /sk-[A-Za-z0-9]{20,}/ },
  { name: '私有域名', re: /(^|[^a-z0-9.-])[a-z0-9-]+\.isvbytes\.com/i },
  { name: 'NAS 绝对路径', re: /\/vol[0-9]+\/1000/ },
  { name: '内网 IP', re: /\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/ },
  { name: '集群内 DNS', re: /\.svc\.cluster\.local/ },
  { name: '已知口令', re: /zhuotong|pK9xQm2vR8nL4wZ7tB5yH1cF6jD3sA0e/ },
];

const hits = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) walk(path.join(dir, entry.name));
      continue;
    }
    if (!EXT.has(path.extname(entry.name))) continue;
    const file = path.join(dir, entry.name);
    if (SKIP_FILES.has(path.relative(REPO, file))) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const masked = ALLOW.reduce((s, re) => s.replace(re, ''), line);
      for (const rule of RULES) {
        if (rule.re.test(masked)) hits.push(`${path.relative(REPO, file)}:${i + 1}  [${rule.name}]`);
      }
    });
  }
}

walk(REPO);

if (hits.length) {
  console.error(`[scan-leaks] 发现 ${hits.length} 处可疑内容：`);
  for (const h of hits) console.error('  ' + h);
  process.exit(1);
}
console.log('[scan-leaks] clean');
