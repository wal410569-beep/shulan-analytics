export type NavSection = 'dashboard' | 'explorer' | 'sources' | 'alerts' | 'ops' | 'permissions';

export type ChartType =
  | 'line'
  | 'area'
  | 'bar'
  | 'stackedBar'
  | 'pie'
  | 'radar'
  | 'scatter'
  | 'composed';

export type UserRole = 'admin' | 'analyst' | 'viewer';

export type AccessLevel = 'public' | 'analyst' | 'admin';

export type DataSourceType = 'stream' | 'csv' | 'rest' | 'webhook' | 'postgres' | 'mysql';
export type DbDialect = 'postgres' | 'mysql';
export type DbSslMode = 'verify-full' | 'verify-ca';
export type DbHealthStatus = 'healthy' | 'degraded' | 'error' | 'untested';

export interface DbHealthCheckResult {
  ok: boolean;
  status: DbHealthStatus;
  dialect: DbDialect;
  checkedAt: string;
  latencyMs: number;
  serverVersion: string;
  sslVerified: boolean;
  sslMode: DbSslMode;
  sslProtocol?: string;
  sslCipher?: string;
  customCaUsed: boolean;
  readOnlyTransactionVerified: boolean;
  readOnlyPrivilegeStatus: 'verified' | 'warning' | 'unknown';
  privilegeWarning?: string;
  message: string;
}

export interface DbPreviewResult {
  ok: boolean;
  dialect: DbDialect;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  maxRowsApplied: number;
  timeoutMsApplied: number;
  redactedColumns: string[];
}

export type AlertSeverity = 'critical' | 'warning' | 'info';

export type AlertStatus = 'open' | 'acknowledged' | 'resolved';

export type AlertMode = 'threshold' | 'zscore';

export type AlertOperator = 'gt' | 'lt';

export interface FieldDefinition {
  key: string;
  label: string;
  unit?: string;
  isSensitive?: boolean;
  isNumeric: boolean;
  color: string;
}

export interface DataRecord {
  id: string;
  timestamp: string;
  label: string;
  region: string;
  category: string;
  customerTag?: string;
  isAnomaly?: boolean;
  anomalyMetric?: string;
  idempotencyKey?: string;
  expiresAt?: string;
  [key: string]: string | number | boolean | undefined;
}

export type AuthHeaderType = 'none' | 'bearer' | 'apiKey';
export type RetentionDays = 7 | 30 | 90;

