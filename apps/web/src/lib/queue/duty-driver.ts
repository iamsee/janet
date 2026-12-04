import type { QueueDriver, QueueSubmitInput, QueueSubmitResult } from './driver';
import { submitDutyItemDirect } from '../duty';

/** 外部 Duty 平台驱动（原 `submitDutyItem` 的提交逻辑） */
export function createDutyDriver(): QueueDriver {
  return {
    name: 'duty',
    async submit(kind, input): Promise<QueueSubmitResult> {
      // kind 与 payload 以 input 为准；保留参数是为了与 inline 驱动同形
      void kind;
      return submitDutyItemDirect(input);
    },
  };
}
