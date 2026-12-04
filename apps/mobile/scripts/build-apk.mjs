#!/usr/bin/env node
/**
 * 一键构建 Janet Android APK。
 *
 * 用法：
 *   JANET_SERVER_URL=https://janet.example.com npm run apk
 *
 * 必填：
 *   JANET_SERVER_URL        远程壳加载的站点地址（cap sync 时写入 capacitor.config.ts）
 *
 * 可选：
 *   JANET_APP_ID            默认 com.isvbytes.janet
 *   JANET_VERSION_NAME      默认沿用 android/app/build.gradle
 *   JANET_VERSION_CODE      默认沿用 android/app/build.gradle（正整数）
 *   JANET_KEYSTORE          签名 keystore 路径；不填则构建 debug APK
 *   JANET_KEYSTORE_PASSWORD 签名库口令
 *   JANET_KEY_ALIAS         签名别名
 *   JANET_KEY_PASSWORD      签名 key 口令（默认复用 JANET_KEYSTORE_PASSWORD）
 *   JANET_ALLOW_NAVIGATION  额外允许导航的域名（逗号分隔，交给 capacitor.config.ts）
 *
 * 流程：写临时 keystore.properties（已 gitignore）→ npx cap sync android →
 *       ./gradlew assembleRelease（无签名则 assembleDebug）→ 清理 → 打印产物路径。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID_ROOT = path.join(MOBILE_ROOT, 'android');
const KEYSTORE_PROPS = path.join(ANDROID_ROOT, 'keystore.properties');

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function run(cmd, args, options = {}) {
  console.log(`\n▶ ${cmd} ${args.join(' ')}`);
  const result = spawnSync(cmd, args, {
    cwd: options.cwd || MOBILE_ROOT,
    env: options.env || process.env,
    stdio: 'inherit',
  });
  if (result.error) fail(`${cmd} 启动失败：${result.error.message}`);
  if (result.status !== 0) {
    fail(`${cmd} ${args.join(' ')} 退出码 ${result.status}`);
  }
}

function escapeProperty(value) {
  // Java properties：反斜杠与换行需要转义
  return String(value).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n');
}

function gradleInitScript({ appId, versionName, versionCode }) {
  const lines = ['allprojects { project ->', '  afterEvaluate { p ->'];
  lines.push("    def androidExt = p.extensions.findByName('android')");
  lines.push('    if (androidExt != null) {');
  if (versionName) {
    lines.push(`      androidExt.defaultConfig.versionName = ${JSON.stringify(versionName)}`);
  }
  if (versionCode !== null) {
    lines.push(`      androidExt.defaultConfig.versionCode = ${versionCode}`);
  }
  if (appId) {
    lines.push(`      androidExt.defaultConfig.applicationId = ${JSON.stringify(appId)}`);
  }
  lines.push('    }');
  lines.push('  }');
  lines.push('}');
  return lines.join('\n') + '\n';
}

const serverUrl = (process.env.JANET_SERVER_URL || '').trim();
if (!serverUrl) {
  fail('缺少 JANET_SERVER_URL（例：JANET_SERVER_URL=https://janet.example.com npm run apk）');
}
try {
  const parsed = new URL(serverUrl);
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('只支持 http/https');
} catch (err) {
  fail(`JANET_SERVER_URL 不是合法 URL：${serverUrl}（${err.message}）`);
}

const appId = (process.env.JANET_APP_ID || 'com.isvbytes.janet').trim();
const versionName = (process.env.JANET_VERSION_NAME || '').trim();
const versionCodeRaw = (process.env.JANET_VERSION_CODE || '').trim();
let versionCode = null;
if (versionCodeRaw) {
  versionCode = Number(versionCodeRaw);
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    fail('JANET_VERSION_CODE 必须是正整数');
  }
}

const keystore = (process.env.JANET_KEYSTORE || '').trim();
const storePassword = process.env.JANET_KEYSTORE_PASSWORD || '';
const keyAlias = (process.env.JANET_KEY_ALIAS || '').trim();
const keyPassword = process.env.JANET_KEY_PASSWORD || storePassword;
const signing = Boolean(keystore);

if (signing) {
  if (!fs.existsSync(keystore)) fail(`JANET_KEYSTORE 不存在：${keystore}`);
  if (!storePassword) fail('使用 JANET_KEYSTORE 时必须提供 JANET_KEYSTORE_PASSWORD');
  if (!keyAlias) fail('使用 JANET_KEYSTORE 时必须提供 JANET_KEY_ALIAS');
  if (!keyPassword) fail('JANET_KEY_PASSWORD 为空（也不会复用库口令）');
}

// 版本号 / applicationId 通过 Gradle init script 覆盖，避免改 build.gradle。
const overrides = {
  appId: appId || null,
  versionName: versionName || null,
  versionCode,
};
const needsInitScript = Boolean(overrides.appId || overrides.versionName || overrides.versionCode);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janet-apk-'));
const initScript = path.join(tmpDir, 'janet-version.init.gradle');

let previousKeystore = null;
let wroteKeystore = false;
try {
  if (needsInitScript) {
    fs.writeFileSync(initScript, gradleInitScript(overrides), 'utf8');
    console.log(`▸ 版本覆盖：appId=${appId} versionName=${versionName || '(沿用)'} versionCode=${versionCode ?? '(沿用)'}`);
  }

  if (signing) {
    if (fs.existsSync(KEYSTORE_PROPS)) {
      previousKeystore = fs.readFileSync(KEYSTORE_PROPS, 'utf8');
      console.log('▸ 检测到已有 keystore.properties，构建结束后会原样恢复');
    }
    const lines = [
      `storeFile=${escapeProperty(path.resolve(keystore))}`,
      `storePassword=${escapeProperty(storePassword)}`,
      `keyAlias=${escapeProperty(keyAlias)}`,
      `keyPassword=${escapeProperty(keyPassword)}`,
      '',
    ];
    fs.writeFileSync(KEYSTORE_PROPS, lines.join('\n'), { mode: 0o600 });
    wroteKeystore = true;
  }

  run('npx', ['cap', 'sync', 'android'], {
    env: { ...process.env, JANET_SERVER_URL: serverUrl },
  });

  const gradleArgs = [signing ? 'assembleRelease' : 'assembleDebug'];
  if (needsInitScript) gradleArgs.push('--init-script', initScript);
  run('./gradlew', gradleArgs, { cwd: ANDROID_ROOT });

  const variant = signing ? 'release' : 'debug';
  const apk = path.join(
    ANDROID_ROOT,
    'app',
    'build',
    'outputs',
    'apk',
    variant,
    signing ? 'app-release.apk' : 'app-debug.apk'
  );
  if (!fs.existsSync(apk)) fail(`构建结束但找不到 APK：${apk}`);
  const size = fs.statSync(apk).size;
  console.log(`\n✔ APK: ${apk}`);
  console.log(`  variant=${variant} size=${(size / 1024 / 1024).toFixed(1)}MiB`);
} finally {
  if (wroteKeystore) {
    if (previousKeystore !== null) {
      fs.writeFileSync(KEYSTORE_PROPS, previousKeystore, { mode: 0o600 });
    } else if (fs.existsSync(KEYSTORE_PROPS)) {
      fs.rmSync(KEYSTORE_PROPS, { force: true });
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
