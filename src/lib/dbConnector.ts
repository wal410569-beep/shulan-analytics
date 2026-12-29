import type { DbDialect, DbHealthStatus, DbSslMode } from '../types';
import { clampInt } from './format.ts';

export const DB_SECRET_PREFIX = 'DB_SECRET_';
export const DB_CA_PREFIX = 'DB_CA_';

export const DEFAULT_DB_PORTS: Record<DbDialect, number> = {
  postgres: 5432,
  mysql: 3306,
};

export const DEFAULT_DB_QUERIES: Record<DbDialect, string> = {
  postgres: 'SELECT NOW() AS checked_at, current_database() AS db_name',
  mysql: 'SELECT NOW() AS checked_at, DATABASE() AS db_name',
};

export const MIN_DB_TIMEOUT_MS = 1000;
export const MAX_DB_TIMEOUT_MS = 15000;
export const DEFAULT_DB_TIMEOUT_MS = 5000;

export const MIN_DB_MAX_ROWS = 1;
export const MAX_DB_MAX_ROWS = 500;
export const DEFAULT_DB_MAX_ROWS = 100;

export const MAX_DB_QUERY_LENGTH = 2000;

export const DB_HOST_PATTERN = /^[a-zA-Z0-9.\-_:[\]]{1,253}$/;
export const DB_NAME_PATTERN = /^[a-zA-Z0-9_.\-$]{1,128}$/;
export const DB_USER_PATTERN = /^[a-zA-Z0-9_.\-@]{1,128}$/;
export const DB_REF_REQUIRED_PATTERN = /^[A-Z0-9_]{2,40}$/;
export const DB_REF_OPTIONAL_PATTERN = /^[A-Z0-9_]{0,40}$/;

export function isDbDialect(type: string): type is DbDialect {
  return type === 'postgres' || type === 'mysql';
}

export function clampDbTimeoutMs(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_DB_TIMEOUT_MS;
  return clampInt(num, MIN_DB_TIMEOUT_MS, MAX_DB_TIMEOUT_MS);
}

export function clampDbMaxRows(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_DB_MAX_ROWS;
  return clampInt(num, MIN_DB_MAX_ROWS, MAX_DB_MAX_ROWS);
}

export function normalizeDbSslMode(raw: unknown): DbSslMode {
  return raw === 'verify-ca' ? 'verify-ca' : 'verify-full';
}

export function normalizeDbHealthStatus(raw: unknown): DbHealthStatus {
  if (raw === 'healthy' || raw === 'degraded' || raw === 'error') return raw;
  return 'untested';
}

export function buildDbDisplayEndpoint(
  dialect: DbDialect,
  host: string,
  port: number,
  dbName: string,
): string {
  const cleanHost = host.trim().slice(0, 200);
  const cleanDb = dbName.trim().slice(0, 128);
  const safePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_DB_PORTS[dialect];
  return `${dialect}://${cleanHost}:${safePort}/${cleanDb}`.slice(0, 500);
}

interface SqlScanResult {
  cleaned: string;
  hasUnclosedBlockComment: boolean;
  hasUnclosedString: boolean;
  hasConditionalComment: boolean;
  hasDollarQuote: boolean;
}

/**
 * Strips SQL comments and single-quoted string literals so keyword & semicolon
 * checks cannot be bypassed via comments or fooled by literal text.
 */