export interface DataSourceConfig {
  id: string;
  ownerId: string;
  name: string;
  type: DataSourceType;
  endpoint: string;
  accessLevel: AccessLevel;
  refreshSeconds: number;
  status: 'active' | 'paused' | 'error';
  description: string;
  sampleFields: string[];
  secretRef?: string;
  authHeaderType?: AuthHeaderType;
  retentionDays?: RetentionDays;
  isBuiltin?: boolean;
  // External relational DB metadata (zero raw credentials)
  dbHost?: string;
  dbPort?: number;
  dbName?: string;
  dbUser?: string;
  dbSslMode?: DbSslMode;
  dbCaRef?: string;
  dbQueryTemplate?: string;
  dbTimeoutMs?: number;
  dbMaxRows?: number;
  dbReadOnlyEnforced?: boolean;
  lastHealthStatus?: DbHealthStatus;
  lastHealthCheckedAt?: string;
  lastHealthLatencyMs?: number;
  lastHealthMessage?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type QuarantineReasonCode =
  | 'INVALID_SCHEMA'
  | 'MISSING_TIMESTAMP'
  | 'INVALID_NUMBER'
  | 'OUT_OF_RANGE'
  | 'SIGNATURE_INVALID'
  | 'REPLAY_EXPIRED'
  | 'DUPLICATE_EVENT';

export type QuarantineStatus = 'pending' | 'replayed' | 'dismissed';

export interface IngestionCheckpointRecord {
  sourceId: string;
  cursor: string;
  lastSuccessAt?: string;
  lastError?: string;
  consecutiveFailures: number;
  nextRetryAt?: string;
  acceptedCount: number;
  dedupedCount: number;
  quarantinedCount: number;
  updatedAt?: string;
}

export interface QuarantineItemRecord {
  itemId: string;
  sourceId: string;
  sourceName: string;
  reasonCode: QuarantineReasonCode;
  reasonMessage: string;
  rawPreview: string;
  status: QuarantineStatus;
  expiresAt?: string;
  createdAt: string;
  localOnly?: boolean;
}

export interface MetricRollupRecord {
  bucketId: string;
  sourceId: string;
  granularity: 'minute' | 'hour';
  bucketKey: string;
  metric: string;
  count: number;
  sum: number;
  min: number;
  max: number;
  mean: number;
  anomalyCount: number;
  expiresAt?: string;
  updatedAt?: string;
}

export interface WidgetConfig {
  id: string;
  title: string;
  chartType: ChartType;
  sourceId: string;
  xField: string;
  yFields: string[];
  colSpan: 1 | 2;
  showAnomalyMarkers?: boolean;
}

export interface DashboardConfig {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  visibility: 'private' | 'team';
  widgets: WidgetConfig[];
  isDefaultLocal?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type AlertDimensionKey = 'none' | 'region' | 'category';
export type AlertIncidentType = 'single' | 'sustained';
export type AlertDeliveryStatus = 'skipped' | 'pending' | 'sent' | 'failed';
export type AlertDeliveryMode = 'auto' | 'manual_retry' | 'simulation';

export interface AlertRuleConfig {
  id: string;
  ownerId: string;
  name: string;
  sourceId: string;
  metric: string;
  mode: AlertMode;
  operator: AlertOperator;
  threshold: number;
  severity: AlertSeverity;
  enabled: boolean;
  notifyWebhook: boolean;
  minSamples?: number;
  consecutiveRequired?: number;
  cooldownSeconds?: number;
  dimensionKey?: AlertDimensionKey;
  escalateAfterCount?: number;
  autoResolve?: boolean;
  recoveryStreak?: number;
  webhookUrl?: string;
  webhookSecretRef?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AlertEventRecord {
  id: string;
  ownerId: string;
  ruleId: string;
  ruleName: string;
  sourceId?: string;
  sourceName: string;
  metric: string;
  actualValue: number;
  thresholdValue: number;
  severity: AlertSeverity;
  originalSeverity?: AlertSeverity;
  status: AlertStatus;
  message: string;
  dimensionKey?: AlertDimensionKey;
  dimensionValue?: string;
  dedupeKey?: string;
  incidentType?: AlertIncidentType;
  occurrenceCount?: number;
  firstTriggeredAt?: string;
  lastTriggeredAt?: string;
  escalated?: boolean;
  handledBy?: string;
  handledByName?: string;
  handledAt?: string;
  resolvedAt?: string;
  autoResolved?: boolean;
  deliveryStatus?: AlertDeliveryStatus;
  deliveryAttempts?: number;
  lastDeliveryError?: string;
  lastDeliveryAt?: string;
  aiDiagnosis?: AiRootCauseDiagnosis;
  /** Snapshot captured at trigger time so drawer statistics stay auditable against sliding windows */
  ruleMode?: AlertMode;
  triggerOperator?: AlertOperator;
  triggerBaselineMean?: number;
  triggerBaselineStdDev?: number;
  triggerSampleCount?: number;
  triggerZScore?: number;
  triggerCooldownSeconds?: number;
  createdAt: string;
  updatedAt: string;
  localOnly?: boolean;
}

export interface AlertDeliveryLogRecord {
  deliveryId: string;
  alertId: string;
  attempt: number;
  status: 'sent' | 'failed';
  httpStatus?: number;
  durationMs: number;
  targetHost: string;
  errorMessage?: string;
  mode: AlertDeliveryMode;
  triggeredBy: string;
  createdAt: string;
  localOnly?: boolean;
}

export interface AttributionContributionItem {
  dimensionValue: string;
  baselineValue: number;
  anomalyValue: number;
  delta: number;
  deltaPct: number | null;
  contributionPct: number | null;
  sampleCount: number;
}

export interface CorrelatedMetricShift {
  key: string;
  label: string;
  unit?: string;
  baselineMean: number;
  anomalyValue: number;
  delta: number;
  deltaPct: number | null;
  zScore: number | null;
  direction: 'up' | 'down' | 'flat';
  isNotable: boolean;
}

export interface RootCauseAttribution {
  metric: string;
  metricLabel: string;
  baselineWindowCount: number;
  anomalyWindowCount: number;
  baselineMean: number;
  anomalyValue: number;
  totalDelta: number;
  totalDeltaPct: number | null;
  zeroTotalDelta: boolean;
  insufficientHistory: boolean;
  isolatedSensitiveFields: string[];
  regionBreakdown: AttributionContributionItem[];
  categoryBreakdown: AttributionContributionItem[];
  correlatedMetrics: CorrelatedMetricShift[];
  summaryPoints: string[];
  computedAt: string;
}

export type AiDiagnosisConfidence = 'high' | 'medium' | 'low';
export type AiDiagnosisDirection = 'up' | 'down' | 'flat';
export type AiDiagnosisPriority = 'high' | 'medium' | 'low';

export interface AiDiagnosisKeyDimension {
  dimensionType: 'region' | 'category' | 'overall';
  dimensionValue: string;
  direction: AiDiagnosisDirection;
  impactSummary: string;
}

export interface AiDiagnosisCorrelatedDriver {
  metricKey: string;
  metricLabel: string;
  direction: AiDiagnosisDirection;
  hypothesis: string;
}

export interface AiDiagnosisActionItem {
  priority: AiDiagnosisPriority;
  title: string;
  detail: string;
}

export interface AiRootCauseDiagnosis {
  summary: string;
  volatilityInsight: string;
  confidence: AiDiagnosisConfidence;
  confidenceReason: string;
  keyDimensions: AiDiagnosisKeyDimension[];
  correlatedDrivers: AiDiagnosisCorrelatedDriver[];
  actionItems: AiDiagnosisActionItem[];
  sampleCount: number;
  generatedAt: string;
  generatedBy: string;
  generatedByName: string;
}

export interface AiDiagnosisSeriesPoint {
  label: string;
  timestamp: string;
  value: number;
  region: string;
  category: string;
  isAnomaly: boolean;
  inAnomalyWindow: boolean;
}

export interface AiDiagnosisRequestPayload {
  alertId: string;
  ruleName: string;
  sourceName: string;
  metricKey: string;
  metricLabel: string;
  metricUnit?: string;
  severity: AlertSeverity;
  actualValue: number;
  thresholdValue: number;
  incidentType?: AlertIncidentType;
  occurrenceCount?: number;
  dimensionKey?: AlertDimensionKey;
  dimensionValue?: string;
  baselineWindowCount: number;
  anomalyWindowCount: number;
  baselineMean: number;
  anomalyValue: number;
  totalDelta: number;
  totalDeltaPct: number | null;
  regionBreakdown: AttributionContributionItem[];
  categoryBreakdown: AttributionContributionItem[];
  correlatedMetrics: CorrelatedMetricShift[];
  seriesPoints: AiDiagnosisSeriesPoint[];
  isolatedFieldCount: number;
}

export type AuditAction =
  | 'auth.login'
  | 'auth.logout'
  | 'permission.update'
  | 'source.create'
  | 'source.update'
  | 'source.delete'
  | 'data.export'
  | 'alert.rule_change'
  | 'alert.handle'
  | 'alert.deliver_retry'
  | 'lifecycle.cleanup'
  | 'lifecycle.backup';

export type AuditOutcome = 'success' | 'denied' | 'failed';

export interface AuditLogRecord {
  logId: string;
  action: AuditAction;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  outcome: AuditOutcome;
  summary: string;
  createdAt: string;
  localOnly?: boolean;
}

export interface OpsMetricsSnapshot {
  status: 'ok';
  uptimeSeconds: number;
  timestamp: string;
  totalRequests: number;
  errorRequests: number;
  errorRatePct: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  sampleWindowSize: number;
  dedupeCacheSize: number;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  routes: Array<{
    route: string;
    count: number;
    errorCount: number;
    avgLatencyMs: number;
  }>;
}

export type DegradeReason = 'none' | 'offline' | 'firestore_unavailable' | 'quota_exceeded' | 'data_format';

export interface SystemHealthBannerState {
  mode: 'online' | 'degraded';
  reason: DegradeReason;
  message: string;
  lastSyncedAt?: string;
}

export type WorkspaceRole = 'owner' | 'admin' | 'analyst' | 'viewer';

export type DataTier = 'public' | 'analyst' | 'admin';

export interface WorkspaceSummary {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  role: WorkspaceRole;
  isDefaultLocal?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkspaceMemberRecord {
  userId: string;
  email: string;
  displayName: string;
  department: string;
  role: WorkspaceRole;
  canExport: boolean;
  grantedBy: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ServerAuthSession {
  uid: string;
  email: string;
  emailVerified: boolean;
  isEnvWhitelistedAdmin: boolean;
  hasEnvWhitelist: boolean;
  workspaceRole?: WorkspaceRole | null;
  maxServerTier: DataTier;
  claimsVerified: boolean;
}

export interface UserProfileRecord {
  userId: string;
  email: string;
  displayName: string;
  department: string;
  role: UserRole;
  canExport: boolean;
  defaultWorkspaceId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface RolePolicyConfig {
  role: 'analyst' | 'viewer';
  ownerId: string;
  canExport: boolean;
  canCreateDashboard: boolean;
  canManageSources: boolean;
  canManageAlerts: boolean;
  maskedFields: string[];
  updatedAt?: string;
}

export type StdDevMode = 'sample' | 'population';

type PercentileMethod = 'r7_linear';

export type StatsWindowMode =
  | 'all'
  | 'last12'
  | 'last24'
  | 'last40'
  | 'minutes5'
  | 'minutes15'
  | 'minutes60';

type ZScoreStatus =
  | 'ok'
  | 'zero_stddev'
  | 'insufficient_samples'
  | 'invalid_input';

export interface ZScoreEvaluation {
  status: ZScoreStatus;
  zScore: number | null;
  isAnomaly: boolean;
  isStepChange: boolean;
  sampleCount: number;
  mean: number | null;
  stdDev: number | null;
  reason: string;
}

export interface StatisticalSummary {
  count: number;
  validCount: number;
  ignoredCount: number;
  excludedOutlierCount: number;
  mean: number;
  median: number;
  stdDev: number;
  stdDevMode: StdDevMode;
  percentileMethod: PercentileMethod;
  min: number;
  max: number;
  p95: number;
  anomalyCount: number;
  latest: number;
  deltaPct: number;
  zeroStdDev: boolean;
  insufficientSamples: boolean;
  minSampleSize: number;
  statusNote?: string;
}

export interface TimeSeriesReconcileResult {
  records: DataRecord[];
  duplicateCount: number;
  outOfOrderCount: number;
  lateCount: number;
  invalidTimestampCount: number;
  recalculatedAt: string;
}

export type LinearRegressionStatus = 'ok' | 'insufficient_samples' | 'degenerate';

export interface ForecastPoint {
  step: number;
  label: string;
  timestamp: string;
  predicted: number;
  lower: number;
  upper: number;
}

export interface LinearRegressionForecast {
  status: LinearRegressionStatus;
  metricKey: string;
  sampleCount: number;
  horizon: number;
  minSamples: number;
  slope: number;
  intercept: number;
  rSquared: number;
  residualStdErr: number;
  trendDirection: 'up' | 'down' | 'flat';
  predictedChangePct: number | null;
  predictedTotal: number;
  predictedMean: number;
  xUnit: 'day' | 'step';
  /** Median observed interval in ms when available (used for step-based forecast labels) */
  stepIntervalMs?: number;
  fittedById: Record<string, number>;
  lastObservedLabel: string;
  forecast: ForecastPoint[];
  statusNote: string;
}

export const STATS_WINDOW_LABELS: Record<StatsWindowMode, string> = {
  all: '全部样本',
  last12: '近 12 条',
  last24: '近 24 条',
  last40: '近 40 条',
  minutes5: '近 5 分钟',
  minutes15: '近 15 分钟',
  minutes60: '近 60 分钟',
};

export interface KMeansClusterSummary {
  clusterId: number;
  name: string;
  portrait: string;
  color: string;
  count: number;
  sharePct: number;
  centroid: Record<string, number>;
  anomalyCount: number;
  topRegion: string;
  topCategory: string;
}

export interface KMeansResult {
  k: number;
  iterations: number;
  inertia: number;
  silhouetteScore: number;
  assignments: Record<string, number>;
  clusters: KMeansClusterSummary[];
  skippedIncompleteCount?: number;
}

export type ChartThemeId = 'techBlue' | 'businessSlate' | 'vibrantOrange' | 'emeraldForest';

export interface ChartThemePreset {
  id: ChartThemeId;
  label: string;
  colors: string[];
}

export const CHART_THEMES: Record<ChartThemeId, ChartThemePreset> = {
  techBlue: {
    id: 'techBlue',
    label: '科技蓝',
    colors: ['#2563EB', '#0EA5E9', '#1D4ED8', '#0891B2', '#4F46E5', '#38BDF8'],
  },
  businessSlate: {
    id: 'businessSlate',
    label: '商务深灰',
    colors: ['#0F172A', '#334155', '#475569', '#64748B', '#1E293B', '#94A3B8'],
  },
  vibrantOrange: {
    id: 'vibrantOrange',
    label: '活力橙',
    colors: ['#EA580C', '#F59E0B', '#D97706', '#DC2626', '#FB923C', '#B45309'],
  },
  emeraldForest: {
    id: 'emeraldForest',
    label: '翡翠青绿',
    colors: ['#059669', '#0D9488', '#16A34A', '#0F766E', '#10B981', '#047857'],
  },
};

export const CHART_THEME_LIST: ChartThemePreset[] = Object.values(CHART_THEMES);

export const CHART_TYPES: ChartType[] = [
  'line',
  'area',
  'bar',
  'stackedBar',
  'pie',
  'radar',
  'scatter',
  'composed',
];

export const CHART_PALETTE = CHART_THEMES.techBlue.colors;

export const CHART_TYPE_META: Record<ChartType, { label: string; desc: string }> = {
  line: { label: '折线图', desc: '展示时序趋势与异常点标记' },
  area: { label: '面积图', desc: '强调数值体量与波动区间' },
  bar: { label: '柱状图', desc: '分组对比多指标数值' },
  stackedBar: { label: '堆叠柱状图', desc: '查看结构占比与合计趋势' },
  pie: { label: '环形图', desc: '按维度拆分占比分布' },
  radar: { label: '雷达图', desc: '多维度能力与表现对比' },
  scatter: { label: '散点图', desc: '相关性分布与离群点检测' },
  composed: { label: '组合图', desc: '柱状量级与折线比率双轴联动' },
};

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: '管理员',
  analyst: '分析师',
  viewer: '观察者',
};

export const WORKSPACE_ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: '所有者',
  admin: '管理员',
  analyst: '分析师',
  viewer: '观察者',
};

export const DATA_TIER_LABELS: Record<DataTier, string> = {
  public: '公开层',
  analyst: '经营分析层',
  admin: '管理员敏感层',
};

export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  public: '公开',
  analyst: '分析师及以上',
  admin: '仅管理员',
};

export const SEVERITY_LABELS: Record<AlertSeverity, string> = {
  critical: '严重',
  warning: '警告',
  info: '提示',
};

export const STATUS_LABELS: Record<AlertStatus, string> = {
  open: '待处理',
  acknowledged: '已知晓',
  resolved: '已解决',
};

export const ANALYST_ONLY_FIELDS = ['revenue', 'avgOrderValue', 'arpu'] as const;
export const ADMIN_ONLY_FIELDS = ['customerTag'] as const;

export const QUARANTINE_REASON_LABELS: Record<QuarantineReasonCode, string> = {
  INVALID_SCHEMA: '结构异常',
  MISSING_TIMESTAMP: '缺失时间戳',
  INVALID_NUMBER: '非法数值',
  OUT_OF_RANGE: '数值越界',
  SIGNATURE_INVALID: '签名校验失败',
  REPLAY_EXPIRED: '时间戳过期',
  DUPLICATE_EVENT: '重复请求',
};

export const ALERT_DIMENSION_LABELS: Record<AlertDimensionKey, string> = {
  none: '全局汇总',
  region: '按区域',
  category: '按品类/模块',
};

export const ALERT_DELIVERY_STATUS_LABELS: Record<AlertDeliveryStatus, string> = {
  skipped: '未开启外发',
  pending: '投递中',
  sent: '已送达',
  failed: '投递失败',
};

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  'auth.login': '账号登录',
  'auth.logout': '账号登出',
  'permission.update': '权限变更',
  'source.create': '接入数据源',
  'source.update': '更新数据源',
  'source.delete': '删除数据源',
  'data.export': '数据导出',
  'alert.rule_change': '规则变更',
  'alert.handle': '告警处置',
  'alert.deliver_retry': '重发通知',
  'lifecycle.cleanup': '过期清理',
  'lifecycle.backup': '配置备份',
};

export function toUiRole(role: WorkspaceRole): UserRole {
  return role === 'owner' || role === 'admin' ? 'admin' : role;
}
