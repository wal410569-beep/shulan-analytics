import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import mysql from 'mysql2/promise';
import { Client as PgClient } from 'pg';
import { GoogleGenAI } from '@google/genai';
import {
  DEFAULT_DB_QUERIES,
  isSensitiveDbColumnName,
  sanitizeDbErrorMessage,
  validateDbConnectionInput,
  wrapSqlWithRowLimit,
} from './src/lib/dbConnector.ts';
import {
  normalizeAiDiagnosisResult,
  sanitizeAiDiagnosisPayload,
} from './src/lib/aiDiagnosis.ts';
import {
  formatClockTime,
  formatDateTime,
  getLocalTimezoneLabel,
} from './src/lib/format.ts';
import {
  assertSafeExternalUrl,
  pinnedHttpRequest,
  resolveSafeExternalHost,
} from './src/lib/netGuard.ts';
import {
  isValidFirestoreDocSegment,
  parseWorkspaceRoleFromFirestoreDoc,
  ProxyConcurrencyLimiter,
  resolveEffectiveServerTier,
  resolveStableDeliveryId,
  type GuardWorkspaceRole,
} from './src/lib/serverGuards.ts';
import {
  computePercentileR7,
  extractValidNumbers,
  neutralizeCsvCell,
} from './src/lib/sharedPrimitives.ts';
import type { DbHealthCheckResult, DbPreviewResult, DbSslMode } from './src/types.ts';

type RawBodyRequest = Request & { rawBody?: Buffer };
type AuthHeaderType = 'none' | 'bearer' | 'apiKey';
type WebhookTestScenario =
  | 'valid'
  | 'duplicate'
  | 'invalid_payload'
  | 'invalid_signature'
  | 'expired_timestamp';
type QuarantineReasonCode =
  | 'INVALID_SCHEMA'
  | 'MISSING_TIMESTAMP'
  | 'INVALID_NUMBER'
  | 'OUT_OF_RANGE'
  | 'SIGNATURE_INVALID'
  | 'REPLAY_EXPIRED'
  | 'DUPLICATE_EVENT';

type DataTier = 'public' | 'analyst' | 'admin';

interface FieldSpec {
  key: string;
  label: string;
  isNumeric?: boolean;
}

interface VerifiedSession {
  uid: string;
  email: string;
  emailVerified: boolean;
  isEnvWhitelistedAdmin: boolean;
  maxServerTier: DataTier;
}

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const ANALYST_FIELD_KEYS = new Set(['revenue', 'avgOrderValue', 'arpu']);
const ADMIN_FIELD_KEYS = new Set(['customerTag']);
const PERCENTAGE_FIELD_KEYS = new Set([
  'conversionRate',
  'refundRate',
  'errorRate',
  'cpuPct',
  'memoryPct',
  'retentionRate',
  'churnRate',
]);
const META_FIELD_KEYS = new Set([
  'id',
  'timestamp',
  'label',
  'region',
  'category',
  'customerTag',
  'anomalyMetric',
  'idempotencyKey',
  'expiresAt',
  'isAnomaly',
]);
const SECRET_REF_PATTERN = /^[A-Z0-9_]{2,40}$/;
const SOURCE_ID_PATTERN = /^[a-zA-Z0-9_-]{2,64}$/;
const WEBHOOK_REPLAY_WINDOW_MS = 5 * 60 * 1000;
const WEBHOOK_DEDUPE_TTL_MS = 10 * 60 * 1000;
const WEBHOOK_DEDUPE_MAX_ENTRIES = 5000;
const SERVER_TEST_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');
const webhookDedupeCache = new Map<string, number>();

function resolveRestrictedSecret(
  prefix: 'INGEST_SECRET_' | 'WEBHOOK_SECRET_' | 'ALERT_WEBHOOK_' | 'DB_SECRET_' | 'DB_CA_',
  ref: unknown,
): { validRef: string | null; value: string | null; envName: string | null } {
  if (typeof ref !== 'string' || ref.trim().length === 0) {
    return { validRef: null, value: null, envName: null };
  }
  const normalized = ref.trim().toUpperCase();
  if (!SECRET_REF_PATTERN.test(normalized)) {
    return { validRef: null, value: null, envName: null };
  }
  const envName = `${prefix}${normalized}`;
  const raw = process.env[envName];
  const value = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
  return { validRef: normalized, value, envName };
}

function pruneDedupeCache(nowMs: number): void {
  if (webhookDedupeCache.size <= WEBHOOK_DEDUPE_MAX_ENTRIES) return;
  for (const [key, expiresAt] of webhookDedupeCache.entries()) {
    if (expiresAt <= nowMs) {
      webhookDedupeCache.delete(key);
    }
  }
  while (webhookDedupeCache.size > WEBHOOK_DEDUPE_MAX_ENTRIES) {
    const oldestKey = webhookDedupeCache.keys().next().value;
    if (!oldestKey) break;
    webhookDedupeCache.delete(oldestKey);
  }
}

function parseWebhookTimestampMs(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  if (/^\d{10}$/.test(trimmed)) return Number(trimmed) * 1000;
  if (/^\d{13}$/.test(trimmed)) return Number(trimmed);
  return Date.parse(trimmed);
}

