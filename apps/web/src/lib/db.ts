import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';

const globalForPg = globalThis as unknown as {
  pgPool?: Pool;
  schemaInitPromise?: Promise<void>;
};

/** schema.sql 相对仓库/应用根目录的位置 */
const SCHEMA_RELATIVE_PATH = 'src/db/schema.sql';

/** 部署默认值仅用于本地自托管；生产必须显式配置 DATABASE_URL */
const DEFAULT_DATABASE_URL = 'postgres://janet:janet@localhost:5432/janet';
const POOL_MAX_CONNECTIONS = 20;
const POOL_IDLE_TIMEOUT_MS = 30_000;
const POOL_CONNECT_TIMEOUT_MS = 5_000;
/** 错误日志里截取多少字符的 SQL 片段（不打印参数值，避免泄漏用户数据） */
const SQL_LOG_SNIPPET_LEN = 240;

let schemaSqlCache: string | null = null;

/** 读取 schema.sql（开发在 apps/web，部署在 /app） */
function loadSchemaSql(): string {
  if (schemaSqlCache !== null) return schemaSqlCache;
  const candidates = [
    path.join(process.cwd(), SCHEMA_RELATIVE_PATH),
    path.join(process.cwd(), 'apps/web', SCHEMA_RELATIVE_PATH),
  ];
  for (const file of candidates) {
    try {
      schemaSqlCache = fs.readFileSync(file, 'utf8');
      return schemaSqlCache;
    } catch {
      // 尝试下一个候选路径
    }
  }
  throw new Error(`[db] 找不到 ${SCHEMA_RELATIVE_PATH}（已尝试：${candidates.join(', ')}）`);
}

export function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env.DATABASE_URL || DEFAULT_DATABASE_URL;
    globalForPg.pgPool = new Pool({
      connectionString,
      max: POOL_MAX_CONNECTIONS,
      idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: POOL_CONNECT_TIMEOUT_MS,
    });
  }
  return globalForPg.pgPool;
}

export async function ensureSchema(): Promise<void> {
  if (globalForPg.schemaInitPromise) {
    return globalForPg.schemaInitPromise;
  }
  globalForPg.schemaInitPromise = (async () => {
    const pool = getPool();
    await pool.query(loadSchemaSql());

    // 全库只允许一个根目录：仅在表为空时写入默认根（后续由 getLibraryRoot 统一维护）
    const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM resource_sources');
    if ((countRes.rows[0]?.cnt ?? 0) === 0) {
      const defaultRoot = process.env.LIBRARY_ROOT || process.env.MEDIA_ROOT || '/library';
      await pool.query(
        `INSERT INTO resource_sources (id, name, path, source_type, enabled, include_types)
         VALUES ('default-download', '学习资源库', $1, 'local_dir', TRUE,
                 ARRAY['video','audio','pdf','document','text'])
         ON CONFLICT (id) DO NOTHING`,
        [defaultRoot]
      );
    }
  })();
  return globalForPg.schemaInitPromise;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[]
): Promise<T[]> {
  await ensureSchema();
  try {
    const res = await getPool().query<T>(sql, params);
    return res.rows;
  } catch (err) {
    // 生产环境只打 SQL 片段与参数个数：定位「参数个数不匹配」这类错误，不泄漏用户数据
    const code = (err as { code?: string })?.code;
    console.error('[db] query failed', {
      code,
      params: params?.length ?? 0,
      sql: sql.replace(/\s+/g, ' ').slice(0, SQL_LOG_SNIPPET_LEN),
    });
    throw err;
  }
}

export async function withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
