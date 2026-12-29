import {
  CHART_PALETTE,
  type DataRecord,
  type FieldDefinition,
  type ForecastPoint,
  type KMeansClusterSummary,
  type KMeansResult,
  type LinearRegressionForecast,
  type StatisticalSummary,
  type StatsWindowMode,
  type StdDevMode,
  type TimeSeriesReconcileResult,
  type ZScoreEvaluation,
} from '../types';
import { clamp } from './format.ts';
import { computePercentileR7, extractValidNumbers } from './sharedPrimitives.ts';

export { computePercentileR7, extractValidNumbers };

const CLUSTER_PALETTE = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#0891B2'];

export const MIN_SUMMARY_SAMPLES = 2;
export const MIN_ZSCORE_SAMPLES = 5;
export const MIN_REGRESSION_SAMPLES = 5;
const STDDEV_EPSILON = 1e-9;

interface SummaryOptions {
  zThreshold?: number;
  stdDevMode?: StdDevMode;
  minSampleSize?: number;
  excludeOutliers?: boolean;
}

interface ZScoreOptions {
  zThreshold?: number;
  stdDevMode?: StdDevMode;
  minSamples?: number;
}

export function extractMetricValues(records: DataRecord[], key: string): unknown[] {
  if (!key) return [];
  return records.map((r) => r[key]);
}

function computeVariance(values: number[], mean: number, mode: StdDevMode): number {
  const n = values.length;
  if (mode === 'sample') {
    if (n < 2) return 0;
    return values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / (n - 1);
  }
  if (n === 0) return 0;
  return values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n;
}

/**
 * Tukey IQR fence (Q1 - 1.5*IQR, Q3 + 1.5*IQR) for optional outlier-trimmed mean/stats.
 * Requires >= 4 observations and non-zero IQR.
 */
