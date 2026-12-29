import type {
  AlertRuleConfig,
  DashboardConfig,
  DataRecord,
  DataSourceConfig,
  FieldDefinition,
  RolePolicyConfig,
} from '../types';
import { clamp, formatClockTimeHM } from './format.ts';

const REGIONS = ['华东', '华北', '华南', '西南'] as const;

export const BUILTIN_FIELDS: Record<string, FieldDefinition[]> = {
  ecommerce: [
    { key: 'orders', label: '订单量', unit: '单', isNumeric: true, color: '#2563EB' },
    { key: 'revenue', label: '交易额', unit: '元', isNumeric: true, isSensitive: true, color: '#0F172A' },
    { key: 'conversionRate', label: '转化率', unit: '%', isNumeric: true, color: '#059669' },
    { key: 'refundRate', label: '退款率', unit: '%', isNumeric: true, color: '#D97706' },
    { key: 'avgOrderValue', label: '客单价', unit: '元', isNumeric: true, isSensitive: true, color: '#7C3AED' },
  ],
  cloud_ops: [
    { key: 'qps', label: '请求吞吐', unit: 'QPS', isNumeric: true, color: '#2563EB' },
    { key: 'latencyP99', label: 'P99 延迟', unit: 'ms', isNumeric: true, color: '#D97706' },
    { key: 'errorRate', label: '错误率', unit: '%', isNumeric: true, color: '#DC2626' },
    { key: 'cpuPct', label: 'CPU 使用率', unit: '%', isNumeric: true, color: '#0F172A' },
    { key: 'memoryPct', label: '内存使用率', unit: '%', isNumeric: true, color: '#0891B2' },
  ],
  user_growth: [
    { key: 'dau', label: '日活跃用户', unit: '人', isNumeric: true, color: '#2563EB' },
    { key: 'newSignups', label: '新增注册', unit: '人', isNumeric: true, color: '#059669' },
    { key: 'retentionRate', label: '次日留存', unit: '%', isNumeric: true, color: '#0891B2' },
    { key: 'arpu', label: 'ARPU', unit: '元', isNumeric: true, isSensitive: true, color: '#7C3AED' },
    { key: 'churnRate', label: '流失率', unit: '%', isNumeric: true, color: '#D97706' },
  ],
};

export const BUILTIN_SOURCES: DataSourceConfig[] = [
  {
    id: 'ecommerce',
    ownerId: 'system',
    name: '电商交易实时流',
    type: 'stream',
    endpoint: 'stream://commerce.internal/orders-v2',
    accessLevel: 'public',
    refreshSeconds: 3,
    status: 'active',
    description: '实时汇集核心电商渠道订单量、交易额、转化率与退款波动。',
    sampleFields: BUILTIN_FIELDS.ecommerce.map((f) => f.key),
    isBuiltin: true,
  },
  {
    id: 'cloud_ops',
    ownerId: 'system',
    name: '云端服务监控',
    type: 'stream',
    endpoint: 'stream://telemetry.internal/api-gateway',
    accessLevel: 'analyst',
    refreshSeconds: 3,
    status: 'active',
    description: '采集网关 QPS、P99 响应延迟、错误率及集群资源负载指标。',
    sampleFields: BUILTIN_FIELDS.cloud_ops.map((f) => f.key),
    isBuiltin: true,
  },
  {
    id: 'user_growth',
    ownerId: 'system',
    name: '用户增长分析',
    type: 'stream',
    endpoint: 'stream://growth.internal/engagement',
    accessLevel: 'public',
    refreshSeconds: 5,
    status: 'active',
    description: '追踪日活规模、新增注册、留存曲线与客户生命周期收益。',
    sampleFields: BUILTIN_FIELDS.user_growth.map((f) => f.key),
    isBuiltin: true,
  },
];

export const DEFAULT_DASHBOARD: DashboardConfig = {
  id: 'default-overview',
  ownerId: 'system',
  title: '核心运营总览',
  description: '实时展示交易趋势、区域分布、服务稳定性与异常波动标记。',
  visibility: 'team',
  isDefaultLocal: true,
  widgets: [
    {
      id: 'w_orders_trend',
      title: '订单量与异常点实时趋势',
      chartType: 'line',
      sourceId: 'ecommerce',
      xField: 'label',
      yFields: ['orders'],
      colSpan: 2,
      showAnomalyMarkers: true,
    },
    {
      id: 'w_dual_composed',
      title: '交易额与转化率双轴分析',
      chartType: 'composed',
      sourceId: 'ecommerce',
      xField: 'label',
      yFields: ['revenue', 'conversionRate'],
      colSpan: 1,
      showAnomalyMarkers: false,
    },
    {
      id: 'w_region_pie',
      title: '区域订单占比分布',
      chartType: 'pie',
      sourceId: 'ecommerce',
      xField: 'region',
      yFields: ['orders'],
      colSpan: 1,
      showAnomalyMarkers: false,
    },
    {
      id: 'w_cloud_area',
      title: '网关吞吐与资源使用走势',
      chartType: 'area',
      sourceId: 'cloud_ops',
      xField: 'label',
      yFields: ['cpuPct', 'memoryPct'],
      colSpan: 1,
      showAnomalyMarkers: false,
    },
    {
      id: 'w_growth_bar',
      title: '用户活跃与新增对比',
      chartType: 'bar',
      sourceId: 'user_growth',
      xField: 'label',
      yFields: ['dau', 'newSignups'],
      colSpan: 1,
      showAnomalyMarkers: false,
    },
  ],
};

