import {
  ADMIN_ONLY_FIELDS,
  ANALYST_ONLY_FIELDS,
  type DataRecord,
  type FieldDefinition,
  type MetricRollupRecord,
  type QuarantineItemRecord,
  type QuarantineReasonCode,
  type RetentionDays,
} from '../types';
import { sanitizeId } from './stats';
import { clamp } from './format.ts';

const SENSITIVE_KEYS = new Set<string>([...ANALYST_ONLY_FIELDS, ...ADMIN_ONLY_FIELDS]);
const SENSITIVE_KEYS_LOWER = new Set<string>(
  Array.from(SENSITIVE_KEYS).map((k) => k.toLowerCase()),
);
const CREDENTIAL_KEY_RE = /^(password|passwd|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|access[-_]?token|refresh[-_]?token)$/i;
const PERCENTAGE_KEYS = new Set(['conversionRate', 'refundRate', 'errorRate', 'cpuPct', 'memoryPct', 'retentionRate', 'churnRate']);

function isSensitivePreviewKey(key: string): boolean {
  return SENSITIVE_KEYS_LOWER.has(key.toLowerCase()) || CREDENTIAL_KEY_RE.test(key);
}

function redactPreviewValue(value: unknown, depth: number): unknown {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactPreviewValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  Object.entries(value as Record<string, unknown>).forEach(([k, v]) => {
    out[k] = isSensitivePreviewKey(k) ? '[REDACTED]' : redactPreviewValue(v, depth + 1);
  });
  return out;
}

const RAW_TEXT_REDACT_RE =
  /("(?:revenue|avgOrderValue|arpu|customerTag|password|passwd|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|access[-_]?token|refresh[-_]?token)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?|true|false|null)/gi;

export function redactSensitivePreview(rawPayload: unknown, maxLen = 950): string {
  try {
    if (typeof rawPayload === 'string') {
      const trimmed = rawPayload.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          return JSON.stringify(redactPreviewValue(parsed, 0)).slice(0, maxLen);
        } catch {
          return rawPayload.replace(RAW_TEXT_REDACT_RE, '$1"[REDACTED]"').slice(0, maxLen);
        }
      }
      return rawPayload.replace(RAW_TEXT_REDACT_RE, '$1"[REDACTED]"').slice(0, maxLen);
    }
    return JSON.stringify(redactPreviewValue(rawPayload, 0)).slice(0, maxLen);
  } catch {
    return String(rawPayload).replace(RAW_TEXT_REDACT_RE, '$1"[REDACTED]"').slice(0, maxLen);
  }
}

export function sanitizeSecretRef(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 40);
}

export function computeBackoffMs(consecutiveFailures: number): number {
  const steps = [5_000, 15_000, 45_000, 135_000, 300_000];
  const idx = clamp(consecutiveFailures - 1, 0, steps.length - 1);
  return steps[idx];
}

function computeRecordFingerprint(sourceId: string, record: Partial<DataRecord>): string {
  if (typeof record.idempotencyKey === 'string' && record.idempotencyKey.trim().length > 0) {
    return sanitizeId(`${sourceId}_${record.idempotencyKey.trim()}`).slice(0, 120);
  }
  const metricSig = Object.keys(record)
    .filter((k) => !['id', 'idempotencyKey', 'expiresAt', 'customerTag'].includes(k))
    .sort()
    .map((k) => `${k}:${String(record[k] ?? '')}`)
    .join('|');
  // Lightweight deterministic FNV-1a hash suitable for browser dedupe indexing
  let hash = 2166136261;
  const input = `${sourceId}|${metricSig}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fp_${(hash >>> 0).toString(16)}`;
}

function makeQuarantineItem(
  sourceId: string,
  sourceName: string,
  reasonCode: QuarantineReasonCode,
  reasonMessage: string,
  rawPayload: unknown,
  retentionDays: RetentionDays = 30,
  localOnly = true,
): QuarantineItemRecord {
  const now = Date.now();
  const safePreview = redactSensitivePreview(rawPayload, 950);
  return {
    itemId: sanitizeId(`qr_${now}_${Math.floor(Math.random() * 100000)}`),
    sourceId: sanitizeId(sourceId),
    sourceName: sourceName.slice(0, 80),
    reasonCode,
    reasonMessage: reasonMessage.slice(0, 300),
    rawPreview: safePreview,
    status: 'pending',
    expiresAt: new Date(now + Math.min(retentionDays, 30) * 86_400_000).toISOString(),
    createdAt: new Date(now).toISOString(),
    localOnly,
  };
}

