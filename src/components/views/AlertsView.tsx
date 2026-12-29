import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  ALERT_DELIVERY_STATUS_LABELS,
  ALERT_DIMENSION_LABELS,
  SEVERITY_LABELS,
  STATUS_LABELS,
  type AiRootCauseDiagnosis,
  type AlertDeliveryLogRecord,
  type AlertDimensionKey,
  type AlertEventRecord,
  type AlertIncidentType,
  type AlertMode,
  type AlertOperator,
  type AlertRuleConfig,
  type AlertSeverity,
  type AlertStatus,
  type DataRecord,
  type DataSourceConfig,
  type FieldDefinition,
  type RootCauseAttribution,
} from '../../types';
import { MIN_ZSCORE_SAMPLES, formatExactNumber, sanitizeId } from '../../lib/stats';
import { computeRootCauseAttribution } from '../../lib/attribution';
import { clamp, clampInt, formatDateTime, formatMonthDayTime, getLocalTimezoneLabel } from '../../lib/format';
import { AlertAiDiagnosisPanel } from '../AlertAiDiagnosisPanel';
import { DemoToolsMenu } from '../DemoToolsMenu';

interface AlertsViewProps {
  rules: AlertRuleConfig[];
  alerts: AlertEventRecord[];
  sources: DataSourceConfig[];
  dataBySource: Record<string, DataRecord[]>;
  fieldsBySource: Record<string, FieldDefinition[]>;
  maskedFields: string[];
  deliveriesByAlert: Record<string, AlertDeliveryLogRecord[]>;
  onLoadDeliveries: (alertId: string) => void;
  onRetryDelivery: (alert: AlertEventRecord, simulate?: 'retry_success' | 'fail') => void;
  onDiagnoseAlert: (
    alert: AlertEventRecord,
    attribution: RootCauseAttribution,
    records: DataRecord[],
    fields: FieldDefinition[],
  ) => Promise<AiRootCauseDiagnosis>;
  isSignedIn: boolean;
  isEnvWhitelistedAdmin?: boolean;
  hasEnvWhitelist?: boolean;
  canManageAlerts: boolean;
  currentUserId: string;
  focusedAlertId?: string | null;
  onClearFocusedAlert?: () => void;
  onAddRule: (rule: AlertRuleConfig) => void;
  onToggleRule: (rule: AlertRuleConfig) => void;
  onDeleteRule: (ruleId: string) => void;
  onUpdateAlertStatus: (alertId: string, status: AlertStatus) => void;
  onInjectAnomaly: () => void;
  onDrillSustainedEscalation: () => void;
  onDrillAutoResolve: () => void;
}