function computeWebhookSignature(secret: string, timestampHeader: string, rawBody: Buffer): string {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${timestampHeader}.`);
  hmac.update(rawBody);
  return hmac.digest('hex');
}

function safeCompareHexSignature(expectedHex: string, providedHeader: string): boolean {
  const cleaned = providedHeader.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleaned)) return false;
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(cleaned, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeIncomingId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || `evt_${Date.now()}`;
}

interface WebhookProcessResult {
  status: number;
  ok: boolean;
  reasonCode?: QuarantineReasonCode;
  error?: string;
  idempotencyKey?: string;
  record?: Record<string, unknown>;
  rawPreview?: string;
}

const RAW_PREVIEW_CREDENTIAL_KEY_RE = /^(password|passwd|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|access[-_]?token|refresh[-_]?token)$/i;
const RAW_PREVIEW_TEXT_REDACT_RE =
  /("(?:revenue|avgOrderValue|arpu|customerTag|password|passwd|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|access[-_]?token|refresh[-_]?token)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?|true|false|null)/gi;

function isSensitivePreviewKeyServer(key: string): boolean {
  const lower = key.toLowerCase();
  if (
    lower === 'revenue' ||
    lower === 'avgordervalue' ||
    lower === 'arpu' ||
    lower === 'customertag'
  ) {
    return true;
  }
  return RAW_PREVIEW_CREDENTIAL_KEY_RE.test(key);
}

function redactPreviewValueServer(value: unknown, depth: number): unknown {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactPreviewValueServer(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSensitivePreviewKeyServer(k) ? '[REDACTED]' : redactPreviewValueServer(v, depth + 1);
  }
  return out;
}

function redactSensitiveRawPreview(rawText: string, maxLen = 950): string {
  const trimmed = rawText.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return JSON.stringify(redactPreviewValueServer(parsed, 0)).slice(0, maxLen);
    } catch {
      return rawText.replace(RAW_PREVIEW_TEXT_REDACT_RE, '$1"[REDACTED]"').slice(0, maxLen);
    }
  }
  return rawText.replace(RAW_PREVIEW_TEXT_REDACT_RE, '$1"[REDACTED]"').slice(0, maxLen);
}

function verifyAndValidateWebhookEvent(params: {
  sourceId: string;
  secret: string;
  rawBody: Buffer;
  timestampHeader: string;
  signatureHeader: string;
  idempotencyHeader?: string;
  dedupeNamespace?: string;
}): WebhookProcessResult {
  const nowMs = Date.now();
  pruneDedupeCache(nowMs);
  const rawPreview = redactSensitiveRawPreview(params.rawBody.toString('utf8'), 950);

  // 1. Replay timestamp window check (+/- 300s)
  const tsMs = parseWebhookTimestampMs(params.timestampHeader);
  if (Number.isNaN(tsMs) || Math.abs(nowMs - tsMs) > WEBHOOK_REPLAY_WINDOW_MS) {
    return {
      status: 401,
      ok: false,
      reasonCode: 'REPLAY_EXPIRED',
      error: 'Webhook 时间戳缺失或超出 ±300 秒防重放窗口',
      rawPreview,
    };
  }

  // 2. HMAC-SHA256 constant-time signature check
  const expectedSig = computeWebhookSignature(params.secret, params.timestampHeader, params.rawBody);
  if (!safeCompareHexSignature(expectedSig, params.signatureHeader)) {
    return {
      status: 401,
      ok: false,
      reasonCode: 'SIGNATURE_INVALID',
      error: 'Webhook HMAC-SHA256 签名校验失败',
      rawPreview,
    };
  }

  // 3. Parse JSON object
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawBody.toString('utf8'));
  } catch {
    return {
      status: 422,
      ok: false,
      reasonCode: 'INVALID_SCHEMA',
      error: 'Webhook 请求体不是合法 JSON',
      rawPreview,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      status: 422,
      ok: false,
      reasonCode: 'INVALID_SCHEMA',
      error: 'Webhook 请求体必须是单个 JSON 对象',
      rawPreview,
    };
  }

  const obj = parsed as Record<string, unknown>;

  // 4. Schema & value bounds check
  const rawRecTs = typeof obj.timestamp === 'string' || typeof obj.timestamp === 'number'
    ? String(obj.timestamp)
    : '';
  const recTsMs = parseWebhookTimestampMs(rawRecTs);
  if (!rawRecTs || Number.isNaN(recTsMs)) {
    return {
      status: 422,
      ok: false,
      reasonCode: 'MISSING_TIMESTAMP',
      error: '缺少可解析的时间戳字段 timestamp',
      rawPreview,
    };
  }

  const sanitized: Record<string, unknown> = {
    timestamp: new Date(recTsMs).toISOString(),
    label:
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 40)
        : formatClockTime(recTsMs),
    region: typeof obj.region === 'string' ? obj.region.trim().slice(0, 40) : '华东',
    category: typeof obj.category === 'string' ? obj.category.trim().slice(0, 60) : 'Webhook 推送',
    isAnomaly: Boolean(obj.isAnomaly),
  };

  for (const [key, value] of Object.entries(obj)) {
    if (META_FIELD_KEYS.has(key)) continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        return {
          status: 422,
          ok: false,
          reasonCode: 'INVALID_NUMBER',
          error: `字段 ${key} 包含非有限数值（NaN/Infinity）`,
          rawPreview,
        };
      }
      if (PERCENTAGE_FIELD_KEYS.has(key) && (value < 0 || value > 100)) {
        return {
          status: 422,
          ok: false,
          reasonCode: 'OUT_OF_RANGE',
          error: `百分比字段 ${key} 越界（${value}，应在 0~100 之间）`,
          rawPreview,
        };
      }
      if (value < 0 && !key.toLowerCase().includes('delta')) {
        return {
          status: 422,
          ok: false,
          reasonCode: 'OUT_OF_RANGE',
          error: `指标字段 ${key} 不允许为负数（${value}）`,
          rawPreview,
        };
      }
      sanitized[key.slice(0, 60)] = value;
    } else if (typeof value === 'string') {
      // Reject numeric strings containing obvious invalid tokens on common metric names
      if (key === 'value' || key === 'latency') {
        const coerced = Number(value);
        if (!Number.isFinite(coerced) || coerced < 0) {
          return {
            status: 422,
            ok: false,
            reasonCode: 'INVALID_NUMBER',
            error: `指标字段 ${key} 无法解析为有效非负数值（${value.slice(0, 32)}）`,
            rawPreview,
          };
        }
        sanitized[key] = coerced;
      } else {
        sanitized[key.slice(0, 60)] = value.slice(0, 120);
      }
    } else if (value === null || typeof value === 'boolean') {
      sanitized[key.slice(0, 60)] = value;
    }
  }

  // 5. Idempotency / duplicate request check
  const bodyHash = crypto.createHash('sha256').update(params.rawBody).digest('hex').slice(0, 24);
  const idempotencyKey = sanitizeIncomingId(
    (params.idempotencyHeader && params.idempotencyHeader.trim()) ||
      (typeof obj.idempotencyKey === 'string' && obj.idempotencyKey.trim()) ||
      `wh_${bodyHash}`,
  );
  const cacheKey = `${params.dedupeNamespace || params.sourceId}:${idempotencyKey}`;
  const existingExpiry = webhookDedupeCache.get(cacheKey);
  if (existingExpiry && existingExpiry > nowMs) {
    return {
      status: 409,
      ok: false,
      reasonCode: 'DUPLICATE_EVENT',
      error: `检测到重复事件幂等键 ${idempotencyKey}，已幂等拦截`,
      idempotencyKey,
      rawPreview,
    };
  }
  webhookDedupeCache.set(cacheKey, nowMs + WEBHOOK_DEDUPE_TTL_MS);

  sanitized.id = sanitizeIncomingId(`${params.sourceId}_${idempotencyKey}`);
  sanitized.idempotencyKey = idempotencyKey;

  return {
    status: 200,
    ok: true,
    idempotencyKey,
    record: sanitized,
    rawPreview,
  };
}

function loadFirebaseConfig(): { projectId: string; firestoreDatabaseId: string } {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
    projectId?: string;
    firestoreDatabaseId?: string;
  };
  if (!raw.projectId) {
    throw new Error('Missing projectId in firebase-applet-config.json');
  }
  return {
    projectId: raw.projectId,
    firestoreDatabaseId: raw.firestoreDatabaseId || '(default)',
  };
}

const { projectId, firestoreDatabaseId } = loadFirebaseConfig();
const adminApp = getApps().length ? getApp() : initializeApp({ projectId });
const adminAuth = getAuth(adminApp);

function getAdminWhitelist(): Set<string> {
  const raw = process.env.ADMIN_EMAIL_WHITELIST || '';
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0 && item.includes('@')),
  );
}

async function resolveSafeDbTarget(rawHost: string): Promise<{ resolvedIp: string; servername: string }> {
  const target = await resolveSafeExternalHost(rawHost);
  return { resolvedIp: target.resolvedIp, servername: target.servername };
}

function resolveDbCaPem(caRef?: string): { caPem?: string; error?: string } {
  if (!caRef) return {};
  const resolved = resolveRestrictedSecret('DB_CA_', caRef);
  if (!resolved.validRef || !resolved.envName) {
    return { error: '自定义 CA 引用名仅允许 2-40 位大写字母、数字或下划线' };
  }
  if (!resolved.value) {
    return { error: `服务端未配置自定义 CA 证书环境变量 ${resolved.envName}，请先配置后再启用` };
  }
  const normalizedPem = resolved.value.replace(/\\n/g, '\n').trim();
  if (!normalizedPem.includes('-----BEGIN CERTIFICATE-----')) {
    return { error: `环境变量 ${resolved.envName} 不是有效的 PEM 格式根证书` };
  }
  return { caPem: normalizedPem };
}

function buildStrictDbSslOptions(
  sslMode: DbSslMode,
  servername: string,
  caPem?: string,
): {
  rejectUnauthorized: true;
  servername?: string;
  ca?: string;
  checkServerIdentity?: () => undefined;
} {
  const opts: {
    rejectUnauthorized: true;
    servername?: string;
    ca?: string;
    checkServerIdentity?: () => undefined;
  } = {
    rejectUnauthorized: true,
  };
  if (!net.isIP(servername)) {
    opts.servername = servername;
  }
  if (caPem) {
    opts.ca = caPem;
  }
  if (sslMode === 'verify-ca') {
    // Still validates certificate chain & expiration against trusted/custom CA; skips hostname match only.
    opts.checkServerIdentity = () => undefined;
  }
  return opts;
}

function serializeDbCellValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Date) return val.toISOString();
  if (Buffer.isBuffer(val)) return `[BINARY ${val.length}B]`;
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val).slice(0, 240);
    } catch {
      return '[OBJECT]';
    }
  }
  if (typeof val === 'string' && val.length > 300) {
    return `${val.slice(0, 300)}…`;
  }
  return val;
}

function redactDbPreviewRows(
  rawRows: Array<Record<string, unknown>>,
  columns: string[],
  tier: DataTier,
): { rows: Array<Record<string, unknown>>; redactedColumns: string[] } {
  const redactedSet = new Set<string>();
  for (const col of columns) {
    const blockedByTier =
      (tier === 'public' && (ANALYST_FIELD_KEYS.has(col) || ADMIN_FIELD_KEYS.has(col))) ||
      (tier === 'analyst' && ADMIN_FIELD_KEYS.has(col));
    if (isSensitiveDbColumnName(col) || blockedByTier) {
      redactedSet.add(col);
    }
  }
  const rows = rawRows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of columns) {
      out[col] = redactedSet.has(col) ? '[REDACTED]' : serializeDbCellValue(row[col]);
    }
    return out;
  });
  return { rows, redactedColumns: Array.from(redactedSet) };
}

function inspectMysqlGrantsForWritePrivileges(grants: string[]): {
  status: 'verified' | 'warning' | 'unknown';
  warning?: string;
} {
  if (grants.length === 0) return { status: 'unknown' };
  const risky: string[] = [];
  const riskRe = /\b(ALL PRIVILEGES|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|SUPER|GRANT OPTION|FILE|SHUTDOWN|PROCESS)\b/gi;
  for (const line of grants) {
    const matches = line.match(riskRe);
    if (matches) {
      for (const m of matches) {
        const upper = m.toUpperCase();
        if (!risky.includes(upper)) risky.push(upper);
      }
    }
  }
  if (risky.length > 0) {
    return {
      status: 'warning',
      warning: `检测到当前账号包含写入或管理权限（${risky.slice(0, 6).join('、')}），建议切换最小权限 SELECT 只读账号。`,
    };
  }
  return { status: 'verified' };
}

function buildSessionFromToken(decoded: DecodedIdToken): VerifiedSession {
  const email = typeof decoded.email === 'string' ? decoded.email.toLowerCase() : '';
  const emailVerified = Boolean(decoded.email_verified);
  const whitelist = getAdminWhitelist();
  const isEnvWhitelistedAdmin = emailVerified && email.length > 0 && whitelist.has(email);
  return {
    uid: decoded.uid,
    email,
    emailVerified,
    isEnvWhitelistedAdmin,
    maxServerTier: isEnvWhitelistedAdmin ? 'admin' : 'public',
  };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 20 ? token : null;
}

async function verifyRequestAuth(req: Request): Promise<VerifiedSession | null> {
  const token = extractBearerToken(req);
  if (!token) return null;
  try {
    // Zero-IAM ID token verification works on both Starter Tier and user-owned projects
    const decoded = await adminAuth.verifyIdToken(token);
    return buildSessionFromToken(decoded);
  } catch {
    return null;
  }
}

async function fetchCallerWorkspaceRole(
  idToken: string,
  rawWorkspaceId: unknown,
  uid: string,
): Promise<GuardWorkspaceRole | null> {
  if (!isValidFirestoreDocSegment(rawWorkspaceId) || !isValidFirestoreDocSegment(uid)) {
    return null;
  }
  const dbSegment = encodeURIComponent(firestoreDatabaseId);
  const wsSegment = encodeURIComponent(rawWorkspaceId);
  const uidSegment = encodeURIComponent(uid);
  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${dbSegment}/documents/workspaces/${wsSegment}/members/${uidSegment}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as unknown;
    return parseWorkspaceRoleFromFirestoreDoc(json);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveRequestSessionTier(
  req: Request,
  session: VerifiedSession,
  rawWorkspaceId: unknown,
): Promise<{ maxTier: DataTier; workspaceRole: GuardWorkspaceRole | null }> {
  if (session.isEnvWhitelistedAdmin) {
    return { maxTier: 'admin', workspaceRole: 'admin' };
  }
  const token = extractBearerToken(req);
  if (!token || !isValidFirestoreDocSegment(rawWorkspaceId)) {
    return { maxTier: session.maxServerTier, workspaceRole: null };
  }
  const workspaceRole = await fetchCallerWorkspaceRole(token, rawWorkspaceId, session.uid);
  return {
    maxTier: resolveEffectiveServerTier(session.isEnvWhitelistedAdmin, workspaceRole),
    workspaceRole,
  };
}

function stripFieldsForTier(
  record: Record<string, unknown>,
  tier: DataTier,
  extraMasked: Set<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (extraMasked.has(key)) continue;
    if (tier === 'public' && (ANALYST_FIELD_KEYS.has(key) || ADMIN_FIELD_KEYS.has(key))) {
      continue;
    }
    if (tier === 'analyst' && ADMIN_FIELD_KEYS.has(key)) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

function sanitizeTierRequest(requested: unknown, maxAllowed: DataTier): DataTier {
  const rank: Record<DataTier, number> = { public: 0, analyst: 1, admin: 2 };
  const target: DataTier =
    requested === 'admin' || requested === 'analyst' || requested === 'public'
      ? requested
      : 'public';
  return rank[target] <= rank[maxAllowed] ? target : maxAllowed;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[^\w\u4e00-\u9fa5\-_]/g, '_').slice(0, 48);
  return cleaned || 'dataset';
}

function computeSummary(values: unknown[]) {
  const { valid, ignoredCount } = extractValidNumbers(values);
  if (valid.length === 0) {
    return {
      count: 0,
      ignoredCount,
      mean: 0,
      median: 0,
      stdDev: 0,
      stdDevMode: 'sample' as const,
      percentileMethod: 'r7_linear' as const,
      zeroStdDev: false,
      insufficientSamples: true,
      min: 0,
      max: 0,
      p95: 0,
    };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const count = sorted.length;
  const mean = sorted.reduce((acc, v) => acc + v, 0) / count;
  const median = computePercentileR7(sorted, 0.5);
  const variance =
    count >= 2 ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (count - 1) : 0;
  const stdDev = Math.sqrt(variance);
  const p95 = computePercentileR7(sorted, 0.95);
  return {
    count,
    ignoredCount,
    mean: Number(mean.toFixed(2)),
    median: Number(median.toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
    stdDevMode: 'sample' as const,
    percentileMethod: 'r7_linear' as const,
    zeroStdDev: count >= 2 && stdDev <= 1e-9,
    insufficientSamples: count < 2,
    min: Number(sorted[0].toFixed(2)),
    max: Number(sorted[count - 1].toFixed(2)),
    p95: Number(p95.toFixed(2)),
  };
}

async function createApp(): Promise<express.Express> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const apiRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: '请求过于频繁，请稍后再试' },
  });
  app.use(
    express.json({
      limit: '512kb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Zero-quota in-memory rolling metrics collector for /api/ops/metrics
  const SERVER_STARTED_AT = Date.now();
  const MAX_LATENCY_SAMPLES = 500;
  let totalApiRequests = 0;
  let errorApiRequests = 0;
  const latencySamples: number[] = [];
  const routeStats = new Map<string, { count: number; errorCount: number; totalMs: number }>();

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    const rawPath = req.path || '/';
    const normalizedRoute = rawPath.startsWith('/ingest/webhook/')
      ? '/ingest/webhook/:sourceId'
      : rawPath;
    res.on('finish', () => {
      if (normalizedRoute === '/health') return;
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      totalApiRequests += 1;
      if (res.statusCode >= 500 || (res.statusCode >= 400 && res.statusCode !== 401)) {
        errorApiRequests += 1;
      }
      latencySamples.push(elapsedMs);
      if (latencySamples.length > MAX_LATENCY_SAMPLES) {
        latencySamples.shift();
      }
      const prev = routeStats.get(normalizedRoute) || { count: 0, errorCount: 0, totalMs: 0 };
      prev.count += 1;
      if (res.statusCode >= 400) prev.errorCount += 1;
      prev.totalMs += elapsedMs;
      routeStats.set(normalizedRoute, prev);
    });
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.json({
      status: 'ok',
      uptimeSeconds: Math.round((Date.now() - SERVER_STARTED_AT) / 1000),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ops/metrics', apiRateLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再查看系统运行监控指标' });
      return;
    }
    const sorted = [...latencySamples].sort((a, b) => a - b);
    const avgLatencyMs =
      sorted.length > 0 ? sorted.reduce((acc, v) => acc + v, 0) / sorted.length : 0;
    const p95LatencyMs = sorted.length > 0 ? computePercentileR7(sorted, 0.95) : 0;
    const mem = process.memoryUsage();
    res.json({
      status: 'ok',
      uptimeSeconds: Math.round((Date.now() - SERVER_STARTED_AT) / 1000),
      timestamp: new Date().toISOString(),
      totalRequests: totalApiRequests,
      errorRequests: errorApiRequests,
      errorRatePct:
        totalApiRequests > 0
          ? Number(((errorApiRequests / totalApiRequests) * 100).toFixed(2))
          : 0,
      avgLatencyMs: Number(avgLatencyMs.toFixed(2)),
      p95LatencyMs: Number(p95LatencyMs.toFixed(2)),
      sampleWindowSize: sorted.length,
      dedupeCacheSize: webhookDedupeCache.size,
      memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      memoryHeapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      routes: Array.from(routeStats.entries())
        .map(([route, s]) => ({
          route: `/api${route}`,
          count: s.count,
          errorCount: s.errorCount,
          avgLatencyMs: Number((s.totalMs / Math.max(1, s.count)).toFixed(2)),
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
    });
  });

  app.get('/api/auth/session', apiRateLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: '缺少有效的登录令牌' });
      return;
    }
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '登录令牌无效或已过期' });
      return;
    }
    const { maxTier, workspaceRole } = await resolveRequestSessionTier(
      req,
      session,
      req.query?.workspaceId,
    );
    res.json({
      uid: session.uid,
      email: session.email,
      emailVerified: session.emailVerified,
      isEnvWhitelistedAdmin: session.isEnvWhitelistedAdmin,
      hasEnvWhitelist: getAdminWhitelist().size > 0,
      workspaceRole,
      maxServerTier: maxTier,
      claimsVerified: true,
    });
  });

  app.post('/api/data/filter', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再调用服务端数据过滤接口' });
      return;
    }
    const body = req.body as {
      records?: unknown;
      requestedTier?: unknown;
      maskedFields?: unknown;
      workspaceId?: unknown;
    };
    if (!Array.isArray(body?.records) || body.records.length > 200) {
      res.status(400).json({ error: 'records 必须是长度不超过 200 的数组' });
      return;
    }
    const { maxTier } = await resolveRequestSessionTier(req, session, body.workspaceId);
    const effectiveTier = sanitizeTierRequest(body.requestedTier, maxTier);
    const extraMasked = new Set(
      Array.isArray(body.maskedFields)
        ? body.maskedFields.slice(0, 30).map((f) => String(f))
        : [],
    );
    const filtered = body.records
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      .map((rec) => stripFieldsForTier(rec, effectiveTier, extraMasked));

    res.json({
      tierApplied: effectiveTier,
      strippedAnalystFields: effectiveTier === 'public',
      strippedAdminFields: effectiveTier !== 'admin',
      recordCount: filtered.length,
      records: filtered,
    });
  });

  app.post('/api/data/export', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再执行受控导出' });
      return;
    }
    const body = req.body as {
      format?: unknown;
      sourceName?: unknown;
      records?: unknown;
      fields?: unknown;
      maskedFields?: unknown;
      requestedTier?: unknown;
      workspaceId?: unknown;
    };
    const format = body?.format === 'csv' || body?.format === 'json' || body?.format === 'md'
      ? body.format
      : null;
    if (!format) {
      res.status(400).json({ error: '不支持的导出格式' });
      return;
    }
    if (!Array.isArray(body.records) || body.records.length > 200) {
      res.status(400).json({ error: '导出记录数量须在 0 到 200 条之间' });
      return;
    }
    const sourceName = sanitizeFileName(typeof body.sourceName === 'string' ? body.sourceName : 'dataset');
    const extraMasked = new Set(
      Array.isArray(body.maskedFields)
        ? body.maskedFields.slice(0, 30).map((f) => String(f))
        : [],
    );
    const { maxTier } = await resolveRequestSessionTier(req, session, body.workspaceId);
    const effectiveTier = sanitizeTierRequest(body.requestedTier, maxTier);
    const blockedKeys = new Set<string>(extraMasked);
    if (effectiveTier === 'public') {
      ANALYST_FIELD_KEYS.forEach((k) => blockedKeys.add(k));
      ADMIN_FIELD_KEYS.forEach((k) => blockedKeys.add(k));
    } else if (effectiveTier === 'analyst') {
      ADMIN_FIELD_KEYS.forEach((k) => blockedKeys.add(k));
    }

    const rawFields: FieldSpec[] = Array.isArray(body.fields)
      ? body.fields
          .filter((f): f is FieldSpec => Boolean(f) && typeof f === 'object' && typeof (f as FieldSpec).key === 'string')
          .slice(0, 30)
          .map((f) => ({
            key: f.key.slice(0, 60),
            label: typeof f.label === 'string' ? f.label.slice(0, 60) : f.key.slice(0, 60),
            isNumeric: Boolean(f.isNumeric),
          }))
      : [];

    const allowedFields = rawFields.filter((f) => !blockedKeys.has(f.key));
    const droppedFields = rawFields.filter((f) => blockedKeys.has(f.key)).map((f) => f.key);
    const sanitizedRecords = body.records
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      .map((rec) => stripFieldsForTier(rec, effectiveTier, extraMasked));

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${sourceName}_${stamp}.${format}`;
    res.setHeader('X-Data-Tier', effectiveTier);
    res.setHeader('X-Dropped-Fields', droppedFields.join(','));
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);

    if (format === 'csv') {
      const headers = ['时间标签', '区域', '类别', ...allowedFields.map((f) => f.label), '异常标记'];
      const lines = [
        headers.map(neutralizeCsvCell).join(','),
        ...sanitizedRecords.map((row) =>
          [
            row.label,
            row.region,
            row.category,
            ...allowedFields.map((f) => row[f.key]),
            row.isAnomaly ? '异常' : '正常',
          ]
            .map(neutralizeCsvCell)
            .join(','),
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.send(`\uFEFF${lines.join('\r\n')}`);
      return;
    }

    if (format === 'json') {
      const summary = Object.fromEntries(
        allowedFields
          .filter((f) => f.isNumeric)
          .map((f) => [
            f.key,
            computeSummary(sanitizedRecords.map((r) => r[f.key])),
          ]),
      );
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json({
        sourceName,
        exportedAt: new Date().toISOString(),
        tierApplied: effectiveTier,
        droppedFields,
        recordCount: sanitizedRecords.length,
        methodology: {
          missingValues: 'ignore_null_empty_non_finite',
          stdDevMode: 'sample (n-1, Bessel correction)',
          percentileMethod: 'R-7 linear interpolation',
          zScoreMinSamples: 5,
          zeroStdDevHandling: 'step_change_guard_no_div_zero',
        },
        summary,
        data: sanitizedRecords,
      });
      return;
    }

    const mdLines = [
      `# ${sourceName} — 服务端安全过滤分析报告`,
      '',
      `- 导出时间: ${formatDateTime(new Date())} (${getLocalTimezoneLabel()})`,
      `- 数据分级: ${effectiveTier}`,
      `- 样本数量: ${sanitizedRecords.length} 条`,
      `- 异常样本数: ${sanitizedRecords.filter((r) => Boolean(r.isAnomaly)).length} 条`,
      `- 已移除受限字段: ${droppedFields.length > 0 ? droppedFields.join('、') : '无'}`,
      '- 统计口径: 忽略空值/非有限数值 · 样本标准差 (n-1) · P95/中位数采用 R-7 线性插值 · σ=0 阶跃保护',
      '',
      '## 核心统计指标摘要',
      '',
      '| 指标 | 有效/忽略 | 均值 | 中位数 | 标准差 (n-1) | 最小值 | 最大值 | P95 (R-7) |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...allowedFields
        .filter((f) => f.isNumeric)
        .map((f) => {
          const s = computeSummary(sanitizedRecords.map((r) => r[f.key]));
          const sdLabel = s.insufficientSamples
            ? '样本不足'
            : s.zeroStdDev
              ? '0.00 (恒定)'
              : s.stdDev.toFixed(2);
          return `| ${f.label} | ${s.count}/${s.ignoredCount} | ${s.mean.toFixed(2)} | ${s.median.toFixed(2)} | ${sdLabel} | ${s.min.toFixed(2)} | ${s.max.toFixed(2)} | ${s.p95.toFixed(2)} |`;
        }),
    ];
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.send(mdLines.join('\n'));
  });

  const proxyLimiter = new ProxyConcurrencyLimiter({
    globalMax: 10,
    perUserMax: 3,
    perWorkspaceMax: 5,
  });
  const MAX_PROXY_BODY_BYTES = 512 * 1024;

  app.post('/api/sources/proxy', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再通过服务端代理拉取外部数据源' });
      return;
    }
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl || rawUrl.length > 500) {
      res.status(400).json({ error: '请提供有效的外部数据 URL' });
      return;
    }
    const rawWorkspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : undefined;
    const authHeaderType: AuthHeaderType =
      req.body?.authHeaderType === 'bearer' || req.body?.authHeaderType === 'apiKey'
        ? req.body.authHeaderType
        : 'none';
    const rawSecretRef = req.body?.secretRef;
    const hasSecretRef = typeof rawSecretRef === 'string' && rawSecretRef.trim().length > 0;
    const rawCursor = typeof req.body?.cursor === 'string' ? req.body.cursor.trim().slice(0, 160) : '';

    // P0-01: Only server env-whitelisted admins may inject shared INGEST_SECRET_* credentials.
    if ((authHeaderType !== 'none' || hasSecretRef) && !session.isEnvWhitelistedAdmin) {
      res.status(403).json({
        error: '仅服务端管理员白名单账号可使用外部数据源密钥注入代理',
      });
      return;
    }

    const lease = proxyLimiter.acquire(session.uid, rawWorkspaceId);
    if (!lease.ok) {
      res.status(429).json({ error: lease.message });
      return;
    }

    const outboundHeaders: Record<string, string> = {
      Accept: 'application/json, text/csv, text/plain',
    };
    let secretInjected = false;
    if (authHeaderType !== 'none' && hasSecretRef) {
      const resolved = resolveRestrictedSecret('INGEST_SECRET_', rawSecretRef);
      if (!resolved.validRef || !resolved.envName) {
        lease.release();
        res.status(400).json({ error: 'secretRef 仅允许 2-40 位大写字母、数字或下划线' });
        return;
      }
      if (!resolved.value) {
        lease.release();
        res.status(400).json({
          error: `服务端未配置密钥环境变量 ${resolved.envName}，请先在服务端 Secrets 中配置后再启用鉴权拉取`,
        });
        return;
      }
      if (authHeaderType === 'bearer') {
        outboundHeaders.Authorization = `Bearer ${resolved.value}`;
      } else {
        outboundHeaders['X-API-Key'] = resolved.value;
      }
      secretInjected = true;
    }

    try {
      const target = await assertSafeExternalUrl(rawUrl);
      if (rawCursor) {
        target.url.searchParams.set('cursor', rawCursor);
      }
      const { maxTier } = await resolveRequestSessionTier(req, session, rawWorkspaceId);
      const response = await pinnedHttpRequest({
        target,
        method: 'GET',
        headers: outboundHeaders,
        timeoutMs: 6000,
        maxBytes: MAX_PROXY_BODY_BYTES,
        allowTruncate: false,
      });
      if (response.status >= 300 && response.status < 400) {
        res.status(400).json({ error: '安全策略禁止跟随外部重定向' });
        return;
      }
      if (response.status < 200 || response.status >= 300) {
        res.status(502).json({ error: `目标接口返回状态 ${response.status}` });
        return;
      }
      const text = response.bodyText;
      const contentTypeHeader = response.headers['content-type'];
      const contentType = Array.isArray(contentTypeHeader)
        ? contentTypeHeader[0] || 'text/plain'
        : contentTypeHeader || 'text/plain';
      let nextCursor = '';
      if (contentType.includes('json')) {
        try {
          const parsed = JSON.parse(text) as { nextCursor?: unknown; cursor?: unknown; meta?: { nextCursor?: unknown } };
          const candidate = parsed?.nextCursor ?? parsed?.meta?.nextCursor ?? parsed?.cursor;
          if (typeof candidate === 'string' && candidate.trim().length > 0) {
            nextCursor = candidate.trim().slice(0, 160);
          }
        } catch {
          // ignore non-object or malformed json
        }
      }
      res.json({
        contentType,
        body: text,
        tierApplied: maxTier,
        secretInjected,
        nextCursor: nextCursor || undefined,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '代理请求失败',
      });
    } finally {
      lease.release();
    }
  });

  app.post('/api/sources/db/health', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再执行数据库连接健康检查' });
      return;
    }
    // P0-02: Only server env-whitelisted admins may use shared DB_SECRET_* credentials.
    if (!session.isEnvWhitelistedAdmin) {
      res.status(403).json({ error: '仅服务端管理员白名单账号可执行外部数据库直连健康检查' });
      return;
    }

    const validated = validateDbConnectionInput((req.body ?? {}) as Record<string, unknown>, {
      requireQuery: false,
    });
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const cfg = validated.value;

    const secretResolved = resolveRestrictedSecret('DB_SECRET_', cfg.secretRef);
    if (!secretResolved.validRef || !secretResolved.envName) {
      res.status(400).json({ error: '密码密钥引用名格式无效' });
      return;
    }
    if (!secretResolved.value) {
      res.status(400).json({
        error: `服务端未配置数据库密码环境变量 ${secretResolved.envName}，请先在服务端环境变量中配置后再测试连接`,
      });
      return;
    }

    const caResolved = resolveDbCaPem(cfg.dbCaRef);
    if (caResolved.error) {
      res.status(400).json({ error: caResolved.error });
      return;
    }

    let target: { resolvedIp: string; servername: string };
    try {
      target = await resolveSafeDbTarget(cfg.dbHost);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '数据库主机未通过安全校验',
      });
      return;
    }

    const sslOptions = buildStrictDbSslOptions(cfg.dbSslMode, target.servername, caResolved.caPem);
    const startMs = Date.now();
    const checkedAt = new Date().toISOString();

    if (cfg.dialect === 'postgres') {
      const client = new PgClient({
        host: target.resolvedIp,
        port: cfg.dbPort,
        database: cfg.dbName,
        user: cfg.dbUser,
        password: secretResolved.value,
        connectionTimeoutMillis: cfg.dbTimeoutMs,
        query_timeout: cfg.dbTimeoutMs,
        statement_timeout: cfg.dbTimeoutMs,
        ssl: sslOptions,
      });
      try {
        await client.connect();
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query(`SET LOCAL statement_timeout = ${cfg.dbTimeoutMs}`);

        const roRes = await client.query('SHOW transaction_read_only');
        const readOnlyVerified = String(roRes.rows[0]?.transaction_read_only ?? '').toLowerCase() === 'on';

        const metaRes = await client.query('SELECT version() AS version, current_user AS current_user');
        const serverVersion = String(metaRes.rows[0]?.version ?? 'PostgreSQL').split('\n')[0].slice(0, 80);

        let sslProtocol: string | undefined;
        let sslCipher: string | undefined;
        let sslActive = false;
        try {
          const sslRes = await client.query(
            'SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
          );
          if (sslRes.rows[0]) {
            sslActive = Boolean(sslRes.rows[0].ssl);
            sslProtocol = sslRes.rows[0].version ? String(sslRes.rows[0].version) : undefined;
            sslCipher = sslRes.rows[0].cipher ? String(sslRes.rows[0].cipher) : undefined;
          }
        } catch {
          sslActive = true; // Handshake already enforced rejectUnauthorized: true
        }

        let privilegeStatus: 'verified' | 'warning' | 'unknown' = 'unknown';
        let privilegeWarning: string | undefined;
        try {
          const privRes = await client.query(
            `SELECT
               has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public,
               EXISTS (
                 SELECT 1 FROM pg_roles
                 WHERE rolname = current_user AND (rolsuper OR rolcreatedb OR rolcreaterole)
               ) AS has_admin_role`,
          );
          const row = privRes.rows[0];
          const risks: string[] = [];
          if (row?.has_admin_role) risks.push('高权限角色(SUPER/CREATEDB/CREATEROLE)');
          if (row?.can_create_public) risks.push('public 模式 CREATE 权限');
          if (risks.length > 0) {
            privilegeStatus = 'warning';
            privilegeWarning = `检测到当前账号存在额外权限（${risks.join('、')}），建议仅授予目标表 SELECT 只读权限。`;
          } else {
            privilegeStatus = 'verified';
          }
        } catch {
          privilegeStatus = 'unknown';
        }

        await client.query('SELECT 1 AS ping');
        const latencyMs = Date.now() - startMs;
        const status =
          !readOnlyVerified || !sslActive || privilegeStatus === 'warning' ? 'degraded' : 'healthy';
        const message =
          status === 'healthy'
            ? `连接正常（${latencyMs}ms），SSL 校验与只读事务沙箱均已生效。`
            : privilegeWarning ||
              (!readOnlyVerified
                ? '连接成功，但会话只读事务未确认开启，请核查数据库配置。'
                : '连接成功，但服务端未能确认加密会话状态。');

        const payload: DbHealthCheckResult = {
          ok: true,
          status,
          dialect: 'postgres',
          checkedAt,
          latencyMs,
          serverVersion,
          sslVerified: sslActive,
          sslMode: cfg.dbSslMode,
          sslProtocol,
          sslCipher,
          customCaUsed: Boolean(caResolved.caPem),
          readOnlyTransactionVerified: readOnlyVerified,
          readOnlyPrivilegeStatus: privilegeStatus,
          privilegeWarning,
          message,
        };
        res.json(payload);
      } catch (err) {
        const latencyMs = Date.now() - startMs;
        const safeErr = sanitizeDbErrorMessage(err, [secretResolved.value, caResolved.caPem || '']);
        const payload: DbHealthCheckResult = {
          ok: false,
          status: 'error',
          dialect: 'postgres',
          checkedAt,
          latencyMs,
          serverVersion: '',
          sslVerified: false,
          sslMode: cfg.dbSslMode,
          customCaUsed: Boolean(caResolved.caPem),
          readOnlyTransactionVerified: false,
          readOnlyPrivilegeStatus: 'unknown',
          message: `连接失败：${safeErr}`,
        };
        res.status(502).json(payload);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        await client.end().catch(() => undefined);
      }
      return;
    }

    // MySQL branch
    let conn: mysql.Connection | null = null;
    try {
      conn = await mysql.createConnection({
        host: target.resolvedIp,
        port: cfg.dbPort,
        database: cfg.dbName,
        user: cfg.dbUser,
        password: secretResolved.value,
        connectTimeout: cfg.dbTimeoutMs,
        multipleStatements: false,
        ssl: sslOptions,
      });
      await conn.query('SET SESSION TRANSACTION READ ONLY');
      await conn.query(`SET SESSION MAX_EXECUTION_TIME = ${cfg.dbTimeoutMs}`).catch(() => undefined);
      await conn.query('START TRANSACTION READ ONLY');

      const [metaRows] = await conn.query(
        'SELECT VERSION() AS version, @@transaction_read_only AS tx_ro',
      );
      const meta = Array.isArray(metaRows) ? (metaRows[0] as Record<string, unknown> | undefined) : undefined;
      const serverVersion = String(meta?.version ?? 'MySQL').slice(0, 80);
      const readOnlyVerified = Number(meta?.tx_ro ?? 0) === 1;

      let sslProtocol: string | undefined;
      let sslCipher: string | undefined;
      try {
        const [cipherRows] = await conn.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
        const [protoRows] = await conn.query("SHOW SESSION STATUS LIKE 'Ssl_version'");
        const cipherRow = Array.isArray(cipherRows)
          ? (cipherRows[0] as Record<string, unknown> | undefined)
          : undefined;
        const protoRow = Array.isArray(protoRows)
          ? (protoRows[0] as Record<string, unknown> | undefined)
          : undefined;
        sslCipher = cipherRow?.Value ? String(cipherRow.Value) : undefined;
        sslProtocol = protoRow?.Value ? String(protoRow.Value) : undefined;
      } catch {
        // Handshake already enforced rejectUnauthorized: true
      }

      let privilegeStatus: 'verified' | 'warning' | 'unknown' = 'unknown';
      let privilegeWarning: string | undefined;
      try {
        const [grantRows] = await conn.query('SHOW GRANTS FOR CURRENT_USER()');
        const grantLines = Array.isArray(grantRows)
          ? grantRows.map((row) => Object.values(row as Record<string, unknown>).map(String).join(' '))
          : [];
        const grantCheck = inspectMysqlGrantsForWritePrivileges(grantLines);
        privilegeStatus = grantCheck.status;
        privilegeWarning = grantCheck.warning;
      } catch {
        privilegeStatus = 'unknown';
      }

      await conn.query('SELECT 1 AS ping');
      const latencyMs = Date.now() - startMs;
      const sslActive = Boolean(sslCipher || sslProtocol);
      const status =
        !readOnlyVerified || !sslActive || privilegeStatus === 'warning' ? 'degraded' : 'healthy';
      const message =
        status === 'healthy'
          ? `连接正常（${latencyMs}ms），SSL 校验与只读事务沙箱均已生效。`
          : privilegeWarning ||
            (!readOnlyVerified
              ? '连接成功，但会话只读事务未确认开启，请核查数据库配置。'
              : '连接成功，但服务端未能确认加密会话状态。');

      const payload: DbHealthCheckResult = {
        ok: true,
        status,
        dialect: 'mysql',
        checkedAt,
        latencyMs,
        serverVersion,
        sslVerified: Boolean(sslCipher),
        sslMode: cfg.dbSslMode,
        sslProtocol,
        sslCipher,
        customCaUsed: Boolean(caResolved.caPem),
        readOnlyTransactionVerified: readOnlyVerified,
        readOnlyPrivilegeStatus: privilegeStatus,
        privilegeWarning,
        message,
      };
      res.json(payload);
    } catch (err) {
      const latencyMs = Date.now() - startMs;
      const safeErr = sanitizeDbErrorMessage(err, [secretResolved.value, caResolved.caPem || '']);
      const payload: DbHealthCheckResult = {
        ok: false,
        status: 'error',
        dialect: 'mysql',
        checkedAt,
        latencyMs,
        serverVersion: '',
        sslVerified: false,
        sslMode: cfg.dbSslMode,
        customCaUsed: Boolean(caResolved.caPem),
        readOnlyTransactionVerified: false,
        readOnlyPrivilegeStatus: 'unknown',
        message: `连接失败：${safeErr}`,
      };
      res.status(502).json(payload);
    } finally {
      if (conn) {
        await conn.query('ROLLBACK').catch(() => undefined);
        await conn.end().catch(() => undefined);
      }
    }
  });

  app.post('/api/sources/db/preview', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再执行数据库只读抽样预览' });
      return;
    }
    // P0-02: Only server env-whitelisted admins may use shared DB_SECRET_* credentials.
    if (!session.isEnvWhitelistedAdmin) {
      res.status(403).json({ error: '仅服务端管理员白名单账号可执行外部数据库只读抽样预览' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawDialect = body.dialect === 'mysql' ? 'mysql' : 'postgres';
    const validated = validateDbConnectionInput(
      {
        ...body,
        querySql: body.querySql || body.dbQueryTemplate || DEFAULT_DB_QUERIES[rawDialect],
      },
      { requireQuery: true },
    );
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const cfg = validated.value;
    const safeSql = wrapSqlWithRowLimit(cfg.querySql || DEFAULT_DB_QUERIES[cfg.dialect], cfg.dbMaxRows);

    const secretResolved = resolveRestrictedSecret('DB_SECRET_', cfg.secretRef);
    if (!secretResolved.validRef || !secretResolved.envName) {
      res.status(400).json({ error: '密码密钥引用名格式无效' });
      return;
    }
    if (!secretResolved.value) {
      res.status(400).json({
        error: `服务端未配置数据库密码环境变量 ${secretResolved.envName}，请先在服务端环境变量中配置后再抽样预览`,
      });
      return;
    }

    const caResolved = resolveDbCaPem(cfg.dbCaRef);
    if (caResolved.error) {
      res.status(400).json({ error: caResolved.error });
      return;
    }

    let target: { resolvedIp: string; servername: string };
    try {
      target = await resolveSafeDbTarget(cfg.dbHost);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '数据库主机未通过安全校验',
      });
      return;
    }

    const sslOptions = buildStrictDbSslOptions(cfg.dbSslMode, target.servername, caResolved.caPem);
    const startMs = Date.now();

    if (cfg.dialect === 'postgres') {
      const client = new PgClient({
        host: target.resolvedIp,
        port: cfg.dbPort,
        database: cfg.dbName,
        user: cfg.dbUser,
        password: secretResolved.value,
        connectionTimeoutMillis: cfg.dbTimeoutMs,
        query_timeout: cfg.dbTimeoutMs,
        statement_timeout: cfg.dbTimeoutMs,
        ssl: sslOptions,
      });
      try {
        await client.connect();
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query(`SET LOCAL statement_timeout = ${cfg.dbTimeoutMs}`);
        const result = await client.query(safeSql);
        const durationMs = Date.now() - startMs;
        const rawRows = (result.rows || []) as Array<Record<string, unknown>>;
        const truncated = rawRows.length > cfg.dbMaxRows;
        const sliced = rawRows.slice(0, cfg.dbMaxRows);
        const columns = result.fields.map((f) => f.name).slice(0, 40);
        const redacted = redactDbPreviewRows(sliced, columns, session.maxServerTier);
        const payload: DbPreviewResult = {
          ok: true,
          dialect: 'postgres',
          columns,
          rows: redacted.rows,
          rowCount: redacted.rows.length,
          truncated,
          durationMs,
          maxRowsApplied: cfg.dbMaxRows,
          timeoutMsApplied: cfg.dbTimeoutMs,
          redactedColumns: redacted.redactedColumns,
        };
        res.json(payload);
      } catch (err) {
        const safeErr = sanitizeDbErrorMessage(err, [secretResolved.value, caResolved.caPem || '']);
        res.status(502).json({ error: `抽样预览失败：${safeErr}` });
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        await client.end().catch(() => undefined);
      }
      return;
    }

    // MySQL branch
    let conn: mysql.Connection | null = null;
    try {
      conn = await mysql.createConnection({
        host: target.resolvedIp,
        port: cfg.dbPort,
        database: cfg.dbName,
        user: cfg.dbUser,
        password: secretResolved.value,
        connectTimeout: cfg.dbTimeoutMs,
        multipleStatements: false,
        ssl: sslOptions,
      });
      await conn.query('SET SESSION TRANSACTION READ ONLY');
      await conn.query(`SET SESSION MAX_EXECUTION_TIME = ${cfg.dbTimeoutMs}`).catch(() => undefined);
      await conn.query('START TRANSACTION READ ONLY');
      const [rowsRaw, fieldsRaw] = await conn.query({ sql: safeSql, timeout: cfg.dbTimeoutMs });
      const durationMs = Date.now() - startMs;
      const allRows = Array.isArray(rowsRaw) ? (rowsRaw as Array<Record<string, unknown>>) : [];
      const truncated = allRows.length > cfg.dbMaxRows;
      const sliced = allRows.slice(0, cfg.dbMaxRows);
      const columns = Array.isArray(fieldsRaw)
        ? fieldsRaw.map((f) => f.name).slice(0, 40)
        : sliced[0]
          ? Object.keys(sliced[0]).slice(0, 40)
          : [];
      const redacted = redactDbPreviewRows(sliced, columns, session.maxServerTier);
      const payload: DbPreviewResult = {
        ok: true,
        dialect: 'mysql',
        columns,
        rows: redacted.rows,
        rowCount: redacted.rows.length,
        truncated,
        durationMs,
        maxRowsApplied: cfg.dbMaxRows,
        timeoutMsApplied: cfg.dbTimeoutMs,
        redactedColumns: redacted.redactedColumns,
      };
      res.json(payload);
    } catch (err) {
      const safeErr = sanitizeDbErrorMessage(err, [secretResolved.value, caResolved.caPem || '']);
      res.status(502).json({ error: `抽样预览失败：${safeErr}` });
    } finally {
      if (conn) {
        await conn.query('ROLLBACK').catch(() => undefined);
        await conn.end().catch(() => undefined);
      }
    }
  });

  app.post('/api/ingest/webhook/:sourceId', apiRateLimiter, (req: Request, res: Response) => {
    const sourceId = typeof req.params.sourceId === 'string' ? req.params.sourceId : '';
    if (!SOURCE_ID_PATTERN.test(sourceId)) {
      res.status(400).json({ error: '无效的 Webhook sourceId', reasonCode: 'INVALID_SCHEMA' });
      return;
    }
    const secretRefInput = req.header('X-Shulan-Secret-Ref') || req.query.secretRef || '';
    const resolved = resolveRestrictedSecret('WEBHOOK_SECRET_', secretRefInput);
    if (!resolved.validRef || !resolved.envName) {
      res.status(401).json({
        error: '缺少合法的密钥引用名（通过 X-Shulan-Secret-Ref 或 ?secretRef= 指定）',
        reasonCode: 'SIGNATURE_INVALID',
      });
      return;
    }
    if (!resolved.value) {
      res.status(503).json({
        error: `服务端尚未配置签名密钥环境变量 ${resolved.envName}`,
        reasonCode: 'SIGNATURE_INVALID',
      });
      return;
    }
    const rawBody = (req as RawBodyRequest).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const result = verifyAndValidateWebhookEvent({
      sourceId,
      secret: resolved.value,
      rawBody,
      timestampHeader: req.header('X-Shulan-Timestamp') || '',
      signatureHeader: req.header('X-Shulan-Signature') || '',
      idempotencyHeader: req.header('X-Idempotency-Key') || undefined,
    });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        reasonCode: result.reasonCode,
        error: result.error,
        idempotencyKey: result.idempotencyKey,
      });
      return;
    }
    res.json({
      ok: true,
      sourceId,
      idempotencyKey: result.idempotencyKey,
      record: result.record,
    });
  });

  app.post('/api/ingest/webhook-test', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再发起 Webhook 安全演练测试' });
      return;
    }
    const body = req.body as {
      sourceId?: unknown;
      secretRef?: unknown;
      scenario?: unknown;
    };
    const sourceId = typeof body?.sourceId === 'string' && SOURCE_ID_PATTERN.test(body.sourceId)
      ? body.sourceId
      : 'wh_demo';
    const scenario: WebhookTestScenario =
      body?.scenario === 'duplicate' ||
      body?.scenario === 'invalid_payload' ||
      body?.scenario === 'invalid_signature' ||
      body?.scenario === 'expired_timestamp'
        ? body.scenario
        : 'valid';

    const resolved = resolveRestrictedSecret('WEBHOOK_SECRET_', body?.secretRef);
    const signingSecret = resolved.value || SERVER_TEST_WEBHOOK_SECRET;
    const usedEnvSecret = Boolean(resolved.value);
    const nowSec = Math.floor(Date.now() / 1000);
    const regions = ['华东', '华北', '华南', '西南'];
    const region = regions[nowSec % regions.length];
    const isSpike = Math.random() < 0.25;
    const sampleVal = Math.round((isSpike ? 235 : 88) + Math.random() * 35);

    const payloadObj: Record<string, unknown> =
      scenario === 'invalid_payload'
        ? {
            timestamp: 'not-a-valid-date',
            value: -42,
            region,
            idempotencyKey: `test_bad_${Date.now()}`,
          }
        : scenario === 'duplicate'
          ? {
              timestamp: new Date().toISOString(),
              region,
              category: 'Webhook 推送',
              value: 108,
              latency: 56,
              isAnomaly: false,
              idempotencyKey: `dup_fixed_${sourceId}`,
            }
          : {
              timestamp: new Date().toISOString(),
              region,
              category: 'Webhook 推送',
              value: sampleVal,
              latency: Math.round(45 + Math.random() * (isSpike ? 240 : 55)),
              isAnomaly: isSpike,
              idempotencyKey: `wh_test_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
            };

    const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const tsHeader =
      scenario === 'expired_timestamp' ? String(nowSec - 900) : String(nowSec);
    const realSig = computeWebhookSignature(signingSecret, tsHeader, rawBody);
    const sigHeader =
      scenario === 'invalid_signature'
        ? `sha256=${'0'.repeat(64)}`
        : `sha256=${realSig}`;
    const dedupeNamespace = `${session.uid}:${sourceId}`;

    // For duplicate scenario, ensure the first identical event is seeded so the second call triggers real 409 dedupe
    if (scenario === 'duplicate') {
      const seedKey = `${dedupeNamespace}:${String(payloadObj.idempotencyKey)}`;
      if (!webhookDedupeCache.has(seedKey)) {
        webhookDedupeCache.set(seedKey, Date.now() + WEBHOOK_DEDUPE_TTL_MS);
      }
    }

    const result = verifyAndValidateWebhookEvent({
      sourceId,
      secret: signingSecret,
      rawBody,
      timestampHeader: tsHeader,
      signatureHeader: sigHeader,
      idempotencyHeader: String(payloadObj.idempotencyKey),
      dedupeNamespace,
    });

    res.status(result.status).json({
      ok: result.ok,
      scenario,
      usedEnvSecret,
      secretRef: resolved.validRef || undefined,
      reasonCode: result.reasonCode,
      error: result.error,
      idempotencyKey: result.idempotencyKey,
      record: result.record,
      rawPreview: result.rawPreview,
    });
  });

  app.post('/api/alerts/deliver', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再发送或重试告警通知' });
      return;
    }
    const body = req.body as {
      alertId?: unknown;
      ruleName?: unknown;
      severity?: unknown;
      message?: unknown;
      actualValue?: unknown;
      thresholdValue?: unknown;
      webhookUrl?: unknown;
      webhookSecretRef?: unknown;
      mode?: unknown;
      simulate?: unknown;
      simulateOutcome?: unknown;
      deliveryId?: unknown;
    };
    const alertId = typeof body?.alertId === 'string' ? sanitizeIncomingId(body.alertId) : `al_${Date.now()}`;
    const mode = body?.mode === 'manual_retry' || body?.mode === 'simulation' ? body.mode : 'auto';
    const deliveryId = resolveStableDeliveryId(body?.deliveryId, () =>
      mode === 'manual_retry'
        ? `dlv_${sanitizeIncomingId(alertId).slice(0, 48)}_retry`
        : `dlv_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
    );
    const startMs = Date.now();

    // Deterministic simulation path for safe acceptance testing without external traffic
    if (body?.simulate === true || mode === 'simulation') {
      const shouldFail = body?.simulateOutcome === 'fail';
      await new Promise((resolve) => setTimeout(resolve, 60));
      const durationMs = Date.now() - startMs;
      if (shouldFail) {
        res.status(502).json({
          ok: false,
          deliveryId,
          attempts: 3,
          httpStatus: 503,
          durationMs,
          targetHost: 'webhook-drill.local',
          errorMessage: '模拟目标端点返回 503，已按指数退避重试 3 次后仍失败，可手动点击重试。',
        });
        return;
      }
      res.json({
        ok: true,
        deliveryId,
        attempts: body?.simulateOutcome === 'retry_success' ? 2 : 1,
        httpStatus: 200,
        durationMs,
        targetHost: 'webhook-drill.local',
      });
      return;
    }

    // P1-05: Real outbound webhook delivery and HMAC signing require env-whitelisted admin.
    if (!session.isEnvWhitelistedAdmin) {
      res.status(403).json({
        ok: false,
        deliveryId,
        attempts: 0,
        durationMs: Date.now() - startMs,
        targetHost: 'restricted',
        errorMessage: '仅服务端管理员白名单账号可执行真实外部告警投递与密钥签名',
      });
      return;
    }

    const rawUrl = typeof body?.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    if (!rawUrl || rawUrl.length > 500) {
      res.status(400).json({
        ok: false,
        deliveryId,
        attempts: 0,
        durationMs: Date.now() - startMs,
        targetHost: 'unconfigured',
        errorMessage: '规则未配置外部 Webhook 目标 URL',
      });
      return;
    }

    let safeTarget: Awaited<ReturnType<typeof assertSafeExternalUrl>>;
    try {
      safeTarget = await assertSafeExternalUrl(rawUrl);
    } catch (err) {
      res.status(400).json({
        ok: false,
        deliveryId,
        attempts: 0,
        durationMs: Date.now() - startMs,
        targetHost: 'blocked',
        errorMessage: err instanceof Error ? err.message : '目标 URL 未通过安全校验',
      });
      return;
    }

    const targetHost = safeTarget.hostname.slice(0, 120);
    const rawSecretRef = body?.webhookSecretRef;
    let signingSecret: string | null = null;
    if (typeof rawSecretRef === 'string' && rawSecretRef.trim().length > 0) {
      const fromAlertPrefix = resolveRestrictedSecret('ALERT_WEBHOOK_', rawSecretRef);
      const fromWebhookPrefix = resolveRestrictedSecret('WEBHOOK_SECRET_', rawSecretRef);
      if (!fromAlertPrefix.validRef) {
        res.status(400).json({
          ok: false,
          deliveryId,
          attempts: 0,
          durationMs: Date.now() - startMs,
          targetHost,
          errorMessage: 'webhookSecretRef 仅允许 2-40 位大写字母、数字或下划线',
        });
        return;
      }
      signingSecret = fromAlertPrefix.value || fromWebhookPrefix.value;
      if (!signingSecret) {
        res.status(503).json({
          ok: false,
          deliveryId,
          attempts: 0,
          durationMs: Date.now() - startMs,
          targetHost,
          errorMessage: `服务端未配置签名密钥 ${fromAlertPrefix.envName} 或 ${fromWebhookPrefix.envName}`,
        });
        return;
      }
    }

    const outboundPayload = Buffer.from(
      JSON.stringify({
        alertId,
        ruleName: typeof body?.ruleName === 'string' ? body.ruleName.slice(0, 80) : '告警事件',
        severity: typeof body?.severity === 'string' ? body.severity.slice(0, 16) : 'warning',
        message: typeof body?.message === 'string' ? body.message.slice(0, 300) : '',
        actualValue: Number.isFinite(Number(body?.actualValue)) ? Number(body.actualValue) : null,
        thresholdValue: Number.isFinite(Number(body?.thresholdValue)) ? Number(body.thresholdValue) : null,
        sentAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const tsHeader = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Shulan-Timestamp': tsHeader,
      'X-Shulan-Delivery-Id': deliveryId,
    };
    if (signingSecret) {
      headers['X-Shulan-Signature'] = `sha256=${computeWebhookSignature(signingSecret, tsHeader, outboundPayload)}`;
    }

    const MAX_ATTEMPTS = 3;
    let lastHttpStatus = 0;
    let lastError = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const resp = await pinnedHttpRequest({
          target: safeTarget,
          method: 'POST',
          headers,
          body: outboundPayload,
          timeoutMs: 4500,
          maxBytes: 64 * 1024,
          allowTruncate: true,
        });
        lastHttpStatus = resp.status;
        if (resp.status >= 300 && resp.status < 400) {
          lastError = '安全策略禁止跟随外部重定向';
          break;
        }
        if (resp.status >= 200 && resp.status < 300) {
          res.json({
            ok: true,
            deliveryId,
            attempts: attempt,
            httpStatus: resp.status,
            durationMs: Date.now() - startMs,
            targetHost,
          });
          return;
        }
        lastError = `目标接口返回状态 ${resp.status}`;
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          break;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : '网络请求超时或失败';
      }
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attempt - 1)));
      }
    }

    res.status(502).json({
      ok: false,
      deliveryId,
      attempts: MAX_ATTEMPTS,
      httpStatus: lastHttpStatus || 0,
      durationMs: Date.now() - startMs,
      targetHost,
      errorMessage: lastError.slice(0, 280) || '外发通知失败',
    });
  });

  // Zero-dependency STORE ZIP builder for Windows Explorer-compatible desktop .exe build kit
  function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[i] = c >>> 0;
    }
    const crc32 = (buf: Buffer): number => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i += 1) {
        c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      }
      return (c ^ 0xffffffff) >>> 0;
    };

    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.name, 'utf8');
      const crc = crc32(entry.data);
      const size = entry.data.length;

      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4); // version needed
      localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
      localHeader.writeUInt16LE(0, 8); // STORE (no compression)
      localHeader.writeUInt16LE(0, 10);
      localHeader.writeUInt16LE(0, 12);
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(size, 18);
      localHeader.writeUInt32LE(size, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);

      localParts.push(localHeader, nameBuf, entry.data);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(20, 4);
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(0x0800, 8);
      centralHeader.writeUInt16LE(0, 10);
      centralHeader.writeUInt16LE(0, 12);
      centralHeader.writeUInt16LE(0, 14);
      centralHeader.writeUInt32LE(crc, 16);
      centralHeader.writeUInt32LE(size, 20);
      centralHeader.writeUInt32LE(size, 24);
      centralHeader.writeUInt16LE(nameBuf.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(0, 38);
      centralHeader.writeUInt32LE(offset, 42);

      centralParts.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + size;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralDir, eocd]);
  }

  app.get('/api/download/desktop-kit', apiRateLimiter, (_req: Request, res: Response) => {
    const rootDir = process.cwd();
    const kitFiles: Array<{ rel: string; zipName: string }> = [
      { rel: 'electron/package.json', zipName: 'package.json' },
      { rel: 'electron/main.cjs', zipName: 'main.cjs' },
      { rel: 'electron/preload.cjs', zipName: 'preload.cjs' },
      { rel: 'electron/app-config.json', zipName: 'app-config.json' },
      { rel: 'electron/build-exe.bat', zipName: 'build-exe.bat' },
      { rel: 'electron/build-exe.ps1', zipName: 'build-exe.ps1' },
      { rel: 'electron/README.md', zipName: 'README.md' },
      { rel: 'electron/INSTALL.md', zipName: 'INSTALL.md' },
      { rel: 'electron/icon.png', zipName: 'icon.png' },
      { rel: 'public/icon.svg', zipName: 'icon.svg' },
      { rel: '.github/workflows/build-windows-exe.yml', zipName: 'ci/build-windows-exe.yml' },
    ];
    const entries: Array<{ name: string; data: Buffer }> = [];
    for (const item of kitFiles) {
      const fullPath = path.resolve(rootDir, item.rel);
      if (fs.existsSync(fullPath)) {
        entries.push({ name: item.zipName, data: fs.readFileSync(fullPath) });
      }
    }
    if (entries.length === 0) {
      res.status(404).json({ error: 'Desktop kit files not found' });
      return;
    }
    const zipBuf = buildZipBuffer(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="ShuLanAnalytics-Desktop-Build-Kit.zip"',
    );
    res.setHeader('Content-Length', String(zipBuf.length));
    res.send(zipBuf);
  });

  app.get('/api/download/android-kit', apiRateLimiter, (_req: Request, res: Response) => {
    const rootDir = process.cwd();
    const kitFiles: Array<{ rel: string; zipName: string }> = [
      { rel: 'android-kit/package.json', zipName: 'package.json' },
      { rel: 'android-kit/app-config.json', zipName: 'app-config.json' },
      { rel: 'android-kit/capacitor.config.json', zipName: 'capacitor.config.json' },
      { rel: 'android-kit/icon.png', zipName: 'icon.png' },
      { rel: 'android-kit/build-apk.sh', zipName: 'build-apk.sh' },
      { rel: 'android-kit/build-apk.ps1', zipName: 'build-apk.ps1' },
      { rel: 'android-kit/build-apk.bat', zipName: 'build-apk.bat' },
      { rel: 'android-kit/gradle-china-mirror.init.gradle', zipName: 'gradle-china-mirror.init.gradle' },
      { rel: 'android-kit/keystore.properties.example', zipName: 'keystore.properties.example' },
      { rel: 'android-kit/README.md', zipName: 'README.md' },
      { rel: 'android-kit/INSTALL.md', zipName: 'INSTALL.md' },
      { rel: 'android-kit/scripts/prepare-android.mjs', zipName: 'scripts/prepare-android.mjs' },
      { rel: 'android-kit/www/index.html', zipName: 'www/index.html' },
      { rel: 'android-kit/www/offline.html', zipName: 'www/offline.html' },
      { rel: '.github/workflows/build-android-apk.yml', zipName: 'ci/build-android-apk.yml' },
    ];
    const entries: Array<{ name: string; data: Buffer }> = [];
    for (const item of kitFiles) {
      const fullPath = path.resolve(rootDir, item.rel);
      if (fs.existsSync(fullPath)) {
        entries.push({ name: item.zipName, data: fs.readFileSync(fullPath) });
      }
    }
    if (entries.length === 0) {
      res.status(404).json({ error: 'Android kit files not found' });
      return;
    }
    const zipBuf = buildZipBuffer(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="ShuLanAnalytics-Android-Build-Kit.zip"',
    );
    res.setHeader('Content-Length', String(zipBuf.length));
    res.send(zipBuf);
  });

  const diagnosisRateMap = new Map<string, { windowStart: number; count: number }>();
  const DIAGNOSIS_RATE_WINDOW_MS = 60_000;
  const DIAGNOSIS_RATE_LIMIT = 12;
  let cachedGenAiClient: GoogleGenAI | null = null;
  let cachedGenAiKey = '';

  function getGenAiClient(): GoogleGenAI | null {
    const key = (process.env.GEMINI_API_KEY || '').trim();
    if (!key) return null;
    if (!cachedGenAiClient || cachedGenAiKey !== key) {
      cachedGenAiKey = key;
      cachedGenAiClient = new GoogleGenAI({
        apiKey: key,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
    }
    return cachedGenAiClient;
  }

  function formatDiagnosisUpstreamError(err: unknown): { status: number; message: string } {
    const raw = err instanceof Error ? err.message : String(err || '未知错误');
    const lower = raw.toLowerCase();
    if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
      return { status: 403, message: '智能推理密钥无效或权限不足，请在设置面板检查后重试。' };
    }
    if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
      return { status: 429, message: '当前推理请求已达到配额上限，请稍后再试。' };
    }
    if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('abort')) {
      return { status: 504, message: '智能诊断分析超时，请稍后重试。' };
    }
    return { status: 502, message: '智能诊断服务暂时不可用，请稍后重试。' };
  }

  app.post('/api/alerts/diagnose', apiRateLimiter, async (req: Request, res: Response) => {
    const session = await verifyRequestAuth(req);
    if (!session) {
      res.status(401).json({ error: '请先登录后再发起智能根因诊断' });
      return;
    }

    const nowMs = Date.now();
    const rate = diagnosisRateMap.get(session.uid);
    if (!rate || nowMs - rate.windowStart >= DIAGNOSIS_RATE_WINDOW_MS) {
      diagnosisRateMap.set(session.uid, { windowStart: nowMs, count: 1 });
    } else if (rate.count >= DIAGNOSIS_RATE_LIMIT) {
      res.status(429).json({ error: '诊断请求过于频繁，请一分钟后重试' });
      return;
    } else {
      rate.count += 1;
    }
    if (diagnosisRateMap.size > 500) {
      for (const [uid, entry] of diagnosisRateMap.entries()) {
        if (nowMs - entry.windowStart >= DIAGNOSIS_RATE_WINDOW_MS) {
          diagnosisRateMap.delete(uid);
        }
      }
    }

    const validated = sanitizeAiDiagnosisPayload(req.body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const payload = validated.data;
    const { maxTier } = await resolveRequestSessionTier(
      req,
      session,
      (req.body as { workspaceId?: unknown } | undefined)?.workspaceId,
    );
    if (ADMIN_FIELD_KEYS.has(payload.metricKey)) {
      res.status(403).json({ error: '受限敏感字段无法提交至智能诊断分析' });
      return;
    }
    if (ANALYST_FIELD_KEYS.has(payload.metricKey) && maxTier === 'public') {
      res.status(403).json({ error: '当前账号权限不足以诊断该经营敏感指标' });
      return;
    }
    const safeCorrelated = payload.correlatedMetrics.filter((m) => {
      if (ADMIN_FIELD_KEYS.has(m.key)) return false;
      if (ANALYST_FIELD_KEYS.has(m.key) && maxTier === 'public') return false;
      return true;
    });

    const ai = getGenAiClient();
    if (!ai) {
      res.status(503).json({
        error: '服务端尚未配置智能推理密钥，请联系管理员在运行环境中补充后重试。',
      });
      return;
    }

    const systemInstruction = [
      '你是企业级统计数据分析平台「数澜分析」的资深异常根因诊断专家。',
      '请严格依据提供的脱敏聚合统计数据与时间序列曲线点位进行分析，使用简体中文输出严谨、可验证的结构化 JSON。',
      '严禁编造输入数据中未出现的维度名称、指标名称或具体数值；若样本量偏少，必须如实给出低置信度并在 confidenceReason 中说明。',
      '输出约束：',
      '- summary：一句话核心根因总结（<= 160 字）',
      '- volatilityInsight：结合时间序列点位解读波动形态，如突刺、阶跃抬升、持续漂移或周期抖动（<= 180 字）',
      '- confidence：只能是 high / medium / low',
      '- confidenceReason：置信度依据（<= 120 字）',
      '- keyDimensions：最多 4 项，按影响程度降序；dimensionValue 必须精确匹配输入中的区域或品类名称，便于前端联动高亮曲线点位',
      '- correlatedDrivers：最多 4 项，说明关联指标协同变化及因果假设；metricKey 与 metricLabel 必须匹配输入',
      '- actionItems：最多 4 项，按优先级给出可立即执行的排查与处置建议',
    ].join('\n');

    const promptPayload = {
      alert: {
        ruleName: payload.ruleName,
        sourceName: payload.sourceName,
        metricKey: payload.metricKey,
        metricLabel: payload.metricLabel,
        metricUnit: payload.metricUnit || '',
        severity: payload.severity,
        actualValue: payload.actualValue,
        thresholdValue: payload.thresholdValue,
        incidentType: payload.incidentType,
        occurrenceCount: payload.occurrenceCount,
        dimensionKey: payload.dimensionKey,
        dimensionValue: payload.dimensionValue,
      },
      summaryStats: {
        baselineWindowCount: payload.baselineWindowCount,
        anomalyWindowCount: payload.anomalyWindowCount,
        baselineMean: payload.baselineMean,
        anomalyValue: payload.anomalyValue,
        totalDelta: payload.totalDelta,
        totalDeltaPct: payload.totalDeltaPct,
        isolatedFieldCount: payload.isolatedFieldCount,
      },
      regionBreakdown: payload.regionBreakdown,
      categoryBreakdown: payload.categoryBreakdown,
      correlatedMetrics: safeCorrelated,
      timeSeries: payload.seriesPoints.map((pt) => ({
        t: pt.label,
        v: pt.value,
        r: pt.region,
        c: pt.category,
        anom: pt.isAnomaly ? 1 : 0,
        win: pt.inAnomalyWindow ? 1 : 0,
      })),
    };

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: `请基于以下告警异常与时序波动快照输出根因诊断 JSON：\n${JSON.stringify(promptPayload)}`,
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              volatilityInsight: { type: 'string' },
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              confidenceReason: { type: 'string' },
              keyDimensions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    dimensionType: { type: 'string', enum: ['region', 'category', 'overall'] },
                    dimensionValue: { type: 'string' },
                    direction: { type: 'string', enum: ['up', 'down', 'flat'] },
                    impactSummary: { type: 'string' },
                  },
                  required: ['dimensionType', 'dimensionValue', 'direction', 'impactSummary'],
                },
              },
              correlatedDrivers: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    metricKey: { type: 'string' },
                    metricLabel: { type: 'string' },
                    direction: { type: 'string', enum: ['up', 'down', 'flat'] },
                    hypothesis: { type: 'string' },
                  },
                  required: ['metricKey', 'metricLabel', 'direction', 'hypothesis'],
                },
              },
              actionItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    priority: { type: 'string', enum: ['high', 'medium', 'low'] },
                    title: { type: 'string' },
                    detail: { type: 'string' },
                  },
                  required: ['priority', 'title', 'detail'],
                },
              },
            },
            required: [
              'summary',
              'volatilityInsight',
              'confidence',
              'confidenceReason',
              'keyDimensions',
              'correlatedDrivers',
              'actionItems',
            ],
          },
        },
      });

      const rawText = (interaction.output_text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: '智能诊断未返回有效内容，请稍后重试。' });
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: '智能诊断返回格式解析失败，请点击重新分析。' });
        return;
      }

      const rawName =
        typeof req.body?.actorName === 'string' && req.body.actorName.trim()
          ? req.body.actorName.trim().slice(0, 80)
          : session.email.split('@')[0] || '成员';

      const normalized = normalizeAiDiagnosisResult(parsedJson, {
        sampleCount: payload.seriesPoints.length || payload.baselineWindowCount + payload.anomalyWindowCount,
        generatedAt: new Date().toISOString(),
        generatedBy: session.uid,
        generatedByName: rawName,
      });

      if (!normalized) {
        res.status(502).json({ error: '智能诊断结果缺少必要结论字段，请重试。' });
        return;
      }

      res.json({ ok: true, diagnosis: normalized });
    } catch (err) {
      const mapped = formatDiagnosisUpstreamError(err);
      console.error('[alerts/diagnose] upstream error:', err instanceof Error ? err.message : err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // HMR is disabled in this preview environment; prevent @vite/client from opening
    // failing WebSocket connections (wss://.../ or :24678) while keeping all client exports intact.
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patched = result.code.replace(
          /const transport = normalizeModuleRunnerTransport\([\s\S]*?\}\)\(\)\);/,
          'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });',
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/assets/*', (_req: Request, res: Response) => {
      res.status(404).type('text/plain').send('Asset not found');
    });
    app.get('*', apiRateLimiter, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

createApp()
  .then((app) => {
    app.listen(PORT, HOST, () => {
      console.log(`Server listening on http://${HOST}:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