function scanAndStripSql(raw: string, dialect: DbDialect): SqlScanResult {
  let out = '';
  let i = 0;
  let hasUnclosedBlockComment = false;
  let hasUnclosedString = false;
  let hasConditionalComment = false;
  let hasDollarQuote = false;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1] ?? '';

    // Single-line comment: --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    // MySQL single-line comment: #
    if (dialect === 'mysql' && ch === '#') {
      i += 1;
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    // Block comment: /* ... */ (reject MySQL conditional comments /*!)
    if (ch === '/' && next === '*') {
      if (raw[i + 2] === '!') {
        hasConditionalComment = true;
      }
      const closeIdx = raw.indexOf('*/', i + 2);
      if (closeIdx === -1) {
        hasUnclosedBlockComment = true;
        break;
      }
      i = closeIdx + 2;
      out += ' ';
      continue;
    }

    // PostgreSQL dollar-quoted strings ($tag$...$tag$) can hide arbitrary payloads
    if (dialect === 'postgres' && ch === '$') {
      const rest = raw.slice(i);
      if (/^\$[a-zA-Z_0-9]*\$/.test(rest)) {
        hasDollarQuote = true;
        break;
      }
    }

    // Single-quoted string literal
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < raw.length) {
        if (raw[i] === '\\' && dialect === 'mysql') {
          i += 2;
          continue;
        }
        if (raw[i] === "'") {
          if (raw[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        hasUnclosedString = true;
        break;
      }
      out += " '' ";
      continue;
    }

    out += ch;
    i += 1;
  }

  return {
    cleaned: out,
    hasUnclosedBlockComment,
    hasUnclosedString,
    hasConditionalComment,
    hasDollarQuote,
  };
}

const FORBIDDEN_SQL_KEYWORD_RE =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|REPLACE|MERGE|UPSERT|GRANT|REVOKE|COPY|SET|RESET|CALL|DO|EXEC|EXECUTE|PREPARE|DEALLOCATE|VACUUM|ANALYZE|REINDEX|CLUSTER|LOCK|UNLOCK|ATTACH|DETACH|PRAGMA|SHOW|USE|HANDLER|RENAME|COMMENT|BEGIN|START|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|LISTEN|NOTIFY|UNLISTEN|DISCARD|EXPLAIN|SHUTDOWN|KILL|FLUSH|OPTIMIZE|REPAIR|INSTALL|UNINSTALL|INTO)\b/i;

const FORBIDDEN_LOCK_CLAUSE_RE =
  /\bFOR\s+(?:UPDATE|NO\s+KEY\s+UPDATE|SHARE|KEY\s+SHARE)\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/i;

const FORBIDDEN_DANGEROUS_FN_RE =
  /\b(LOAD_FILE|LOAD\s+DATA|PG_SLEEP|PG_SLEEP_FOR|PG_SLEEP_UNTIL|PG_READ_FILE|PG_READ_BINARY_FILE|PG_LS_DIR|PG_STAT_FILE|PG_TERMINATE_BACKEND|PG_CANCEL_BACKEND|LO_IMPORT|LO_EXPORT|DBLINK|DBLINK_EXEC|BENCHMARK|SLEEP|SYS_EXEC|SYS_EVAL|WAITFOR)\b/i;

export type SqlValidationResult =
  | { ok: true; sql: string }
  | { ok: false; error: string };

/**
 * Strict single-statement read-only SQL whitelist guard.
 * Allows only a single SELECT or WITH query without comments tricks, locking clauses,
 * write/DDL/DCL statements, or side-effect functions.
 */
