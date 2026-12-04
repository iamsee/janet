#!/usr/bin/env node
/**
 * 存储冒烟测试（本地磁盘驱动）。
 *
 * 用法：node scripts/smoke-storage.mjs
 *
 * 覆盖：
 *  1. 写 1KB → head → get（比对内容）→ publicUrl/presignGet 形状 → 删除；
 *  2. 目录穿越：`../../etc/passwd` / 绝对路径 / 反斜杠变体全部拒绝；
 *  3. readLocalObject（路由实际调用的函数）返回 invalid_key，路由会映射 400。
 *
 * 直接 import TS 源码：Node 24 内置类型剥离，不需要 tsx/ts-node，
 * 也避免为了测试再复制一份驱动实现。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVER_PATH = path.join(REPO, 'apps', 'web', 'src', 'lib', 'storage', 'local-driver.ts');

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janet-storage-smoke-'));
process.env.DATA_DIR = tmpDataDir;
process.env.STORAGE_SIGNING_SECRET = 'smoke-secret';

const pass = (label, detail = '') => console.log(`  ✔ ${label}${detail ? ` — ${detail}` : ''}`);
const fail = (label, detail = '') => {
  console.error(`  ✖ ${label}${detail ? ` — ${detail}` : ''}`);
  process.exitCode = 1;
};

function assert(cond, label, detail) {
  if (cond) pass(label, detail);
  else fail(label, detail);
}

function readStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(Buffer.from(c)));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

const mod = await import(pathToFileURL(DRIVER_PATH).href);
const { createLocalDriver, normalizeObjectKey, readLocalObject, localObjectUrl } = mod;
const driver = createLocalDriver();

console.log(`\n[smoke-storage] DATA_DIR=${tmpDataDir}`);

// ---- 1. 往返 ----
const key = 'tenants/smoke/roundtrip-1kb.bin';
const payload = crypto.randomBytes(1024);

await driver.put(key, payload, 'application/octet-stream');

const head = await driver.head(key);
assert(head !== null && head.size === 1024, 'put → head 1KB', `size=${head?.size}`);

const object = await driver.get(key);
assert(object !== null, 'get 能取到对象');
if (object) {
  const body = await readStream(object.stream);
  assert(body.length === 1024 && body.equals(payload), 'get 内容与写入一致', `${body.length}B`);
  assert(object.size === 1024, 'get size 正确', `size=${object.size}`);
}

const url = await driver.publicUrl(key);
assert(
  url.startsWith('/api/objects/tenants/smoke/roundtrip-1kb.bin?exp='),
  'publicUrl 指向 /api/objects 且带签名',
  url
);
const presigned = await driver.presignGet(key, 60);
assert(/[?&]sig=/.test(presigned), 'presignGet 带 HMAC sig');

const urlNoSecret = localObjectUrl(key, 60);
assert(urlNoSecret.startsWith('/api/objects/'), 'localObjectUrl 形状正确');

await driver.delete(key);
const afterDelete = await driver.head(key);
assert(afterDelete === null, 'delete 后 head 返回 null');

// ---- 2. 目录穿越 ----
const traversal = [
  '../../etc/passwd',
  '../../../../etc/passwd',
  'a/../../../etc/passwd',
  '/etc/passwd',
  '..\\..\\etc\\passwd',
  '..',
  '',
];
for (const bad of traversal) {
  const normalized = normalizeObjectKey(bad);
  const headResult = await driver.head(bad);
  const readResult = await readLocalObject(bad, null);
  const blocked = normalized === null && headResult === null && readResult.kind === 'invalid_key';
  assert(blocked, `拒绝穿越 key: ${JSON.stringify(bad)}`, `kind=${readResult.kind}`);
}

// 路由收到的 params 已经是解码后的字符串；这个断言保证 400 分支命中
const routeLike = await readLocalObject('../../etc/passwd', 'bytes=0-10');
assert(routeLike.kind === 'invalid_key', '路由同款调用（带 Range）仍为 invalid_key');

// 合法 key 的边界：`..foo` 是普通文件名，不是穿越
const safeDot = normalizeObjectKey('tenants/..hidden/file.txt');
assert(safeDot === 'tenants/..hidden/file.txt', '`..hidden` 不被误判为穿越', safeDot);

// ---- 3. Range ----
const rangeKey = 'renditions/smoke/range.bin';
await driver.put(rangeKey, Buffer.from('0123456789'));
const rangeRead = await readLocalObject(rangeKey, 'bytes=2-5');
if (rangeRead.kind === 'ok') {
  const body = await readStream(rangeRead.stream);
  assert(body.toString() === '2345' && rangeRead.status === 206, 'Range bytes=2-5 → 2345', body.toString());
} else {
  fail('Range 读取失败', rangeRead.kind);
}
const suffixRead = await readLocalObject(rangeKey, 'bytes=-3');
if (suffixRead.kind === 'ok') {
  const body = await readStream(suffixRead.stream);
  assert(body.toString() === '789', 'Range bytes=-3 → 789', body.toString());
} else {
  fail('suffix Range 读取失败', suffixRead.kind);
}
await driver.delete(rangeKey);

// ---- 收尾 ----
fs.rmSync(tmpDataDir, { recursive: true, force: true });

if (process.exitCode) {
  console.error('\n[smoke-storage] FAILED\n');
} else {
  console.log('\n[smoke-storage] PASS\n');
}
