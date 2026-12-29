import type {
  AiDiagnosisActionItem,
  AiDiagnosisConfidence,
  AiDiagnosisCorrelatedDriver,
  AiDiagnosisDirection,
  AiDiagnosisKeyDimension,
  AiDiagnosisPriority,
  AiDiagnosisRequestPayload,
  AiDiagnosisSeriesPoint,
  AiRootCauseDiagnosis,
  AlertDimensionKey,
  AlertEventRecord,
  AlertIncidentType,
  AlertSeverity,
  AttributionContributionItem,
  CorrelatedMetricShift,
  DataRecord,
  FieldDefinition,
  RootCauseAttribution,
} from '../types';
import { clamp, clampInt, formatDateTime } from './format.ts';

export const AI_DIAGNOSIS_LIMITS = {
  summary: 360,
  volatilityInsight: 320,
  confidenceReason: 220,
  dimensionValue: 80,
  impactSummary: 180,
  metricKey: 60,
  metricLabel: 60,
  hypothesis: 200,
  actionTitle: 80,
  actionDetail: 200,
  maxListItems: 4,
  maxBreakdownItems: 6,
  maxCorrelatedItems: 5,
  maxSeriesPoints: 40,
  generatedBy: 128,
  generatedByName: 80,
  generatedAt: 64,
} as const;

export const AI_CONFIDENCE_LABELS: Record<AiDiagnosisConfidence, string> = {
  high: '高置信度',
  medium: '中置信度',
  low: '低置信度',
};

export const AI_PRIORITY_LABELS: Record<AiDiagnosisPriority, string> = {
  high: '高优先',
  medium: '中优先',
  low: '低优先',
};

const VALID_SEVERITIES = new Set<AlertSeverity>(['critical', 'warning', 'info']);
const VALID_DIRECTIONS = new Set<AiDiagnosisDirection>(['up', 'down', 'flat']);
const VALID_CONFIDENCE = new Set<AiDiagnosisConfidence>(['high', 'medium', 'low']);
const VALID_PRIORITY = new Set<AiDiagnosisPriority>(['high', 'medium', 'low']);
const VALID_DIM_TYPES = new Set<'region' | 'category' | 'overall'>(['region', 'category', 'overall']);
const VALID_ALERT_DIMS = new Set<AlertDimensionKey>(['none', 'region', 'category']);
const ALWAYS_ISOLATED_FIELDS = new Set(['customerTag', 'password', 'secret', 'token', 'apiKey']);

