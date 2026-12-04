/**
 * 媒体库领域服务（原 src/lib/media.ts，按职责拆分）。
 * 外部调用方一律从 `@/lib/media` 导入，路径保持不变。
 */
export * from './paths';
export * from './pairing';
export * from './catalog';
export * from './scan';
export * from './stream';
