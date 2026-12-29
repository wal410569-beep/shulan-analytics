import { useMemo, useState } from 'react';
import { AlertTriangle, Minus, Search, TrendingDown, TrendingUp } from 'lucide-react';
import {
  CHART_THEMES,
  CHART_TYPES,
  CHART_TYPE_META,
  STATS_WINDOW_LABELS,
  type ChartThemeId,
  type ChartType,
  type DataRecord,
  type DataSourceConfig,
  type FieldDefinition,
  type StatsWindowMode,
  type StdDevMode,
} from '../../types';
import {
  MIN_REGRESSION_SAMPLES,
  MIN_SUMMARY_SAMPLES,
  MIN_ZSCORE_SAMPLES,
  computeLinearRegressionForecast,
  computeSummary,
  evaluateZScore,
  extractMetricValues,
  extractValidNumbers,
  formatExactNumber,
  formatNumber,
  maskFieldValue,
  reconcileTimeSeries,
  runKMeansClustering,
} from '../../lib/stats';
import { ChartRenderer } from '../ChartRenderer';
import { ChartThemePicker } from '../ChartThemePicker';
import { ClusterScatterChart } from '../ClusterScatterChart';

interface ExplorerViewProps {
  sources: DataSourceConfig[];
  selectedSourceId: string;
  onSelectSource: (id: string) => void;
  dataBySource: Record<string, DataRecord[]>;
  fieldsBySource: Record<string, FieldDefinition[]>;
  maskedFields: string[];
  chartTheme: ChartThemeId;
  onChangeChartTheme: (theme: ChartThemeId) => void;
  chartContainerRef: (el: HTMLElement | null) => void;
}

type ExplorerMode = 'trends' | 'kmeans';