function clampStr(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function finiteOr(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? Number(num.toFixed(4)) : fallback;
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
}

function safeTimestampSort(records: DataRecord[]): DataRecord[] {
  return [...records].sort((a, b) => {
    const ta = Date.parse(a.timestamp);
    const tb = Date.parse(b.timestamp);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
    return a.timestamp < b.timestamp ? -1 : 1;
  });
}

export function buildDiagnosisSeriesPoints(params: {
  records: DataRecord[];
  metricKey: string;
  maskedFields: string[];
  anomalyWindowCount: number;
  maxPoints?: number;
}): AiDiagnosisSeriesPoint[] {
  const { records, metricKey, maskedFields, anomalyWindowCount } = params;
  if (maskedFields.includes(metricKey) || ALWAYS_ISOLATED_FIELDS.has(metricKey)) {
    return [];
  }
  const maxPoints = clamp(params.maxPoints ?? 36, 8, AI_DIAGNOSIS_LIMITS.maxSeriesPoints);
  const sorted = safeTimestampSort(records).slice(-maxPoints);
  const anomStart = Math.max(0, sorted.length - Math.max(1, anomalyWindowCount));

  const points: AiDiagnosisSeriesPoint[] = [];
  sorted.forEach((rec, idx) => {
    const rawVal = rec[metricKey];
    const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (!Number.isFinite(numVal)) return;
    points.push({
      label: clampStr(rec.label || rec.timestamp, 28, `#${idx + 1}`),
      timestamp: clampStr(rec.timestamp, 40),
      value: Number(numVal.toFixed(2)),
      region: clampStr(rec.region, 40, '未知'),
      category: clampStr(rec.category, 60, '未知'),
      isAnomaly: Boolean(rec.isAnomaly) && (!rec.anomalyMetric || rec.anomalyMetric === metricKey),
      inAnomalyWindow: idx >= anomStart,
    });
  });
  return points;
}

export function buildDiagnosisRequestPayload(params: {
  alert: AlertEventRecord;
  attribution: RootCauseAttribution;
  records: DataRecord[];
  fields: FieldDefinition[];
  maskedFields: string[];
}): AiDiagnosisRequestPayload {
  const { alert, attribution, records, fields, maskedFields } = params;
  const blocked = new Set([...maskedFields, ...ALWAYS_ISOLATED_FIELDS]);
  const fieldMap = new Map(fields.map((f) => [f.key, f]));
  const metricDef = fieldMap.get(alert.metric);

  const safeCorrelated = attribution.correlatedMetrics.filter(
    (m) => !blocked.has(m.key) && m.key !== alert.metric,
  );

  const seriesPoints = buildDiagnosisSeriesPoints({
    records,
    metricKey: alert.metric,
    maskedFields: Array.from(blocked),
    anomalyWindowCount: Math.max(1, attribution.anomalyWindowCount),
  });

  const isTargetMasked = blocked.has(alert.metric);

  return {
    alertId: clampStr(alert.id, 128),
    ruleName: clampStr(alert.ruleName, 80, '未命名规则'),
    sourceName: clampStr(alert.sourceName, 80, '数据源'),
    metricKey: clampStr(alert.metric, 60),
    metricLabel: clampStr(metricDef?.label || attribution.metricLabel || alert.metric, 60),
    metricUnit: metricDef?.unit ? clampStr(metricDef.unit, 16) : undefined,
    severity: VALID_SEVERITIES.has(alert.severity) ? alert.severity : 'warning',
    actualValue: finiteOr(alert.actualValue, 0),
    thresholdValue: finiteOr(alert.thresholdValue, 0),
    incidentType: alert.incidentType === 'sustained' ? 'sustained' : 'single',
    occurrenceCount: clampInt(alert.occurrenceCount ?? 1, 1, 100000),
    dimensionKey: alert.dimensionKey && VALID_ALERT_DIMS.has(alert.dimensionKey) ? alert.dimensionKey : 'none',
    dimensionValue: clampStr(alert.dimensionValue, 80, 'ALL'),
    baselineWindowCount: isTargetMasked ? 0 : Math.max(0, Math.round(attribution.baselineWindowCount)),
    anomalyWindowCount: isTargetMasked ? 0 : Math.max(0, Math.round(attribution.anomalyWindowCount)),
    baselineMean: isTargetMasked ? 0 : finiteOr(attribution.baselineMean, 0),
    anomalyValue: isTargetMasked ? 0 : finiteOr(attribution.anomalyValue, 0),
    totalDelta: isTargetMasked ? 0 : finiteOr(attribution.totalDelta, 0),
    totalDeltaPct: isTargetMasked ? null : finiteOrNull(attribution.totalDeltaPct),
    regionBreakdown: isTargetMasked ? [] : attribution.regionBreakdown.slice(0, AI_DIAGNOSIS_LIMITS.maxBreakdownItems),
    categoryBreakdown: isTargetMasked ? [] : attribution.categoryBreakdown.slice(0, AI_DIAGNOSIS_LIMITS.maxBreakdownItems),
    correlatedMetrics: safeCorrelated.slice(0, AI_DIAGNOSIS_LIMITS.maxCorrelatedItems),
    seriesPoints,
    isolatedFieldCount: attribution.isolatedSensitiveFields.length,
  };
}

function sanitizeBreakdownItem(raw: unknown): AttributionContributionItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const dimensionValue = clampStr(item.dimensionValue, AI_DIAGNOSIS_LIMITS.dimensionValue);
  if (!dimensionValue) return null;
  return {
    dimensionValue,
    baselineValue: finiteOr(item.baselineValue, 0),
    anomalyValue: finiteOr(item.anomalyValue, 0),
    delta: finiteOr(item.delta, 0),
    deltaPct: finiteOrNull(item.deltaPct),
    contributionPct: finiteOrNull(item.contributionPct),
    sampleCount: clampInt(finiteOr(item.sampleCount, 0), 0, 100000),
  };
}

