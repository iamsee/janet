import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/postcss';

/**
 * 离线包：**和在线主站共用同一套 React 组件**的纯客户端构建。
 *
 * - 源码直接 import `../src/components/*`（JanetPlayer、MediaLibraryView…）；
 * - `next/*` 用 offline-app/src/shims 里的最小垫片替换（离线没有 Next 运行时）；
 * - 产物给 Android 壳从 assets 里按 `/__offline-app/*` 返回，仍然挂在远端 origin 下，
 *   所以 Capacitor 桥照常注入，原生离线插件可用。
 */
const root = fileURLToPath(new URL('.', import.meta.url));
const shims = fileURLToPath(new URL('./src/shims', import.meta.url));
const siteSrc = fileURLToPath(new URL('../src', import.meta.url));

/** 版本号与 APK 一致（「回线上」链接要带正确的 appv） */
function appVersion(): string {
  try {
    const gradle = readFileSync(
      fileURLToPath(new URL('../../polly-mobile/android/app/build.gradle', import.meta.url)),
      'utf8'
    );
    return (gradle.match(/versionName\s+"([^"]+)"/) || [])[1] || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export default defineConfig({
  root,
  base: '/__offline-app/',
  publicDir: 'public',
  resolve: {
    alias: [
      { find: /^next\/link$/, replacement: `${shims}/next-link.tsx` },
      { find: /^next\/navigation$/, replacement: `${shims}/next-navigation.ts` },
      { find: /^next\/dynamic$/, replacement: `${shims}/next-dynamic.tsx` },
      { find: /^next\/image$/, replacement: `${shims}/next-image.tsx` },
      { find: '@', replacement: siteSrc },
    ],
  },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion()),
  },
  esbuild: {
    jsx: 'automatic',
  },
  css: {
    postcss: {
      plugins: [tailwindcss()],
    },
  },
  build: {
    outDir: fileURLToPath(new URL('../../polly-mobile/www/offline-app', import.meta.url)),
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 4096,
  },
});
