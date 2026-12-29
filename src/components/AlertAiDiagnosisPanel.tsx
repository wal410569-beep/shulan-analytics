import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Loader2,
  Minus,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AI_CONFIDENCE_LABELS,
  AI_PRIORITY_LABELS,
  buildDiagnosisSeriesPoints,
  formatDiagnosisMarkdown,
} from '../lib/aiDiagnosis';
import { formatExactNumber } from '../lib/stats';
import { formatDateTime } from '../lib/format';
import type {
  AiDiagnosisKeyDimension,
  AiDiagnosisSeriesPoint,
  AiRootCauseDiagnosis,
  AlertEventRecord,
  DataRecord,
  FieldDefinition,
  RootCauseAttribution,
} from '../types';

interface HighlightFilter {
  type: 'region' | 'category';
  value: string;
}

interface AlertAiDiagnosisPanelProps {
  alert: AlertEventRecord;
  attribution: RootCauseAttribution;
  records: DataRecord[];
  fields: FieldDefinition[];
  maskedFields: string[];
  isSignedIn: boolean;
  canDiagnose: boolean;
  onRunDiagnosis: (
    alert: AlertEventRecord,
    attribution: RootCauseAttribution,
    records: DataRecord[],
    fields: FieldDefinition[],
  ) => Promise<AiRootCauseDiagnosis>;
  externalHighlight?: HighlightFilter | null;
  onExternalHighlightChange?: (filter: HighlightFilter | null) => void;
}

interface DotRenderProps {
  cx?: number;
  cy?: number;
  payload?: AiDiagnosisSeriesPoint;
  highlight?: HighlightFilter | null;
}

function SeriesPointDot({ cx, cy, payload, highlight }: DotRenderProps) {
  if (typeof cx !== 'number' || typeof cy !== 'number' || !payload) return null;

  const isHighlighted =
    highlight !== null &&
    highlight !== undefined &&
    (highlight.type === 'region'
      ? payload.region === highlight.value
      : payload.category === highlight.value);

  const dimmed = highlight !== null && highlight !== undefined && !isHighlighted;

  if (payload.isAnomaly || (isHighlighted && payload.inAnomalyWindow)) {
    return (
      <g opacity={dimmed ? 0.25 : 1}>
        <circle
          cx={cx}
          cy={cy}
          r={5}
          fill="#DC2626"
          fillOpacity={0.22}
          className="chart-anomaly-ring"
        />
        <circle
          cx={cx}
          cy={cy}
          r={4.2}
          fill={isHighlighted ? '#EA580C' : '#DC2626'}
          stroke="#FFFFFF"
          strokeWidth={1.6}
        />
      </g>
    );
  }

  if (isHighlighted) {
    return (
      <circle
        cx={cx}
        cy={cy}
        r={3.8}
        fill="#2563EB"
        stroke="#FFFFFF"
        strokeWidth={1.5}
      />
    );
  }

  if (payload.inAnomalyWindow) {
    return (
      <circle
        cx={cx}
        cy={cy}
        r={3}
        fill="#F59E0B"
        stroke="#FFFFFF"
        strokeWidth={1.2}
        opacity={dimmed ? 0.25 : 1}
      />
    );
  }

  return (
    <circle
      cx={cx}
      cy={cy}
      r={2}
      fill="#2563EB"
      opacity={dimmed ? 0.2 : 0.65}
    />
  );
}