function sanitizeCorrelatedItem(raw: unknown): CorrelatedMetricShift | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const key = clampStr(item.key, AI_DIAGNOSIS_LIMITS.metricKey);
  if (!key || ALWAYS_ISOLATED_FIELDS.has(key)) return null;
  const dirRaw = typeof item.direction === 'string' ? item.direction : 'flat';
  const direction: AiDiagnosisDirection = VALID_DIRECTIONS.has(dirRaw as AiDiagnosisDirection)
    ? (dirRaw as AiDiagnosisDirection)
    : 'flat';
  return {
    key,
    label: clampStr(item.label, AI_DIAGNOSIS_LIMITS.metricLabel, key),
    unit: typeof item.unit === 'string' ? clampStr(item.unit, 16) : undefined,
    baselineMean: finiteOr(item.baselineMean, 0),
    anomalyValue: finiteOr(item.anomalyValue, 0),
    delta: finiteOr(item.delta, 0),
    deltaPct: finiteOrNull(item.deltaPct),
    zScore: finiteOrNull(item.zScore),
    direction,
    isNotable: Boolean(item.isNotable),
  };
}

function sanitizeSeriesPoint(raw: unknown): AiDiagnosisSeriesPoint | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const value = Number(item.value);
  if (!Number.isFinite(value)) return null;
  return {
    label: clampStr(item.label, 28, '点位'),
    timestamp: clampStr(item.timestamp, 40),
    value: Number(value.toFixed(2)),
    region: clampStr(item.region, 40, '未知'),
    category: clampStr(item.category, 60, '未知'),
    isAnomaly: Boolean(item.isAnomaly),
    inAnomalyWindow: Boolean(item.inAnomalyWindow),
  };
}

export function sanitizeAiDiagnosisPayload(
  raw: unknown,
): { ok: true; data: AiDiagnosisRequestPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '诊断请求体格式无效' };
  }
  const obj = raw as Record<string, unknown>;
  const alertId = clampStr(obj.alertId, 128);
  const metricKey = clampStr(obj.metricKey, AI_DIAGNOSIS_LIMITS.metricKey);
  const metricLabel = clampStr(obj.metricLabel, AI_DIAGNOSIS_LIMITS.metricLabel, metricKey);
  const ruleName = clampStr(obj.ruleName, 80);

  if (!alertId || !metricKey || !ruleName) {
    return { ok: false, error: '缺少必填告警标识、规则名称或目标指标' };
  }
  if (ALWAYS_ISOLATED_FIELDS.has(metricKey)) {
    return { ok: false, error: '该字段受数据隔离策略保护，无法发送至智能诊断服务' };
  }

  const severityRaw = typeof obj.severity === 'string' ? obj.severity : 'warning';
  const severity: AlertSeverity = VALID_SEVERITIES.has(severityRaw as AlertSeverity)
    ? (severityRaw as AlertSeverity)
    : 'warning';
  const incidentType: AlertIncidentType = obj.incidentType === 'sustained' ? 'sustained' : 'single';
  const dimRaw = typeof obj.dimensionKey === 'string' ? obj.dimensionKey : 'none';
  const dimensionKey: AlertDimensionKey = VALID_ALERT_DIMS.has(dimRaw as AlertDimensionKey)
    ? (dimRaw as AlertDimensionKey)
    : 'none';

  const regionBreakdown = Array.isArray(obj.regionBreakdown)
    ? obj.regionBreakdown
        .slice(0, AI_DIAGNOSIS_LIMITS.maxBreakdownItems)
        .map(sanitizeBreakdownItem)
        .filter((item): item is AttributionContributionItem => item !== null)
    : [];

  const categoryBreakdown = Array.isArray(obj.categoryBreakdown)
    ? obj.categoryBreakdown
        .slice(0, AI_DIAGNOSIS_LIMITS.maxBreakdownItems)
        .map(sanitizeBreakdownItem)
        .filter((item): item is AttributionContributionItem => item !== null)
    : [];

  const correlatedMetrics = Array.isArray(obj.correlatedMetrics)
    ? obj.correlatedMetrics
        .slice(0, AI_DIAGNOSIS_LIMITS.maxCorrelatedItems)
        .map(sanitizeCorrelatedItem)
        .filter((item): item is CorrelatedMetricShift => item !== null)
    : [];

  const seriesPoints = Array.isArray(obj.seriesPoints)
    ? obj.seriesPoints
        .slice(-AI_DIAGNOSIS_LIMITS.maxSeriesPoints)
        .map(sanitizeSeriesPoint)
        .filter((item): item is AiDiagnosisSeriesPoint => item !== null)
    : [];

  return {
    ok: true,
    data: {
      alertId,
      ruleName,
      sourceName: clampStr(obj.sourceName, 80, '数据源'),
      metricKey,
      metricLabel,
      metricUnit: typeof obj.metricUnit === 'string' ? clampStr(obj.metricUnit, 16) : undefined,
      severity,
      actualValue: finiteOr(obj.actualValue, 0),
      thresholdValue: finiteOr(obj.thresholdValue, 0),
      incidentType,
      occurrenceCount: clampInt(finiteOr(obj.occurrenceCount, 1), 1, 100000),
      dimensionKey,
      dimensionValue: clampStr(obj.dimensionValue, 80, 'ALL'),
      baselineWindowCount: clampInt(finiteOr(obj.baselineWindowCount, 0), 0, 10000),
      anomalyWindowCount: clampInt(finiteOr(obj.anomalyWindowCount, 0), 0, 1000),
      baselineMean: finiteOr(obj.baselineMean, 0),
      anomalyValue: finiteOr(obj.anomalyValue, 0),
      totalDelta: finiteOr(obj.totalDelta, 0),
      totalDeltaPct: finiteOrNull(obj.totalDeltaPct),
      regionBreakdown,
      categoryBreakdown,
      correlatedMetrics,
      seriesPoints,
      isolatedFieldCount: clampInt(finiteOr(obj.isolatedFieldCount, 0), 0, 100),
    },
  };
}