export const DEFAULT_ALERT_RULES: AlertRuleConfig[] = [
  {
    id: 'rule_refund_high',
    ownerId: 'system',
    name: '退款率异常飙升',
    sourceId: 'ecommerce',
    metric: 'refundRate',
    mode: 'threshold',
    operator: 'gt',
    threshold: 5.5,
    severity: 'warning',
    enabled: true,
    notifyWebhook: true,
    minSamples: 5,
    consecutiveRequired: 2,
    cooldownSeconds: 45,
    dimensionKey: 'region',
    escalateAfterCount: 3,
    autoResolve: true,
    recoveryStreak: 2,
  },
  {
    id: 'rule_orders_zscore',
    ownerId: 'system',
    name: '订单量统计偏离 (Z-Score)',
    sourceId: 'ecommerce',
    metric: 'orders',
    mode: 'zscore',
    operator: 'gt',
    threshold: 2.3,
    severity: 'warning',
    enabled: true,
    notifyWebhook: false,
    minSamples: 5,
    consecutiveRequired: 2,
    cooldownSeconds: 60,
    dimensionKey: 'region',
    escalateAfterCount: 3,
    autoResolve: true,
    recoveryStreak: 2,
  },
  {
    id: 'rule_latency_p99',
    ownerId: 'system',
    name: '网关 P99 延迟过高',
    sourceId: 'cloud_ops',
    metric: 'latencyP99',
    mode: 'threshold',
    operator: 'gt',
    threshold: 320,
    severity: 'critical',
    enabled: true,
    notifyWebhook: true,
    minSamples: 5,
    consecutiveRequired: 2,
    cooldownSeconds: 60,
    dimensionKey: 'category',
    escalateAfterCount: 0,
    autoResolve: true,
    recoveryStreak: 2,
  },
  {
    id: 'rule_error_rate',
    ownerId: 'system',
    name: '接口错误率告警',
    sourceId: 'cloud_ops',
    metric: 'errorRate',
    mode: 'threshold',
    operator: 'gt',
    threshold: 2.5,
    severity: 'info',
    enabled: true,
    notifyWebhook: false,
    minSamples: 5,
    consecutiveRequired: 2,
    cooldownSeconds: 60,
    dimensionKey: 'category',
    escalateAfterCount: 2,
    autoResolve: true,
    recoveryStreak: 2,
  },
];

export const DEFAULT_POLICIES: Record<'analyst' | 'viewer', RolePolicyConfig> = {
  analyst: {
    role: 'analyst',
    ownerId: 'system',
    canExport: true,
    canCreateDashboard: true,
    canManageSources: true,
    canManageAlerts: true,
    maskedFields: ['customerTag'],
  },
  viewer: {
    role: 'viewer',
    ownerId: 'system',
    canExport: false,
    canCreateDashboard: false,
    canManageSources: false,
    canManageAlerts: false,
    maskedFields: ['revenue', 'avgOrderValue', 'arpu', 'customerTag'],
  },
};

function formatTimeLabel(date: Date): string {
  return formatClockTimeHM(date);
}

function jitter(base: number, spread: number): number {
  return base + (Math.random() - 0.5) * 2 * spread;
}

const CATEGORIES_MAP: Record<string, string[]> = {
  ecommerce: ['数码家电', '美妆个护', '家居生活', '运动户外'],
  cloud_ops: ['交易网关', '推荐引擎', '支付集群', '消息队列'],
  user_growth: ['自然搜索', '社群裂变', '广告投放', '合作渠道'],
};

