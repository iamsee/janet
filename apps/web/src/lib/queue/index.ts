import type { QueueDriver } from './driver';
import { createDutyDriver } from './duty-driver';
import { createInlineDriver } from './inline-driver';
import type { DutySubmitInput, DutySubmitResult } from '../duty';

/**
 * 队列门面单例。
 *
 * `QUEUE_DRIVER=inline`（默认，无外部依赖）或 `duty`。
 * 未显式设置时：配置了 `DUTY_API` 就走 duty（兼容旧部署），否则 inline。
 */
export type QueueDriverName = 'duty' | 'inline';

const globalForQueue = globalThis as unknown as {
  janetQueueDriver?: QueueDriver;
};

export function queueDriverName(): QueueDriverName {
  const raw = (process.env.QUEUE_DRIVER || '').toLowerCase();
  if (raw === 'duty' || raw === 'inline') return raw;
  return (process.env.DUTY_API || '').trim() ? 'duty' : 'inline';
}

export function getQueueDriver(): QueueDriver {
  const name = queueDriverName();
  const cached = globalForQueue.janetQueueDriver;
  if (cached && cached.name === name) return cached;

  const driver = name === 'duty' ? createDutyDriver() : createInlineDriver();
  globalForQueue.janetQueueDriver = driver;
  return driver;
}

/** 统一提交入口：业务代码只需要 kind + Duty 兼容的 input */
export async function submitQueueItem(
  kind: string,
  input: DutySubmitInput
): Promise<DutySubmitResult> {
  return getQueueDriver().submit(kind, input);
}
