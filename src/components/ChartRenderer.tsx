import { useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { ShieldAlert } from 'lucide-react';
import {
  CHART_THEMES,
  type ChartThemeId,
  type ChartType,
  type DataRecord,
  type FieldDefinition,
  type LinearRegressionForecast,
} from '../types';
import { formatNumber } from '../lib/stats';
import { useTheme } from '../lib/theme';

interface ChartRendererProps {
  chartType: ChartType;
  data: DataRecord[];
  fields: FieldDefinition[];
  xField: string;
  yFields: string[];
  maskedFields?: string[];
  showAnomalyMarkers?: boolean;
  chartTheme?: ChartThemeId;
  height?: number;
  forecast?: LinearRegressionForecast | null;
  isLive?: boolean;
  enableAnimations?: boolean;
}

const MARGIN_DEFAULT = { top: 12, right: 16, left: 0, bottom: 4 } as const;
const ANIM_DURATION_MS = 450;
const ANIM_EASING = 'ease-out' as const;

function PulseDotShape({
  cx,
  cy,
  color,
  radius = 4.5,
  variant = 'live',
}: {
  cx?: number;
  cy?: number;
  color: string;
  radius?: number;
  variant?: 'live' | 'anomaly';
}) {
  if (typeof cx !== 'number' || typeof cy !== 'number' || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    return null;
  }
  const isAnomaly = variant === 'anomaly';
  return (
    <g className="pointer-events-none">
      <circle
        cx={cx}
        cy={cy}
        r={radius + 1}
        fill={color}
        className={isAnomaly ? 'chart-anomaly-ring' : 'chart-pulse-ring'}
      />
      {!isAnomaly && (
        <circle
          cx={cx}
          cy={cy}
          r={radius + 1}
          fill={color}
          className="chart-pulse-ring-delayed"
        />
      )}
      <circle
        cx={cx}
        cy={cy}
        r={radius}
        fill={color}
        stroke="#FFFFFF"
        strokeWidth={2}
      />
    </g>
  );
}

function CustomTooltip({
  active,
  payload,
  label,
  fieldMap,
  forecastUnit,
}: {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number | string | [number, number];
    color?: string;
    dataKey?: string;
    payload?: DataRecord & { __isForecast?: boolean };
  }>;
  label?: string;
  fieldMap: Map<string, FieldDefinition>;
  forecastUnit?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const rowPayload = payload[0]?.payload;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2.5 shadow-sm text-xs">
      <div className="font-medium text-slate-900 dark:text-slate-100 mb-1.5 flex items-center gap-2">
        <span className="tabular-nums">{label || rowPayload?.label || ''}</span>
        {rowPayload?.__isForecast ? (
          <span className="text-indigo-600 dark:text-indigo-400 font-medium">· 趋势预测</span>
        ) : rowPayload?.isAnomaly ? (
          <span className="text-red-600 dark:text-red-400 font-medium">· 异常波动</span>
        ) : null}
      </div>
      <div className="space-y-1">
        {payload.map((entry, idx) => {
          const dataKey = entry.dataKey ? String(entry.dataKey) : '';
          const def = dataKey ? fieldMap.get(dataKey) : undefined;
          const displayName = def?.label || entry.name || dataKey || '';
          const unit =
            def?.unit ??
            (dataKey === '__trendFit' || dataKey === '__forecast' || dataKey === '__forecastBand'
              ? forecastUnit
              : undefined);
          let valText: string;
          if (Array.isArray(entry.value) && entry.value.length === 2) {
            valText = `${formatNumber(Number(entry.value[0]), 2)} ~ ${formatNumber(Number(entry.value[1]), 2)}`;
          } else if (typeof entry.value === 'number') {
            valText = formatNumber(entry.value, 2);
          } else {
            valText = String(entry.value ?? '-');
          }
          return (
            <div key={`${displayName}-${idx}`} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span
                  className="inline-block w-2 h-2 rounded-sm shrink-0"
                  style={{ backgroundColor: entry.color || '#2563EB' }}
                />
                {displayName}
              </span>
              <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                {valText}
                {unit ? ` ${unit}` : ''}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ChartRenderer({
  chartType,
  data,
  fields,
  xField,
  yFields,
  maskedFields = [],
  showAnomalyMarkers = true,
  chartTheme = 'techBlue',
  height = 290,
  forecast = null,
  isLive = false,
  enableAnimations = false,
}: ChartRendererProps) {
  // Disable SVG path tweening during live streaming so vertex/anomaly dots never lag behind the curve
  const { isDark } = useTheme();
  const gridStroke = isDark ? '#1E293B' : '#E2E8F0';
  const axisTickColor = isDark ? '#94A3B8' : '#64748B';
  const polarStroke = isDark ? '#334155' : '#CBD5E1';
  const polarAngleColor = isDark ? '#CBD5E1' : '#334155';
  const legendColor = isDark ? '#CBD5E1' : '#475569';
  const dotRingColor = isDark ? '#0F172A' : '#FFFFFF';
  const gridProps = { strokeDasharray: '3 3', stroke: gridStroke, vertical: false } as const;
  const axisTick = { fontSize: 11, fill: axisTickColor } as const;
  const shouldAnimate = isLive ? false : enableAnimations;
  const fieldMap = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);

  const activeYFields = useMemo(() => {
    const visible = yFields.filter((key) => !maskedFields.includes(key));
    if (visible.length > 0) return visible;
    return fields.filter((f) => f.isNumeric && !maskedFields.includes(f.key)).slice(0, 1).map((f) => f.key);
  }, [yFields, fields, maskedFields]);

  const allRequestedMasked =
    yFields.length > 0 && yFields.every((key) => maskedFields.includes(key));

  // Aggregated grouped data for Pie, Radar, and grouped X-axis (region/category)
  const aggregatedByGroup = useMemo(() => {
    const groupKey = xField === 'label' ? 'region' : xField;
    const primaryY = activeYFields[0];
    if (!primaryY) return [];
    const buckets = new Map<
      string,
      { name: string; count: number; sums: Record<string, number>; hasAnomaly: boolean }
    >();
    data.forEach((row) => {
      const name = String(row[groupKey] ?? row.region ?? '其他');
      const entry = buckets.get(name) || { name, count: 0, sums: {}, hasAnomaly: false };
      entry.count += 1;
      if (row.isAnomaly) entry.hasAnomaly = true;
      activeYFields.forEach((yk) => {
        entry.sums[yk] = (entry.sums[yk] || 0) + (Number(row[yk]) || 0);
      });
      buckets.set(name, entry);
    });
    return Array.from(buckets.values()).map((b) => {
      const obj: Record<string, string | number | boolean> = {
        name: b.name,
        [groupKey]: b.name,
        label: b.name,
        isAnomaly: b.hasAnomaly,
      };
      activeYFields.forEach((yk) => {
        const unit = fieldMap.get(yk)?.unit || '';
        const isRateOrMean = unit === '%' || unit === 'ms' || unit === '元' || yk.toLowerCase().includes('rate') || yk.toLowerCase().includes('pct');
        const val = isRateOrMean ? (b.sums[yk] || 0) / b.count : b.sums[yk] || 0;
        obj[yk] = Math.round(val * 100) / 100;
      });
      return obj;
    });
  }, [data, xField, activeYFields, fieldMap]);

  const isForecastActive = Boolean(
    forecast &&
      forecast.status === 'ok' &&
      forecast.forecast.length > 0 &&
      xField === 'label' &&
      !maskedFields.includes(forecast.metricKey) &&
      (chartType === 'line' || chartType === 'area' || chartType === 'composed'),
  );

  const forecastUnit = useMemo(() => {
    if (!isForecastActive || !forecast) return undefined;
    return fieldMap.get(forecast.metricKey)?.unit;
  }, [isForecastActive, forecast, fieldMap]);

  const seriesData = useMemo(() => {
    if (xField !== 'label') return aggregatedByGroup as unknown as DataRecord[];
    if (!isForecastActive || !forecast) return data;

    const historyRows = data.map((row, idx) => {
      const fittedVal = forecast.fittedById[row.id];
      const isLast = idx === data.length - 1;
      const out: Record<string, unknown> = { ...row };
      if (fittedVal !== undefined) {
        out.__trendFit = fittedVal;
      }
      if (isLast && fittedVal !== undefined) {
        // Anchor dashed forecast curve and 95% band at last historical point for seamless continuity
        out.__forecast = fittedVal;
        out.__forecastBand = [fittedVal, fittedVal];
      }
      return out as DataRecord;
    });

    const forecastRows = forecast.forecast.map((fp) => ({
      id: `fc_${fp.step}`,
      timestamp: fp.timestamp,
      label: fp.label,
      region: '-',
      category: '趋势预测',
      __isForecast: true,
      __forecast: fp.predicted,
      __forecastBand: [fp.lower, fp.upper],
    })) as unknown as DataRecord[];

    return [...historyRows, ...forecastRows];
  }, [xField, data, aggregatedByGroup, isForecastActive, forecast]);

  // Auto-enable dual Y-axes in line/area charts when metric magnitudes differ by >10x
  const dualAxisConfig = useMemo(() => {
    const disabledConfig = {
      enabled: false,
      leftKeys: activeYFields,
      rightKeys: [] as string[],
      axisByKey: new Map<string, 'left' | 'right'>(),
    };
    const canAutoDual =
      (chartType === 'line' || chartType === 'area') && activeYFields.length >= 2 && seriesData.length > 0;
    if (!canAutoDual) {
      return disabledConfig;
    }
    const maxByKey = activeYFields.map((key) => {
      let maxAbs = 0;
      for (const row of seriesData) {
        const val = Number(row[key]);
        if (Number.isFinite(val)) {
          maxAbs = Math.max(maxAbs, Math.abs(val));
        }
      }
      return { key, maxAbs };
    });
    const nonZero = maxByKey.filter((m) => m.maxAbs > 0);
    if (nonZero.length < 2) {
      return disabledConfig;
    }
    const globalMax = Math.max(...nonZero.map((m) => m.maxAbs));
    const globalMin = Math.min(...nonZero.map((m) => m.maxAbs));
    if (globalMax / globalMin <= 10) {
      return disabledConfig;
    }
    const primaryMax = maxByKey[0].maxAbs || globalMax;
    const axisByKey = new Map<string, 'left' | 'right'>();
    const leftKeys: string[] = [];
    const rightKeys: string[] = [];
    maxByKey.forEach((m, idx) => {
      if (idx === 0) {
        axisByKey.set(m.key, 'left');
        leftKeys.push(m.key);
      } else {
        const ratio =
          primaryMax > 0 && m.maxAbs > 0
            ? Math.max(primaryMax / m.maxAbs, m.maxAbs / primaryMax)
            : 0;
        if (ratio > 10) {
          axisByKey.set(m.key, 'right');
          rightKeys.push(m.key);
        } else {
          axisByKey.set(m.key, 'left');
          leftKeys.push(m.key);
        }
      }
    });
    if (rightKeys.length === 0) {
      return disabledConfig;
    }
    return { enabled: true, leftKeys, rightKeys, axisByKey };
  }, [chartType, activeYFields, seriesData]);

  const scatterPoints = useMemo(() => {
    const xKey = activeYFields[0];
    const yKey = activeYFields[1] || activeYFields[0];
    return data.map((row, idx) => ({
      ...row,
      sx: activeYFields.length >= 2 ? Number(row[xKey]) || 0 : idx + 1,
      sy: Number(row[yKey]) || 0,
      sz: row.isAnomaly ? 180 : 70,
    }));
  }, [data, activeYFields]);

  if (allRequestedMasked) {
    return (
      <div
        className="flex flex-col items-center justify-center text-center px-6 bg-slate-50/70 dark:bg-slate-800/50 rounded-lg"
        style={{ height }}
      >
        <ShieldAlert className="w-6 h-6 text-slate-400 dark:text-slate-500 mb-2" />
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">当前角色无权查看该敏感指标</p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          字段已在数据权限策略中脱敏隐藏，如需访问请联系管理员调整角色权限。
        </p>
      </div>
    );
  }

  if (data.length === 0 || activeYFields.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center text-center px-6 bg-slate-50/70 dark:bg-slate-800/50 rounded-lg"
        style={{ height }}
      >
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">暂无可展示的统计数据</p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">请调整筛选条件或接入新的数据源。</p>
      </div>
    );
  }

  const palette = CHART_THEMES[chartTheme].colors;
  const getLabel = (key: string) => fieldMap.get(key)?.label || key;
  const getColor = (idx: number) => palette[idx % palette.length];

  const lastObservedRow = xField === 'label' && data.length > 0 ? data[data.length - 1] : null;
  const lastObservedId = lastObservedRow?.id ?? null;

  const renderSeriesDot =
    (seriesIdx: number, seriesColor: string, enableAnomaly: boolean) =>
    (dotProps: {
      cx?: number;
      cy?: number;
      index?: number;
      payload?: DataRecord & { __isForecast?: boolean };
    }) => {
      const { cx, cy, index, payload } = dotProps;
      const dotKey = `dot-${seriesIdx}-${payload?.id ?? index ?? 'x'}`;
      if (
        typeof cx !== 'number' ||
        typeof cy !== 'number' ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !payload ||
        payload.__isForecast
      ) {
        return <g key={dotKey} />;
      }

      const isAnomalyPoint = enableAnomaly && showAnomalyMarkers && Boolean(payload.isAnomaly);
      const isLiveTip =
        isLive &&
        xField === 'label' &&
        lastObservedId !== null &&
        payload.id === lastObservedId;

      if (!isAnomalyPoint && !isLiveTip) {
        return <g key={dotKey} />;
      }

      const dotColor = isAnomalyPoint ? '#DC2626' : seriesColor;
      const variant = isAnomalyPoint ? 'anomaly' : 'live';
      const radius = isAnomalyPoint ? 5 : 4.5;

      return (
        <PulseDotShape
          key={dotKey}
          cx={cx}
          cy={cy}
          color={dotColor}
          radius={radius}
          variant={variant}
        />
      );
    };

  const forecastAxisLabel =
    forecast?.xUnit === 'day'
      ? `未来 ${forecast.horizon} 天预测`
      : forecast
        ? `未来 ${forecast.horizon} 步预测`
        : '趋势预测';

  const getAxisId = (key: string): 'left' | 'right' | undefined =>
    dualAxisConfig.enabled ? dualAxisConfig.axisByKey.get(key) || 'left' : undefined;

  const getLegendName = (key: string): string => {
    const base = getLabel(key);
    if (!dualAxisConfig.enabled) return base;
    return (dualAxisConfig.axisByKey.get(key) || 'left') === 'right' ? `${base} (右轴)` : `${base} (左轴)`;
  };

  const renderForecastOverlays = (yAxisId?: string) => {
    if (!isForecastActive || !forecast) return null;
    const axisProp = yAxisId ? { yAxisId } : {};
    return (
      <>
        {forecast.lastObservedLabel && (
          <ReferenceLine
            {...axisProp}
            x={forecast.lastObservedLabel}
            stroke="#94A3B8"
            strokeDasharray="4 4"
            label={{
              value: '预测起点',
              position: 'insideTopRight',
              fill: '#64748B',
              fontSize: 10,
            }}
          />
        )}
        <Area
          {...axisProp}
          type="linear"
          dataKey="__forecastBand"
          name="95% 预测区间"
          stroke="none"
          fill="#6366F1"
          fillOpacity={0.14}
          isAnimationActive={shouldAnimate}
          animationDuration={ANIM_DURATION_MS}
          animationEasing={ANIM_EASING}
        />
        <Line
          {...axisProp}
          type="linear"
          dataKey="__trendFit"
          name="历史回归拟合"
          stroke="#475569"
          strokeWidth={1.75}
          strokeDasharray="5 4"
          dot={false}
          activeDot={{ r: 4, stroke: '#FFFFFF', strokeWidth: 2 }}
          connectNulls={false}
          isAnimationActive={shouldAnimate}
          animationDuration={ANIM_DURATION_MS}
          animationEasing={ANIM_EASING}
        />
        <Line
          {...axisProp}
          type="linear"
          dataKey="__forecast"
          name={forecastAxisLabel}
          stroke="#4F46E5"
          strokeWidth={2}
          strokeDasharray="4 3"
          dot={{ r: 3, fill: '#4F46E5', strokeWidth: 0 }}
          activeDot={{ r: 5, stroke: '#FFFFFF', strokeWidth: 2 }}
          connectNulls={false}
          isAnimationActive={shouldAnimate}
          animationDuration={ANIM_DURATION_MS}
          animationEasing={ANIM_EASING}
        />
      </>
    );
  };

  const renderAreaGradients = () => (
    <defs>
      {activeYFields.map((key, idx) => {
        const col = getColor(idx);
        return (
          <linearGradient key={key} id={`grad-${chartTheme}-${key}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={col} stopOpacity={0.22} />
            <stop offset="95%" stopColor={col} stopOpacity={0.01} />
          </linearGradient>
        );
      })}
    </defs>
  );

  const renderDualYAxes = () => (
    <>
      <YAxis
        yAxisId={dualAxisConfig.enabled ? 'left' : undefined}
        tick={axisTick}
        axisLine={false}
        tickLine={false}
        width={52}
        tickFormatter={(v) => formatNumber(Number(v), 1)}
      />
      {dualAxisConfig.enabled && (
        <YAxis
          yAxisId="right"
          orientation="right"
          tick={axisTick}
          axisLine={false}
          tickLine={false}
          width={52}
          tickFormatter={(v) => formatNumber(Number(v), 1)}
        />
      )}
    </>
  );

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%" debounce={60}>
        {chartType === 'line' && isForecastActive ? (
          <ComposedChart data={seriesData} margin={MARGIN_DEFAULT}>
            <CartesianGrid {...gridProps} />
            <XAxis dataKey={xField} tick={axisTick} axisLine={{ stroke: gridStroke }} tickLine={false} minTickGap={24} />
            {renderDualYAxes()}
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} forecastUnit={forecastUnit} />} />
            <Legend iconType="plainline" wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: legendColor }} />
            {renderForecastOverlays(dualAxisConfig.enabled ? 'left' : undefined)}
            {activeYFields.map((key, idx) => (
              <Line
                key={key}
                yAxisId={getAxisId(key)}
                type="monotone"
                dataKey={key}
                name={getLegendName(key)}
                stroke={getColor(idx)}
                strokeWidth={2}
                dot={renderSeriesDot(idx, getColor(idx), idx === 0)}
                activeDot={{ r: 5, stroke: dotRingColor, strokeWidth: 2 }}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            ))}
          </ComposedChart>
        ) : chartType === 'line' ? (
          <LineChart data={seriesData} margin={MARGIN_DEFAULT}>
            <CartesianGrid {...gridProps} />
            <XAxis dataKey={xField} tick={axisTick} axisLine={{ stroke: gridStroke }} tickLine={false} minTickGap={24} />
            {renderDualYAxes()}
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} />} />
            <Legend iconType="plainline" wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: legendColor }} />
            {activeYFields.map((key, idx) => (
              <Line
                key={key}
                yAxisId={getAxisId(key)}
                type="monotone"
                dataKey={key}
                name={getLegendName(key)}
                stroke={getColor(idx)}
                strokeWidth={2}
                dot={renderSeriesDot(idx, getColor(idx), idx === 0)}
                activeDot={{ r: 5, stroke: dotRingColor, strokeWidth: 2 }}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            ))}
          </LineChart>
        ) : chartType === 'area' && isForecastActive ? (
          <ComposedChart data={seriesData} margin={MARGIN_DEFAULT}>
            {renderAreaGradients()}
            <CartesianGrid {...gridProps} />
            <XAxis dataKey={xField} tick={axisTick} axisLine={{ stroke: gridStroke }} tickLine={false} minTickGap={24} />
            {renderDualYAxes()}
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} forecastUnit={forecastUnit} />} />
            <Legend iconType="rect" wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: legendColor }} />
            {activeYFields.map((key, idx) => (
              <Area
                key={key}
                yAxisId={getAxisId(key)}
                type="monotone"
                dataKey={key}
                name={getLegendName(key)}
                stroke={getColor(idx)}
                strokeWidth={2}
                fillOpacity={1}
                fill={`url(#grad-${chartTheme}-${key})`}
                dot={renderSeriesDot(idx, getColor(idx), idx === 0)}
                activeDot={{ r: 5, stroke: dotRingColor, strokeWidth: 2 }}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            ))}
            {renderForecastOverlays(dualAxisConfig.enabled ? 'left' : undefined)}
          </ComposedChart>
        ) : chartType === 'area' ? (
          <AreaChart data={seriesData} margin={MARGIN_DEFAULT}>
            {renderAreaGradients()}
            <CartesianGrid {...gridProps} />
            <XAxis dataKey={xField} tick={axisTick} axisLine={{ stroke: gridStroke }} tickLine={false} minTickGap={24} />
            {renderDualYAxes()}
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} />} />
            <Legend iconType="rect" wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: legendColor }} />
            {activeYFields.map((key, idx) => (
              <Area
                key={key}
                yAxisId={getAxisId(key)}
                type="monotone"
                dataKey={key}
                name={getLegendName(key)}
                stroke={getColor(idx)}
                strokeWidth={2}
                fillOpacity={1}
                fill={`url(#grad-${chartTheme}-${key})`}
                dot={renderSeriesDot(idx, getColor(idx), idx === 0)}
                activeDot={{ r: 5, stroke: dotRingColor, strokeWidth: 2 }}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            ))}
          </AreaChart>
        ) : chartType === 'bar' || chartType === 'stackedBar' ? (
          <BarChart data={seriesData} margin={MARGIN_DEFAULT}>
            <CartesianGrid {...gridProps} />
            <XAxis dataKey={xField} tick={axisTick} axisLine={{ stroke: gridStroke }} tickLine={false} minTickGap={24} />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => formatNumber(Number(v), 1)} />
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} />} />
            <Legend iconType="rect" wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: legendColor }} />
            {activeYFields.map((key, idx) => (
              <Bar
                key={key}
                dataKey={key}
                name={getLabel(key)}
                stackId={chartType === 'stackedBar' ? 'stack' : undefined}
                fill={getColor(idx)}
                radius={chartType === 'stackedBar' ? [0, 0, 0, 0] : [3, 3, 0, 0]}
                maxBarSize={36}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            ))}
          </BarChart>
        ) : chartType === 'pie' ? (
          <PieChart>
            <Pie
              data={aggregatedByGroup}
              dataKey={activeYFields[0]}
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius="54%"
              outerRadius="78%"
              paddingAngle={2}
              isAnimationActive={shouldAnimate}
              animationDuration={ANIM_DURATION_MS}
              animationEasing={ANIM_EASING}
              label={({ name, percent }) => `${name} ${((percent || 0) * 100).toFixed(1)}%`}
              labelLine={{ stroke: axisTickColor, strokeWidth: 1 }}
            >
              {aggregatedByGroup.map((entry, idx) => (
                <Cell key={`slice-${entry.name}`} fill={palette[idx % palette.length]} />
              ))}
            </Pie>
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} />} />
            <Legend wrapperStyle={{ fontSize: '12px', color: legendColor }} />
          </PieChart>
        ) : chartType === 'radar' ? (
          <RadarChart data={aggregatedByGroup} cx="50%" cy="50%" outerRadius="72%">
            <PolarGrid stroke={polarStroke} />
            <PolarAngleAxis dataKey="name" tick={{ fontSize: 12, fill: polarAngleColor }} />
            <PolarRadiusAxis tick={{ fontSize: 10, fill: axisTickColor }} />
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} />} />
            <Legend wrapperStyle={{ fontSize: '12px', color: legendColor }} />
            {activeYFields.slice(0, 3).map((key, idx) => (
              <Radar
                key={key}
                name={getLabel(key)}
                dataKey={key}
                stroke={getColor(idx)}
                fill={getColor(idx)}
                fillOpacity={0.18}
                strokeWidth={2}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            ))}
          </RadarChart>
        ) : chartType === 'scatter' ? (
          <ScatterChart margin={{ top: 12, right: 16, left: 0, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
            <XAxis
              type="number"
              dataKey="sx"
              name={activeYFields.length >= 2 ? getLabel(activeYFields[0]) : '序号'}
              tick={axisTick}
              tickFormatter={(v) => formatNumber(Number(v), 1)}
            />
            <YAxis
              type="number"
              dataKey="sy"
              name={getLabel(activeYFields[1] || activeYFields[0])}
              tick={axisTick}
              width={52}
              tickFormatter={(v) => formatNumber(Number(v), 1)}
            />
            <ZAxis type="number" dataKey="sz" range={[50, 180]} />
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} />} cursor={{ strokeDasharray: '3 3', stroke: axisTickColor }} />
            <Scatter
              name="观测样本"
              data={scatterPoints.filter((p) => !p.isAnomaly)}
              fill={palette[0]}
              fillOpacity={0.72}
              isAnimationActive={shouldAnimate}
              animationDuration={ANIM_DURATION_MS}
              animationEasing={ANIM_EASING}
            />
            <Scatter
              name="异常离群点"
              data={scatterPoints.filter((p) => p.isAnomaly)}
              fill="#DC2626"
              fillOpacity={0.92}
              isAnimationActive={shouldAnimate}
              animationDuration={ANIM_DURATION_MS}
              animationEasing={ANIM_EASING}
            />
            <Legend wrapperStyle={{ fontSize: '12px', color: legendColor }} />
          </ScatterChart>
        ) : (
          <ComposedChart data={seriesData} margin={{ top: 12, right: 12, left: 0, bottom: 4 }}>
            <CartesianGrid {...gridProps} />
            <XAxis dataKey={xField} tick={axisTick} axisLine={{ stroke: gridStroke }} tickLine={false} minTickGap={24} />
            <YAxis yAxisId="left" tick={axisTick} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => formatNumber(Number(v), 1)} />
            <YAxis yAxisId="right" orientation="right" tick={axisTick} axisLine={false} tickLine={false} width={44} tickFormatter={(v) => formatNumber(Number(v), 1)} />
            <Tooltip content={<CustomTooltip fieldMap={fieldMap} forecastUnit={forecastUnit} />} />
            <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: legendColor }} />
            <Bar
              yAxisId="left"
              dataKey={activeYFields[0]}
              name={getLabel(activeYFields[0])}
              fill={palette[0]}
              fillOpacity={0.82}
              radius={[3, 3, 0, 0]}
              maxBarSize={30}
              isAnimationActive={shouldAnimate}
              animationDuration={ANIM_DURATION_MS}
              animationEasing={ANIM_EASING}
            />
            {activeYFields[1] && (
              <Line
                yAxisId="right"
                type="monotone"
                dataKey={activeYFields[1]}
                name={getLabel(activeYFields[1])}
                stroke={palette[1]}
                strokeWidth={2}
                dot={renderSeriesDot(1, palette[1], true)}
                activeDot={{ r: 5, stroke: dotRingColor, strokeWidth: 2 }}
                isAnimationActive={shouldAnimate}
                animationDuration={ANIM_DURATION_MS}
                animationEasing={ANIM_EASING}
              />
            )}
            {renderForecastOverlays('left')}
          </ComposedChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