export function normalizeAiDiagnosisResult(
  raw: unknown,
  meta: {
    sampleCount: number;
    generatedAt: string;
    generatedBy: string;
    generatedByName: string;
  },
): AiRootCauseDiagnosis | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const summary = clampStr(obj.summary, AI_DIAGNOSIS_LIMITS.summary);
  const volatilityInsight = clampStr(obj.volatilityInsight, AI_DIAGNOSIS_LIMITS.volatilityInsight);
  if (!summary || !volatilityInsight) return null;

  const confRaw = typeof obj.confidence === 'string' ? obj.confidence.toLowerCase() : 'medium';
  const confidence: AiDiagnosisConfidence = VALID_CONFIDENCE.has(confRaw as AiDiagnosisConfidence)
    ? (confRaw as AiDiagnosisConfidence)
    : 'medium';

  const confidenceReason = clampStr(
    obj.confidenceReason,
    AI_DIAGNOSIS_LIMITS.confidenceReason,
    '依据当前时间序列样本量与维度波动分布推导。',
  );

  const keyDimensions: AiDiagnosisKeyDimension[] = Array.isArray(obj.keyDimensions)
    ? obj.keyDimensions
        .slice(0, AI_DIAGNOSIS_LIMITS.maxListItems)
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
          const r = item as Record<string, unknown>;
          const dtRaw = typeof r.dimensionType === 'string' ? r.dimensionType : 'overall';
          const dimensionType = VALID_DIM_TYPES.has(dtRaw as 'region' | 'category' | 'overall')
            ? (dtRaw as 'region' | 'category' | 'overall')
            : 'overall';
          const dimensionValue = clampStr(r.dimensionValue, AI_DIAGNOSIS_LIMITS.dimensionValue);
          const impactSummary = clampStr(r.impactSummary, AI_DIAGNOSIS_LIMITS.impactSummary);
          const dirRaw = typeof r.direction === 'string' ? r.direction : 'flat';
          const direction: AiDiagnosisDirection = VALID_DIRECTIONS.has(dirRaw as AiDiagnosisDirection)
            ? (dirRaw as AiDiagnosisDirection)
            : 'flat';
          if (!dimensionValue || !impactSummary) return null;
          return { dimensionType, dimensionValue, direction, impactSummary };
        })
        .filter((x): x is AiDiagnosisKeyDimension => x !== null)
    : [];

  const correlatedDrivers: AiDiagnosisCorrelatedDriver[] = Array.isArray(obj.correlatedDrivers)
    ? obj.correlatedDrivers
        .slice(0, AI_DIAGNOSIS_LIMITS.maxListItems)
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
          const r = item as Record<string, unknown>;
          const metricKey = clampStr(r.metricKey, AI_DIAGNOSIS_LIMITS.metricKey);
          const metricLabel = clampStr(r.metricLabel, AI_DIAGNOSIS_LIMITS.metricLabel, metricKey);
          const hypothesis = clampStr(r.hypothesis, AI_DIAGNOSIS_LIMITS.hypothesis);
          const dirRaw = typeof r.direction === 'string' ? r.direction : 'flat';
          const direction: AiDiagnosisDirection = VALID_DIRECTIONS.has(dirRaw as AiDiagnosisDirection)
            ? (dirRaw as AiDiagnosisDirection)
            : 'flat';
          if (!metricLabel || !hypothesis) return null;
          return {
            metricKey: metricKey || metricLabel,
            metricLabel,
            direction,
            hypothesis,
          };
        })
        .filter((x): x is AiDiagnosisCorrelatedDriver => x !== null)
    : [];

  const actionItems: AiDiagnosisActionItem[] = Array.isArray(obj.actionItems)
    ? obj.actionItems
        .slice(0, AI_DIAGNOSIS_LIMITS.maxListItems)
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
          const r = item as Record<string, unknown>;
          const prioRaw = typeof r.priority === 'string' ? r.priority.toLowerCase() : 'medium';
          const priority: AiDiagnosisPriority = VALID_PRIORITY.has(prioRaw as AiDiagnosisPriority)
            ? (prioRaw as AiDiagnosisPriority)
            : 'medium';
          const title = clampStr(r.title, AI_DIAGNOSIS_LIMITS.actionTitle);
          const detail = clampStr(r.detail, AI_DIAGNOSIS_LIMITS.actionDetail);
          if (!title || !detail) return null;
          return { priority, title, detail };
        })
        .filter((x): x is AiDiagnosisActionItem => x !== null)
    : [];

  return {
    summary,
    volatilityInsight,
    confidence,
    confidenceReason,
    keyDimensions,
    correlatedDrivers,
    actionItems,
    sampleCount: clampInt(finiteOr(meta.sampleCount, 0), 0, 100000),
    generatedAt: clampStr(meta.generatedAt, AI_DIAGNOSIS_LIMITS.generatedAt, new Date().toISOString()),
    generatedBy: clampStr(meta.generatedBy, AI_DIAGNOSIS_LIMITS.generatedBy, 'system'),
    generatedByName: clampStr(meta.generatedByName, AI_DIAGNOSIS_LIMITS.generatedByName, '成员'),
  };
}