export function ExplorerView({
  sources,
  selectedSourceId,
  onSelectSource,
  dataBySource,
  fieldsBySource,
  maskedFields,
  chartTheme,
  onChangeChartTheme,
  chartContainerRef,
}: ExplorerViewProps) {
  const [explorerMode, setExplorerMode] = useState<ExplorerMode>('trends');
  const [chartType, setChartType] = useState<ChartType>('line');
  const [xField, setXField] = useState<'label' | 'region' | 'category'>('label');
  const [selectedY, setSelectedY] = useState<string[]>([]);
  const [searchText, setSearchText] = useState('');
  const [onlyAnomaly, setOnlyAnomaly] = useState(false);

  // Statistical engine rules & rolling window controls
  const [windowMode, setWindowMode] = useState<StatsWindowMode>('all');
  const [stdDevMode, setStdDevMode] = useState<StdDevMode>('sample');
  const [excludeOutliers, setExcludeOutliers] = useState(false);
  const [showForecast, setShowForecast] = useState(true);
  const [showRulesPanel, setShowRulesPanel] = useState(false);
  const [guardCheckResult, setGuardCheckResult] = useState<string | null>(null);

  // K-Means clustering controls
  const [clusterK, setClusterK] = useState<number>(3);
  const [clusterXKey, setClusterXKey] = useState<string>('');
  const [clusterYKey, setClusterYKey] = useState<string>('');
  const [clusterScope, setClusterScope] = useState<'axes' | 'all'>('axes');
  const [standardizeFeatures, setStandardizeFeatures] = useState<boolean>(true);
  const [selectedClusterId, setSelectedClusterId] = useState<number | null>(null);

  const fields = useMemo(
    () => fieldsBySource[selectedSourceId] || [],
    [fieldsBySource, selectedSourceId],
  );
  const numericFields = useMemo(() => fields.filter((f) => f.isNumeric), [fields]);
  const unmaskedNumericFields = useMemo(
    () => numericFields.filter((f) => !maskedFields.includes(f.key)),
    [numericFields, maskedFields],
  );

  const activeYFields = useMemo(() => {
    const validSelected = selectedY.filter((k) => numericFields.some((f) => f.key === k));
    if (validSelected.length > 0) return validSelected;
    return numericFields.slice(0, 2).map((f) => f.key);
  }, [selectedY, numericFields]);

  // Resolved X / Y axes for K-Means scatter plot (excluding masked fields)
  const resolvedClusterX = useMemo(() => {
    if (clusterXKey && unmaskedNumericFields.some((f) => f.key === clusterXKey)) {
      return clusterXKey;
    }
    return unmaskedNumericFields[0]?.key || '';
  }, [clusterXKey, unmaskedNumericFields]);

  const resolvedClusterY = useMemo(() => {
    if (
      clusterYKey &&
      clusterYKey !== resolvedClusterX &&
      unmaskedNumericFields.some((f) => f.key === clusterYKey)
    ) {
      return clusterYKey;
    }
    const fallback = unmaskedNumericFields.find((f) => f.key !== resolvedClusterX);
    return fallback?.key || unmaskedNumericFields[0]?.key || '';
  }, [clusterYKey, resolvedClusterX, unmaskedNumericFields]);

  const rawRows = dataBySource[selectedSourceId] || [];

  const reconciled = useMemo(
    () => reconcileTimeSeries(rawRows, { windowMode }),
    [rawRows, windowMode],
  );

  const filteredRows = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return reconciled.records.filter((row) => {
      if (onlyAnomaly && !row.isAnomaly) return false;
      if (!kw) return true;
      return (
        row.label.toLowerCase().includes(kw) ||
        row.region.toLowerCase().includes(kw) ||
        row.category.toLowerCase().includes(kw)
      );
    });
  }, [reconciled.records, searchText, onlyAnomaly]);

  const clusterFeatureKeys = useMemo(() => {
    if (clusterScope === 'all') {
      return unmaskedNumericFields.map((f) => f.key);
    }
    return Array.from(new Set([resolvedClusterX, resolvedClusterY].filter(Boolean)));
  }, [clusterScope, unmaskedNumericFields, resolvedClusterX, resolvedClusterY]);

  const clustering = useMemo(() => {
    if (explorerMode !== 'kmeans' || unmaskedNumericFields.length === 0) {
      return {
        k: 0,
        iterations: 0,
        inertia: 0,
        silhouetteScore: 0,
        assignments: {},
        clusters: [],
      };
    }
    return runKMeansClustering(
      filteredRows,
      clusterFeatureKeys,
      unmaskedNumericFields,
      clusterK,
      standardizeFeatures,
    );
  }, [
    explorerMode,
    filteredRows,
    clusterFeatureKeys,
    unmaskedNumericFields,
    clusterK,
    standardizeFeatures,
  ]);

  const activeClusterFilter =
    explorerMode === 'kmeans' &&
    selectedClusterId !== null &&
    clustering.clusters.some((c) => c.clusterId === selectedClusterId)
      ? selectedClusterId
      : null;

  const tableRows = useMemo(() => {
    if (activeClusterFilter === null) return filteredRows;
    return filteredRows.filter((r) => clustering.assignments[r.id] === activeClusterFilter);
  }, [filteredRows, activeClusterFilter, clustering.assignments]);

  const toggleMetric = (key: string) => {
    const base = activeYFields;
    if (base.includes(key)) {
      if (base.length === 1) return;
      setSelectedY(base.filter((k) => k !== key));
    } else if (base.length >= 4) {
      setSelectedY([...base.slice(1), key]);
    } else {
      setSelectedY([...base, key]);
    }
  };

  const activeSource = sources.find((s) => s.id === selectedSourceId);
  const primaryFieldKey = activeYFields.find((k) => !maskedFields.includes(k)) || '';
  const primaryField = fields.find((f) => f.key === primaryFieldKey);
  const summary = useMemo(() => {
    if (!primaryFieldKey) return null;
    return computeSummary(extractMetricValues(filteredRows, primaryFieldKey), {
      stdDevMode,
      excludeOutliers,
      minSampleSize: MIN_SUMMARY_SAMPLES,
    });
  }, [filteredRows, primaryFieldKey, stdDevMode, excludeOutliers]);

  const forecastSupportedChart =
    xField === 'label' && (chartType === 'line' || chartType === 'area' || chartType === 'composed');

  const forecast = useMemo(() => {
    if (
      explorerMode !== 'trends' ||
      !showForecast ||
      !primaryFieldKey ||
      maskedFields.includes(primaryFieldKey)
    ) {
      return null;
    }
    const { valid } = extractValidNumbers(extractMetricValues(filteredRows, primaryFieldKey));
    const clampNonNegative = valid.length > 0 && valid.every((v) => v >= 0);
    return computeLinearRegressionForecast(filteredRows, primaryFieldKey, {
      horizon: 7,
      minSamples: MIN_REGRESSION_SAMPLES,
      clampNonNegative,
    });
  }, [explorerMode, showForecast, primaryFieldKey, maskedFields, filteredRows]);

  const handleRunConstantGuardTest = () => {
    const flatHistory = Array.from({ length: 10 }, () => 100);
    const sameRes = evaluateZScore(100, flatHistory, { stdDevMode, minSamples: MIN_ZSCORE_SAMPLES });
    const jumpRes = evaluateZScore(150, flatHistory, { stdDevMode, minSamples: MIN_ZSCORE_SAMPLES });
    setGuardCheckResult(
      `恒定 10 条 [100] 测试：输入 100 → ${sameRes.reason}；输入 150 → ${jumpRes.reason}`,
    );
  };

  const handleRunLateDataTest = () => {
    const baseMs = Date.now() - 180_000;
    const sample: DataRecord[] = [
      { id: 't1', timestamp: new Date(baseMs).toISOString(), label: 'T+0', region: '华东', category: '测试', value: 100, idempotencyKey: 'k1' },
      { id: 't3', timestamp: new Date(baseMs + 120_000).toISOString(), label: 'T+2', region: '华东', category: '测试', value: 120, idempotencyKey: 'k3' },
      { id: 't3_dup', timestamp: new Date(baseMs + 120_000).toISOString(), label: 'T+2', region: '华东', category: '测试', value: 120, idempotencyKey: 'k3' },
      { id: 't2_late', timestamp: new Date(baseMs + 60_000).toISOString(), label: 'T+1', region: '华东', category: '测试', value: 110, idempotencyKey: 'k2' },
    ];
    const recRes = reconcileTimeSeries(sample, { watermarkMs: baseMs + 120_000 });
    const s = computeSummary(extractMetricValues(recRes.records, 'value'), { stdDevMode });
    setGuardCheckResult(
      `乱序与迟到测试：去重 ${recRes.duplicateCount} 条、乱序重排 ${recRes.outOfOrderCount} 条、迟到重算 ${recRes.lateCount} 条 → 排序后序列 [${recRes.records.map((r) => r.label).join(' → ')}]，均值 ${s.mean.toFixed(2)}，P95(R-7) ${s.p95.toFixed(2)}，标准差 ${s.stdDev.toFixed(2)}`,
    );
  };

  const clusterById = useMemo(
    () => new Map(clustering.clusters.map((c) => [c.clusterId, c])),
    [clustering.clusters],
  );

  const themeColors = CHART_THEMES[chartTheme].colors;

  const visibleSummaryFields = useMemo(
    () => unmaskedNumericFields.slice(0, 4),
    [unmaskedNumericFields],
  );

  const handleSourceSelect = (nextId: string) => {
    onSelectSource(nextId);
    setSelectedY([]);
    setClusterXKey('');
    setClusterYKey('');
    setSelectedClusterId(null);
  };

  return (
    <div className="space-y-6">
      {/* Controls bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 dark:bg-slate-900 dark:border-slate-800">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">分析模式</label>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg h-9 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setExplorerMode('trends')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    explorerMode === 'trends'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                  }`}
                >
                  多维图表分析
                </button>
                <button
                  type="button"
                  onClick={() => setExplorerMode('kmeans')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    explorerMode === 'kmeans'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                  }`}
                >
                  K-Means 客户分群
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">分析数据源</label>
              <select
                value={selectedSourceId}
                onChange={(e) => handleSourceSelect(e.target.value)}
                className="h-9 px-3 text-sm font-medium bg-white border border-slate-200 rounded-lg text-slate-900 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-100"
              >
                {sources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            </div>

            {explorerMode === 'trends' ? (
              <div>
                <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">维度分组 (X 轴)</label>
                <select
                  value={xField}
                  onChange={(e) => setXField(e.target.value as 'label' | 'region' | 'category')}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-100"
                >
                  <option value="label">时间序列</option>
                  <option value="region">业务区域</option>
                  <option value="category">业务分类</option>
                </select>
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">散点 X 轴特征</label>
                  <select
                    aria-label="散点 X 轴特征"
                    value={resolvedClusterX}
                    onChange={(e) => {
                      setClusterXKey(e.target.value);
                      setSelectedClusterId(null);
                    }}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-100"
                  >
                    {unmaskedNumericFields.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">散点 Y 轴特征</label>
                  <select
                    aria-label="散点 Y 轴特征"
                    value={resolvedClusterY}
                    onChange={(e) => {
                      setClusterYKey(e.target.value);
                      setSelectedClusterId(null);
                    }}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-100"
                  >
                    {unmaskedNumericFields.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
          </div>

          {explorerMode === 'trends' ? (
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg dark:bg-slate-800">
              {CHART_TYPES.map((ct) => (
                <button
                  key={ct}
                  type="button"
                  onClick={() => setChartType(ct)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    chartType === ct
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                  }`}
                >
                  {CHART_TYPE_META[ct].label}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">分群数 (K)</label>
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg h-9 dark:bg-slate-800">
                  {[2, 3, 4, 5].map((kVal) => (
                    <button
                      key={kVal}
                      type="button"
                      onClick={() => {
                        setClusterK(kVal);
                        setSelectedClusterId(null);
                      }}
                      className={`px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        clusterK === kVal
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                      }`}
                    >
                      K={kVal}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-500 mb-1 dark:text-slate-400">聚类特征范围</label>
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg h-9 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setClusterScope('axes')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      clusterScope === 'axes'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                    }`}
                  >
                    X/Y 双特征
                  </button>
                  <button
                    type="button"
                    onClick={() => setClusterScope('all')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      clusterScope === 'all'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                    }`}
                  >
                    全部可见特征 ({unmaskedNumericFields.length})
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {explorerMode === 'trends' ? (
          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500 mr-1 dark:text-slate-400">对比指标:</span>
                {numericFields.map((f) => {
                  const active = activeYFields.includes(f.key);
                  const masked = maskedFields.includes(f.key);
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => toggleMetric(f.key)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800/60'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      {f.label}
                      {masked ? ' (脱敏)' : ''}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <ChartThemePicker value={chartTheme} onChange={onChangeChartTheme} />
                <p className="text-xs text-slate-500 dark:text-slate-400">{CHART_TYPE_META[chartType].desc}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs dark:border-slate-800/80">
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex items-center gap-1.5">
                  <span className="text-slate-500 whitespace-nowrap dark:text-slate-400">滚动窗口</span>
                  <select
                    aria-label="滚动统计窗口"
                    value={windowMode}
                    onChange={(e) => setWindowMode(e.target.value as StatsWindowMode)}
                    className="h-8 px-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                  >
                    {(Object.keys(STATS_WINDOW_LABELS) as StatsWindowMode[]).map((modeKey) => (
                      <option key={modeKey} value={modeKey}>
                        {STATS_WINDOW_LABELS[modeKey]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="inline-flex items-center gap-1.5">
                  <span className="text-slate-500 whitespace-nowrap dark:text-slate-400">标准差</span>
                  <select
                    aria-label="标准差口径"
                    value={stdDevMode}
                    onChange={(e) => setStdDevMode(e.target.value as StdDevMode)}
                    className="h-8 px-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                  >
                    <option value="sample">样本标准差 (n-1)</option>
                    <option value="population">总体标准差 (n)</option>
                  </select>
                </div>

                <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer whitespace-nowrap dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={excludeOutliers}
                    onChange={(e) => setExcludeOutliers(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 dark:border-slate-700 dark:text-blue-400"
                  />
                  均值剔除 IQR 极端异常值
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer whitespace-nowrap dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={showForecast}
                    onChange={(e) => setShowForecast(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 dark:border-slate-700 dark:text-indigo-400"
                  />
                  线性回归与短期趋势预测
                </label>
              </div>

              <button
                type="button"
                onClick={() => setShowRulesPanel((prev) => !prev)}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer whitespace-nowrap shrink-0 dark:text-blue-400"
              >
                {showRulesPanel ? '收起统计口径说明' : '查看统计口径与保护规则'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs text-slate-600 dark:border-slate-800/80 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={standardizeFeatures}
                  onChange={(e) => setStandardizeFeatures(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 dark:border-slate-700 dark:text-blue-400"
                />
                <span>Z-Score 量纲标准化（消除不同指标单位差异）</span>
              </label>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                聚类算法: K-Means++ · 收敛迭代 {clustering.iterations} 轮 · 轮廓系数{' '}
                {clustering.silhouetteScore.toFixed(3)} · SSE {clustering.inertia.toFixed(1)}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <ChartThemePicker value={chartTheme} onChange={onChangeChartTheme} />
              {activeClusterFilter !== null && (
                <button
                  type="button"
                  onClick={() => setSelectedClusterId(null)}
                  className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer whitespace-nowrap dark:text-blue-400"
                >
                  查看全部分群
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main Chart Viewport */}
      <section
        ref={chartContainerRef}
        className="bg-white border border-slate-200 rounded-xl p-5 dark:bg-slate-900 dark:border-slate-800"
      >
        {explorerMode === 'trends' ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {activeSource?.name || '数据分析'} — {CHART_TYPE_META[chartType].label}
                </h2>
                {summary && primaryField && (
                  <div className="space-y-1 mt-1">
                    <p className="text-xs text-slate-600 font-mono tabular-nums dark:text-slate-300">
                      {primaryField.label}: 均值 {summary.mean.toFixed(2)} · 中位数 {summary.median.toFixed(2)} ·{' '}
                      标准差({summary.stdDevMode === 'sample' ? 'n-1' : 'n'}){' '}
                      {summary.insufficientSamples
                        ? '样本不足'
                        : summary.zeroStdDev
                          ? '0.00 (恒定)'
                          : summary.stdDev.toFixed(2)}{' '}
                      · 最小 {summary.min.toFixed(2)} · 最大 {summary.max.toFixed(2)} · P95(R-7){' '}
                      {summary.p95.toFixed(2)}
                    </p>
                    <p className="text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      窗口 {STATS_WINDOW_LABELS[windowMode]} · 有效 {summary.validCount} 条
                      {summary.ignoredCount > 0 ? ` · 忽略空值/非法值 ${summary.ignoredCount} 条` : ''}
                      {summary.excludedOutlierCount > 0
                        ? ` · 剔除 IQR 异常 ${summary.excludedOutlierCount} 条`
                        : ''}
                      {reconciled.duplicateCount > 0 ? ` · 去重 ${reconciled.duplicateCount} 条` : ''}
                      {reconciled.outOfOrderCount > 0
                        ? ` · 乱序重排 ${reconciled.outOfOrderCount} 条`
                        : ''}
                      {summary.statusNote ? ` · ${summary.statusNote}` : ''}
                    </p>
                  </div>
                )}
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap dark:text-slate-400">
                匹配 {filteredRows.length} 条记录
              </span>
            </div>

            {showRulesPanel && (
              <div className="mb-4 bg-slate-50 border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-800/60 dark:border-slate-800">
                <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 dark:border-slate-800">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">统计引擎数学规则与异常保护</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRunConstantGuardTest}
                      className="h-7 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800"
                    >
                      演练恒定序列 (σ=0)
                    </button>
                    <button
                      type="button"
                      onClick={handleRunLateDataTest}
                      className="h-7 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800"
                    >
                      演练乱序/迟到重算
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-medium dark:border-slate-800 dark:text-slate-400">
                        <th className="py-2 px-4 whitespace-nowrap">指标 / 机制</th>
                        <th className="py-2 px-4 whitespace-nowrap">默认数学定义</th>
                        <th className="py-2 px-4">边界与异常处理规则</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70 text-slate-700 dark:text-slate-200">
                      <tr>
                        <td className="py-2 px-4 font-medium whitespace-nowrap">均值 (Mean)</td>
                        <td className="py-2 px-4 font-mono whitespace-nowrap">Σx / n</td>
                        <td className="py-2 px-4">严格忽略 null、空串、NaN、Infinity；支持可选 Tukey IQR 剔除极端值。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 font-medium whitespace-nowrap">标准差 (StdDev)</td>
                        <td className="py-2 px-4 font-mono whitespace-nowrap">样本 σ (n-1)</td>
                        <td className="py-2 px-4">默认贝塞尔无偏修正，可切换总体标准差 (n)；有效样本 &lt; {MIN_SUMMARY_SAMPLES} 时标记样本不足。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 font-medium whitespace-nowrap">中位数 / P95</td>
                        <td className="py-2 px-4 font-mono whitespace-nowrap">R-7 线性插值</td>
                        <td className="py-2 px-4">与 NumPy / Pandas / Excel PERCENTILE.INC 一致：pos = p × (n - 1)。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 font-medium whitespace-nowrap">Z-Score 告警</td>
                        <td className="py-2 px-4 font-mono whitespace-nowrap">(x - μ) / σ</td>
                        <td className="py-2 px-4">最小历史样本 ≥ {MIN_ZSCORE_SAMPLES}；σ = 0 严禁除零，若新值与 μ 相同则 Z=0，突变则标记阶跃异常。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 font-medium whitespace-nowrap">时间序列重算</td>
                        <td className="py-2 px-4 whitespace-nowrap">去重 + 水位线排序</td>
                        <td className="py-2 px-4">按幂等键去重，按 timestamp 升序重排迟到/乱序数据，并按滚动窗口自动重算指标。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 font-medium whitespace-nowrap">线性回归预测</td>
                        <td className="py-2 px-4 font-mono whitespace-nowrap">OLS + t 分布 95% 区间</td>
                        <td className="py-2 px-4">
                          最小有效样本 ≥ {MIN_REGRESSION_SAMPLES}，输出斜率、拟合优度 R² 与 95% 预测区间；日度序列按「天」外推，高频实时流自动按「采样步」拟合并标注真实采集间隔。
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                {guardCheckResult && (
                  <div className="px-4 py-2.5 border-t border-slate-200 bg-white text-xs text-slate-700 font-mono leading-relaxed dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
                    {guardCheckResult}
                  </div>
                )}
              </div>
            )}

            <ChartRenderer
              chartType={chartType}
              data={filteredRows}
              fields={fields}
              xField={xField}
              yFields={activeYFields}
              maskedFields={maskedFields}
              showAnomalyMarkers
              chartTheme={chartTheme}
              height={370}
              forecast={forecastSupportedChart ? forecast : null}
            />

            {showForecast && primaryField && forecast && (
              <div className="mt-4 pt-4 border-t border-slate-200 space-y-3 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {primaryField.label} · 未来 {forecast.horizon}{' '}
                      {forecast.xUnit === 'day' ? '天' : '个采样步'}线性趋势预测
                    </h3>
                    {forecast.status === 'ok' && (
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                          forecast.trendDirection === 'up'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : forecast.trendDirection === 'down'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {forecast.trendDirection === 'up' ? (
                          <TrendingUp className="w-3.5 h-3.5" />
                        ) : forecast.trendDirection === 'down' ? (
                          <TrendingDown className="w-3.5 h-3.5" />
                        ) : (
                          <Minus className="w-3.5 h-3.5" />
                        )}
                        {forecast.trendDirection === 'up'
                          ? '呈上行趋势'
                          : forecast.trendDirection === 'down'
                            ? '呈下行趋势'
                            : '走势平稳'}
                      </span>
                    )}
                    {!forecastSupportedChart && (
                      <span className="text-[11px] text-amber-700 dark:text-amber-400">
                        （当前图表/分组不支持叠加曲线，切换为「时间序列 + 折线/面积/组合图」即可查看预测走势）
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">{forecast.statusNote}</span>
                </div>

                {forecast.status === 'ok' ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div className="bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 dark:bg-slate-800/60 dark:border-slate-800">
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">斜率 ({forecast.xUnit === 'day' ? '每日' : '每步'})</div>
                        <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5 dark:text-slate-100">
                          {forecast.slope >= 0 ? '+' : ''}
                          {forecast.slope.toFixed(2)}
                          {primaryField.unit ? ` ${primaryField.unit}` : ''}
                        </div>
                      </div>
                      <div
                        className={`rounded-lg px-3 py-2 border ${
                          forecast.rSquared < 0.3
                            ? 'bg-amber-50/70 border-amber-200/90 dark:bg-amber-950/40 dark:border-amber-800/60'
                            : 'bg-slate-50 border-slate-200/80 dark:bg-slate-800/60 dark:border-slate-800'
                        }`}
                      >
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">拟合优度 R² / 残差标准误</div>
                        <div
                          className={`font-mono tabular-nums font-semibold mt-0.5 ${
                            forecast.rSquared < 0.3 ? 'text-amber-800 dark:text-amber-300' : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {forecast.rSquared.toFixed(3)} / {forecast.residualStdErr.toFixed(2)}
                        </div>
                      </div>
                      <div className="bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 dark:bg-slate-800/60 dark:border-slate-800">
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {forecast.xUnit === 'day'
                            ? `预计未来 ${forecast.horizon} 天累计 / 日均`
                            : `预计未来 ${forecast.horizon} 步累计 / 步均`}
                        </div>
                        <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5 dark:text-slate-100">
                          {formatNumber(forecast.predictedTotal, 1)} / {formatNumber(forecast.predictedMean, 1)}
                          {primaryField.unit ? ` ${primaryField.unit}` : ''}
                        </div>
                      </div>
                      <div className="bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 dark:bg-slate-800/60 dark:border-slate-800">
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          第 {forecast.horizon} {forecast.xUnit === 'day' ? '天' : '步'}较当前观测变化
                        </div>
                        <div
                          className={`font-mono tabular-nums font-semibold mt-0.5 ${
                            forecast.predictedChangePct === null
                              ? 'text-slate-600 dark:text-slate-300'
                              : forecast.predictedChangePct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {forecast.predictedChangePct === null
                            ? '-'
                            : `${forecast.predictedChangePct >= 0 ? '+' : ''}${forecast.predictedChangePct.toFixed(1)}%`}
                        </div>
                      </div>
                    </div>

                    {forecast.rSquared < 0.3 && (
                      <div
                        role="status"
                        className="flex items-start gap-2 px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200"
                      >
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                        <p className="leading-relaxed">
                          <span className="font-semibold">弱拟合警示：</span>
                          当前线性拟合优度 R² ={' '}
                          <span className="font-mono tabular-nums">{forecast.rSquared.toFixed(3)}</span>
                          （&lt; 0.300），样本波动较大或存在非线性特征，模型解释力较弱，以下预测值与 95% 区间仅供参考。
                        </p>
                      </div>
                    )}

                    <div className="overflow-x-auto border border-slate-200/80 rounded-lg dark:border-slate-800">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                            <th className="py-1.5 px-3 whitespace-nowrap">预测期</th>
                            {forecast.forecast.map((fp) => (
                              <th key={fp.step} className="py-1.5 px-3 whitespace-nowrap text-right font-mono tabular-nums">
                                {fp.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                          <tr>
                            <td className="py-1.5 px-3 text-slate-600 whitespace-nowrap dark:text-slate-300">预测值</td>
                            {forecast.forecast.map((fp) => (
                              <td key={fp.step} className="py-1.5 px-3 text-right font-mono tabular-nums font-semibold text-indigo-700 whitespace-nowrap dark:text-indigo-300">
                                {formatNumber(fp.predicted, 1)}
                                {primaryField.unit ? ` ${primaryField.unit}` : ''}
                              </td>
                            ))}
                          </tr>
                          <tr>
                            <td className="py-1.5 px-3 text-slate-500 whitespace-nowrap dark:text-slate-400">95% 区间</td>
                            {forecast.forecast.map((fp) => (
                              <td key={fp.step} className="py-1.5 px-3 text-right font-mono tabular-nums text-[11px] text-slate-500 whitespace-nowrap dark:text-slate-400">
                                {formatNumber(fp.lower, 0)} ~ {formatNumber(fp.upper, 0)}
                              </td>
                            ))}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">{forecast.statusNote}</p>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {activeSource?.name || '数据分析'} — K-Means 客户分群散点分布
                </h2>
                <p className="text-xs text-slate-500 mt-1 dark:text-slate-400">
                  菱形标记代表各群组均值质心；点击下方分群特征行可高亮聚焦对应群体。
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                有效样本 {filteredRows.length} 条 · 共 {clustering.k} 个分群
              </span>
            </div>

            <ClusterScatterChart
              records={filteredRows}
              fields={fields}
              xKey={resolvedClusterX}
              yKey={resolvedClusterY}
              clustering={clustering}
              selectedClusterId={activeClusterFilter}
              maskedFields={maskedFields}
              chartTheme={chartTheme}
              height={390}
            />
          </>
        )}
      </section>

      {/* Cluster Portrait & Centroid Matrix (only in K-Means mode) */}
      {explorerMode === 'kmeans' && clustering.clusters.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">分群特征画像与质心均值</h3>
              <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                点击任意分群行可在散点图与明细表中筛选该群样本。
              </p>
            </div>
            {activeClusterFilter !== null && (
              <button
                type="button"
                onClick={() => setSelectedClusterId(null)}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer whitespace-nowrap dark:text-blue-400"
              >
                重置筛选
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2.5 px-5 whitespace-nowrap">分群</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">行为特征画像</th>
                  <th className="py-2.5 px-4 whitespace-nowrap text-right">样本数 (占比)</th>
                  {visibleSummaryFields.map((f) => (
                    <th key={f.key} className="py-2.5 px-4 whitespace-nowrap text-right">
                      {f.label}均值
                    </th>
                  ))}
                  <th className="py-2.5 px-4 whitespace-nowrap">高频区域 / 分类</th>
                  <th className="py-2.5 px-5 whitespace-nowrap text-right">异常样本</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800/80">
                {clustering.clusters.map((cluster) => {
                  const isSelected = activeClusterFilter === cluster.clusterId;
                  return (
                    <tr
                      key={cluster.clusterId}
                      onClick={() =>
                        setSelectedClusterId(isSelected ? null : cluster.clusterId)
                      }
                      className={`h-11 transition-colors cursor-pointer ${
                        isSelected ? 'bg-blue-50/70 dark:bg-blue-950/40' : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <td className="px-5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                        <span className="inline-flex items-center gap-2">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-xs shrink-0"
                            style={{
                              backgroundColor:
                                themeColors[cluster.clusterId % themeColors.length],
                            }}
                          />
                          <span>{cluster.name}</span>
                        </span>
                      </td>
                      <td className="px-4 text-slate-700 whitespace-nowrap dark:text-slate-200">{cluster.portrait}</td>
                      <td className="px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap dark:text-slate-100">
                        {cluster.count} 条 ({cluster.sharePct.toFixed(1)}%)
                      </td>
                      {visibleSummaryFields.map((f) => (
                        <td
                          key={f.key}
                          className="px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap dark:text-slate-100"
                        >
                          {formatExactNumber(cluster.centroid[f.key], f.unit)}
                        </td>
                      ))}
                      <td className="px-4 text-slate-600 whitespace-nowrap dark:text-slate-300">
                        {cluster.topRegion} · {cluster.topCategory}
                      </td>
                      <td className="px-5 text-right font-mono tabular-nums whitespace-nowrap">
                        {cluster.anomalyCount > 0 ? (
                          <span className="text-red-600 font-medium dark:text-red-400">{cluster.anomalyCount}</span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* High-Density Data Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">明细数据预览</h3>
            {activeClusterFilter !== null && (
              <span className="text-xs text-slate-500 font-mono tabular-nums dark:text-slate-400">
                已筛选 {clusterById.get(activeClusterFilter)?.name}（{tableRows.length} 条）
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer whitespace-nowrap dark:text-slate-300">
              <input
                type="checkbox"
                checked={onlyAnomaly}
                onChange={(e) => setOnlyAnomaly(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 dark:border-slate-700 dark:text-blue-400"
              />
              仅看异常点
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜索时间/区域/分类"
                className="h-8 pl-8 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600 w-48 dark:bg-slate-800/60 dark:border-slate-800 dark:focus:bg-slate-900"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 px-4 whitespace-nowrap">时间标签</th>
                {explorerMode === 'kmeans' && (
                  <th className="py-2.5 px-4 whitespace-nowrap">所属分群</th>
                )}
                <th className="py-2.5 px-4 whitespace-nowrap">区域</th>
                <th className="py-2.5 px-4 whitespace-nowrap">分类</th>
                {fields.map((f) => (
                  <th
                    key={f.key}
                    className={`py-2.5 px-4 whitespace-nowrap ${f.isNumeric ? 'text-right' : 'text-left'}`}
                  >
                    {f.label}
                  </th>
                ))}
                <th className="py-2.5 px-4 whitespace-nowrap text-right">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800/80">
              {tableRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={fields.length + (explorerMode === 'kmeans' ? 5 : 4)}
                    className="py-10 text-center text-slate-500 dark:text-slate-400"
                  >
                    没有匹配的明细记录
                  </td>
                </tr>
              ) : (
                tableRows
                  .slice()
                  .reverse()
                  .slice(0, 30)
                  .map((row) => {
                    const clusterMeta =
                      explorerMode === 'kmeans'
                        ? clusterById.get(clustering.assignments[row.id] ?? 0)
                        : undefined;
                    return (
                      <tr key={row.id} className="hover:bg-slate-50/80 transition-colors h-10 dark:hover:bg-slate-800/70">
                        <td className="px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap dark:text-slate-300">
                          {row.label}
                        </td>
                        {explorerMode === 'kmeans' && (
                          <td className="px-4 whitespace-nowrap text-slate-800 dark:text-slate-200">
                            {clusterMeta ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="inline-block w-2 h-2 rounded-xs shrink-0"
                                  style={{
                                    backgroundColor:
                                      themeColors[clusterMeta.clusterId % themeColors.length],
                                  }}
                                />
                                <span>{clusterMeta.name}</span>
                              </span>
                            ) : (
                              '-'
                            )}
                          </td>
                        )}
                        <td className="px-4 text-slate-700 whitespace-nowrap dark:text-slate-200">{row.region}</td>
                        <td className="px-4 text-slate-700 whitespace-nowrap dark:text-slate-200">{row.category}</td>
                        {fields.map((f) => {
                          const masked = maskedFields.includes(f.key);
                          return (
                            <td
                              key={f.key}
                              className={`px-4 whitespace-nowrap ${
                                f.isNumeric
                                  ? 'text-right font-mono tabular-nums text-slate-900 dark:text-slate-100'
                                  : 'text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {masked ? (
                                <span className="text-slate-400">{maskFieldValue(row[f.key])}</span>
                              ) : (
                                formatExactNumber(row[f.key], f.unit)
                              )}
                            </td>
                          );
                        })}
                        <td className="px-4 text-right whitespace-nowrap">
                          {row.isAnomaly ? (
                            <span className="font-medium text-red-600 dark:text-red-400">异常</span>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400">正常</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
