import { useMemo } from 'react';
import {
  CartesianGrid,
  Legend,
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
  type DataRecord,
  type FieldDefinition,
  type KMeansResult,
} from '../types';
import { formatExactNumber, formatNumber, maskFieldValue } from '../lib/stats';
import { useTheme } from '../lib/theme';

interface ClusterScatterChartProps {
  records: DataRecord[];
  fields: FieldDefinition[];
  xKey: string;
  yKey: string;
  clustering: KMeansResult;
  selectedClusterId: number | null;
  maskedFields?: string[];
  chartTheme?: ChartThemeId;
  height?: number;
}

interface ScatterPointItem {
  id: string;
  sx: number;
  sy: number;
  sz: number;
  label: string;
  region: string;
  category: string;
  customerTag?: string;
  isAnomaly?: boolean;
  clusterId: number;
  clusterName: string;
  portrait: string;
  clusterColor: string;
  isCentroid?: boolean;
  sampleCount?: number;
}

function CentroidShape(props: { cx?: number; cy?: number; payload?: ScatterPointItem }) {
  const { cx, cy, payload } = props;
  if (typeof cx !== 'number' || typeof cy !== 'number') return null;
  const color = payload?.clusterColor || '#0F172A';
  return (
    <g>
      <circle cx={cx} cy={cy} r={10} fill={color} fillOpacity={0.14} stroke={color} strokeWidth={1.5} />
      <polygon
        points={`${cx},${cy - 6} ${cx + 6},${cy} ${cx},${cy + 6} ${cx - 6},${cy}`}
        fill={color}
        stroke="#FFFFFF"
        strokeWidth={1.5}
      />
    </g>
  );
}