export function validateAndDedupeRecords(
  sourceId: string,
  sourceName: string,
  rawRecords: DataRecord[],
  seenFingerprints: Set<string>,
  retentionDays: RetentionDays = 30,
  localOnly = true,
): {
  accepted: DataRecord[];
  dedupedCount: number;
  quarantined: QuarantineItemRecord[];
} {
  const accepted: DataRecord[] = [];
  const quarantined: QuarantineItemRecord[] = [];
  let dedupedCount = 0;
  const expiresAtIso = new Date(Date.now() + retentionDays * 86_400_000).toISOString();

  rawRecords.forEach((raw) => {
    if (!raw || typeof raw !== 'object') {
      quarantined.push(
        makeQuarantineItem(sourceId, sourceName, 'INVALID_SCHEMA', '记录格式不是有效对象', raw, retentionDays, localOnly),
      );
      return;
    }

    const ts = raw.timestamp ? Date.parse(String(raw.timestamp)) : NaN;
    if (!raw.timestamp || Number.isNaN(ts)) {
      quarantined.push(
        makeQuarantineItem(sourceId, sourceName, 'MISSING_TIMESTAMP', '缺少可解析的时间戳字段 timestamp', raw, retentionDays, localOnly),
      );
      return;
    }

    let invalidField: { code: QuarantineReasonCode; msg: string } | null = null;
    Object.entries(raw).forEach(([k, v]) => {
      if (invalidField || ['id', 'timestamp', 'label', 'region', 'category', 'customerTag', 'anomalyMetric', 'idempotencyKey', 'expiresAt', 'isAnomaly'].includes(k)) {
        return;
      }
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) {
          invalidField = { code: 'INVALID_NUMBER', msg: `字段 ${k} 包含非有限数值（NaN/Infinity）` };
        } else if (PERCENTAGE_KEYS.has(k) && (v < 0 || v > 100)) {
          invalidField = { code: 'OUT_OF_RANGE', msg: `百分比字段 ${k} 越界（${v}，应在 0~100 之间）` };
        } else if (v < 0 && !k.toLowerCase().includes('delta')) {
          invalidField = { code: 'OUT_OF_RANGE', msg: `指标字段 ${k} 不允许为负数（${v}）` };
        }
      }
    });

    if (invalidField) {
      const f = invalidField as { code: QuarantineReasonCode; msg: string };
      quarantined.push(makeQuarantineItem(sourceId, sourceName, f.code, f.msg, raw, retentionDays, localOnly));
      return;
    }

    const fp = computeRecordFingerprint(sourceId, raw);
    if (seenFingerprints.has(fp)) {
      dedupedCount += 1;
      return;
    }
    seenFingerprints.add(fp);

    accepted.push({
      ...raw,
      id: sanitizeId(raw.id || `${sourceId}_${fp}`),
      idempotencyKey: raw.idempotencyKey || fp,
      expiresAt: expiresAtIso,
    });
  });

  return { accepted, dedupedCount, quarantined };
}

export function computePublicRollups(
  sourceId: string,
  records: DataRecord[],
  fields: FieldDefinition[],
  granularity: 'minute' | 'hour' = 'minute',
  retentionDays: RetentionDays = 90,
): MetricRollupRecord[] {
  const safeSrc = sanitizeId(sourceId);
  const publicNumeric = fields.filter((f) => f.isNumeric && !SENSITIVE_KEYS.has(f.key));
  const groups = new Map<string, { rows: DataRecord[]; metric: string }>();

  records.forEach((rec) => {
    const dt = new Date(rec.timestamp);
    const key = Number.isNaN(dt.getTime())
      ? new Date().toISOString().slice(0, granularity === 'hour' ? 13 : 16)
      : dt.toISOString().slice(0, granularity === 'hour' ? 13 : 16);
    publicNumeric.forEach((f) => {
      const val = rec[f.key];
      if (typeof val !== 'number' || !Number.isFinite(val)) return;
      const mapKey = `${key}|${f.key}`;
      const existing = groups.get(mapKey);
      if (existing) {
        existing.rows.push(rec);
      } else {
        groups.set(mapKey, { rows: [rec], metric: f.key });
      }
    });
  });

  const expiresAt = new Date(Date.now() + retentionDays * 86_400_000).toISOString();
  const nowIso = new Date().toISOString();
  const out: MetricRollupRecord[] = [];

  groups.forEach(({ rows, metric }, mapKey) => {
    const [bucketKey] = mapKey.split('|');
    const values = rows.map((r) => Number(r[metric])).filter(Number.isFinite);
    if (values.length === 0) return;
    const sum = values.reduce((a, b) => a + b, 0);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const mean = sum / values.length;
    const anomalyCount = rows.filter((r) => r.isAnomaly).length;
    const bucketId = sanitizeId(`rl_${safeSrc}_${granularity}_${bucketKey.replace(/[^0-9]/g, '')}_${metric}`);
    out.push({
      bucketId,
      sourceId: safeSrc,
      granularity,
      bucketKey,
      metric,
      count: values.length,
      sum: Number(sum.toFixed(2)),
      min: Number(min.toFixed(2)),
      max: Number(max.toFixed(2)),
      mean: Number(mean.toFixed(2)),
      anomalyCount,
      expiresAt,
      updatedAt: nowIso,
    });
  });

  return out.slice(-30);
}

export function exportColdArchiveNdjson(
  sourceName: string,
  records: DataRecord[],
  rollups: MetricRollupRecord[],
): void {
  const lines = [
    JSON.stringify({
      _type: 'archive_manifest',
      sourceName,
      exportedAt: new Date().toISOString(),
      recordCount: records.length,
      rollupCount: rollups.length,
      targetAdapters: ['Cloud Storage (NDJSON)', 'BigQuery Load Job', 'PostgreSQL COPY'],
    }),
    ...records.map((r) => JSON.stringify({ _type: 'hot_record', ...r })),
    ...rollups.map((b) => JSON.stringify({ _type: 'metric_rollup', ...b })),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'application/x-ndjson;charset=utf-8;' });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${sourceName}_cold_archive_${stamp}.ndjson`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
