import type { DutySubmitInput, DutySubmitResult } from '../duty';

/**
 * 任务队列抽象（唯一延迟任务出口）。
 *
 *  - `duty`：转发到外部 Duty 平台（原有行为）
 *  - `inline`：进程内队列 + 并发上限，目前实现 480p 转码
 *
 * 业务代码继续调用 `submitDutyItem`，由门面按 `QUEUE_DRIVER` 选择实现。
 */

export type QueueSubmitInput = DutySubmitInput;
export type QueueSubmitResult = DutySubmitResult;

export interface QueueDriver {
  readonly name: 'duty' | 'inline';
  submit(kind: string, input: QueueSubmitInput): Promise<QueueSubmitResult>;
}

/** inline 队列暂时只能执行这些 kind */
export const INLINE_SUPPORTED_KINDS = ['media.transcode', 'transcode'] as const;

export function isInlineTranscodeKind(kind: string): boolean {
  return (INLINE_SUPPORTED_KINDS as readonly string[]).includes(kind);
}

export class QueueUnsupportedError extends Error {
  constructor(kind: string) {
    super(
      `QUEUE_DRIVER=inline 目前只支持 480p 转码（kind=${kind}）；` +
        `该任务需要外部 Duty（QUEUE_DRIVER=duty + DUTY_API）`
    );
    this.name = 'QueueUnsupportedError';
  }
}