export function validateReadOnlySql(rawSql: string, dialect: DbDialect): SqlValidationResult {
  if (typeof rawSql !== 'string') {
    return { ok: false, error: '查询语句必须为文本' };
  }
  if (rawSql.includes('\0')) {
    return { ok: false, error: '查询语句包含非法控制字符' };
  }
  const trimmed = rawSql.trim();
  if (!trimmed) {
    return { ok: false, error: '请填写默认只读查询语句（仅支持单条 SELECT 或 WITH）' };
  }
  if (trimmed.length > MAX_DB_QUERY_LENGTH) {
    return { ok: false, error: `查询语句长度不能超过 ${MAX_DB_QUERY_LENGTH} 个字符` };
  }

  const scan = scanAndStripSql(trimmed, dialect);
  if (scan.hasConditionalComment) {
    return { ok: false, error: '已拦截潜在的条件执行注释（/*!）' };
  }
  if (scan.hasDollarQuote) {
    return { ok: false, error: '不支持 PostgreSQL 美元引号字面量，请改用标准单引号' };
  }
  if (scan.hasUnclosedBlockComment || scan.hasUnclosedString) {
    return { ok: false, error: '查询语句存在未闭合的引号或块注释' };
  }

  const cleanedNoTrailingSemi = scan.cleaned.trim().replace(/;\s*$/, '').trim();
  if (!cleanedNoTrailingSemi) {
    return { ok: false, error: '查询语句不能为空' };
  }
  if (cleanedNoTrailingSemi.includes(';')) {
    return { ok: false, error: '仅允许执行单条只读查询，禁止使用分号拼接多条语句' };
  }
  if (!/^(SELECT|WITH)\b/i.test(cleanedNoTrailingSemi)) {
    return { ok: false, error: 'SQL 白名单仅允许以 SELECT 或 WITH 开头的只读查询' };
  }

  const forbiddenKw = cleanedNoTrailingSemi.match(FORBIDDEN_SQL_KEYWORD_RE);
  if (forbiddenKw) {
    return { ok: false, error: `已拦截不允许的关键字：${forbiddenKw[1].toUpperCase()}` };
  }
  if (FORBIDDEN_LOCK_CLAUSE_RE.test(cleanedNoTrailingSemi)) {
    return { ok: false, error: '已拦截加锁查询子句（FOR UPDATE / FOR SHARE）' };
  }
  const dangerousFn = cleanedNoTrailingSemi.match(FORBIDDEN_DANGEROUS_FN_RE);
  if (dangerousFn) {
    return { ok: false, error: `已拦截高风险函数或指令：${dangerousFn[1].toUpperCase()}` };
  }

  // Strip a single trailing semicolon from the original validated query
  const normalizedSql = trimmed.replace(/;\s*$/, '').trim();
  return { ok: true, sql: normalizedSql };
}

/**
 * Wraps a validated SELECT/WITH statement with a hard row cap (fetching maxRows + 1
 * so the caller can accurately detect truncation without returning extra rows).
 */
export function wrapSqlWithRowLimit(validatedSql: string, maxRows: number): string {
  const safeLimit = clampDbMaxRows(maxRows) + 1;
  return `SELECT * FROM (${validatedSql}) AS _shulan_preview LIMIT ${safeLimit}`;
}

export interface DbConnectionInput {
  dialect: DbDialect;
  dbHost: string;
  dbPort: number;
  dbName: string;
  dbUser: string;
  secretRef: string;
  dbSslMode: DbSslMode;
  dbCaRef?: string;
  dbTimeoutMs: number;
  dbMaxRows: number;
  querySql?: string;
}

export type DbConnectionValidationResult =
  | { ok: true; value: DbConnectionInput }
  | { ok: false; error: string };

