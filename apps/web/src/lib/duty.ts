/**
 * Duty 平台客户端（唯一延迟任务出口）。
 *
 * Janet / Janet 只提交 intent；Duty 的 agent 执行器 + skill 负责真正的
 * 下载 / 转码 / ASR / 翻译，并把产出写回媒体库。
 *
 * 身份：所有提交必须带 requester = { id: <Logto sub>, name }，并带 client，
 * 这样同一个 Logto 账号在 App 与 Duty 控制台看到的是同一份任务列表
 * （Duty 的发件箱按 requester 聚合，client 只做来源标记）。
 */

export const DUTY_API = process.env.DUTY_API || '';

/** 本 App 的来源标识；duty-client 用 'duty-client' */
export const DUTY_CLIENT = 'janet';

export interface DutyRequester {
  id: string;
  name?: string | null;
}

export interface DutySubmitInput {
  kind: string;
  title: string;
  payload: Record<string, unknown>;
  ruleId?: string | null;
  requester: DutyRequester;
  client?: string;
  /** 幂等键：同一意图重复提交时由 Duty 去重 */
  idemKey?: string;
}

export interface DutySubmitResult {
  state: 'matched' | 'parked' | 'duplicate';
  itemId: number;
  /** 'i-388' 形式的稳定标识；不需要时由调用方自行拼 */
  itemKey: string;
  ruleId: string | null;
}

export interface DutyOutput {
  label?: string | null;
  url?: string | null;
  kind?: string | null;
  bytes?: number | null;
}

export interface DutyRun {
  id: string;
  status: string;
  note?: string | null;
  /** 旧字段，Duty 有时给数字有时给 '3/5' 这类文本，统一在 tasks.ts 里归一 */
  progress?: number | string | null;
  lastNode?: string | null;
  duration?: string | null;
  artifactUrl?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  live?: {
    at?: string | null;
    stage?: string | null;
    detail?: string | null;
    percent?: number | null;
  } | null;
  outputs?: DutyOutput[] | null;
}

export interface DutyItem {
  id: string;
  title: string;
  type: string;
  matched?: string | null;
  ruleId?: string | null;
  state?: string | null;
  payload?: Record<string, unknown> | null;
  requester?: DutyRequester | null;
  client?: string | null;
  received?: string | null;
  createdAt?: string | null;
  run?: DutyRun | null;
}

export class DutyError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'DutyError';
    this.status = status;
    this.body = body;
  }
}

function baseUrl(): string {
  return DUTY_API.replace(/\/+$/, '');
}

