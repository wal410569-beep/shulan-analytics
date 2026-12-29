import type { User } from 'firebase/auth';
import type {
  AuthHeaderType,
  DataRecord,
  DataTier,
  FieldDefinition,
  QuarantineReasonCode,
  ServerAuthSession,
} from '../types';

async function getAuthHeaders(user: User): Promise<Record<string, string>> {
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

export async function fetchServerSession(
  user: User,
  workspaceId?: string,
): Promise<ServerAuthSession | null> {
  try {
    const headers = await getAuthHeaders(user);
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    const res = await fetch(`/api/auth/session${qs}`, { method: 'GET', headers });
    if (!res.ok) return null;
    return (await res.json()) as ServerAuthSession;
  } catch {
    return null;
  }
}

export async function exportViaServer(
  user: User,
  payload: {
    format: 'csv' | 'json' | 'md';
    sourceName: string;
    records: DataRecord[];
    fields: FieldDefinition[];
    maskedFields: string[];
    requestedTier: DataTier;
    workspaceId?: string;
  },
): Promise<{ tierApplied: string; droppedFields: string[] }> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/data/export', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...payload,
      records: payload.records.slice(-200),
      fields: payload.fields.map((f) => ({
        key: f.key,
        label: f.label,
        isNumeric: f.isNumeric,
      })),
    }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || '服务端安全导出失败');
  }
  const tierApplied = res.headers.get('X-Data-Tier') || 'public';
  const droppedRaw = res.headers.get('X-Dropped-Fields') || '';
  const droppedFields = droppedRaw ? droppedRaw.split(',').filter(Boolean) : [];
  const blob = await res.blob();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${payload.sourceName}_${stamp}.${payload.format}`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { tierApplied, droppedFields };
}

export type WebhookTestScenario =
  | 'valid'
  | 'duplicate'
  | 'invalid_payload'
  | 'invalid_signature'
  | 'expired_timestamp';

export async function proxyExternalSourceOnServer(
  user: User,
  url: string,
  options?: {
    secretRef?: string;
    authHeaderType?: AuthHeaderType;
    cursor?: string;
    workspaceId?: string;
  },
): Promise<{
  contentType: string;
  body: string;
  secretInjected?: boolean;
  nextCursor?: string;
}> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/sources/proxy', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      url,
      secretRef: options?.secretRef || undefined,
      authHeaderType: options?.authHeaderType || 'none',
      cursor: options?.cursor || undefined,
      workspaceId: options?.workspaceId || undefined,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    contentType?: string;
    body?: string;
    secretInjected?: boolean;
    nextCursor?: string;
    error?: string;
  };
  if (!res.ok || !data.body) {
    throw new Error(data.error || '服务端代理请求失败');
  }
  return {
    contentType: data.contentType || 'text/plain',
    body: data.body,
    secretInjected: Boolean(data.secretInjected),
    nextCursor: data.nextCursor,
  };
}

export async function runWebhookTestOnServer(
  user: User,
  payload: {
    sourceId: string;
    secretRef?: string;
    scenario: WebhookTestScenario;
  },
): Promise<{
  ok: boolean;
  status: number;
  usedEnvSecret: boolean;
  reasonCode?: QuarantineReasonCode;
  error?: string;
  idempotencyKey?: string;
  record?: DataRecord;
  rawPreview?: string;
}> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/ingest/webhook-test', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    usedEnvSecret?: boolean;
    reasonCode?: QuarantineReasonCode;
    error?: string;
    idempotencyKey?: string;
    record?: DataRecord;
    rawPreview?: string;
  };
  return {
    ok: Boolean(res.ok && data.ok),
    status: res.status,
    usedEnvSecret: Boolean(data.usedEnvSecret),
    reasonCode: data.reasonCode,
    error: data.error,
    idempotencyKey: data.idempotencyKey,
    record: data.record,
    rawPreview: data.rawPreview,
  };
}

export async function deliverAlertWebhookOnServer(
  user: User,
  payload: {
    alertId: string;
    ruleName: string;
    severity: string;
    message: string;
    actualValue: number;
    thresholdValue: number;
    webhookUrl?: string;
    webhookSecretRef?: string;
    mode: 'auto' | 'manual_retry' | 'simulation';
    simulate?: boolean;
    simulateOutcome?: 'success' | 'retry_success' | 'fail';
    deliveryId?: string;
  },
): Promise<{
  ok: boolean;
  deliveryId: string;
  attempts: number;
  httpStatus?: number;
  durationMs: number;
  targetHost: string;
  errorMessage?: string;
}> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/alerts/deliver', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    deliveryId?: string;
    attempts?: number;
    httpStatus?: number;
    durationMs?: number;
    targetHost?: string;
    errorMessage?: string;
    error?: string;
  };
  return {
    ok: Boolean(res.ok && data.ok),
    deliveryId: data.deliveryId || `dlv_${Date.now()}`,
    attempts: Number(data.attempts ?? 1),
    httpStatus: typeof data.httpStatus === 'number' ? data.httpStatus : res.status,
    durationMs: Number(data.durationMs ?? 0),
    targetHost: data.targetHost || 'unknown',
    errorMessage: data.errorMessage || data.error,
  };
}

export async function fetchOpsMetrics(user: User): Promise<import('../types').OpsMetricsSnapshot> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/ops/metrics', { method: 'GET', headers });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || '无法读取运行监控指标');
  }
  return (await res.json()) as import('../types').OpsMetricsSnapshot;
}

export interface DbSourceRequestPayload {
  dialect: import('../types').DbDialect;
  dbHost: string;
  dbPort: number;
  dbName: string;
  dbUser: string;
  secretRef: string;
  dbSslMode: import('../types').DbSslMode;
  dbCaRef?: string;
  dbTimeoutMs: number;
  dbMaxRows: number;
  querySql?: string;
}

export async function checkDbSourceHealthOnServer(
  user: User,
  payload: DbSourceRequestPayload,
): Promise<import('../types').DbHealthCheckResult> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/sources/db/health', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<import('../types').DbHealthCheckResult> & {
    error?: string;
  };
  if (typeof data.status === 'string' && typeof data.message === 'string') {
    return data as import('../types').DbHealthCheckResult;
  }
  if (!res.ok) {
    throw new Error(data.error || '数据库连接健康检查失败');
  }
  throw new Error('健康检查返回格式异常');
}

export async function previewDbSourceOnServer(
  user: User,
  payload: DbSourceRequestPayload,
): Promise<import('../types').DbPreviewResult> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/sources/db/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<import('../types').DbPreviewResult> & {
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || '数据库只读抽样预览失败');
  }
  return data as import('../types').DbPreviewResult;
}

export async function diagnoseAlertRootCauseOnServer(
  user: User,
  payload: import('../types').AiDiagnosisRequestPayload & {
    actorName?: string;
    workspaceId?: string;
  },
): Promise<import('../types').AiRootCauseDiagnosis> {
  const headers = await getAuthHeaders(user);
  const res = await fetch('/api/alerts/diagnose', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    diagnosis?: import('../types').AiRootCauseDiagnosis;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.diagnosis) {
    throw new Error(data.error || '智能根因诊断请求失败');
  }
  return data.diagnosis;
}
