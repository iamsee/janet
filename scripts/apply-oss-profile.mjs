#!/usr/bin/env node
/**
 * 开源仓的「私有值清洗」。
 *
 * 背景：开源仓已经**结构性分叉**（拆包、删模块、加本地驱动），不能再按文件做
 * 「原文 → 开源版」的补丁式替换——主线一改，补丁就全失效，而且会静默漏值。
 *
 * 所以这里改成**值级清洗**：把已知的私有值（密钥、口令、域名、内网地址、NAS 路径）
 * 在整棵源码树里替换成开源默认值。与文件结构无关，幂等。
 *
 * 用法：node scripts/apply-oss-profile.mjs [--check]
 *   --check  只报告会出现多少处替换，不写盘
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'build', 'out', 'dist', 'objects']);
const EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.properties', '.gradle', '.xml', '.sql', '.sh', '.example']);
const SKIP_FILES = new Set([
  'scripts/apply-oss-profile.mjs',
  'scripts/scan-leaks.mjs',
]);

/**
 * 顺序很重要：长的先替换，避免 `/vol1/1000/download` 被 `/vol1/1000` 先截断。
 */
const MAP = [
  // —— 密钥与口令 ——
  ['sk-chU8AGU4odYzFhPMq7ucqpWOB37mK15cFlailSSKUvvEKMZD', ''],
  ['pK9xQm2vR8nL4wZ7tB5yH1cF6jD3sA0e', ''],
  ['1zc1ne6xl6plddf72ezqf', ''],
  ['bf9e31lcdz42', ''],
  ['zhuotong', 'change-me'],

  // —— 数据库 ——
  ['postgres://iamsee:zhuotong@postgres.dev-env.svc.cluster.local:5432/pollykann', 'postgres://janet:janet@localhost:5432/janet'],
  ['postgres://iamsee:zhuotong@10.43.247.96:5432/pollykann', 'postgres://janet:janet@localhost:5432/janet'],
  ['10.43.247.96:5432', 'localhost:5432'],

  // —— 对象存储 ——
  ['https://minio.isvbytes.com', 'http://localhost:9000'],
  ['http://minio.dev-env.svc.cluster.local:9000', 'http://localhost:9000'],
  ['polly-media', 'janet-media'],

  // —— 站点与私有服务 ——
  ['https://janet.isvbytes.com', 'http://localhost:3000'],
  ['https://polly.isvbytes.com', 'http://localhost:3000'],
  ['https://logto.isvbytes.com', ''],
  ['https://platform.isvbytes.com/opsloop/api/duty', ''],
  ['https://opencode.isvbytes.com', ''],
  ['https://static.isvbytes.com', ''],
  ['https://langfuse-relayx.isvbytes.com/v1', ''],
  ['http://10.10.10.100:8097', ''],
  ['http://xinference.ai.svc.cluster.local:9997', ''],
  ['http://asr-service.app.svc.cluster.local:8099', ''],
  ['http://asr-whisper.ai.svc.cluster.local:8099', ''],
  ['http://new-api.app.svc.cluster.local:3000/v1/audio/transcriptions', ''],
  ['http://static-web.app.svc.cluster.local', ''],
  ['http://umami.analytics.svc.cluster.local:3000', ''],
  ['http://meta-nodeport-mixed.clash.svc.cluster.local:7890', ''],

  // —— 路径 ——
  ['/vol2/1000/docker-deploy/k3s-node-config/nodes/data/polly-web', '/data'],
  ['/vol2/OliverZ/docker-deploy/k3s-node-config/nodes/data/polly-web', '/data'],
  ['/vol1/1000/download/EN Resources', '/library'],
  ['/vol1/1000/download', '/library'],
  ['/vol1/1000', '/library'],
  ['/vol4/1000', '/library'],
];

const hits = [];
let changedFiles = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      continue;
    }
    const abs = path.join(dir, entry.name);
    const rel = path.relative(REPO, abs);
    if (SKIP_FILES.has(rel)) continue;
    if (!EXT.has(path.extname(entry.name)) && !entry.name.endsWith('.example')) continue;

    let src;
    try {
      src = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (src.includes('\u0000')) continue; // 二进制

    let out = src;
    for (const [from, to] of MAP) {
      if (!out.includes(from)) continue;
      const n = out.split(from).length - 1;
      hits.push({ rel, from, n });
      out = out.split(from).join(to);
    }
    if (out !== src) {
      changedFiles += 1;
      if (!CHECK) fs.writeFileSync(abs, out);
    }
  }
}

for (const dir of ['apps/web', 'apps/mobile']) {
  const abs = path.join(REPO, dir);
  if (fs.existsSync(abs)) walk(abs);
}

const total = hits.reduce((s, h) => s + h.n, 0);
console.log(`[oss-profile] ${CHECK ? '[check] ' : ''}${total} 处替换，涉及 ${changedFiles} 个文件`);
if (hits.length) {
  const grouped = new Map();
  for (const h of hits) grouped.set(h.from, (grouped.get(h.from) || 0) + h.n);
  for (const [from, n] of grouped) console.log(`  ${n}× ${from.slice(0, 78)}`);
}