export function AlertsView({
  rules,
  alerts,
  sources,
  dataBySource,
  fieldsBySource,
  maskedFields,
  deliveriesByAlert,
  onLoadDeliveries,
  onRetryDelivery,
  onDiagnoseAlert,
  isSignedIn,
  isEnvWhitelistedAdmin = false,
  hasEnvWhitelist = false,
  canManageAlerts,
  currentUserId,
  focusedAlertId,
  onClearFocusedAlert,
  onAddRule,
  onToggleRule,
  onDeleteRule,
  onUpdateAlertStatus,
  onInjectAnomaly,
  onDrillSustainedEscalation,
  onDrillAutoResolve,
}: AlertsViewProps) {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [sourceId, setSourceId] = useState(sources[0]?.id || 'ecommerce');
  const [metric, setMetric] = useState('refundRate');
  const [mode, setMode] = useState<AlertMode>('threshold');
  const [operator, setOperator] = useState<AlertOperator>('gt');
  const [threshold, setThreshold] = useState('5');
  const [severity, setSeverity] = useState<AlertSeverity>('warning');
  const [minSamples, setMinSamples] = useState('5');
  const [consecutiveRequired, setConsecutiveRequired] = useState('2');
  const [cooldownSeconds, setCooldownSeconds] = useState('60');
  const [dimensionKey, setDimensionKey] = useState<AlertDimensionKey>('region');
  const [escalateAfterCount, setEscalateAfterCount] = useState('3');
  const [autoResolve, setAutoResolve] = useState(true);
  const [recoveryStreak, setRecoveryStreak] = useState('2');
  const [notifyWebhook, setNotifyWebhook] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecretRef, setWebhookSecretRef] = useState('');

  // Event filters & slide-over detail state
  const [statusFilter, setStatusFilter] = useState<'all' | AlertStatus>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | AlertSeverity>('all');
  const [incidentFilter, setIncidentFilter] = useState<'all' | AlertIncidentType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'attribution' | 'delivery'>('attribution');
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [curveHighlight, setCurveHighlight] = useState<{
    type: 'region' | 'category';
    value: string;
  } | null>(null);

  useEffect(() => {
    if (focusedAlertId) {
      setSelectedAlertId(focusedAlertId);
      setDetailTab('attribution');
      setCurveHighlight(null);
      onLoadDeliveries(focusedAlertId);
      onClearFocusedAlert?.();
    }
  }, [focusedAlertId, onLoadDeliveries, onClearFocusedAlert]);

  const numericFields = (fieldsBySource[sourceId] || []).filter((f) => f.isNumeric);

  const handleSourceChange = (id: string) => {
    setSourceId(id);
    const nextFields = (fieldsBySource[id] || []).filter((f) => f.isNumeric);
    setMetric(nextFields[0]?.key || 'value');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(threshold);
    if (!Number.isFinite(num)) return;
    const safeRef = webhookSecretRef.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 40);
    onAddRule({
      id: sanitizeId(`rule_${Date.now()}`),
      ownerId: currentUserId || 'local',
      name: name.trim() || `${metric} 异常规则`,
      sourceId,
      metric,
      mode,
      operator,
      threshold: num,
      severity,
      enabled: true,
      notifyWebhook,
      minSamples: clampInt(Number(minSamples) || 5, 1, 500),
      consecutiveRequired: clampInt(Number(consecutiveRequired) || 2, 1, 20),
      cooldownSeconds: clampInt(Number(cooldownSeconds) || 60, 0, 86400),
      dimensionKey,
      escalateAfterCount: clampInt(Number(escalateAfterCount) || 0, 0, 100),
      autoResolve,
      recoveryStreak: clampInt(Number(recoveryStreak) || 2, 1, 20),
      webhookUrl: notifyWebhook && webhookUrl.trim() ? webhookUrl.trim() : undefined,
      webhookSecretRef: notifyWebhook && safeRef ? safeRef : undefined,
    });
    setName('');
    setWebhookUrl('');
    setWebhookSecretRef('');
    setShowForm(false);
  };

  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);

  const fieldLabelLookup = useMemo(() => {
    const map = new Map<string, string>();
    Object.values(fieldsBySource).forEach((fields) => {
      fields.forEach((f) => {
        if (!map.has(f.key)) map.set(f.key, f.label);
      });
    });
    return map;
  }, [fieldsBySource]);

  const filteredAlerts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return alerts.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
      if (incidentFilter !== 'all' && (a.incidentType || 'single') !== incidentFilter) return false;
      if (q) {
        const metricLabel = fieldLabelLookup.get(a.metric) || '';
        const haystack = [
          a.ruleName,
          a.metric,
          metricLabel,
          a.dimensionValue && a.dimensionValue !== 'ALL' ? a.dimensionValue : '',
          a.sourceName,
          a.message,
          a.handledByName || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [alerts, statusFilter, severityFilter, incidentFilter, searchQuery, fieldLabelLookup]);

  const totalPages = Math.max(1, Math.ceil(filteredAlerts.length / pageSize));
  const safePage = clampInt(currentPage, 1, totalPages);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const pageStart = (safePage - 1) * pageSize;
  const pagedAlerts = useMemo(
    () => filteredAlerts.slice(pageStart, pageStart + pageSize),
    [filteredAlerts, pageStart, pageSize],
  );
  const hasActiveFilters =
    statusFilter !== 'all' ||
    severityFilter !== 'all' ||
    incidentFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const resetFilters = () => {
    setStatusFilter('all');
    setSeverityFilter('all');
    setIncidentFilter('all');
    setSearchQuery('');
    setCurrentPage(1);
  };

  const selectedAlert = useMemo(
    () => alerts.find((a) => a.id === selectedAlertId) || null,
    [alerts, selectedAlertId],
  );

  const selectedAlertContext = useMemo(() => {
    if (!selectedAlert) return null;
    const srcId =
      selectedAlert.sourceId ||
      sources.find((s) => s.name === selectedAlert.sourceName)?.id ||
      'ecommerce';
    const records = dataBySource[srcId] || [];
    const fields = fieldsBySource[srcId] || [];
    return { srcId, records, fields };
  }, [selectedAlert, sources, dataBySource, fieldsBySource]);

  const attribution = useMemo(() => {
    if (!selectedAlert || !selectedAlertContext) return null;
    return computeRootCauseAttribution({
      records: selectedAlertContext.records,
      fields: selectedAlertContext.fields,
      maskedFields,
      targetMetric: selectedAlert.metric,
      focusDimensionKey: selectedAlert.dimensionKey,
      focusDimensionValue: selectedAlert.dimensionValue,
    });
  }, [selectedAlert, selectedAlertContext, maskedFields]);

  const openDetail = (alert: AlertEventRecord, tab: 'attribution' | 'delivery') => {
    setSelectedAlertId(alert.id);
    setDetailTab(tab);
    setCurveHighlight(null);
    onLoadDeliveries(alert.id);
  };

  const handleRetry = async (alert: AlertEventRecord, simulate?: 'retry_success' | 'fail') => {
    setRetryingId(alert.id);
    try {
      await Promise.resolve(onRetryDelivery(alert, simulate));
    } finally {
      window.setTimeout(() => setRetryingId(null), 400);
    }
  };

  useEffect(() => {
    if (!selectedAlertId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedAlertId(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedAlertId]);

  const selectedRule = useMemo(
    () => (selectedAlert ? rules.find((r) => r.id === selectedAlert.ruleId) || null : null),
    [selectedAlert, rules],
  );

  return (
    <div className="space-y-6">
      {/* Header & drills */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">异常预警闭环中心</h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums dark:text-slate-400">
            规则 {rules.length} 条 · 待处理 {alerts.filter((a) => a.status === 'open').length} 条 · 持续{' '}
            {alerts.filter((a) => a.incidentType === 'sustained').length} 条 · 已升级{' '}
            {alerts.filter((a) => a.escalated).length} 条 · Z-Score 最小样本 ≥ {MIN_ZSCORE_SAMPLES} · σ=0 防除零
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            当前为前端实时工作台：关闭页面后不会在后台持续评估，Webhook 去重缓存仅作用于单进程生命周期。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <DemoToolsMenu
            align="right"
            actions={[
              {
                id: 'inject_anomaly',
                label: '注入测试异常',
                description: '模拟一次突发极端数值并触发单次或连续阈值校验。',
                icon: Zap,
                tone: 'amber',
                confirmLabel: '确认注入测试异常',
                onSelect: onInjectAnomaly,
              },
              {
                id: 'drill_sustained',
                label: '演练持续升级',
                description: '模拟同一维度连续命中异常并观察去重合并与升级。',
                icon: ArrowUpRight,
                tone: 'red',
                confirmLabel: '确认执行持续升级演练',
                onSelect: onDrillSustainedEscalation,
              },
              {
                id: 'drill_autoresolve',
                label: '演练自动恢复',
                description: '模拟指标连续回落至正常区间并验证自动解除闭环。',
                icon: CheckCircle2,
                tone: 'emerald',
                confirmLabel: '确认执行自动恢复演练',
                onSelect: onDrillAutoResolve,
              },
            ]}
          />
          {canManageAlerts && (
            <button
              type="button"
              onClick={() => setShowForm((prev) => !prev)}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer whitespace-nowrap dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <Plus className="w-3.5 h-3.5" />
              新建规则
            </button>
          )}
        </div>
      </div>

      {/* Create Rule Form */}
      {showForm && (
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 dark:bg-slate-900 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">创建异常检测与抑制规则</h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">规则名称</label>
              <input
                type="text"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：华东高退款率持续告警"
                className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">数据源</label>
              <select
                value={sourceId}
                onChange={(e) => handleSourceChange(e.target.value)}
                className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              >
                {sources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">监控指标</label>
              <select
                value={metric}
                onChange={(e) => setMetric(e.target.value)}
                className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              >
                {numericFields.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">检测算法</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as AlertMode)}
                className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              >
                <option value="threshold">静态阈值</option>
                <option value="zscore">统计偏离 (Z-Score)</option>
              </select>
            </div>

            <div className="flex gap-2">
              <div className="w-24">
                <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">条件</label>
                <select
                  value={operator}
                  onChange={(e) => setOperator(e.target.value as AlertOperator)}
                  className="w-full h-9 px-2 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value="gt">大于</option>
                  <option value="lt">小于</option>
                </select>
              </div>
              <div className="flex-1">
                <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">
                  {mode === 'zscore' ? '标准差倍数' : '阈值'}
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">初始严重级别</label>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value as AlertSeverity)}
                className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              >
                <option value="info">提示（可升级至警告/严重）</option>
                <option value="warning">警告（可升级至严重）</option>
                <option value="critical">严重</option>
              </select>
            </div>
          </div>

          {/* Guardrails & Recovery Group */}
          <div className="pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 dark:border-slate-800/80">
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">拆解与冷却维度</label>
              <select
                value={dimensionKey}
                onChange={(e) => setDimensionKey(e.target.value as AlertDimensionKey)}
                className="w-full h-9 px-2 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              >
                <option value="none">全局汇总</option>
                <option value="region">按区域</option>
                <option value="category">按品类/模块</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">最小样本数</label>
              <input
                type="number"
                min={1}
                max={500}
                value={minSamples}
                onChange={(e) => setMinSamples(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">连续触发次数</label>
              <input
                type="number"
                min={1}
                max={20}
                value={consecutiveRequired}
                onChange={(e) => setConsecutiveRequired(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">独立冷却 (秒)</label>
              <input
                type="number"
                min={0}
                max={86400}
                value={cooldownSeconds}
                onChange={(e) => setCooldownSeconds(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">升级阈值 (0禁用)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={escalateAfterCount}
                onChange={(e) => setEscalateAfterCount(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">自动恢复次数</label>
              <input
                type="number"
                min={1}
                max={20}
                disabled={!autoResolve}
                value={recoveryStreak}
                onChange={(e) => setRecoveryStreak(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg disabled:bg-slate-50 dark:bg-slate-900 dark:border-slate-800 dark:disabled:bg-slate-800/50"
              />
            </div>
          </div>

          {/* Secure Webhook Notice */}
          <div className="pt-4 border-t border-slate-100 space-y-3 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={autoResolve}
                  onChange={(e) => setAutoResolve(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 dark:border-slate-700"
                />
                指标连续恢复正常后自动解除告警
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={notifyWebhook}
                  onChange={(e) => setNotifyWebhook(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 dark:border-slate-700 dark:text-blue-400"
                />
                启用服务端安全代理 Webhook 外发与退避重试
              </label>
            </div>

            {notifyWebhook && (
              <div className="space-y-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg p-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-600 dark:text-slate-300 mb-1">目标 HTTPS Webhook 地址（仅公网）</label>
                    <input
                      type="url"
                      maxLength={500}
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://example.com/hooks/alerts"
                      className="w-full h-8 px-2.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 dark:text-slate-300 mb-1">
                      服务端密钥引用名（非明文，匹配 ALERT_WEBHOOK_*）
                    </label>
                    <input
                      type="text"
                      maxLength={40}
                      value={webhookSecretRef}
                      onChange={(e) => setWebhookSecretRef(e.target.value.toUpperCase())}
                      placeholder="OPS_SLACK"
                      className="w-full h-8 px-2.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-md"
                    />
                  </div>
                </div>
                {isSignedIn && !isEnvWhitelistedAdmin && (
                  <p
                    role="status"
                    className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-md px-2.5 py-2 leading-relaxed"
                  >
                    真实外部 Webhook 投递与 HMAC 签名仅放行服务端 <span className="font-mono">ADMIN_EMAIL_WHITELIST</span> 管理员邮箱
                    {hasEnvWhitelist ? '（当前账号未在白名单内，真实投递将返回 403）' : '（当前尚未配置白名单）'}
                    ；模拟演练投递可正常使用。
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-3 py-1.5 text-sm text-slate-600 cursor-pointer dark:text-slate-300"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              保存规则
            </button>
          </div>
        </form>
      )}

      {/* Rules table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-3 px-5 whitespace-nowrap">规则名称</th>
                <th className="py-3 px-4 whitespace-nowrap">数据源 / 维度</th>
                <th className="py-3 px-4 whitespace-nowrap">检测条件</th>
                <th className="py-3 px-4 whitespace-nowrap">抑制与恢复</th>
                <th className="py-3 px-4 whitespace-nowrap">级别</th>
                <th className="py-3 px-4 whitespace-nowrap">状态</th>
                <th className="py-3 px-5 whitespace-nowrap text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800/80">
              {rules.map((rule) => {
                const src = sourceMap.get(rule.sourceId);
                const fieldLabel =
                  (fieldsBySource[rule.sourceId] || []).find((f) => f.key === rule.metric)?.label ||
                  rule.metric;
                return (
                  <tr key={rule.id} className="hover:bg-slate-50/70 transition-colors h-12 dark:hover:bg-slate-800/70">
                    <td className="px-5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                      {rule.name}
                    </td>
                    <td className="px-4 text-slate-600 whitespace-nowrap dark:text-slate-300">
                      <div>{src?.name || rule.sourceId}</div>
                      <div className="text-[11px] text-slate-400">
                        {ALERT_DIMENSION_LABELS[rule.dimensionKey || 'none']}
                      </div>
                    </td>
                    <td className="px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap dark:text-slate-200">
                      {rule.mode === 'zscore'
                        ? `|Z(${fieldLabel})| > ${rule.threshold}`
                        : `${fieldLabel} ${rule.operator === 'gt' ? '>' : '<'} ${rule.threshold}`}
                    </td>
                    <td className="px-4 text-slate-600 whitespace-nowrap tabular-nums dark:text-slate-300">
                      <div>
                        样本≥{rule.minSamples ?? 5} · 连续{rule.consecutiveRequired ?? 2}次 · 冷却
                        {rule.cooldownSeconds ?? 60}s
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {rule.escalateAfterCount ? `≥${rule.escalateAfterCount}次升级` : '不升级'} ·{' '}
                        {rule.autoResolve !== false
                          ? `恢复${rule.recoveryStreak ?? 2}次自动解除`
                          : '仅人工解除'}
                      </div>
                    </td>
                    <td className="px-4 whitespace-nowrap">
                      <span
                        className={
                          rule.severity === 'critical'
                            ? 'text-red-600 font-medium dark:text-red-400'
                            : rule.severity === 'warning'
                              ? 'text-amber-700 font-medium dark:text-amber-400'
                              : 'text-blue-700 font-medium dark:text-blue-300'
                        }
                      >
                        {SEVERITY_LABELS[rule.severity]}
                      </span>
                    </td>
                    <td className="px-4 whitespace-nowrap">
                      <span className={rule.enabled ? 'text-emerald-700 font-medium dark:text-emerald-400' : 'text-slate-400'}>
                        {rule.enabled ? '已启用' : '已停用'}
                      </span>
                    </td>
                    <td className="px-5 text-right whitespace-nowrap">
                      {canManageAlerts ? (
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => onToggleRule(rule)}
                            className="text-blue-600 hover:text-blue-700 font-medium cursor-pointer dark:text-blue-400"
                          >
                            {rule.enabled ? '停用' : '启用'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteRule(rule.id)}
                            title="删除规则"
                            className="text-red-600 hover:text-red-700 cursor-pointer dark:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <span className="text-slate-400">只读</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Alert Events Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">告警事件与闭环处置记录</h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                role="searchbox"
                aria-label="搜索告警事件"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="搜索规则名 / 指标 / 维度"
                className="w-full h-8 pl-8 pr-7 text-xs bg-white border border-slate-200 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-slate-400 dark:bg-slate-900 dark:border-slate-800 dark:placeholder:text-slate-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setCurrentPage(1);
                  }}
                  aria-label="清空搜索"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <select
              aria-label="筛选状态"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'all' | AlertStatus);
                setCurrentPage(1);
              }}
              className="h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
            >
              <option value="all">全部状态</option>
              <option value="open">待处理</option>
              <option value="acknowledged">已知晓</option>
              <option value="resolved">已解决</option>
            </select>
            <select
              aria-label="筛选级别"
              value={severityFilter}
              onChange={(e) => {
                setSeverityFilter(e.target.value as 'all' | AlertSeverity);
                setCurrentPage(1);
              }}
              className="h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
            >
              <option value="all">全部级别</option>
              <option value="critical">严重</option>
              <option value="warning">警告</option>
              <option value="info">提示</option>
            </select>
            <select
              aria-label="筛选异常类型"
              value={incidentFilter}
              onChange={(e) => {
                setIncidentFilter(e.target.value as 'all' | AlertIncidentType);
                setCurrentPage(1);
              }}
              className="h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
            >
              <option value="all">单次 / 持续</option>
              <option value="single">仅单次</option>
              <option value="sustained">仅持续合并</option>
            </select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 px-5 whitespace-nowrap">
                  首次 / 最近触发 <span className="font-normal text-slate-400">({getLocalTimezoneLabel()})</span>
                </th>
                <th className="py-2.5 px-4 whitespace-nowrap">预警事件 / 维度</th>
                <th className="py-2.5 px-4 whitespace-nowrap">类型与合并</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-right">实测 / 阈值</th>
                <th className="py-2.5 px-4 whitespace-nowrap">外发状态</th>
                <th className="py-2.5 px-4 whitespace-nowrap">状态 / 处理人</th>
                <th className="py-2.5 px-5 whitespace-nowrap text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800/80">
              {filteredAlerts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    {hasActiveFilters ? (
                      <div className="space-y-2">
                        <p>未找到符合当前搜索或筛选条件的告警事件。</p>
                        <button
                          type="button"
                          onClick={resetFilters}
                          className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer dark:text-blue-400"
                        >
                          清空搜索与筛选
                        </button>
                      </div>
                    ) : (
                      '暂无匹配的异常事件，可点击右上角「演示工具」注入演练查看完整闭环。'
                    )}
                  </td>
                </tr>
              ) : (
                pagedAlerts.map((item) => {
                  const occ = item.occurrenceCount ?? 1;
                  const deliveryLabel = ALERT_DELIVERY_STATUS_LABELS[item.deliveryStatus || 'skipped'];
                  const deliveryColor =
                    item.deliveryStatus === 'sent'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : item.deliveryStatus === 'failed'
                        ? 'text-red-600 font-medium dark:text-red-400'
                        : item.deliveryStatus === 'pending'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-400';

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70 transition-colors dark:hover:bg-slate-800/70">
                      <td className="py-3 px-5 font-mono tabular-nums text-slate-500 whitespace-nowrap dark:text-slate-400">
                        <div>{formatMonthDayTime(item.firstTriggeredAt || item.createdAt)}</div>
                        <div className="text-[11px] text-slate-400">
                          至 {formatMonthDayTime(item.lastTriggeredAt || item.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        <div className="flex items-center gap-1.5">
                          <AlertTriangle
                            className={`w-3.5 h-3.5 shrink-0 ${
                              item.severity === 'critical'
                                ? 'text-red-600 dark:text-red-400'
                                : item.severity === 'warning'
                                  ? 'text-amber-600'
                                  : 'text-blue-600 dark:text-blue-400'
                            }`}
                          />
                          <span className="font-medium text-slate-900 truncate dark:text-slate-100">{item.ruleName}</span>
                          {item.aiDiagnosis && (
                            <span
                              title="已保存 AI 根因诊断结论"
                              className="inline-flex items-center text-blue-600 shrink-0 dark:text-blue-400"
                            >
                              <Sparkles className="w-3 h-3" />
                            </span>
                          )}
                          {item.dimensionValue && item.dimensionValue !== 'ALL' && (
                            <span className="text-[11px] text-slate-500 shrink-0 dark:text-slate-400">
                              [{item.dimensionValue}]
                            </span>
                          )}
                        </div>
                        <div className="text-slate-500 mt-0.5 truncate dark:text-slate-400">{item.message}</div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap tabular-nums">
                        <div
                          className={
                            item.incidentType === 'sustained'
                              ? 'text-amber-700 font-medium dark:text-amber-400'
                              : 'text-slate-600 dark:text-slate-300'
                          }
                        >
                          {item.incidentType === 'sustained' ? `持续 ×${occ}` : '单次'}
                        </div>
                        {item.escalated && (
                          <div className="text-[11px] text-red-600 font-medium dark:text-red-400">
                            已升级({SEVERITY_LABELS[item.originalSeverity || 'info']}→{SEVERITY_LABELS[item.severity]})
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap dark:text-slate-200">
                        {formatExactNumber(item.actualValue)} / {formatExactNumber(item.thresholdValue)}
                      </td>
                      <td className={`py-3 px-4 whitespace-nowrap tabular-nums ${deliveryColor}`}>
                        <div>{deliveryLabel}</div>
                        {(item.deliveryAttempts ?? 0) > 0 && (
                          <div className="text-[11px] text-slate-400">
                            尝试 {item.deliveryAttempts} 次
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div
                          className={
                            item.status === 'resolved'
                              ? 'text-emerald-700 font-medium dark:text-emerald-400'
                              : item.status === 'acknowledged'
                                ? 'text-slate-700 dark:text-slate-200'
                                : 'text-red-600 font-medium dark:text-red-400'
                          }
                        >
                          {item.autoResolved ? '自动恢复' : STATUS_LABELS[item.status]}
                        </div>
                        {item.handledByName && (
                          <div className="text-[11px] text-slate-400">{item.handledByName}</div>
                        )}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => openDetail(item, 'attribution')}
                            className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 font-medium cursor-pointer dark:text-blue-400"
                          >
                            <GitBranch className="w-3.5 h-3.5" />
                            定位
                          </button>
                          <button
                            type="button"
                            onClick={() => openDetail(item, 'delivery')}
                            className="text-slate-600 hover:text-slate-900 cursor-pointer dark:text-slate-300 dark:hover:text-slate-100"
                          >
                            投递
                          </button>
                          {item.status !== 'resolved' && canManageAlerts && (
                            <>
                              {item.status === 'open' && (
                                <button
                                  type="button"
                                  onClick={() => onUpdateAlertStatus(item.id, 'acknowledged')}
                                  className="inline-flex items-center gap-0.5 text-slate-700 hover:text-slate-900 cursor-pointer dark:text-slate-200 dark:hover:text-slate-100"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  知晓
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onUpdateAlertStatus(item.id, 'resolved')}
                                className="inline-flex items-center gap-0.5 text-emerald-700 hover:text-emerald-800 cursor-pointer dark:text-emerald-400"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                解决
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {filteredAlerts.length > 0 && (
          <div className="px-5 py-3 border-t border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <span>
                共 <span className="font-medium text-slate-900 dark:text-slate-100">{filteredAlerts.length}</span> 条 · 当前显示{' '}
                {pageStart + 1}–{Math.min(pageStart + pageSize, filteredAlerts.length)}
              </span>
              <label className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                <span>每页</span>
                <select
                  aria-label="每页显示条数"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="h-7 px-2 text-xs bg-white border border-slate-200 rounded-md text-slate-700 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                </select>
                <span>条</span>
              </label>
            </div>
            <div className="flex items-center gap-2 tabular-nums">
              <button
                type="button"
                onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
                aria-label="上一页"
                className="inline-flex items-center gap-1 h-7 px-2.5 bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                上一页
              </button>
              <span className="font-mono text-slate-700 px-1 dark:text-slate-200">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
                aria-label="下一页"
                className="inline-flex items-center gap-1 h-7 px-2.5 bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                下一页
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Slide-over Root Cause Attribution & Delivery Audit Panel */}
      {selectedAlert && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-labelledby="alert-detail-drawer-title"
        >
          <div className="fixed inset-0 bg-slate-900/35" onClick={() => setSelectedAlertId(null)} />
          <div className="relative z-10 w-full max-w-xl bg-white h-full border-l border-slate-200 flex flex-col dark:bg-slate-900 dark:border-slate-800">
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3 dark:border-slate-800">
              <div className="min-w-0">
                <h3
                  id="alert-detail-drawer-title"
                  className="text-base font-semibold text-slate-900 truncate dark:text-slate-100"
                >
                  {selectedAlert.ruleName}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums dark:text-slate-400">
                  {selectedAlert.sourceName}
                  {selectedAlert.dimensionValue && selectedAlert.dimensionValue !== 'ALL'
                    ? ` · ${selectedAlert.dimensionValue}`
                    : ''}{' '}
                  · {selectedAlert.incidentType === 'sustained' ? `持续 ×${selectedAlert.occurrenceCount ?? 1}` : '单次'}
                  {selectedAlert.escalated ? ' · 已升级' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAlertId(null)}
                aria-label="关闭详情面板"
                className="p-1.5 text-slate-400 hover:text-slate-900 rounded-md cursor-pointer dark:hover:text-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 py-2.5 border-b border-slate-100 flex items-center gap-2 dark:border-slate-800/80">
              <button
                type="button"
                onClick={() => setDetailTab('attribution')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                  detailTab === 'attribution'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                统计原因定位
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('delivery')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                  detailTab === 'delivery'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                投递与审计记录
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {detailTab === 'attribution' && attribution && selectedAlertContext && (
                <>
                  {/* Rule metadata + trigger-time vs current-window dual statistics */}
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3 dark:bg-slate-800/60 dark:border-slate-800">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">规则口径与触发对照</h4>
                      <span className="text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        {(selectedAlert.ruleMode || selectedRule?.mode) === 'zscore'
                          ? `Z-Score · 阈值 ${selectedAlert.thresholdValue}σ`
                          : `静态阈值 · ${
                              (selectedAlert.triggerOperator || selectedRule?.operator) === 'lt'
                                ? '低于'
                                : '高于'
                            } ${formatExactNumber(selectedAlert.thresholdValue)}`}{' '}
                        · 冷却{' '}
                        {selectedAlert.triggerCooldownSeconds ??
                          selectedRule?.cooldownSeconds ??
                          60}{' '}
                        秒
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="bg-white border border-slate-200/80 rounded-lg p-3 space-y-1 dark:bg-slate-900 dark:border-slate-800">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          触发时刻快照（用于判定本次告警）
                        </div>
                        {typeof selectedAlert.triggerBaselineMean === 'number' &&
                        typeof selectedAlert.triggerBaselineStdDev === 'number' ? (
                          <>
                            <div className="font-mono tabular-nums text-slate-900 font-semibold dark:text-slate-100">
                              μ = {formatExactNumber(selectedAlert.triggerBaselineMean)} · σ ={' '}
                              {formatExactNumber(selectedAlert.triggerBaselineStdDev)}
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                              触发值 {formatExactNumber(selectedAlert.actualValue)}
                              {typeof selectedAlert.triggerZScore === 'number'
                                ? ` · |Z| = ${Math.abs(selectedAlert.triggerZScore).toFixed(2)}`
                                : ''}
                              {typeof selectedAlert.triggerSampleCount === 'number'
                                ? ` · n = ${selectedAlert.triggerSampleCount}`
                                : ''}
                            </div>
                          </>
                        ) : (
                          <div className="text-[11px] text-slate-500 leading-relaxed dark:text-slate-400">
                            该历史告警记录于口径快照上线前，未保存触发瞬间 μ/σ；请参考右侧当前窗口统计。
                          </div>
                        )}
                      </div>

                      <div className="bg-white border border-slate-200/80 rounded-lg p-3 space-y-1 dark:bg-slate-900 dark:border-slate-800">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          当前滚动窗口（随实时数据动态更新）
                        </div>
                        <div className="font-mono tabular-nums text-slate-900 font-semibold dark:text-slate-100">
                          基线均值 {formatExactNumber(attribution.baselineMean)}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          当前窗 {formatExactNumber(attribution.anomalyValue)} · 基线{' '}
                          {attribution.baselineWindowCount} 条 / 异常窗{' '}
                          {attribution.anomalyWindowCount} 条
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Compact linked volatility curve + AI-assisted root-cause diagnosis */}
                  <AlertAiDiagnosisPanel
                    alert={selectedAlert}
                    attribution={attribution}
                    records={selectedAlertContext.records}
                    fields={selectedAlertContext.fields}
                    maskedFields={maskedFields}
                    isSignedIn={isSignedIn}
                    canDiagnose={canManageAlerts}
                    onRunDiagnosis={onDiagnoseAlert}
                    externalHighlight={curveHighlight}
                    onExternalHighlightChange={setCurveHighlight}
                  />

                  {/* Diagnostic Summary */}
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 dark:bg-slate-800/60 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">确定性统计诊断结论</h4>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        基线 {attribution.baselineWindowCount} 条 vs 异常窗 {attribution.anomalyWindowCount} 条
                      </span>
                    </div>
                    <ul className="space-y-1.5 text-xs text-slate-700 leading-relaxed list-disc pl-4 dark:text-slate-200">
                      {attribution.summaryPoints.map((pt) => (
                        <li key={pt}>{pt}</li>
                      ))}
                    </ul>
                  </div>

                  {/* Region Contribution */}
                  <div>
                    <h4 className="text-xs font-semibold text-slate-900 mb-3 dark:text-slate-100">
                      区域维度波动拆解
                      <span className="ml-2 text-[11px] font-normal text-slate-400">
                        点击条目联动高亮曲线
                      </span>
                    </h4>
                    <div className="space-y-2.5">
                      {attribution.regionBreakdown.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">暂无足够的区域维度样本。</p>
                      ) : (
                        attribution.regionBreakdown.map((item) => {
                          const barWidth =
                            item.contributionPct !== null
                              ? clamp(Math.abs(item.contributionPct), 4, 100)
                              : 12;
                          const isHighlighted =
                            curveHighlight?.type === 'region' &&
                            curveHighlight.value === item.dimensionValue;
                          return (
                            <button
                              key={item.dimensionValue}
                              type="button"
                              onClick={() =>
                                setCurveHighlight(
                                  isHighlighted
                                    ? null
                                    : { type: 'region', value: item.dimensionValue },
                                )
                              }
                              className={`w-full text-left space-y-1 rounded-lg p-1.5 -mx-1.5 transition-colors cursor-pointer ${
                                isHighlighted ? 'bg-amber-50 dark:bg-amber-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                              }`}
                            >
                              <div className="flex items-center justify-between text-xs tabular-nums">
                                <span className="font-medium text-slate-800 dark:text-slate-200">{item.dimensionValue}</span>
                                <span className="font-mono text-slate-600 dark:text-slate-300">
                                  {formatExactNumber(item.baselineValue)} →{' '}
                                  {formatExactNumber(item.anomalyValue)}{' '}
                                  <span className={item.delta >= 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>
                                    ({item.delta >= 0 ? '+' : ''}
                                    {formatExactNumber(item.delta)})
                                  </span>
                                  {item.contributionPct !== null ? ` · 贡献 ${item.contributionPct}%` : ''}
                                </span>
                              </div>
                              <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden dark:bg-slate-800">
                                <div
                                  className={`h-full rounded-full ${
                                    item.delta >= 0 ? 'bg-amber-500' : 'bg-blue-600'
                                  }`}
                                  style={{ width: `${barWidth}%` }}
                                />
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Category Contribution */}
                  <div>
                    <h4 className="text-xs font-semibold text-slate-900 mb-3 dark:text-slate-100">
                      品类 / 模块维度波动拆解
                      <span className="ml-2 text-[11px] font-normal text-slate-400">
                        点击条目联动高亮曲线
                      </span>
                    </h4>
                    <div className="space-y-2.5">
                      {attribution.categoryBreakdown.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">暂无足够的品类/模块维度样本。</p>
                      ) : (
                        attribution.categoryBreakdown.map((item) => {
                          const barWidth =
                            item.contributionPct !== null
                              ? clamp(Math.abs(item.contributionPct), 4, 100)
                              : 12;
                          const isHighlighted =
                            curveHighlight?.type === 'category' &&
                            curveHighlight.value === item.dimensionValue;
                          return (
                            <button
                              key={item.dimensionValue}
                              type="button"
                              onClick={() =>
                                setCurveHighlight(
                                  isHighlighted
                                    ? null
                                    : { type: 'category', value: item.dimensionValue },
                                )
                              }
                              className={`w-full text-left space-y-1 rounded-lg p-1.5 -mx-1.5 transition-colors cursor-pointer ${
                                isHighlighted ? 'bg-amber-50 dark:bg-amber-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                              }`}
                            >
                              <div className="flex items-center justify-between text-xs tabular-nums">
                                <span className="font-medium text-slate-800 dark:text-slate-200">{item.dimensionValue}</span>
                                <span className="font-mono text-slate-600 dark:text-slate-300">
                                  {formatExactNumber(item.baselineValue)} →{' '}
                                  {formatExactNumber(item.anomalyValue)}{' '}
                                  <span className={item.delta >= 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>
                                    ({item.delta >= 0 ? '+' : ''}
                                    {formatExactNumber(item.delta)})
                                  </span>
                                  {item.contributionPct !== null ? ` · 贡献 ${item.contributionPct}%` : ''}
                                </span>
                              </div>
                              <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden dark:bg-slate-800">
                                <div
                                  className={`h-full rounded-full ${
                                    item.delta >= 0 ? 'bg-slate-700' : 'bg-emerald-600'
                                  }`}
                                  style={{ width: `${barWidth}%` }}
                                />
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Correlated metrics shift */}
                  <div>
                    <h4 className="text-xs font-semibold text-slate-900 mb-2 dark:text-slate-100">关联指标联动对比</h4>
                    <div className="border border-slate-200 rounded-xl overflow-hidden dark:border-slate-800">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                            <th className="py-2 px-3">指标</th>
                            <th className="py-2 px-3 text-right">基线均值</th>
                            <th className="py-2 px-3 text-right">异常窗</th>
                            <th className="py-2 px-3 text-right">变化</th>
                            <th className="py-2 px-3 text-right">Z-Score</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-slate-800/80">
                          {attribution.correlatedMetrics.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="py-6 text-center font-sans text-slate-500 dark:text-slate-400">
                                当前权限下暂无其他可联动分析的数值指标。
                              </td>
                            </tr>
                          ) : (
                            attribution.correlatedMetrics.map((m) => (
                              <tr key={m.key} className="h-9">
                                <td className="px-3 font-sans font-medium text-slate-800 dark:text-slate-200">{m.label}</td>
                                <td className="px-3 text-right text-slate-600 dark:text-slate-300">
                                  {formatExactNumber(m.baselineMean)}
                                </td>
                                <td className="px-3 text-right text-slate-900 dark:text-slate-100">
                                  {formatExactNumber(m.anomalyValue)}
                                </td>
                                <td
                                  className={`px-3 text-right ${
                                    m.isNotable
                                      ? m.direction === 'up'
                                        ? 'text-red-600 font-medium dark:text-red-400'
                                        : 'text-amber-700 font-medium dark:text-amber-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {m.delta > 0 ? '+' : ''}
                                  {formatExactNumber(m.delta)}
                                  {m.unit === '%' ? 'pp' : ''}
                                </td>
                                <td className="px-3 text-right text-slate-600 dark:text-slate-300">
                                  {m.zScore !== null ? `${m.zScore.toFixed(2)}σ` : '--'}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}

              {detailTab === 'delivery' && (
                <>
                  {/* Lifecycle summary */}
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs dark:bg-slate-800/60 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-semibold text-slate-900 dark:text-slate-100">事件生命周期与处理审计</h4>
                      <span className="text-[11px] font-mono text-slate-400">{getLocalTimezoneLabel()}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-y-1.5 gap-x-4 text-slate-600 tabular-nums dark:text-slate-300">
                      <span>首次触发</span>
                      <span className="font-mono text-slate-900 dark:text-slate-100">
                        {formatDateTime(selectedAlert.firstTriggeredAt || selectedAlert.createdAt)}
                      </span>
                      <span>最近触发</span>
                      <span className="font-mono text-slate-900 dark:text-slate-100">
                        {formatDateTime(selectedAlert.lastTriggeredAt || selectedAlert.createdAt)}
                      </span>
                      <span>当前状态</span>
                      <span className="text-slate-900 font-medium dark:text-slate-100">
                        {selectedAlert.autoResolved ? '自动恢复已解决' : STATUS_LABELS[selectedAlert.status]}
                      </span>
                      <span>处理人员</span>
                      <span className="text-slate-900 dark:text-slate-100">{selectedAlert.handledByName || '尚未处置'}</span>
                      <span>处置时间</span>
                      <span className="font-mono text-slate-900 dark:text-slate-100">
                        {selectedAlert.handledAt
                          ? formatDateTime(selectedAlert.handledAt)
                          : '--'}
                      </span>
                    </div>
                  </div>

                  {/* Retry controls */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">通知送达记录（不可篡改）</h4>
                      <p className="text-[11px] text-slate-500 mt-0.5 dark:text-slate-400">
                        最近状态：{ALERT_DELIVERY_STATUS_LABELS[selectedAlert.deliveryStatus || 'skipped']}
                        {selectedAlert.lastDeliveryError ? ` · ${selectedAlert.lastDeliveryError}` : ''}
                      </p>
                    </div>
                    {canManageAlerts && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={retryingId === selectedAlert.id}
                          onClick={() => void handleRetry(selectedAlert, 'fail')}
                          className="inline-flex items-center gap-1 h-8 px-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-60 cursor-pointer whitespace-nowrap dark:text-red-300 dark:bg-red-950/40 dark:border-red-800/60"
                        >
                          演练失败
                        </button>
                        <button
                          type="button"
                          disabled={retryingId === selectedAlert.id}
                          onClick={() => void handleRetry(selectedAlert, 'retry_success')}
                          className="inline-flex items-center gap-1 h-8 px-3 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap dark:bg-blue-600 dark:hover:bg-blue-500"
                        >
                          {retryingId === selectedAlert.id ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          立即重试发送
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Delivery logs table */}
                  <div className="border border-slate-200 rounded-xl overflow-hidden dark:border-slate-800">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                          <th className="py-2 px-3 whitespace-nowrap">
                            时间 <span className="font-normal text-slate-400">({getLocalTimezoneLabel()})</span>
                          </th>
                          <th className="py-2 px-3">结果</th>
                          <th className="py-2 px-3 text-right">HTTP / 耗时</th>
                          <th className="py-2 px-3">目标域名 / 说明</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {(deliveriesByAlert[selectedAlert.id] || []).length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-8 text-center text-slate-500 dark:text-slate-400">
                              暂无外发投递记录，可点击上方「演练失败」或「立即重试发送」验证送达审计。
                            </td>
                          </tr>
                        ) : (
                          (deliveriesByAlert[selectedAlert.id] || []).map((log) => (
                            <tr key={log.deliveryId} className="h-10">
                              <td className="px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap dark:text-slate-400">
                                {formatMonthDayTime(log.createdAt)}
                              </td>
                              <td className="px-3 whitespace-nowrap">
                                <span
                                  className={
                                    log.status === 'sent'
                                      ? 'text-emerald-700 font-medium dark:text-emerald-400'
                                      : 'text-red-600 font-medium dark:text-red-400'
                                  }
                                >
                                  {log.status === 'sent' ? `已送达(${log.attempt}次)` : `失败(${log.attempt}次)`}
                                </span>
                              </td>
                              <td className="px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap dark:text-slate-300">
                                {log.httpStatus ?? '--'} / {log.durationMs}ms
                              </td>
                              <td className="px-3 text-slate-600 truncate max-w-[200px] dark:text-slate-300">
                                {log.errorMessage || log.targetHost}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800 dark:bg-slate-800/70">
              <div className="text-xs text-slate-600 dark:text-slate-300">
                当前状态：
                <span className="font-medium text-slate-900 ml-1 dark:text-slate-100">
                  {STATUS_LABELS[selectedAlert.status]}
                </span>
                {selectedAlert.handledByName && (
                  <span className="text-slate-500 ml-1.5 dark:text-slate-400">· {selectedAlert.handledByName}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {selectedAlert.status === 'resolved' ? (
                  <span className="text-xs text-emerald-700 font-medium dark:text-emerald-400">
                    终态已锁定（不可重新打开）
                  </span>
                ) : canManageAlerts ? (
                  <>
                    {selectedAlert.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => onUpdateAlertStatus(selectedAlert.id, 'acknowledged')}
                        className="inline-flex items-center gap-1.5 min-h-[40px] md:min-h-[34px] px-3.5 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800"
                      >
                        <Check className="w-3.5 h-3.5" />
                        知晓告警
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onUpdateAlertStatus(selectedAlert.id, 'resolved')}
                      className="inline-flex items-center gap-1.5 min-h-[40px] md:min-h-[34px] px-3.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 cursor-pointer whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      标记已解决
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400">需具备告警处置权限</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
