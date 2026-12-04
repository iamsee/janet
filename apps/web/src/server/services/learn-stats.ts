import { getLearnSummary } from '@/lib/learn';
import type { LearnRange, LearnSummary } from '@/lib/learn-types';

const RANGES: LearnRange[] = ['week', 'month', 'year'];
const DEFAULT_RANGE: LearnRange = 'year';

/** 只接受 week/month/year；其它值（含空）按全年汇总 */
export function parseLearnRange(raw: string | null): LearnRange {
  return raw && (RANGES as string[]).includes(raw) ? (raw as LearnRange) : DEFAULT_RANGE;
}

export async function getLearnSummaryForRange(
  userId: string,
  rawRange: string | null
): Promise<LearnSummary> {
  return getLearnSummary(userId, parseLearnRange(rawRange));
}