export function formatDiagnosisMarkdown(params: {
  alert: AlertEventRecord;
  attribution: RootCauseAttribution | null;
  diagnosis: AiRootCauseDiagnosis;
}): string {
  const { alert, attribution, diagnosis } = params;
  const lines: string[] = [
    `# 异常根因诊断报告：${alert.ruleName}`,
    '',
    `- **数据源**：${alert.sourceName}`,
    `- **监控指标**：${attribution?.metricLabel || alert.metric}`,
    `- **实测值 / 阈值**：${alert.actualValue} / ${alert.thresholdValue}`,
    `- **维度范围**：${alert.dimensionValue && alert.dimensionValue !== 'ALL' ? alert.dimensionValue : '全局汇总'}`,
    `- **置信度**：${AI_CONFIDENCE_LABELS[diagnosis.confidence]}（${diagnosis.confidenceReason}）`,
    `- **生成时间**：${formatDateTime(diagnosis.generatedAt)}（${diagnosis.generatedByName}，样本 ${diagnosis.sampleCount} 条）`,
    '',
    '## 核心结论',
    diagnosis.summary,
    '',
    '## 时序波动形态解读',
    diagnosis.volatilityInsight,
  ];

  if (diagnosis.keyDimensions.length > 0) {
    lines.push('', '## 关键维度归因');
    diagnosis.keyDimensions.forEach((d, idx) => {
      const dimLabel = d.dimensionType === 'region' ? '区域' : d.dimensionType === 'category' ? '品类/模块' : '整体';
      const dirLabel = d.direction === 'up' ? '上升' : d.direction === 'down' ? '下降' : '持平';
      lines.push(`${idx + 1}. **[${dimLabel}] ${d.dimensionValue}**（${dirLabel}）：${d.impactSummary}`);
    });
  }

  if (diagnosis.correlatedDrivers.length > 0) {
    lines.push('', '## 关联指标联动假设');
    diagnosis.correlatedDrivers.forEach((m, idx) => {
      const dirLabel = m.direction === 'up' ? '上升' : m.direction === 'down' ? '下降' : '平稳';
      lines.push(`${idx + 1}. **${m.metricLabel}**（${dirLabel}）：${m.hypothesis}`);
    });
  }

  if (diagnosis.actionItems.length > 0) {
    lines.push('', '## 排查与处置建议');
    diagnosis.actionItems.forEach((a, idx) => {
      lines.push(`${idx + 1}. [${AI_PRIORITY_LABELS[a.priority]}] **${a.title}**：${a.detail}`);
    });
  }

  if (attribution && attribution.summaryPoints.length > 0) {
    lines.push('', '## 确定性统计摘要');
    attribution.summaryPoints.forEach((pt) => {
      lines.push(`- ${pt}`);
    });
  }

  return lines.join('\n');
}
