import type { StorageDriver } from './driver';
import { createLocalDriver } from './local-driver';
import { createS3Driver } from './s3-driver';

/**
 * 存储驱动单例。`STORAGE_DRIVER=local`（默认）/ `s3`。
 * 名字在调用时才读进程环境，构建期不会锁死。
 */
export type StorageDriverName = 'local' | 's3';

const globalForStorage = globalThis as unknown as {
  janetStorageDriver?: StorageDriver;
};

export function storageDriverName(): StorageDriverName {
  return (process.env.STORAGE_DRIVER || 'local').toLowerCase() === 's3' ? 's3' : 'local';
}

export function getStorageDriver(): StorageDriver {
  const name = storageDriverName();
  const cached = globalForStorage.janetStorageDriver;
  if (cached && cached.name === name) return cached;

  const driver = name === 's3' ? createS3Driver() : createLocalDriver();
  globalForStorage.janetStorageDriver = driver;
  return driver;
}