async function request<T>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
  const { timeoutMs = 15000, ...rest } = init;
  const res = await fetch(`${baseUrl()}/${path.replace(/^\/+/, '')}`, {
    ...rest,
    headers: { 'content-type': 'application/json', ...(rest.headers || {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new DutyError(`Duty ${path} ${res.status}: ${text.slice(0, 200)}`, res.status, text);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** 提交一条任务意图。所有延迟类功能都必须走这里（按 QUEUE_DRIVER 委派）。 */
export async function submitDutyItem(input: DutySubmitInput): Promise<DutySubmitResult> {
  const { submitQueueItem } = await import('./queue');
  return submitQueueItem(input.kind, input);
}

/**
 * 直接提交到外部 Duty 平台。
 * 只由 `queue/duty-driver.ts` 在 QUEUE_DRIVER=duty 时调用，业务代码不要直连。
 */
export async function submitDutyItemDirect(input: DutySubmitInput): Promise<DutySubmitResult> {
  const headers: Record<string, string> = {};
  if (input.idemKey) headers['Idempotency-Key'] = input.idemKey;

  const raw = await request<{
    state: 'matched' | 'parked' | 'duplicate';
    itemId: number;
    ruleId: string | null;
  }>('inbox', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      kind: input.kind,
      title: input.title,
      payload: input.payload,
      ruleId: input.ruleId ?? undefined,
      requester: { id: input.requester.id, name: input.requester.name || undefined },
      client: input.client || DUTY_CLIENT,
    }),
  });

  return { ...raw, itemKey: `i-${raw.itemId}` };
}

/** 按 requester（Logto sub）拉取任务发件箱；不传 client 即跨客户端。 */
export async function listDutyInbox(
  requesterId: string,
  options: { limit?: number; client?: string | null } = {}
): Promise<DutyItem[]> {
  const params = new URLSearchParams({
    requester: requesterId,
    limit: String(options.limit ?? 100),
  });
  if (options.client) params.set('client', options.client);
  const data = await request<{ rows?: DutyItem[] }>(`inbox?${params.toString()}`, {
    method: 'GET',
    timeoutMs: 12000,
  });
  return Array.isArray(data.rows) ? data.rows : [];
}

/** 从 'i-388' / '388' 里取数字 id */
export function dutyNumericId(itemId: string): number | null {
  const m = /(\d+)$/.exec(String(itemId).trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** 从 'r-368' / '368' 里取数字 run id */
export function dutyRunNumericId(runId: string | null | undefined): number | null {
  if (!runId) return null;
  const m = /(\d+)$/.exec(String(runId).trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** 删除发件箱条目（产出文件保留在 S3/媒体库） */
export async function deleteDutyItem(itemId: string, requesterId: string): Promise<void> {
  const n = dutyNumericId(itemId);
  if (n === null) throw new DutyError(`无法解析任务 id: ${itemId}`, 400, '');
  const params = new URLSearchParams({ requester: requesterId });
  await request(`inbox/${n}?${params.toString()}`, { method: 'DELETE' });
}

export interface DutyCancelResult {
  ok: boolean;
  /** 取消接口还没上线（路由不存在）时的降级标记 */
  unsupported?: boolean;
  message: string;
}

/**
 * 取消一个排队中 / 执行中的 run。
 * 新端点由 duty-api 侧提供；未上线时返回 unsupported，由 UI 提示"取消暂不可用"。
 */
export async function cancelDutyRun(runId: string | null | undefined): Promise<DutyCancelResult> {
  const n = dutyRunNumericId(runId);
  if (n === null) {
    return { ok: false, message: '任务还没有开始执行，只能删除' };
  }
  try {
    const data = await request<{ ok?: boolean; status?: string; note?: string | null }>(
      `runs/${n}/cancel`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    return { ok: true, message: data.note || '已取消' };
  } catch (err) {
    if (err instanceof DutyError) {
      // 路由不存在时 duty-api 返回 {"code":"not_found","path":"runs/N/cancel"}（无 message）；
      // 路由存在但 run 不存在时返回 {"code":"not_found","message":"run N 不存在"}。
      const routeMissing =
        (err.status === 404 || err.status === 405 || err.status === 501) &&
        !/"message"/.test(err.body);
      if (routeMissing) {
        return { ok: false, unsupported: true, message: '取消接口暂不可用' };
      }
      if (err.status === 404) {
        return { ok: false, message: '任务已经结束或不存在，无法取消' };
      }
      return { ok: false, message: `取消失败（${err.status}）` };
    }
    return { ok: false, message: '取消失败：Duty 无响应' };
  }
}

/** 兼容旧调用点：CGTN 频道同步 */
export interface DutyChannelSyncInput {
  date: string;
  epgId: string;
  quality?: 'copy' | '720p';
  mode?: 'subtitle' | 'video';
  libraryRoot?: string;
  targetDir?: string;
  overwrite?: boolean;
  requester: DutyRequester;
}

export async function submitChannelSync(
  input: DutyChannelSyncInput
): Promise<DutySubmitResult> {
  const libraryRoot = input.libraryRoot || process.env.LIBRARY_ROOT || '/library';
  const targetDir = input.targetDir || `${libraryRoot}/10-video/series/CGTN`;
  const title = `CGTN ${input.date} ${input.epgId} [${input.mode}]`;

  return submitDutyItem({
    kind: 'channel.sync',
    title,
    requester: input.requester,
    client: DUTY_CLIENT,
    idemKey: `janet-channel-${input.date}-${input.epgId}-${input.mode || 'video'}`,
    payload: {
      channel: 'cgtn',
      date: input.date,
      epgId: input.epgId,
      libraryRoot,
      targetDir,
      quality: input.quality || '720p',
      subtitle: 'bilingual',
      mode: input.mode || 'video',
      overwrite: Boolean(input.overwrite),
    },
  });
}