export function validateDbConnectionInput(
  raw: Record<string, unknown>,
  options?: { requireQuery?: boolean },
): DbConnectionValidationResult {
  const dialectRaw = raw.dialect ?? raw.type;
  if (dialectRaw !== 'postgres' && dialectRaw !== 'mysql') {
    return { ok: false, error: '仅支持 PostgreSQL 或 MySQL 数据库类型' };
  }
  const dialect: DbDialect = dialectRaw;

  const dbHost = typeof raw.dbHost === 'string' ? raw.dbHost.trim() : '';
  if (!dbHost || !DB_HOST_PATTERN.test(dbHost)) {
    return { ok: false, error: '请填写有效的数据库主机名或公网 IP 地址' };
  }

  const parsedPort = Number(raw.dbPort ?? DEFAULT_DB_PORTS[dialect]);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    return { ok: false, error: '数据库端口须为 1–65535 之间的整数' };
  }

  const dbName = typeof raw.dbName === 'string' ? raw.dbName.trim() : '';
  if (!dbName || !DB_NAME_PATTERN.test(dbName)) {
    return { ok: false, error: '请填写有效的数据库名称（仅允许字母、数字、下划线、点或短横线）' };
  }

  const dbUser = typeof raw.dbUser === 'string' ? raw.dbUser.trim() : '';
  if (!dbUser || !DB_USER_PATTERN.test(dbUser)) {
    return { ok: false, error: '请填写有效的只读数据库用户名' };
  }

  const secretRef = typeof raw.secretRef === 'string' ? raw.secretRef.trim().toUpperCase() : '';
  if (!DB_REF_REQUIRED_PATTERN.test(secretRef)) {
    return {
      ok: false,
      error: `密码密钥引用名须为 2–40 位大写字母、数字或下划线（对应服务端 ${DB_SECRET_PREFIX}<REF>）`,
    };
  }

  const rawSsl = raw.dbSslMode;
  if (rawSsl !== undefined && rawSsl !== 'verify-full' && rawSsl !== 'verify-ca') {
    return { ok: false, error: 'SSL 校验模式仅允许「严格校验（verify-full）」或「CA 校验（verify-ca）」' };
  }
  const dbSslMode = normalizeDbSslMode(rawSsl);

  const dbCaRef = typeof raw.dbCaRef === 'string' ? raw.dbCaRef.trim().toUpperCase() : '';
  if (dbCaRef && !DB_REF_REQUIRED_PATTERN.test(dbCaRef)) {
    return {
      ok: false,
      error: `自定义 CA 引用名须为 2–40 位大写字母、数字或下划线（对应服务端 ${DB_CA_PREFIX}<REF>）`,
    };
  }

  const dbTimeoutMs = clampDbTimeoutMs(raw.dbTimeoutMs);
  const dbMaxRows = clampDbMaxRows(raw.dbMaxRows);

  let querySql: string | undefined;
  const rawQuery = typeof raw.querySql === 'string' ? raw.querySql : typeof raw.dbQueryTemplate === 'string' ? raw.dbQueryTemplate : '';
  if (options?.requireQuery || rawQuery.trim().length > 0) {
    const sqlCheck = validateReadOnlySql(rawQuery || DEFAULT_DB_QUERIES[dialect], dialect);
    if (!sqlCheck.ok) return sqlCheck;
    querySql = sqlCheck.sql;
  }

  return {
    ok: true,
    value: {
      dialect,
      dbHost,
      dbPort: parsedPort,
      dbName,
      dbUser,
      secretRef,
      dbSslMode,
      dbCaRef: dbCaRef || undefined,
      dbTimeoutMs,
      dbMaxRows,
      querySql,
    },
  };
}

export function sanitizeDbErrorMessage(raw: unknown, secretsToRedact: string[] = []): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? '数据库连接失败');
  for (const secret of secretsToRedact) {
    if (secret && secret.length >= 3) {
      msg = msg.split(secret).join('[REDACTED]');
    }
  }
  msg = msg
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '[PEM_REDACTED]')
    .replace(/(postgres(?:ql)?|mysql):\/\/[^@\s]+@/gi, '$1://[REDACTED]@')
    .replace(/\s+/g, ' ')
    .trim();
  return msg.slice(0, 240) || '数据库连接失败';
}

export function isSensitiveDbColumnName(colName: string): boolean {
  const lower = colName.toLowerCase();
  return (
    lower === 'password' ||
    lower === 'passwd' ||
    lower === 'pwd' ||
    lower === 'secret' ||
    lower === 'token' ||
    lower === 'api_key' ||
    lower === 'apikey' ||
    lower === 'private_key' ||
    lower === 'access_token' ||
    lower === 'refresh_token' ||
    lower === 'authorization' ||
    lower === 'customertag' ||
    lower === 'customer_tag' ||
    lower === 'ssn' ||
    lower === 'id_card'
  );
}