export function createDataPoint(
  sourceId: string,
  timestamp: Date,
  seq: number,
  forceAnomaly = false,
): DataRecord {
  const region = REGIONS[seq % REGIONS.length];
  const cats = CATEGORIES_MAP[sourceId] || ['默认分类'];
  const category = cats[(seq * 3 + Math.floor(seq / 4)) % cats.length];
  const wave = Math.sin(seq * 0.45);
  const label = formatTimeLabel(timestamp);
  const customerTag = `C-${String(1040 + ((seq * 17) % 890))}`;

  if (sourceId === 'ecommerce') {
    const spike = forceAnomaly ? 210 : Math.random() < 0.04 ? 145 : 0;
    const orders = Math.round(clamp(jitter(320 + wave * 42, 30) + spike, 150, 720));
    const avgOrderValue = Number(clamp(jitter(248 + Math.cos(seq * 0.3) * 18, 22), 140, 420).toFixed(1));
    const revenue = Math.round(orders * avgOrderValue);
    const conversionRate = Number(clamp(jitter(4.6 + wave * 0.5, 0.45), 2.1, 8.2).toFixed(2));
    const refundSpike = forceAnomaly ? 4.8 : Math.random() < 0.03 ? 3.2 : 0;
    const refundRate = Number(clamp(jitter(2.4, 0.65) + refundSpike, 0.6, 12.5).toFixed(2));
    const isAnomaly = forceAnomaly || spike > 100 || refundRate > 5.5;
    return {
      id: `ec_${timestamp.getTime()}_${seq}`,
      timestamp: timestamp.toISOString(),
      label,
      region,
      category,
      customerTag,
      orders,
      revenue,
      conversionRate,
      refundRate,
      avgOrderValue,
      isAnomaly,
      anomalyMetric: refundRate > 5.5 ? 'refundRate' : spike > 100 ? 'orders' : undefined,
    };
  }

  if (sourceId === 'cloud_ops') {
    const spike = forceAnomaly ? 260 : Math.random() < 0.04 ? 175 : 0;
    const qps = Math.round(clamp(jitter(1850 + wave * 280, 190) + spike * 3.5, 900, 4200));
    const latencyP99 = Math.round(clamp(jitter(142 + wave * 26, 28) + spike, 68, 560));
    const errorSpike = forceAnomaly ? 3.4 : Math.random() < 0.035 ? 2.1 : 0;
    const errorRate = Number(clamp(jitter(0.55, 0.25) + errorSpike, 0.05, 8.5).toFixed(2));
    const cpuPct = Number(clamp(jitter(54 + wave * 9, 6) + (forceAnomaly ? 28 : 0), 22, 98).toFixed(1));
    const memoryPct = Number(clamp(jitter(64 + Math.cos(seq * 0.25) * 6, 4.5), 35, 94).toFixed(1));
    const isAnomaly = forceAnomaly || latencyP99 > 320 || errorRate > 2.5;
    return {
      id: `co_${timestamp.getTime()}_${seq}`,
      timestamp: timestamp.toISOString(),
      label,
      region,
      category,
      customerTag,
      qps,
      latencyP99,
      errorRate,
      cpuPct,
      memoryPct,
      isAnomaly,
      anomalyMetric: latencyP99 > 320 ? 'latencyP99' : errorRate > 2.5 ? 'errorRate' : undefined,
    };
  }

  // user_growth
  const spike = forceAnomaly ? 420 : Math.random() < 0.04 ? 260 : 0;
  const dau = Math.round(clamp(jitter(1840 + wave * 190, 130) + spike, 1100, 3200));
  const newSignups = Math.round(clamp(jitter(310 + wave * 45, 38) + (forceAnomaly ? 190 : 0), 120, 820));
  const retentionRate = Number(clamp(jitter(42.5 + Math.cos(seq * 0.2) * 3.5, 2.2), 28, 62).toFixed(1));
  const arpu = Number(clamp(jitter(38.4 + wave * 3.1, 2.8), 20, 68).toFixed(2));
  const churnRate = Number(clamp(jitter(3.1, 0.55) + (forceAnomaly ? 3.5 : 0), 1.0, 9.5).toFixed(2));
  const isAnomaly = forceAnomaly || spike > 200 || churnRate > 6;
  return {
    id: `ug_${timestamp.getTime()}_${seq}`,
    timestamp: timestamp.toISOString(),
    label,
    region,
    category,
    customerTag,
    dau,
    newSignups,
    retentionRate,
    arpu,
    churnRate,
    isAnomaly,
    anomalyMetric: churnRate > 6 ? 'churnRate' : spike > 200 ? 'dau' : undefined,
  };
}

export function generateInitialSeries(sourceId: string, count = 24): DataRecord[] {
  const now = Date.now();
  const list: DataRecord[] = [];
  for (let i = 0; i < count; i += 1) {
    const ts = new Date(now - (count - i) * 3000);
    // Inject one realistic historical anomaly around 2/3 through so anomaly markers are visible right away
    const forceSpike = i === Math.floor(count * 0.68);
    list.push(createDataPoint(sourceId, ts, i, forceSpike));
  }
  return list;
}