function ClusterTooltip({
  active,
  payload,
  xField,
  yField,
  maskCustomerTag,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ScatterPointItem }>;
  xField?: FieldDefinition;
  yField?: FieldDefinition;
  maskCustomerTag: boolean;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3.5 py-2.5 shadow-sm text-xs max-w-xs">
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
          <span
            className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
            style={{ backgroundColor: pt.clusterColor }}
          />
          {pt.isCentroid ? `${pt.clusterName} · 聚类质心` : pt.clusterName}
        </span>
        {pt.isAnomaly && !pt.isCentroid && (
          <span className="text-red-600 dark:text-red-400 font-medium">异常点</span>
        )}
      </div>

      <p className="text-slate-500 dark:text-slate-400 mb-2">{pt.portrait}</p>

      <div className="space-y-1 border-t border-slate-100 dark:border-slate-800 pt-1.5">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">{xField?.label || 'X 轴'}</span>
          <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
            {formatExactNumber(pt.sx, xField?.unit)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">{yField?.label || 'Y 轴'}</span>
          <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
            {formatExactNumber(pt.sy, yField?.unit)}
          </span>
        </div>
        {pt.isCentroid ? (
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-500 dark:text-slate-400">包含样本</span>
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">{pt.sampleCount} 条</span>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4 pt-1 text-slate-500 dark:text-slate-400">
            <span>
              {pt.region} · {pt.category}
            </span>
            <span className="font-mono tabular-nums">
              {pt.customerTag
                ? maskCustomerTag
                  ? maskFieldValue(pt.customerTag)
                  : pt.customerTag
                : pt.label}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export function ClusterScatterChart({
  records,
  fields,
  xKey,
  yKey,
  clustering,
  selectedClusterId,
  maskedFields = [],
  chartTheme = 'techBlue',
  height = 380,
}: ClusterScatterChartProps) {
  const { isDark } = useTheme();
  const gridStroke = isDark ? '#1E293B' : '#E2E8F0';
  const tickColor = isDark ? '#94A3B8' : '#64748B';
  const palette = CHART_THEMES[chartTheme].colors;
  const fieldMap = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  const xField = fieldMap.get(xKey);
  const yField = fieldMap.get(yKey);
  const maskCustomerTag = maskedFields.includes('customerTag');

  const isFeatureMasked =
    maskedFields.includes(xKey) || maskedFields.includes(yKey) || !xKey || !yKey;

  const { clusterSeries, centroidPoints } = useMemo(() => {
    const clusterMap = new Map(clustering.clusters.map((c) => [c.clusterId, c]));
    const grouped = new Map<number, ScatterPointItem[]>();
    clustering.clusters.forEach((c) => grouped.set(c.clusterId, []));

    records.forEach((row) => {
      const cid = clustering.assignments[row.id] ?? 0;
      const meta = clusterMap.get(cid);
      if (!meta) return;
      const color = palette[cid % palette.length];
      const item: ScatterPointItem = {
        id: row.id,
        sx: Number(row[xKey]) || 0,
        sy: Number(row[yKey]) || 0,
        sz: row.isAnomaly ? 130 : 75,
        label: row.label,
        region: row.region,
        category: row.category,
        customerTag: row.customerTag,
        isAnomaly: row.isAnomaly,
        clusterId: cid,
        clusterName: meta.name,
        portrait: meta.portrait,
        clusterColor: color,
      };
      grouped.get(cid)?.push(item);
    });

    const centroids: ScatterPointItem[] = clustering.clusters
      .filter((c) => c.count > 0)
      .filter((c) => selectedClusterId === null || selectedClusterId === c.clusterId)
      .map((c) => ({
        id: `centroid_${c.clusterId}`,
        sx: c.centroid[xKey] ?? 0,
        sy: c.centroid[yKey] ?? 0,
        sz: 180,
        label: c.name,
        region: c.topRegion,
        category: c.topCategory,
        clusterId: c.clusterId,
        clusterName: c.name,
        portrait: c.portrait,
        clusterColor: palette[c.clusterId % palette.length],
        isCentroid: true,
        sampleCount: c.count,
      }));

    return {
      clusterSeries: clustering.clusters.map((c) => ({
        cluster: { ...c, color: palette[c.clusterId % palette.length] },
        points: grouped.get(c.clusterId) || [],
      })),
      centroidPoints: centroids,
    };
  }, [records, clustering, xKey, yKey, selectedClusterId, palette]);

  if (isFeatureMasked) {
    return (
      <div
        className="flex flex-col items-center justify-center text-center px-6 bg-slate-50/70 dark:bg-slate-800/50 rounded-lg"
        style={{ height }}
      >
        <ShieldAlert className="w-6 h-6 text-slate-400 dark:text-slate-500 mb-2" />
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">所选聚类特征字段存在脱敏限制</p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          请选择当前角色有权查看的数值字段作为 X / Y 轴，或联系管理员调整字段脱敏策略。
        </p>
      </div>
    );
  }

  if (records.length < 2 || clustering.clusters.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center text-center px-6 bg-slate-50/70 dark:bg-slate-800/50 rounded-lg"
        style={{ height }}
      >
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">样本数量不足，无法执行聚类分析</p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">至少需要 2 条有效记录以构建散点分群。</p>
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ top: 14, right: 20, left: 4, bottom: 10 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
          <XAxis
            type="number"
            dataKey="sx"
            name={xField?.label || xKey}
            tick={{ fontSize: 11, fill: tickColor }}
            tickFormatter={(v) => formatNumber(Number(v), 1)}
            label={{
              value: `${xField?.label || xKey}${xField?.unit ? ` (${xField.unit})` : ''}`,
              position: 'insideBottom',
              offset: -4,
              fontSize: 11,
              fill: tickColor,
            }}
          />
          <YAxis
            type="number"
            dataKey="sy"
            name={yField?.label || yKey}
            tick={{ fontSize: 11, fill: tickColor }}
            width={58}
            tickFormatter={(v) => formatNumber(Number(v), 1)}
            label={{
              value: `${yField?.label || yKey}${yField?.unit ? ` (${yField.unit})` : ''}`,
              angle: -90,
              position: 'insideLeft',
              fontSize: 11,
              fill: tickColor,
            }}
          />
          <ZAxis type="number" dataKey="sz" range={[55, 160]} />
          <Tooltip
            cursor={{ strokeDasharray: '3 3', stroke: tickColor }}
            content={
              <ClusterTooltip
                xField={xField}
                yField={yField}
                maskCustomerTag={maskCustomerTag}
              />
            }
          />
          <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: isDark ? '#CBD5E1' : '#475569' }} />

          {clusterSeries.map(({ cluster, points }) => {
            const dimmed = selectedClusterId !== null && selectedClusterId !== cluster.clusterId;
            return (
              <Scatter
                key={cluster.clusterId}
                name={`${cluster.name} (${cluster.count})`}
                data={points}
                fill={cluster.color}
                fillOpacity={dimmed ? 0.16 : 0.78}
                isAnimationActive={false}
              />
            );
          })}

          <Scatter
            name="分群质心"
            data={centroidPoints}
            fill={isDark ? '#E2E8F0' : '#0F172A'}
            shape={<CentroidShape />}
            isAnimationActive={false}
          />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}