export function AlertAiDiagnosisPanel({
  alert,
  attribution,
  records,
  fields,
  maskedFields,
  isSignedIn,
  canDiagnose,
  onRunDiagnosis,
  externalHighlight,
  onExternalHighlightChange,
}: AlertAiDiagnosisPanelProps) {
  const [internalHighlight, setInternalHighlight] = useState<HighlightFilter | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const activeHighlight =
    externalHighlight !== undefined ? externalHighlight : internalHighlight;

  const setHighlight = (next: HighlightFilter | null) => {
    if (onExternalHighlightChange) {
      onExternalHighlightChange(next);
    } else {
      setInternalHighlight(next);
    }
  };

  const seriesPoints = useMemo(
    () =>
      buildDiagnosisSeriesPoints({
        records,
        metricKey: alert.metric,
        maskedFields,
        anomalyWindowCount: Math.max(1, attribution.anomalyWindowCount),
      }),
    [records, alert.metric, maskedFields, attribution.anomalyWindowCount],
  );

  const metricDef = useMemo(
    () => fields.find((f) => f.key === alert.metric),
    [fields, alert.metric],
  );

  const isTargetMasked = maskedFields.includes(alert.metric);
  const diagnosis = alert.aiDiagnosis;

  const yDomain = useMemo<[number, number]>(() => {
    const vals = seriesPoints.map((p) => p.value);
    if (Number.isFinite(alert.thresholdValue)) vals.push(alert.thresholdValue);
    if (Number.isFinite(attribution.baselineMean) && !isTargetMasked) {
      vals.push(attribution.baselineMean);
    }
    if (vals.length === 0) return [0, 10];
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const pad = Math.max((max - min) * 0.14, Math.abs(max || 1) * 0.06);
    return [Number((min - pad).toFixed(2)), Number((max + pad).toFixed(2))];
  }, [seriesPoints, alert.thresholdValue, attribution.baselineMean, isTargetMasked]);

  const handleToggleDimension = (dim: AiDiagnosisKeyDimension) => {
    if (dim.dimensionType === 'overall') return;
    if (
      activeHighlight &&
      activeHighlight.type === dim.dimensionType &&
      activeHighlight.value === dim.dimensionValue
    ) {
      setHighlight(null);
    } else {
      setHighlight({ type: dim.dimensionType, value: dim.dimensionValue });
    }
  };

  const handleDiagnoseClick = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      await onRunDiagnosis(alert, attribution, records, fields);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '智能根因诊断失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!diagnosis) return;
    const text = formatDiagnosisMarkdown({ alert, attribution, diagnosis });
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleExportMarkdown = () => {
    if (!diagnosis) return;
    const text = formatDiagnosisMarkdown({ alert, attribution, diagnosis });
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const stamp = new Date(diagnosis.generatedAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `根因诊断_${alert.metric}_${stamp}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const confidenceBadgeClass =
    diagnosis?.confidence === 'high'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800/60'
      : diagnosis?.confidence === 'low'
        ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800/60'
        : 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800/60';

  const unitSuffix = metricDef?.unit || '';

  return (
    <div className="space-y-4">
      {/* Compact Linked Volatility Curve */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 dark:bg-slate-900 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              时序波动曲线 · {attribution.metricLabel}
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums dark:text-slate-400">
              基线均值 {isTargetMasked ? '已脱敏' : `${formatExactNumber(attribution.baselineMean)}${unitSuffix}`} ·
              阈值 {formatExactNumber(alert.thresholdValue)}
              {unitSuffix} · 实测 {formatExactNumber(alert.actualValue)}
              {unitSuffix}
            </p>
          </div>
          {activeHighlight && (
            <button
              type="button"
              onClick={() => setHighlight(null)}
              className="inline-flex items-center gap-1 h-6 px-2 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 cursor-pointer dark:text-amber-300 dark:bg-amber-950/40 dark:border-amber-800/60"
            >
              高亮：{activeHighlight.type === 'region' ? '区域' : '品类'} {activeHighlight.value}
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {isTargetMasked ? (
          <div className="h-[132px] flex items-center justify-center rounded-lg bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
            目标指标已按当前角色数据权限脱敏隔离，无法展示原始曲线。
          </div>
        ) : seriesPoints.length < 2 ? (
          <div className="h-[132px] flex items-center justify-center rounded-lg bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
            当前数据源可用时序点位不足，暂无法绘制波动曲线。
          </div>
        ) : (
          <div className="h-[168px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={seriesPoints} margin={{ top: 8, right: 12, left: -12, bottom: 2 }}>
                <defs>
                  <linearGradient id={`alertDiagArea_${alert.id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563EB" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#2563EB" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={24}
                />
                <YAxis
                  domain={yDomain}
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  width={52}
                />
                <ReferenceLine
                  y={attribution.baselineMean}
                  stroke="#64748B"
                  strokeDasharray="4 4"
                  label={{
                    value: '当前基线',
                    position: 'insideBottomRight',
                    fill: '#475569',
                    fontSize: 10,
                    dy: -2,
                  }}
                />
                <ReferenceLine
                  y={alert.thresholdValue}
                  stroke="#DC2626"
                  strokeDasharray="3 3"
                  label={{
                    value: '规则阈值',
                    position: 'insideTopRight',
                    fill: '#DC2626',
                    fontSize: 10,
                    dy: 2,
                  }}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const pt = payload[0]?.payload as AiDiagnosisSeriesPoint | undefined;
                    if (!pt) return null;
                    return (
                      <div className="bg-white/95 border border-slate-200 rounded-lg shadow-md px-3 py-2 text-[11px] space-y-1 dark:bg-slate-900/95 dark:border-slate-800">
                        <div className="font-medium text-slate-900 tabular-nums dark:text-slate-100">{pt.label}</div>
                        <div className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {attribution.metricLabel}：
                          <span className="font-semibold">
                            {formatExactNumber(pt.value)}
                            {unitSuffix}
                          </span>
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">
                          {pt.region} · {pt.category}
                        </div>
                        {(pt.isAnomaly || pt.inAnomalyWindow) && (
                          <div className={pt.isAnomaly ? 'text-red-600 font-medium dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}>
                            {pt.isAnomaly ? '异常标记点位' : '异常评估窗口'}
                          </div>
                        )}
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="#2563EB"
                  strokeWidth={2}
                  fill={`url(#alertDiagArea_${alert.id})`}
                  isAnimationActive={false}
                  dot={(dotProps) => (
                    <SeriesPointDot
                      key={`pt_${dotProps.index}`}
                      cx={dotProps.cx}
                      cy={dotProps.cy}
                      payload={dotProps.payload as AiDiagnosisSeriesPoint}
                      highlight={activeHighlight}
                    />
                  )}
                  activeDot={{ r: 5, fill: '#2563EB', stroke: '#FFFFFF', strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-red-600 inline-block" />
            异常触发点
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
            异常窗口样本
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 border-t border-dashed border-slate-500 inline-block" />
            基线均值
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 border-t border-dashed border-red-600 inline-block" />
            告警阈值
          </span>
        </div>
      </div>

      {/* AI-Assisted Root-Cause Diagnosis Card */}
      <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-4 space-y-4 dark:bg-slate-800/80 dark:border-slate-800">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">AI 辅助根因诊断</h4>
              {diagnosis && (
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium border rounded ${confidenceBadgeClass}`}
                >
                  {AI_CONFIDENCE_LABELS[diagnosis.confidence]}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              基于脱敏聚合快照与时序波动走势快速推导关键维度、关联指标与排查建议
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {diagnosis && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      复制摘要
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleExportMarkdown}
                  className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
                >
                  <Download className="w-3 h-3" />
                  导出 .md
                </button>
              </>
            )}

            {canDiagnose && isSignedIn && (
              <button
                type="button"
                disabled={loading || isTargetMasked}
                onClick={() => void handleDiagnoseClick()}
                className="inline-flex items-center gap-1 h-7 px-3 text-[11px] font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin" />
                    分析中...
                  </>
                ) : diagnosis ? (
                  <>
                    <RefreshCw className="w-3 h-3" />
                    重新分析
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3 h-3" />
                    生成 AI 诊断
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Error state (no fake fallback) */}
        {errorMsg && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2.5 dark:bg-red-950/40 dark:border-red-800/60">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5 dark:text-red-400" />
            <div className="flex-1 min-w-0 space-y-1.5">
              <p className="text-xs text-red-700 leading-relaxed dark:text-red-300">{errorMsg}</p>
              {canDiagnose && isSignedIn && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleDiagnoseClick()}
                  className="text-[11px] font-medium text-red-700 underline underline-offset-2 hover:text-red-800 cursor-pointer dark:text-red-300"
                >
                  重试诊断
                </button>
              )}
            </div>
          </div>
        )}

        {/* Loading skeleton */}
        {loading && (
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 animate-pulse dark:bg-slate-900 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" />
              正在结合时序曲线走势、维度贡献榜与关联指标推导根因假设...
            </div>
            <div className="h-3 bg-slate-200 rounded w-5/6 dark:bg-slate-700" />
            <div className="h-3 bg-slate-100 rounded w-2/3 dark:bg-slate-800" />
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="h-12 bg-slate-100 rounded-lg dark:bg-slate-800" />
              <div className="h-12 bg-slate-100 rounded-lg dark:bg-slate-800" />
            </div>
          </div>
        )}

        {/* Idle / empty state */}
        {!loading && !diagnosis && !errorMsg && (
          <div className="bg-white border border-dashed border-slate-300 rounded-lg p-4 text-xs text-slate-600 space-y-1.5 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-300">
            {!isSignedIn ? (
              <p>登录后可手动触发 AI 根因诊断，并将结论持久化至当前告警记录供团队复盘。</p>
            ) : !canDiagnose ? (
              <p>当前为只读观察者权限，暂未生成历史诊断结论。可联系分析师或管理员触发诊断。</p>
            ) : isTargetMasked ? (
              <p>目标监控指标受数据隔离策略保护，无法发起诊断分析。</p>
            ) : (
              <p>
                点击右上角「生成 AI 诊断」，系统将结合上方波动曲线、维度贡献与可见关联指标，快速输出结构化根因假设与排查清单。
              </p>
            )}
          </div>
        )}

        {/* Structured diagnosis output */}
        {!loading && diagnosis && (
          <div className="space-y-3.5">
            {/* Summary + Volatility */}
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2 dark:bg-slate-900 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-900 leading-relaxed dark:text-slate-100">
                {diagnosis.summary}
              </p>
              <p className="text-[11px] text-slate-600 leading-relaxed dark:text-slate-300">
                <span className="font-medium text-slate-700 dark:text-slate-200">波动形态：</span>
                {diagnosis.volatilityInsight}
              </p>
              <p className="text-[11px] text-slate-500 leading-relaxed dark:text-slate-400">
                <span className="font-medium text-slate-600 dark:text-slate-300">置信依据：</span>
                {diagnosis.confidenceReason}
              </p>
            </div>

            {/* Key dimensions (clickable to highlight curve) */}
            {diagnosis.keyDimensions.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h5 className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    疑似关键维度（点击可在上方曲线高亮对应点位）
                  </h5>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {diagnosis.keyDimensions.map((dim, idx) => {
                    const isActive =
                      activeHighlight !== null &&
                      activeHighlight !== undefined &&
                      activeHighlight.type === dim.dimensionType &&
                      activeHighlight.value === dim.dimensionValue;
                    const typeLabel =
                      dim.dimensionType === 'region'
                        ? '区域'
                        : dim.dimensionType === 'category'
                          ? '品类/模块'
                          : '整体';
                    const DirIcon =
                      dim.direction === 'up'
                        ? TrendingUp
                        : dim.direction === 'down'
                          ? TrendingDown
                          : Minus;
                    const dirColor =
                      dim.direction === 'up'
                        ? 'text-red-600 dark:text-red-400'
                        : dim.direction === 'down'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-400';

                    return (
                      <button
                        key={`${dim.dimensionType}_${dim.dimensionValue}_${idx}`}
                        type="button"
                        disabled={dim.dimensionType === 'overall'}
                        onClick={() => handleToggleDimension(dim)}
                        className={`text-left rounded-lg border p-2.5 transition-colors ${
                          dim.dimensionType === 'overall'
                            ? 'bg-white border-slate-200 cursor-default dark:bg-slate-900 dark:border-slate-800'
                            : isActive
                              ? 'bg-amber-50 border-amber-400 cursor-pointer dark:bg-amber-950/40'
                              : 'bg-white border-slate-200 hover:border-blue-300 cursor-pointer dark:bg-slate-900 dark:border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-900 truncate dark:text-slate-100">
                            {dim.dimensionValue}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 shrink-0 dark:text-slate-400">
                            {typeLabel}
                            <DirIcon className={`w-3 h-3 ${dirColor}`} />
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 mt-1 leading-snug dark:text-slate-300">
                          {dim.impactSummary}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Correlated drivers */}
            {diagnosis.correlatedDrivers.length > 0 && (
              <div className="space-y-1.5">
                <h5 className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">关联指标因果假设</h5>
                <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:divide-slate-800/80">
                  {diagnosis.correlatedDrivers.map((drv, idx) => {
                    const DirIcon =
                      drv.direction === 'up'
                        ? TrendingUp
                        : drv.direction === 'down'
                          ? TrendingDown
                          : Minus;
                    return (
                      <div
                        key={`${drv.metricKey}_${idx}`}
                        className="px-3 py-2 flex items-start gap-2 text-[11px]"
                      >
                        <DirIcon
                          className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                            drv.direction === 'up'
                              ? 'text-red-600 dark:text-red-400'
                              : drv.direction === 'down'
                                ? 'text-amber-600'
                                : 'text-slate-400'
                          }`}
                        />
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900 dark:text-slate-100">{drv.metricLabel}：</span>
                          <span className="text-slate-600 leading-relaxed dark:text-slate-300">{drv.hypothesis}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Action checklist */}
            {diagnosis.actionItems.length > 0 && (
              <div className="space-y-1.5">
                <h5 className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">排查与处置建议</h5>
                <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:divide-slate-800/80">
                  {diagnosis.actionItems.map((act, idx) => {
                    const pClass =
                      act.priority === 'high'
                        ? 'text-red-700 bg-red-50 border-red-200 dark:text-red-300 dark:bg-red-950/40 dark:border-red-800/60'
                        : act.priority === 'low'
                          ? 'text-slate-600 bg-slate-50 border-slate-200 dark:text-slate-300 dark:bg-slate-800/60 dark:border-slate-800'
                          : 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-400 dark:bg-amber-950/40 dark:border-amber-800/60';
                    return (
                      <div key={`${act.title}_${idx}`} className="px-3 py-2 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className={`px-1.5 py-0.5 text-[10px] font-medium border rounded ${pClass}`}>
                            {AI_PRIORITY_LABELS[act.priority]}
                          </span>
                          <span className="text-xs font-medium text-slate-900 dark:text-slate-100">{act.title}</span>
                        </div>
                        <p className="text-[11px] text-slate-600 leading-relaxed pl-0.5 dark:text-slate-300">
                          {act.detail}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 tabular-nums pt-0.5">
              <span>
                由 {diagnosis.generatedByName} 生成于{' '}
                {formatDateTime(diagnosis.generatedAt)}
              </span>
              <span>分析样本 {diagnosis.sampleCount} 条 · 已同步至告警记录</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
