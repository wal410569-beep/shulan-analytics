import type {
  AlertDimensionKey,
  AttributionContributionItem,
  CorrelatedMetricShift,
  DataRecord,
  FieldDefinition,
  RootCauseAttribution,
} from '../types';
import { evaluateZScore, extractMetricValues, extractValidNumbers, formatExactNumber } from './stats';
import { clamp } from './format.ts';

const CORRELATED_HINTS: Record<string, string[]> = {
  revenue: ['orders', 'conversionRate', 'refundRate', 'avgOrderValue'],
  orders: ['revenue', 'conversionRate', 'refundRate', 'avgOrderValue'],
  refundRate: ['orders', 'revenue', 'conversionRate', 'avgOrderValue'],
  conversionRate: ['orders', 'revenue', 'refundRate'],
  latencyP99: ['errorRate', 'qps', 'cpuPct', 'memoryPct'],
  errorRate: ['latencyP99', 'qps', 'cpuPct', 'memoryPct'],
  dau: ['newSignups', 'retentionRate', 'churnRate', 'arpu'],
  churnRate: ['dau', 'retentionRate', 'newSignups', 'arpu'],
};

function meanOf(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function safePct(delta: number, baseline: number): number | null {
  if (!Number.isFinite(baseline) || Math.abs(baseline) <= 1e-9) return null;
  return Number(((delta / Math.abs(baseline)) * 100).toFixed(1));
}

function buildDimensionBreakdown(
  baseline: DataRecord[],
  anomaly: DataRecord[],
  dimKey: 'region' | 'category',
  metric: string,
  totalDelta: number,
): AttributionContributionItem[] {
  const keys = new Set<string>();
  baseline.forEach((r) => keys.add(String(r[dimKey] ?? '未知').trim() || '未知'));
  anomaly.forEach((r) => keys.add(String(r[dimKey] ?? '未知').trim() || '未知'));

  const zeroTotal = Math.abs(totalDelta) <= 1e-9;
  const items: AttributionContributionItem[] = [];

  keys.forEach((val) => {
    const baseVals = extractValidNumbers(
      extractMetricValues(
        baseline.filter((r) => (String(r[dimKey] ?? '未知').trim() || '未知') === val),
        metric,
      ),
    ).valid;
    const anomVals = extractValidNumbers(
      extractMetricValues(
        anomaly.filter((r) => (String(r[dimKey] ?? '未知').trim() || '未知') === val),
        metric,
      ),
    ).valid;
    if (baseVals.length === 0 && anomVals.length === 0) return;

    const baseMean = meanOf(baseVals);
    const anomMean = anomVals.length > 0 ? meanOf(anomVals) : baseMean;
    const delta = anomMean - baseMean;
    const contributionPct = zeroTotal
      ? null
      : Number(((delta / totalDelta) * 100).toFixed(1));

    items.push({
      dimensionValue: val,
      baselineValue: Number(baseMean.toFixed(2)),
      anomalyValue: Number(anomMean.toFixed(2)),
      delta: Number(delta.toFixed(2)),
      deltaPct: safePct(delta, baseMean),
      contributionPct,
      sampleCount: anomVals.length + baseVals.length,
    });
  });

  // Sort by aligned contribution when totalDelta is non-zero, otherwise by absolute delta
  return items
    .sort((a, b) => {
      if (!zeroTotal) {
        const scoreA = totalDelta >= 0 ? a.delta : -a.delta;
        const scoreB = totalDelta >= 0 ? b.delta : -b.delta;
        return scoreB - scoreA;
      }
      return Math.abs(b.delta) - Math.abs(a.delta);
    })
    .slice(0, 6);
}

export function computeRootCauseAttribution(params: {
  records: DataRecord[];
  fields: FieldDefinition[];
  maskedFields: string[];
  targetMetric: string;
  focusDimensionKey?: AlertDimensionKey;
  focusDimensionValue?: string;
  anomalyWindowSize?: number;
}): RootCauseAttribution {
  const { records, fields, maskedFields, targetMetric } = params;
  const fieldMap = new Map(fields.map((f) => [f.key, f]));
  const metricLabel = fieldMap.get(targetMetric)?.label || targetMetric;

  const sorted = [...records].sort((a, b) => {
    const ta = Date.parse(a.timestamp);
    const tb = Date.parse(b.timestamp);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
    return a.timestamp < b.timestamp ? -1 : 1;
  });

  const isolatedSensitiveFields = fields
    .filter((f) => maskedFields.includes(f.key))
    .map((f) => f.label || f.key);

  const requestedAnomSize = clamp(params.anomalyWindowSize ?? clamp(Math.floor(sorted.length * 0.2), 1, 4), 1, 8);
  const splitIdx = Math.max(0, sorted.length - requestedAnomSize);
  const baseline = sorted.slice(0, splitIdx);
  const anomaly = sorted.slice(splitIdx);

  const baseVals = extractValidNumbers(extractMetricValues(baseline, targetMetric)).valid;
  const anomVals = extractValidNumbers(extractMetricValues(anomaly, targetMetric)).valid;
  const baselineMean = meanOf(baseVals);
  const anomalyValue = anomVals.length > 0 ? meanOf(anomVals) : baselineMean;
  const totalDelta = anomalyValue - baselineMean;
  const totalDeltaPct = safePct(totalDelta, baselineMean);
  const zeroTotalDelta = Math.abs(totalDelta) <= 1e-9;
  const insufficientHistory = baseVals.length < 3 || anomVals.length < 1;

  const regionBreakdown = buildDimensionBreakdown(baseline, anomaly, 'region', targetMetric, totalDelta);
  const categoryBreakdown = buildDimensionBreakdown(baseline, anomaly, 'category', targetMetric, totalDelta);

  // Co-moving correlated metrics strictly respecting maskedFields / tier isolation
  const hinted = CORRELATED_HINTS[targetMetric] || [];
  const candidateKeys = Array.from(
    new Set([
      ...hinted,
      ...fields.filter((f) => f.isNumeric && f.key !== targetMetric).map((f) => f.key),
    ]),
  ).filter((key) => {
    if (key === targetMetric) return false;
    if (maskedFields.includes(key)) return false;
    return fieldMap.has(key);
  });

  const correlatedMetrics: CorrelatedMetricShift[] = [];
  candidateKeys.slice(0, 5).forEach((key) => {
    const f = fieldMap.get(key);
    if (!f) return;
    const bVals = extractValidNumbers(extractMetricValues(baseline, key)).valid;
    const aVals = extractValidNumbers(extractMetricValues(anomaly, key)).valid;
    if (bVals.length === 0 || aVals.length === 0) return;
    const bMean = meanOf(bVals);
    const aMean = meanOf(aVals);
    const d = aMean - bMean;
    const zEval = evaluateZScore(aMean, bVals, { stdDevMode: 'sample', zThreshold: 1.5 });
    const dir: CorrelatedMetricShift['direction'] =
      Math.abs(d) <= 1e-9 ? 'flat' : d > 0 ? 'up' : 'down';
    const notable = zEval.isAnomaly || zEval.isStepChange || (Math.abs(safePct(d, bMean) ?? 0) >= 8);

    correlatedMetrics.push({
      key,
      label: f.label,
      unit: f.unit,
      baselineMean: Number(bMean.toFixed(2)),
      anomalyValue: Number(aMean.toFixed(2)),
      delta: Number(d.toFixed(2)),
      deltaPct: safePct(d, bMean),
      zScore: zEval.zScore !== null ? Number(zEval.zScore.toFixed(2)) : null,
      direction: dir,
      isNotable: notable,
    });
  });

  const summaryPoints: string[] = [];
  if (insufficientHistory) {
    summaryPoints.push(
      `当前有效历史基线样本偏少（基线 ${baseVals.length} 条，异常窗 ${anomVals.length} 条），拆解结论仅供参考。`,
    );
  } else {
    const trendWord = zeroTotalDelta ? '持平' : totalDelta > 0 ? '上升' : '下降';
    const pctText = totalDeltaPct !== null ? `（${totalDeltaPct > 0 ? '+' : ''}${totalDeltaPct}%）` : '';
    summaryPoints.push(
      `指标「${metricLabel}」异常窗均值 ${formatExactNumber(anomalyValue)}，较基线均值 ${formatExactNumber(baselineMean)} ${trendWord} ${formatExactNumber(Math.abs(totalDelta))}${pctText}。`,
    );
  }

  const topRegion = regionBreakdown[0];
  if (topRegion && !zeroTotalDelta && topRegion.contributionPct !== null) {
    summaryPoints.push(
      `区域维度中「${topRegion.dimensionValue}」变动最显著（Δ ${topRegion.delta > 0 ? '+' : ''}${formatExactNumber(topRegion.delta)}，贡献占比 ${topRegion.contributionPct}%）。`,
    );
  } else if (topRegion) {
    summaryPoints.push(
      `区域维度中「${topRegion.dimensionValue}」波动幅度最大（Δ ${topRegion.delta > 0 ? '+' : ''}${formatExactNumber(topRegion.delta)}）。`,
    );
  }

  const topCategory = categoryBreakdown[0];
  if (topCategory && !zeroTotalDelta && topCategory.contributionPct !== null) {
    summaryPoints.push(
      `品类/模块维度中「${topCategory.dimensionValue}」影响居首（Δ ${topCategory.delta > 0 ? '+' : ''}${formatExactNumber(topCategory.delta)}，贡献占比 ${topCategory.contributionPct}%）。`,
    );
  }

  const notableCorrelated = correlatedMetrics.filter((m) => m.isNotable).slice(0, 2);
  if (notableCorrelated.length > 0) {
    const desc = notableCorrelated
      .map((m) => {
        const unit = m.unit === '%' ? 'pp' : m.unit || '';
        return `${m.label}${m.direction === 'up' ? '上升' : '下降'} ${m.delta > 0 ? '+' : ''}${formatExactNumber(m.delta)}${unit}`;
      })
      .join('，');
    summaryPoints.push(`同期观察到联动变化：${desc}。`);
  }

  if (isolatedSensitiveFields.length > 0) {
    summaryPoints.push(
      `已按当前数据权限隔离敏感指标（${isolatedSensitiveFields.join('、')}），未纳入本次归因计算。`,
    );
  }

  return {
    metric: targetMetric,
    metricLabel,
    baselineWindowCount: baseVals.length,
    anomalyWindowCount: anomVals.length,
    baselineMean: Number(baselineMean.toFixed(2)),
    anomalyValue: Number(anomalyValue.toFixed(2)),
    totalDelta: Number(totalDelta.toFixed(2)),
    totalDeltaPct,
    zeroTotalDelta,
    insufficientHistory,
    isolatedSensitiveFields,
    regionBreakdown,
    categoryBreakdown,
    correlatedMetrics,
    summaryPoints: summaryPoints.slice(0, 4),
    computedAt: new Date().toISOString(),
  };
}