function filterIqrOutliers(valid: number[]): {
  kept: number[];
  excludedCount: number;
} {
  if (valid.length < 4) {
    return { kept: valid, excludedCount: 0 };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const q1 = computePercentileR7(sorted, 0.25);
  const q3 = computePercentileR7(sorted, 0.75);
  const iqr = q3 - q1;
  if (iqr <= STDDEV_EPSILON) {
    return { kept: valid, excludedCount: 0 };
  }
  const lower = q1 - 1.5 * iqr;
  const upper = q3 + 1.5 * iqr;
  const kept = valid.filter((v) => v >= lower && v <= upper);
  if (kept.length === 0) {
    return { kept: valid, excludedCount: 0 };
  }
  return { kept, excludedCount: valid.length - kept.length };
}

export function computeSummary(
  values: unknown[],
  optionsOrThreshold: number | SummaryOptions = 2.2,
): StatisticalSummary {
  const opts: SummaryOptions =
    typeof optionsOrThreshold === 'number'
      ? { zThreshold: optionsOrThreshold }
      : optionsOrThreshold;
  const zThreshold = opts.zThreshold ?? 2.2;
  const stdDevMode: StdDevMode = opts.stdDevMode ?? 'sample';
  const minSampleSize = opts.minSampleSize ?? MIN_SUMMARY_SAMPLES;
  const excludeOutliers = Boolean(opts.excludeOutliers);

  const { valid: rawValid, ignoredCount } = extractValidNumbers(values);
  if (rawValid.length === 0) {
    return {
      count: 0,
      validCount: 0,
      ignoredCount,
      excludedOutlierCount: 0,
      mean: 0,
      median: 0,
      stdDev: 0,
      stdDevMode,
      percentileMethod: 'r7_linear',
      min: 0,
      max: 0,
      p95: 0,
      anomalyCount: 0,
      latest: 0,
      deltaPct: 0,
      zeroStdDev: false,
      insufficientSamples: true,
      minSampleSize,
      statusNote: '无有效数值样本（已忽略空值与非法值）',
    };
  }

  const iqrResult = excludeOutliers
    ? filterIqrOutliers(rawValid)
    : { kept: rawValid, excludedCount: 0 };
  const active = iqrResult.kept;
  const sorted = [...active].sort((a, b) => a - b);
  const count = active.length;
  const sum = active.reduce((acc, v) => acc + v, 0);
  const mean = sum / count;
  const median = computePercentileR7(sorted, 0.5);
  const variance = computeVariance(active, mean, stdDevMode);
  const stdDev = Math.sqrt(variance);
  const min = sorted[0];
  const max = sorted[count - 1];
  const p95 = computePercentileR7(sorted, 0.95);

  const insufficientSamples = count < minSampleSize;
  const zeroStdDev = !insufficientSamples && stdDev <= STDDEV_EPSILON;

  // Anomaly count is always computed against the un-trimmed rawValid series
  // using a guarded Z-Score rule (no division by zero, requires >= MIN_ZSCORE_SAMPLES)
  const rawSorted = [...rawValid].sort((a, b) => a - b);
  const rawMean = rawValid.reduce((acc, v) => acc + v, 0) / rawValid.length;
  const rawStd = Math.sqrt(computeVariance(rawValid, rawMean, stdDevMode));
  const anomalyCount =
    rawValid.length >= MIN_ZSCORE_SAMPLES && rawStd > STDDEV_EPSILON
      ? rawValid.filter((v) => Math.abs((v - rawMean) / rawStd) >= zThreshold).length
      : rawValid.length >= MIN_ZSCORE_SAMPLES && rawStd <= STDDEV_EPSILON
        ? 0
        : rawSorted.length > 0
          ? 0
          : 0;

  const latest = rawValid[rawValid.length - 1];
  const prev = rawValid.length > 1 ? rawValid[rawValid.length - 2] : latest;
  const deltaPct = Math.abs(prev) > STDDEV_EPSILON ? ((latest - prev) / Math.abs(prev)) * 100 : 0;

  let statusNote: string | undefined;
  if (insufficientSamples) {
    statusNote = `有效样本不足（${count} < ${minSampleSize}），标准差已保护为 0`;
  } else if (zeroStdDev) {
    statusNote = '恒定序列（σ = 0），Z-Score 已切换为阶跃突变保护';
  }

  return {
    count,
    validCount: rawValid.length,
    ignoredCount,
    excludedOutlierCount: iqrResult.excludedCount,
    mean,
    median,
    stdDev,
    stdDevMode,
    percentileMethod: 'r7_linear',
    min,
    max,
    p95,
    anomalyCount,
    latest,
    deltaPct,
    zeroStdDev,
    insufficientSamples,
    minSampleSize,
    statusNote,
  };
}

/**
 * Guarded Z-Score evaluation with:
 * - Strict finite value filtering
 * - Minimum valid sample count (default 5)
 * - Sample stdDev (n - 1) default
 * - Zero-stdDev protection distinguishing identical values vs sudden step changes
 */
export function evaluateZScore(
  value: unknown,
  history: unknown[],
  options: ZScoreOptions = {},
): ZScoreEvaluation {
  const zThreshold = options.zThreshold ?? 2.2;
  const stdDevMode: StdDevMode = options.stdDevMode ?? 'sample';
  const minSamples = options.minSamples ?? MIN_ZSCORE_SAMPLES;

  const { valid: targetList } = extractValidNumbers([value]);
  if (targetList.length === 0) {
    return {
      status: 'invalid_input',
      zScore: null,
      isAnomaly: false,
      isStepChange: false,
      sampleCount: 0,
      mean: null,
      stdDev: null,
      reason: '当前观测值缺失或不是有限数值，已跳过 Z-Score 检测',
    };
  }
  const target = targetList[0];

  const { valid } = extractValidNumbers(history);
  if (valid.length < minSamples) {
    return {
      status: 'insufficient_samples',
      zScore: null,
      isAnomaly: false,
      isStepChange: false,
      sampleCount: valid.length,
      mean: valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : null,
      stdDev: null,
      reason: `有效历史样本不足（${valid.length} < ${minSamples}），暂不触发 Z-Score 告警`,
    };
  }

  const mean = valid.reduce((acc, v) => acc + v, 0) / valid.length;
  const variance = computeVariance(valid, mean, stdDevMode);
  const stdDev = Math.sqrt(variance);

  if (stdDev <= STDDEV_EPSILON) {
    const diff = Math.abs(target - mean);
    const isStepChange = diff > STDDEV_EPSILON;
    return {
      status: 'zero_stddev',
      zScore: isStepChange ? null : 0,
      isAnomaly: isStepChange,
      isStepChange,
      sampleCount: valid.length,
      mean,
      stdDev: 0,
      reason: isStepChange
        ? `历史样本恒定（σ=0，μ=${mean.toFixed(2)}），当前值 ${target} 发生阶跃变化，避免除零并标记异常`
        : `历史样本恒定（σ=0，μ=${mean.toFixed(2)}），当前值与均值一致（Z=0）`,
    };
  }

  const z = (target - mean) / stdDev;
  const isAnomaly = Math.abs(z) >= zThreshold;
  return {
    status: 'ok',
    zScore: z,
    isAnomaly,
    isStepChange: false,
    sampleCount: valid.length,
    mean,
    stdDev,
    reason: `Z = ${z.toFixed(2)}σ（${stdDevMode === 'sample' ? '样本标准差 n-1' : '总体标准差 n'}，有效样本 ${valid.length} 条）`,
  };
}

/**
 * Reconciles time-series records before statistical aggregation:
 * 1. Filters invalid timestamps & records
 * 2. Deduplicates by idempotencyKey or (timestampMs + region + category), keeping latest entry
 * 3. Detects out-of-order arrivals and sorts chronologically ascending
 * 4. Detects late arrivals relative to previous watermark timestamp
 * 5. Slices rolling window by record count or elapsed time
 */
export function reconcileTimeSeries(
  records: DataRecord[],
  options?: {
    windowMode?: StatsWindowMode;
    watermarkMs?: number;
  },
): TimeSeriesReconcileResult {
  const windowMode = options?.windowMode ?? 'all';
  const watermarkMs = options?.watermarkMs;

  let invalidTimestampCount = 0;
  let duplicateCount = 0;
  let outOfOrderCount = 0;
  let lateCount = 0;

  const dedupedMap = new Map<string, { rec: DataRecord; tsMs: number; arrivalIdx: number }>();
  let maxSeenTs = -Infinity;

  records.forEach((rec, idx) => {
    const tsMs = rec.timestamp ? Date.parse(String(rec.timestamp)) : NaN;
    if (Number.isNaN(tsMs)) {
      invalidTimestampCount += 1;
      return;
    }
    if (tsMs < maxSeenTs) {
      outOfOrderCount += 1;
    } else {
      maxSeenTs = tsMs;
    }
    if (typeof watermarkMs === 'number' && Number.isFinite(watermarkMs) && tsMs < watermarkMs) {
      lateCount += 1;
    }

    const dedupeKey =
      typeof rec.idempotencyKey === 'string' && rec.idempotencyKey.trim()
        ? `idem:${rec.idempotencyKey.trim()}`
        : `ts:${tsMs}|${rec.region || ''}|${rec.category || ''}|${rec.label || ''}`;

    if (dedupedMap.has(dedupeKey)) {
      duplicateCount += 1;
    }
    dedupedMap.set(dedupeKey, { rec, tsMs, arrivalIdx: idx });
  });

  const sorted = Array.from(dedupedMap.values())
    .sort((a, b) => (a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.arrivalIdx - b.arrivalIdx))
    .map((entry) => entry.rec);

  let windowed = sorted;
  if (windowMode === 'last12') {
    windowed = sorted.slice(-12);
  } else if (windowMode === 'last24') {
    windowed = sorted.slice(-24);
  } else if (windowMode === 'last40') {
    windowed = sorted.slice(-40);
  } else if (
    (windowMode === 'minutes5' || windowMode === 'minutes15' || windowMode === 'minutes60') &&
    sorted.length > 0
  ) {
    const spanMs =
      windowMode === 'minutes5'
        ? 5 * 60_000
        : windowMode === 'minutes15'
          ? 15 * 60_000
          : 60 * 60_000;
    const latestTs = Date.parse(sorted[sorted.length - 1].timestamp);
    if (!Number.isNaN(latestTs)) {
      const cutoff = latestTs - spanMs;
      windowed = sorted.filter((r) => {
        const t = Date.parse(r.timestamp);
        return !Number.isNaN(t) && t >= cutoff;
      });
    }
  }

  return {
    records: windowed,
    duplicateCount,
    outOfOrderCount,
    lateCount,
    invalidTimestampCount,
    recalculatedAt: new Date().toISOString(),
  };
}

const DAY_MS = 86_400_000;

/**
 * Two-sided 95% Student-t critical values indexed by degrees of freedom (df >= 1).
 * Falls back to normal approximation (1.96) for df > 30.
 */
const T_CRIT_95_TABLE: Record<number, number> = {
  1: 12.706,
  2: 4.303,
  3: 3.182,
  4: 2.776,
  5: 2.571,
  6: 2.447,
  7: 2.365,
  8: 2.306,
  9: 2.262,
  10: 2.228,
  11: 2.201,
  12: 2.179,
  13: 2.16,
  14: 2.145,
  15: 2.131,
  16: 2.12,
  17: 2.11,
  18: 2.101,
  19: 2.093,
  20: 2.086,
  22: 2.074,
  24: 2.064,
  26: 2.056,
  28: 2.048,
  30: 2.042,
};

function getTCritical95(df: number): number {
  if (df <= 0) return 0;
  if (df > 30) return 1.96;
  if (T_CRIT_95_TABLE[df] !== undefined) return T_CRIT_95_TABLE[df];
  // Linear interpolation for odd df in 21..29
  const lo = Math.floor(df / 2) * 2;
  const hi = lo + 2;
  const tLo = T_CRIT_95_TABLE[lo] ?? 2.042;
  const tHi = T_CRIT_95_TABLE[hi] ?? 2.042;
  return (tLo + tHi) / 2;
}

function formatMonthDay(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${m}/${d}`;
}

export interface LinearRegressionOptions {
  horizon?: number;
  minSamples?: number;
  clampNonNegative?: boolean;
}

/**
 * Lightweight OLS linear regression & multi-day trend forecast over historical records.
 * - Strictly ignores null / undefined / empty / NaN / Infinity values.
 * - Automatically detects daily vs high-frequency sub-day series so 3s stream ticks
 *   extrapolate smoothly per sequence step instead of exploding over 200k+ intervals.
 * - Returns 95% Student-t prediction intervals and R^2 goodness-of-fit.
 */
export function computeLinearRegressionForecast(
  records: DataRecord[],
  metricKey: string,
  options: LinearRegressionOptions = {},
): LinearRegressionForecast {
  const horizon = clamp(Math.floor(options.horizon ?? 7), 1, 30);
  const minSamples = Math.max(3, Math.floor(options.minSamples ?? MIN_REGRESSION_SAMPLES));
  const clampNonNegative = Boolean(options.clampNonNegative);

  const validPairs: Array<{ id: string; y: number; tsMs: number | null; label: string }> = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const { valid } = extractValidNumbers([rec[metricKey]]);
    if (valid.length === 0) continue;
    const parsedTs = rec.timestamp ? Date.parse(String(rec.timestamp)) : NaN;
    validPairs.push({
      id: rec.id,
      y: valid[0],
      tsMs: Number.isFinite(parsedTs) ? parsedTs : null,
      label: rec.label,
    });
  }

  const n = validPairs.length;
  const lastObservedLabel = n > 0 ? validPairs[n - 1].label : '';

  if (n < minSamples) {
    return {
      status: 'insufficient_samples',
      metricKey,
      sampleCount: n,
      horizon,
      minSamples,
      slope: 0,
      intercept: 0,
      rSquared: 0,
      residualStdErr: 0,
      trendDirection: 'flat',
      predictedChangePct: null,
      predictedTotal: 0,
      predictedMean: 0,
      xUnit: 'step',
      stepIntervalMs: 0,
      fittedById: {},
      lastObservedLabel,
      forecast: [],
      statusNote: `有效样本不足（${n} < ${minSamples}），无法拟合可靠趋势线`,
    };
  }

  // Detect whether observations span real multi-hour / daily intervals
  const deltasMs: number[] = [];
  for (let i = 1; i < n; i += 1) {
    const prev = validPairs[i - 1].tsMs;
    const curr = validPairs[i].tsMs;
    if (prev !== null && curr !== null && curr > prev) {
      deltasMs.push(curr - prev);
    }
  }
  const sortedDeltas = [...deltasMs].sort((a, b) => a - b);
  const medianDeltaMs =
    sortedDeltas.length > 0 ? computePercentileR7(sortedDeltas, 0.5) : 0;
  const allHaveTs = validPairs.every((p) => p.tsMs !== null);
  const useDailyX = allHaveTs && medianDeltaMs >= 6 * 3_600_000;
  const xUnit: 'day' | 'step' = useDailyX ? 'day' : 'step';

  const t0Ms = useDailyX && validPairs[0].tsMs !== null ? validPairs[0].tsMs : 0;
  const xs = validPairs.map((p, idx) =>
    useDailyX && p.tsMs !== null ? (p.tsMs - t0Ms) / DAY_MS : idx,
  );
  const ys = validPairs.map((p) => p.y);

  const xMean = xs.reduce((acc, v) => acc + v, 0) / n;
  const yMean = ys.reduce((acc, v) => acc + v, 0) / n;

  let sXX = 0;
  let sXY = 0;
  let sYY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - xMean;
    const dy = ys[i] - yMean;
    sXX += dx * dx;
    sXY += dx * dy;
    sYY += dy * dy;
  }

  if (sXX <= STDDEV_EPSILON) {
    return {
      status: 'degenerate',
      metricKey,
      sampleCount: n,
      horizon,
      minSamples,
      slope: 0,
      intercept: yMean,
      rSquared: 0,
      residualStdErr: 0,
      trendDirection: 'flat',
      predictedChangePct: null,
      predictedTotal: 0,
      predictedMean: 0,
      xUnit,
      stepIntervalMs: medianDeltaMs > 0 ? Math.round(medianDeltaMs) : 0,
      fittedById: {},
      lastObservedLabel,
      forecast: [],
      statusNote: '时间轴方差为 0（样本时间戳完全重合），已跳过回归预测',
    };
  }

  const slope = sXY / sXX;
  const intercept = yMean - slope * xMean;

  let sse = 0;
  const fittedById: Record<string, number> = {};
  for (let i = 0; i < n; i += 1) {
    const fitRaw = intercept + slope * xs[i];
    const fit = clampNonNegative ? Math.max(0, fitRaw) : fitRaw;
    fittedById[validPairs[i].id] = Number(fit.toFixed(4));
    const err = ys[i] - fitRaw;
    sse += err * err;
  }

  const df = n - 2;
  const residualStdErr = df > 0 ? Math.sqrt(sse / df) : 0;
  const rSquared =
    sYY <= STDDEV_EPSILON ? 1 : clamp(1 - sse / sYY, 0, 1);
  const tCrit = getTCritical95(df);

  const lastX = xs[n - 1];
  const lastTsMs = validPairs[n - 1].tsMs ?? Date.now();
  const baseDateMs = Number.isFinite(lastTsMs) ? lastTsMs : Date.now();
  const lastY = ys[n - 1];

  const forecast: ForecastPoint[] = [];
  let predictedTotal = 0;

  const stepIntervalMs = medianDeltaMs > 0 ? Math.round(medianDeltaMs) : 0;
  const formatCompactDuration = (ms: number): string => {
    if (ms <= 0) return '';
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60_000) {
      const sec = ms / 1000;
      return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
    }
    if (ms < 3_600_000) {
      const min = ms / 60_000;
      return `${Number.isInteger(min) ? min : min.toFixed(1)}m`;
    }
    const hrs = ms / 3_600_000;
    return `${Number.isInteger(hrs) ? hrs : hrs.toFixed(1)}h`;
  };

  for (let step = 1; step <= horizon; step += 1) {
    const futureX = lastX + step;
    const rawPred = intercept + slope * futureX;
    const leverage = 1 + 1 / n + Math.pow(futureX - xMean, 2) / sXX;
    const margin = tCrit * residualStdErr * Math.sqrt(leverage);

    const predicted = clampNonNegative ? Math.max(0, rawPred) : rawPred;
    const lower = clampNonNegative ? Math.max(0, rawPred - margin) : rawPred - margin;
    const upper = clampNonNegative ? Math.max(0, rawPred + margin) : rawPred + margin;

    const deltaMs = useDailyX ? step * DAY_MS : stepIntervalMs > 0 ? step * stepIntervalMs : 0;
    const futureDate = new Date(baseDateMs + deltaMs);
    const offsetText = !useDailyX && stepIntervalMs > 0 ? ` (+${formatCompactDuration(step * stepIntervalMs)})` : '';
    const label = useDailyX ? `${formatMonthDay(futureDate)}` : `+${step}步${offsetText}`;

    predictedTotal += predicted;
    forecast.push({
      step,
      label,
      timestamp: futureDate.toISOString(),
      predicted: Number(predicted.toFixed(2)),
      lower: Number(lower.toFixed(2)),
      upper: Number(upper.toFixed(2)),
    });
  }

  const predictedMean = predictedTotal / horizon;
  const lastPred = forecast[forecast.length - 1].predicted;
  const predictedChangePct =
    Math.abs(lastY) > STDDEV_EPSILON ? ((lastPred - lastY) / Math.abs(lastY)) * 100 : null;

  const netShift = slope * horizon;
  const flatBand = Math.max(Math.abs(yMean) * 0.01, STDDEV_EPSILON);
  const trendDirection: 'up' | 'down' | 'flat' =
    netShift > flatBand ? 'up' : netShift < -flatBand ? 'down' : 'flat';

  const statusNote =
    xUnit === 'day'
      ? `基于 ${n} 个历史日度观测拟合（OLS），外推未来 ${horizon} 天`
      : stepIntervalMs > 0
        ? `高频采样序列（${n} 条，中位间隔 ${formatCompactDuration(stepIntervalMs)}），外推未来 ${horizon} 个采样步（约覆盖 ${formatCompactDuration(stepIntervalMs * horizon)}）`
        : `当前为无日度间距序列（${n} 条），已按序列步进外推未来 ${horizon} 个采样步`;

  return {
    status: 'ok',
    metricKey,
    sampleCount: n,
    horizon,
    minSamples,
    slope,
    intercept,
    rSquared,
    residualStdErr,
    trendDirection,
    predictedChangePct,
    predictedTotal,
    predictedMean,
    xUnit,
    stepIntervalMs,
    fittedById,
    lastObservedLabel,
    forecast,
    statusNote,
  };
}

export function formatNumber(val: number, decimals = 1): string {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 10000) {
    return (val / 10000).toFixed(2) + '万';
  }
  if (Number.isInteger(val)) return val.toLocaleString('zh-CN');
  return val.toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

export function formatExactNumber(val: number | string | boolean | undefined, unit?: string): string {
  if (val === undefined || val === null) return '-';
  if (typeof val === 'number') {
    const formatted = Number.isInteger(val)
      ? val.toLocaleString('zh-CN')
      : val.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
    return unit ? `${formatted}${unit}` : formatted;
  }
  return String(val);
}

export function maskFieldValue(value: string | number | boolean | undefined): string {
  if (value === undefined || value === null) return '***';
  const str = String(value);
  if (str.length <= 2) return '***';
  return `${str[0]}***${str[str.length - 1]}`;
}

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

const RESERVED_RECORD_KEYS = new Set([
  'id',
  'timestamp',
  'label',
  'region',
  'category',
  'isAnomaly',
  'anomalyMetric',
  'anomalyScore',
]);

function parseCsvRows(rawCsv: string): { rows: string[][]; error?: string } {
  const input = rawCsv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let currentLine = 1;
  let quoteStartLine = 1;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\r') {
          currentLine += 1;
          if (input[i + 1] === '\n') {
            field += '\n';
            i += 1;
          } else {
            field += ch;
          }
        } else {
          if (ch === '\n') currentLine += 1;
          field += ch;
        }
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      quoteStartLine = currentLine;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      currentLine += 1;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      currentLine += 1;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    return {
      rows: [],
      error: `CSV 第 ${quoteStartLine} 行存在未闭合的双引号，请检查文件格式。`,
    };
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return { rows };
}

function tryParseImportTimestamp(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw >= 1e12 && raw <= 4e12 ? raw : raw >= 1e9 && raw <= 4e9 ? raw * 1000 : Number.NaN;
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    return null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Require date-like structure so plain integers/labels like "123" or "记录1" aren't misparsed as timestamps
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed) && !/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return null;
  }
  const parsed = Date.parse(trimmed.replace(/\//g, '-'));
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

export function parseCsvOrJson(
  rawText: string,
  options?: { fieldTypeOverrides?: Record<string, 'number' | 'text'> },
): {
  records: DataRecord[];
  fields: FieldDefinition[];
  error?: string;
  warnings?: string[];
  invalidNumericCount?: number;
  missingNumericCount?: number;
  timestampMode?: 'parsed' | 'synthetic';
} {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { records: [], fields: [], error: '内容为空，请输入或上传有效的 CSV / JSON 数据。' };
  }

  let rows: Record<string, unknown>[] = [];
  const headerWarnings: string[] = [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        rows = parsed.filter(
          (item): item is Record<string, unknown> =>
            typeof item === 'object' && item !== null && !Array.isArray(item),
        );
      } else if (typeof parsed === 'object' && parsed !== null) {
        const obj = parsed as Record<string, unknown>;
        const firstArrayKey = Object.keys(obj).find((k) => Array.isArray(obj[k]));
        if (firstArrayKey) {
          rows = (obj[firstArrayKey] as unknown[]).filter(
            (item): item is Record<string, unknown> =>
              typeof item === 'object' && item !== null && !Array.isArray(item),
          );
        } else {
          rows = [obj];
        }
      }
    } catch {
      return { records: [], fields: [], error: 'JSON 解析失败，请检查括号与引号格式。' };
    }
  } else {
    const csvParsed = parseCsvRows(trimmed);
    if (csvParsed.error) {
      return { records: [], fields: [], error: csvParsed.error };
    }
    const matrix = csvParsed.rows;
    if (matrix.length < 2) {
      return { records: [], fields: [], error: 'CSV 至少需要包含表头行和一行数据。' };
    }
    const usedHeaders = new Set<string>();
    const renamedDuplicates: string[] = [];
    const headers = matrix[0].map((h, idx) => {
      const base = h || `col_${idx + 1}`;
      if (!usedHeaders.has(base)) {
        usedHeaders.add(base);
        return base;
      }
      let suffix = 2;
      while (usedHeaders.has(`${base}_${suffix}`)) {
        suffix += 1;
      }
      const uniqueName = `${base}_${suffix}`;
      usedHeaders.add(uniqueName);
      renamedDuplicates.push(`${base}→${uniqueName}`);
      return uniqueName;
    });
    if (renamedDuplicates.length > 0) {
      headerWarnings.push(
        `检测到重复表头，已自动重命名以避免丢列：${renamedDuplicates.slice(0, 6).join('、')}。`,
      );
    }
    rows = matrix.slice(1, 501).map((values) => {
      const obj: Record<string, unknown> = {};
      headers.forEach((header, idx) => {
        const rawVal = values[idx] ?? '';
        if (rawVal === '') {
          obj[header] = '';
          return;
        }
        const asNum = Number(rawVal);
        obj[header] = Number.isFinite(asNum) ? asNum : rawVal;
      });
      return obj;
    });
  }

  if (rows.length === 0) {
    return { records: [], fields: [], error: '未检测到有效的数据记录。' };
  }

  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).slice(0, 16);
  const overrides = options?.fieldTypeOverrides || {};
  const fields: FieldDefinition[] = keys.map((key, idx) => {
    const override = overrides[key];
    let isNumeric: boolean;
    if (override === 'number') {
      isNumeric = true;
    } else if (override === 'text') {
      isNumeric = false;
    } else {
      const nonEmptyCount = rows.filter((r) => {
        const v = r[key];
        return v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
      }).length;
      const numericCount = rows.filter((r) => {
        const v = r[key];
        return typeof v === 'number' && Number.isFinite(v);
      }).length;
      isNumeric = nonEmptyCount > 0 && numericCount >= Math.max(1, Math.ceil(nonEmptyCount * 0.6));
    }
    return {
      key,
      label: key,
      isNumeric,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
    };
  });

  const timestampKey = keys.find((k) =>
    /^(timestamp|time|date|datetime|created_?at|ts|时间|日期|时间戳)$/i.test(k.trim()),
  );
  const labelKey =
    timestampKey ||
    keys.find((k) => /time|date|label|name|month|day|period|时间|日期|名称/i.test(k)) ||
    fields.find((f) => !f.isNumeric)?.key ||
    keys[0];

  let invalidNumericCount = 0;
  let missingNumericCount = 0;
  let parsedTimestampCount = 0;
  let invalidTimestampOverrideCount = 0;
  const protectedKeyCollisions = new Set<string>();
  const baseMs = Date.now();
  const cappedRows = rows.slice(0, 200);

  const records: DataRecord[] = cappedRows.map((row, idx) => {
    const rawTsCandidate = timestampKey ? row[timestampKey] : row[labelKey];
    const parsedIso = tryParseImportTimestamp(rawTsCandidate);
    if (parsedIso) {
      parsedTimestampCount += 1;
    } else if (
      timestampKey &&
      timestampKey === 'timestamp' &&
      rawTsCandidate !== null &&
      rawTsCandidate !== undefined &&
      String(rawTsCandidate).trim() !== ''
    ) {
      invalidTimestampOverrideCount += 1;
    }
    const labelVal = String(row[labelKey] ?? `记录 ${idx + 1}`);
    const regionVal = String(row['region'] ?? row['区域'] ?? '默认');
    const categoryVal = String(row['category'] ?? row['分类'] ?? '导入数据');
    const canonical: DataRecord = {
      id: `imp_${idx + 1}`,
      timestamp: parsedIso || new Date(baseMs - (cappedRows.length - idx) * 60000).toISOString(),
      label: labelVal,
      region: regionVal,
      category: categoryVal,
    };
    const out: DataRecord = { ...canonical };
    fields.forEach((f) => {
      const v = row[f.key];
      if (RESERVED_RECORD_KEYS.has(f.key)) {
        if (f.key === 'id' || f.key === 'isAnomaly' || f.key === 'anomalyMetric' || f.key === 'anomalyScore') {
          protectedKeyCollisions.add(f.key);
          if (v !== undefined && v !== null && String(v).trim() !== '') {
            out[`raw_${f.key}`] = String(v);
          }
        } else if (f.key === 'timestamp' && !parsedIso && v !== undefined && v !== null && String(v).trim() !== '') {
          protectedKeyCollisions.add(f.key);
          out.raw_timestamp = String(v);
        }
        return;
      }
      if (f.isNumeric) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          out[f.key] = v;
        } else if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) {
          missingNumericCount += 1;
        } else if (typeof v === 'string') {
          const coerced = Number(v.trim());
          if (Number.isFinite(coerced)) {
            out[f.key] = coerced;
          } else {
            invalidNumericCount += 1;
          }
        } else {
          invalidNumericCount += 1;
        }
      } else {
        out[f.key] = v !== undefined && v !== null ? String(v) : '';
      }
    });
    // Guarantee canonical keys can never be clobbered by input data.
    out.id = canonical.id;
    out.timestamp = canonical.timestamp;
    out.label = canonical.label;
    out.region = canonical.region;
    out.category = canonical.category;
    return out;
  });

  const timestampMode: 'parsed' | 'synthetic' =
    parsedTimestampCount > 0 ? 'parsed' : 'synthetic';
  const warnings: string[] = [...headerWarnings];
  if (invalidNumericCount > 0) {
    warnings.push(`检测到 ${invalidNumericCount} 个非法非空数值，已留空并计入忽略项（不再静默转为 0）。`);
  }
  if (missingNumericCount > 0) {
    warnings.push(`检测到 ${missingNumericCount} 个缺失数值，统计时将自动忽略。`);
  }
  if (invalidTimestampOverrideCount > 0) {
    warnings.push(
      `检测到 ${invalidTimestampOverrideCount} 条无法解析的 timestamp 值，已保留原始值于 raw_timestamp 并使用规范合成时间。`,
    );
  }
  if (protectedKeyCollisions.size > 0) {
    const others = Array.from(protectedKeyCollisions).filter((k) => k !== 'timestamp');
    if (others.length > 0) {
      warnings.push(
        `检测到输入包含系统保留字段（${others.join('、')}），已保护规范字段并将原始值存入 raw_* 列。`,
      );
    }
  }
  if (timestampMode === 'synthetic') {
    warnings.push('未识别到可解析的时间列，已按导入前分钟序列生成合成时间。');
  }

  return {
    records,
    fields,
    invalidNumericCount,
    missingNumericCount,
    timestampMode,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export function buildFieldsFromKeys(keys: string[]): FieldDefinition[] {
  return keys.map((key, idx) => ({
    key,
    label: key,
    isNumeric: !/time|date|label|region|category|name|tag/i.test(key),
    color: CHART_PALETTE[idx % CHART_PALETTE.length],
  }));
}

export async function fetchAndParseSource(url: string): Promise<{
  records: DataRecord[];
  fields: FieldDefinition[];
  error?: string;
}> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const text = await res.text();
  return parseCsvOrJson(text);
}

function sqDist(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum;
}

export function runKMeansClustering(
  records: DataRecord[],
  featureKeys: string[],
  fields: FieldDefinition[],
  requestedK: number,
  standardize = true,
  maxIterations = 40,
): KMeansResult {
  const validKeys = featureKeys.filter(Boolean);
  if (records.length === 0 || validKeys.length === 0) {
    return {
      k: 0,
      iterations: 0,
      inertia: 0,
      silhouetteScore: 0,
      assignments: {},
      clusters: [],
    };
  }

  // Filter out records with missing or non-finite values on any selected clustering feature (P2-03)
  const eligibleRecords: DataRecord[] = [];
  const rawVectors: number[][] = [];
  let skippedIncompleteCount = 0;
  for (const row of records) {
    const vec: number[] = [];
    let valid = true;
    for (const key of validKeys) {
      const raw = row[key];
      const num =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim() !== ''
            ? Number(raw)
            : Number.NaN;
      if (!Number.isFinite(num)) {
        valid = false;
        break;
      }
      vec.push(num);
    }
    if (valid) {
      eligibleRecords.push(row);
      rawVectors.push(vec);
    } else {
      skippedIncompleteCount += 1;
    }
  }

  if (eligibleRecords.length === 0) {
    return {
      k: 0,
      iterations: 0,
      inertia: 0,
      silhouetteScore: 0,
      assignments: {},
      clusters: [],
      skippedIncompleteCount,
    };
  }

  const effectiveK = clamp(requestedK, 1, eligibleRecords.length);
  const fieldMap = new Map(fields.map((f) => [f.key, f]));

  // Compute global mean & std per dimension
  const dim = validKeys.length;
  const n = rawVectors.length;
  const means = new Array<number>(dim).fill(0);
  const stds = new Array<number>(dim).fill(1);

  for (let j = 0; j < dim; j += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += rawVectors[i][j];
    means[j] = sum / n;

    let varSum = 0;
    for (let i = 0; i < n; i += 1) {
      varSum += Math.pow(rawVectors[i][j] - means[j], 2);
    }
    const sd = Math.sqrt(varSum / n);
    stds[j] = sd > 1e-9 ? sd : 1;
  }

  const vectors = rawVectors.map((vec) =>
    vec.map((val, j) => (standardize ? (val - means[j]) / stds[j] : val)),
  );

  // Deterministic K-Means++ initialization (seeded by lowest composite norm, then greedy farthest point)
  const centroids: number[][] = [];
  let firstIdx = 0;
  let minNorm = Infinity;
  for (let i = 0; i < n; i += 1) {
    const norm = vectors[i].reduce((acc, v) => acc + v * v, 0);
    if (norm < minNorm) {
      minNorm = norm;
      firstIdx = i;
    }
  }
  centroids.push([...vectors[firstIdx]]);

  while (centroids.length < effectiveK) {
    let farthestIdx = 0;
    let maxMinDist = -1;
    for (let i = 0; i < n; i += 1) {
      let minD = Infinity;
      for (let c = 0; c < centroids.length; c += 1) {
        const d = sqDist(vectors[i], centroids[c]);
        if (d < minD) minD = d;
      }
      if (minD > maxMinDist) {
        maxMinDist = minD;
        farthestIdx = i;
      }
    }
    centroids.push([...vectors[farthestIdx]]);
  }

  const labels = new Array<number>(n).fill(0);
  let iterations = 0;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    iterations = iter + 1;
    let changed = false;

    // Assignment step
    for (let i = 0; i < n; i += 1) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < effectiveK; c += 1) {
        const d = sqDist(vectors[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (labels[i] !== bestC) {
        labels[i] = bestC;
        changed = true;
      }
    }

    if (!changed && iter > 0) break;

    // Update step
    const sums = Array.from({ length: effectiveK }, () => new Array<number>(dim).fill(0));
    const counts = new Array<number>(effectiveK).fill(0);
    for (let i = 0; i < n; i += 1) {
      const c = labels[i];
      counts[c] += 1;
      for (let j = 0; j < dim; j += 1) {
        sums[c][j] += vectors[i][j];
      }
    }

    for (let c = 0; c < effectiveK; c += 1) {
      if (counts[c] > 0) {
        for (let j = 0; j < dim; j += 1) {
          centroids[c][j] = sums[c][j] / counts[c];
        }
      } else {
        // Re-seed empty cluster to farthest sample
        let farIdx = 0;
        let farD = -1;
        for (let i = 0; i < n; i += 1) {
          const d = sqDist(vectors[i], centroids[labels[i]]);
          if (d > farD) {
            farD = d;
            farIdx = i;
          }
        }
        centroids[c] = [...vectors[farIdx]];
      }
    }
  }

  // Order clusters deterministically by ascending primary feature centroid (so cluster colors & numbers are stable)
  const orderIndices = Array.from({ length: effectiveK }, (_, idx) => idx).sort((a, b) => {
    const scoreA = centroids[a].reduce((acc, v) => acc + v, 0);
    const scoreB = centroids[b].reduce((acc, v) => acc + v, 0);
    return scoreB - scoreA;
  });
  const remap = new Map<number, number>();
  orderIndices.forEach((oldIdx, newIdx) => remap.set(oldIdx, newIdx));

  const orderedLabels = labels.map((l) => remap.get(l) ?? l);
  const orderedCentroids = orderIndices.map((oldIdx) => centroids[oldIdx]);

  // Compute inertia (SSE in normalized space) and approximate Silhouette Score
  let inertia = 0;
  for (let i = 0; i < n; i += 1) {
    inertia += sqDist(vectors[i], orderedCentroids[orderedLabels[i]]);
  }

  let silhouetteSum = 0;
  if (effectiveK > 1 && n > effectiveK) {
    for (let i = 0; i < n; i += 1) {
      const ownC = orderedLabels[i];
      let aSum = 0;
      let aCount = 0;
      const bSums = new Array<number>(effectiveK).fill(0);
      const bCounts = new Array<number>(effectiveK).fill(0);

      for (let m = 0; m < n; m += 1) {
        if (i === m) continue;
        const d = Math.sqrt(sqDist(vectors[i], vectors[m]));
        const mc = orderedLabels[m];
        if (mc === ownC) {
          aSum += d;
          aCount += 1;
        } else {
          bSums[mc] += d;
          bCounts[mc] += 1;
        }
      }

      const a = aCount > 0 ? aSum / aCount : 0;
      let b = Infinity;
      for (let c = 0; c < effectiveK; c += 1) {
        if (c !== ownC && bCounts[c] > 0) {
          b = Math.min(b, bSums[c] / bCounts[c]);
        }
      }
      if (Number.isFinite(b) && Math.max(a, b) > 0) {
        silhouetteSum += (b - a) / Math.max(a, b);
      }
    }
  }
  const silhouetteScore = n > effectiveK && effectiveK > 1 ? silhouetteSum / n : 0;

  // Build assignments map & cluster summaries with original-scale centroids
  const assignments: Record<string, number> = {};
  const clusterBuckets: DataRecord[][] = Array.from({ length: effectiveK }, () => []);
  eligibleRecords.forEach((row, idx) => {
    const cid = orderedLabels[idx];
    assignments[row.id] = cid;
    clusterBuckets[cid].push(row);
  });

  const allNumericFields = fields.filter((f) => f.isNumeric);

  const clusters: KMeansClusterSummary[] = clusterBuckets.map((bucket, cid) => {
    const centroid: Record<string, number> = {};
    allNumericFields.forEach((f) => {
      const finiteVals: number[] = [];
      for (const r of bucket) {
        const raw = r[f.key];
        const num =
          typeof raw === 'number'
            ? raw
            : typeof raw === 'string' && raw.trim() !== ''
              ? Number(raw)
              : Number.NaN;
        if (Number.isFinite(num)) finiteVals.push(num);
      }
      if (finiteVals.length === 0) {
        centroid[f.key] = 0;
      } else {
        const avg = finiteVals.reduce((acc, v) => acc + v, 0) / finiteVals.length;
        centroid[f.key] = Math.round(avg * 100) / 100;
      }
    });

    // Portrait description based on z-deviation of clustering axes relative to dataset mean
    const tags: string[] = [];
    validKeys.slice(0, 2).forEach((key, j) => {
      const label = fieldMap.get(key)?.label || key;
      const cVal = centroid[key] ?? 0;
      const z = (cVal - means[j]) / stds[j];
      if (z >= 0.45) tags.push(`高${label}`);
      else if (z <= -0.45) tags.push(`低${label}`);
      else tags.push(`中等${label}`);
    });

    const regionCounts = new Map<string, number>();
    const catCounts = new Map<string, number>();
    let anomalyCount = 0;
    bucket.forEach((r) => {
      if (r.isAnomaly) anomalyCount += 1;
      regionCounts.set(r.region, (regionCounts.get(r.region) || 0) + 1);
      catCounts.set(r.category, (catCounts.get(r.category) || 0) + 1);
    });

    const topRegion =
      Array.from(regionCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '-';
    const topCategory =
      Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '-';

    return {
      clusterId: cid,
      name: `分群 ${cid + 1}`,
      portrait: tags.join(' · '),
      color: CLUSTER_PALETTE[cid % CLUSTER_PALETTE.length],
      count: bucket.length,
      sharePct: Math.round((bucket.length / n) * 1000) / 10,
      centroid,
      anomalyCount,
      topRegion,
      topCategory,
    };
  });

  return {
    k: effectiveK,
    iterations,
    inertia: Math.round(inertia * 100) / 100,
    silhouetteScore: Math.round(silhouetteScore * 1000) / 1000,
    assignments,
    clusters,
    skippedIncompleteCount,
  };
}
