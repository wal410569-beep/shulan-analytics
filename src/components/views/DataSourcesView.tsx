import { useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowRight,
  Database,
  Eye,
  Globe,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Webhook,
  X,
} from 'lucide-react';
import {
  ACCESS_LEVEL_LABELS,
  QUARANTINE_REASON_LABELS,
  type AccessLevel,
  type AuthHeaderType,
  type DataRecord,
  type DataSourceConfig,
  type DataSourceType,
  type DbDialect,
  type DbHealthCheckResult,
  type DbPreviewResult,
  type DbSslMode,
  type FieldDefinition,
  type IngestionCheckpointRecord,
  type MetricRollupRecord,
  type QuarantineItemRecord,
  type RetentionDays,
} from '../../types';
import {
  DB_CA_PREFIX,
  DB_SECRET_PREFIX,
  DEFAULT_DB_MAX_ROWS,
  DEFAULT_DB_PORTS,
  DEFAULT_DB_QUERIES,
  DEFAULT_DB_TIMEOUT_MS,
  MAX_DB_MAX_ROWS,
  MAX_DB_TIMEOUT_MS,
  MIN_DB_MAX_ROWS,
  MIN_DB_TIMEOUT_MS,
  buildDbDisplayEndpoint,
  isDbDialect,
  validateDbConnectionInput,
  validateReadOnlySql,
} from '../../lib/dbConnector';
import { exportColdArchiveNdjson, sanitizeSecretRef, validateAndDedupeRecords } from '../../lib/ingestion';
import type { WebhookTestScenario } from '../../lib/securityApi';
import { fetchAndParseSource, parseCsvOrJson, sanitizeId } from '../../lib/stats';
import { formatMonthDayTime, getLocalTimezoneLabel } from '../../lib/format';

type SourcesTab = 'sources' | 'quarantine' | 'storage';

interface DataSourcesViewProps {
  sources: DataSourceConfig[];
  dataBySource: Record<string, DataRecord[]>;
  checkpointsBySource: Record<string, IngestionCheckpointRecord>;
  quarantineItems: QuarantineItemRecord[];
  rollups: MetricRollupRecord[];
  canManageSources: boolean;
  isSignedIn: boolean;
  isEnvWhitelistedAdmin?: boolean;
  hasEnvWhitelist?: boolean;
  currentUserId: string;
  onAddSource: (
    source: DataSourceConfig,
    records?: DataRecord[],
    fields?: FieldDefinition[],
    meta?: { dedupedCount: number; quarantined: QuarantineItemRecord[] },
  ) => void;
  onToggleSourceStatus: (source: DataSourceConfig) => void;
  onDeleteSource: (sourceId: string) => void;
  onInspectSource: (sourceId: string) => void;
  onSyncRestSource: (source: DataSourceConfig, force?: boolean) => void;
  onTestWebhookEvent: (source: DataSourceConfig, scenario: WebhookTestScenario) => void;
  onCheckDbHealth: (source: DataSourceConfig) => Promise<DbHealthCheckResult | null>;
  onPreviewDbSource: (source: DataSourceConfig, querySql?: string) => Promise<DbPreviewResult>;
  onReplayQuarantineItem: (item: QuarantineItemRecord) => void;
  onDismissQuarantineItem: (item: QuarantineItemRecord) => void;
  onDeleteQuarantineItem: (item: QuarantineItemRecord) => void;
  onClearResolvedQuarantine: () => void;
  onGenerateRollups: (sourceId: string, granularity: 'minute' | 'hour') => void;
  onCleanupExpired: () => void;
  cleaningUp: boolean;
}

const TYPE_META: Record<DataSourceType, { label: string; icon: typeof Database }> = {
  stream: { label: '实时数据流', icon: Database },
  csv: { label: 'CSV / JSON 导入', icon: Upload },
  rest: { label: 'REST API', icon: Globe },
  webhook: { label: 'Webhook 接入', icon: Webhook },
  postgres: { label: 'PostgreSQL 直连', icon: Server },
  mysql: { label: 'MySQL 直连', icon: Server },
};

const SAMPLE_CSV = `日期,区域,分类,销售额,订单数,退货率
01-01,华东,数码家电,48200,192,1.8
01-02,华北,美妆个护,36500,154,2.1
01-03,华南,家居生活,41900,178,1.5
01-04,西南,运动户外,29800,126,2.9
01-05,华东,数码家电,55400,218,1.6
01-06,华南,美妆个护,44300,185,3.4`;

const STORAGE_LAYERS = [
  {
    category: '用户、角色与工作区权限',
    store: 'Firestore（控制面集合）',
    retention: '永久（随账号生命周期）',
    boundary: '成员门禁 + 服务端白名单',
    scalePath: '保持 Firestore',
  },
  {
    category: '仪表盘、数据源与预警配置',
    store: 'Firestore（工作区子集合）',
    retention: '永久（手动删除）',
    boundary: '仅存 secretRef，绝不存明文密钥',
    scalePath: '保持 Firestore',
  },
  {
    category: '近期热样本数据（public / analyst / admin）',
    store: 'Firestore（物理分级文档）',
    retention: '按数据源 7 / 30 / 90 天',
    boundary: '分级拆分 + 幂等键去重',
    scalePath: '规模扩大时接入 Cloud Functions + PostgreSQL',
  },
  {
    category: '高频统计聚合桶（Rollups）',
    store: 'Firestore（公开聚合层）',
    retention: '90 天滚动保留',
    boundary: '规则层硬性禁止写入敏感财务指标',
    scalePath: '规模扩大时迁移至 BigQuery / ClickHouse',
  },
  {
    category: '异常数据隔离队列与续传游标',
    store: 'Firestore（quarantine / checkpoints）',
    retention: '最长 30 天（支持修正重放）',
    boundary: '观察者不可读取，避免污染主统计',
    scalePath: '保持或接入死信队列（Pub/Sub DLQ）',
  },
  {
    category: '历史冷数据归档',
    store: 'NDJSON 归档适配器（可下载）',
    retention: '按业务合规要求长期保存',
    boundary: '保留原始清单与聚合摘要',
    scalePath: '直连 Cloud Storage / BigQuery Load Job',
  },
];

function formatRetryCountdown(nextRetryAt?: string): string | null {
  if (!nextRetryAt) return null;
  const diffSec = Math.ceil((Date.parse(nextRetryAt) - Date.now()) / 1000);
  if (Number.isNaN(diffSec) || diffSec <= 0) return null;
  return `${diffSec}s 后可重试`;
}

export function DataSourcesView({
  sources,
  dataBySource,
  checkpointsBySource,
  quarantineItems,
  rollups,
  canManageSources,
  isSignedIn,
  isEnvWhitelistedAdmin = false,
  hasEnvWhitelist = false,
  currentUserId,
  onAddSource,
  onToggleSourceStatus,
  onDeleteSource,
  onInspectSource,
  onSyncRestSource,
  onTestWebhookEvent,
  onCheckDbHealth,
  onPreviewDbSource,
  onReplayQuarantineItem,
  onDismissQuarantineItem,
  onDeleteQuarantineItem,
  onClearResolvedQuarantine,
  onGenerateRollups,
  onCleanupExpired,
  cleaningUp,
}: DataSourcesViewProps) {
  const [activeTab, setActiveTab] = useState<SourcesTab>('sources');
  const [mode, setMode] = useState<'none' | 'csv' | 'rest' | 'webhook' | 'db'>('none');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [accessLevel, setAccessLevel] = useState<AccessLevel>('public');
  const [endpoint, setEndpoint] = useState('');
  const [refreshSeconds, setRefreshSeconds] = useState(30);
  const [authHeaderType, setAuthHeaderType] = useState<AuthHeaderType>('none');
  const [secretRef, setSecretRef] = useState('');
  const [retentionDays, setRetentionDays] = useState<RetentionDays>(30);
  const [rawText, setRawText] = useState(SAMPLE_CSV);
  const [fieldTypeOverrides, setFieldTypeOverrides] = useState<Record<string, 'number' | 'text'>>({});
  // External DB form state (never stores plaintext password or raw CA cert)
  const [dbDialect, setDbDialect] = useState<DbDialect>('postgres');
  const [dbHost, setDbHost] = useState('');
  const [dbPort, setDbPort] = useState<number>(DEFAULT_DB_PORTS.postgres);
  const [dbName, setDbName] = useState('');
  const [dbUser, setDbUser] = useState('');
  const [dbSslMode, setDbSslMode] = useState<DbSslMode>('verify-full');
  const [dbCaRef, setDbCaRef] = useState('');
  const [dbQueryTemplate, setDbQueryTemplate] = useState(DEFAULT_DB_QUERIES.postgres);
  const [dbTimeoutSec, setDbTimeoutSec] = useState(DEFAULT_DB_TIMEOUT_MS / 1000);
  const [dbMaxRows, setDbMaxRows] = useState(DEFAULT_DB_MAX_ROWS);
  // Health check & manual sample preview state
  const [dbPanelSourceId, setDbPanelSourceId] = useState<string | null>(null);
  const [dbPanelTab, setDbPanelTab] = useState<'health' | 'preview'>('health');
  const [checkingHealthId, setCheckingHealthId] = useState<string | null>(null);
  const [healthResults, setHealthResults] = useState<Record<string, DbHealthCheckResult>>({});
  const [previewSqlDrafts, setPreviewSqlDrafts] = useState<Record<string, string>>({});
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [previewResults, setPreviewResults] = useState<Record<string, DbPreviewResult>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState<{ type: 'error' | 'ok'; text: string } | null>(
    null,
  );
  const [testingApi, setTestingApi] = useState(false);
  const [storageSourceId, setStorageSourceId] = useState<string>(() => sources[0]?.id || 'ecommerce');
  const [webhookScenarioBySource, setWebhookScenarioBySource] = useState<Record<string, WebhookTestScenario>>({});

  const pendingQuarantineCount = useMemo(
    () => quarantineItems.filter((item) => item.status === 'pending').length,
    [quarantineItems],
  );
  const resolvedQuarantineCount = quarantineItems.length - pendingQuarantineCount;

  const totalHotRecords = useMemo(
    () => Object.values(dataBySource).reduce((sum, list) => sum + list.length, 0),
    [dataBySource],
  );
  const totalDeduped = useMemo(
    () => Object.values(checkpointsBySource).reduce((sum, cp) => sum + (cp.dedupedCount || 0), 0),
    [checkpointsBySource],
  );

  const selectedStorageSource = useMemo(
    () => sources.find((s) => s.id === storageSourceId) || sources[0],
    [sources, storageSourceId],
  );

  const resetForm = () => {
    setName('');
    setDescription('');
    setEndpoint('');
    setAccessLevel('public');
    setRefreshSeconds(30);
    setAuthHeaderType('none');
    setSecretRef('');
    setRetentionDays(30);
    setDbDialect('postgres');
    setDbHost('');
    setDbPort(DEFAULT_DB_PORTS.postgres);
    setDbName('');
    setDbUser('');
    setDbSslMode('verify-full');
    setDbCaRef('');
    setDbQueryTemplate(DEFAULT_DB_QUERIES.postgres);
    setDbTimeoutSec(DEFAULT_DB_TIMEOUT_MS / 1000);
    setDbMaxRows(DEFAULT_DB_MAX_ROWS);
    setStatusMessage(null);
  };

  const activeDbPanelSource = useMemo(
    () => (dbPanelSourceId ? sources.find((s) => s.id === dbPanelSourceId) || null : null),
    [dbPanelSourceId, sources],
  );

  const dbSqlLiveCheck = useMemo(
    () => validateReadOnlySql(dbQueryTemplate, dbDialect),
    [dbQueryTemplate, dbDialect],
  );

  const csvPreview = useMemo(() => {
    if (mode !== 'csv' || !rawText.trim()) return null;
    return parseCsvOrJson(rawText, { fieldTypeOverrides });
  }, [mode, rawText, fieldTypeOverrides]);

  const handleToggleFieldType = (key: string, currentIsNumeric: boolean) => {
    setFieldTypeOverrides((prev) => ({
      ...prev,
      [key]: currentIsNumeric ? 'text' : 'number',
    }));
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setRawText(content);
      setFieldTypeOverrides({});
      if (!name) setName(file.name.replace(/\.(csv|json|txt)$/i, ''));
      setStatusMessage({ type: 'ok', text: `已读取文件「${file.name}」，请核对下方预览与字段类型后点击确认导入。` });
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleSubmitCsv = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseCsvOrJson(rawText, { fieldTypeOverrides });
    if (parsed.error) {
      setStatusMessage({ type: 'error', text: parsed.error });
      return;
    }
    const newId = sanitizeId(`csv_${Date.now()}`);
    const safeName = name.trim() || '导入数据集';
    const localSeen = new Set<string>();
    const checked = validateAndDedupeRecords(
      newId,
      safeName,
      parsed.records,
      localSeen,
      retentionDays,
      !isSignedIn,
    );
    if (checked.accepted.length === 0) {
      setStatusMessage({
        type: 'error',
        text: `全部 ${parsed.records.length} 条记录均未通过校验或重复（已隔离 ${checked.quarantined.length} 条），请修正数据格式。`,
      });
      return;
    }
    const warnSuffix =
      parsed.warnings && parsed.warnings.length > 0 ? ` 提示：${parsed.warnings.join(' ')}` : '';
    onAddSource(
      {
        id: newId,
        ownerId: currentUserId || 'local',
        name: safeName,
        type: 'csv',
        endpoint: 'local://uploaded-dataset',
        accessLevel,
        refreshSeconds: 0,
        status: 'active',
        retentionDays,
        description:
          description.trim() ||
          `有效 ${checked.accepted.length} 条，去重 ${checked.dedupedCount} 条，隔离 ${checked.quarantined.length} 条（保留 ${retentionDays} 天）。${warnSuffix}`,
        sampleFields: parsed.fields.map((f) => f.key),
      },
      checked.accepted,
      parsed.fields,
      { dedupedCount: checked.dedupedCount, quarantined: checked.quarantined },
    );
    resetForm();
    setMode('none');
  };

  const handleSubmitRest = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = endpoint.trim();
    if (!/^https?:\/\//i.test(url)) {
      setStatusMessage({ type: 'error', text: '请输入有效的 http:// 或 https:// 接口地址。' });
      return;
    }
    const cleanedRef = sanitizeSecretRef(secretRef);
    if (authHeaderType !== 'none' && cleanedRef.length < 2) {
      setStatusMessage({
        type: 'error',
        text: '启用请求头鉴权时，请填写 2-40 位大写环境变量引用名（如 ORDERS_API_TOKEN）。',
      });
      return;
    }
    setTestingApi(true);
    setStatusMessage(null);
    try {
      const newId = sanitizeId(`rest_${Date.now()}`);
      const safeName = name.trim() || 'REST 接口源';
      const parsed = await fetchAndParseSource(url);
      if (parsed.error) {
        setStatusMessage({ type: 'error', text: `接口已响应，但数据结构解析失败：${parsed.error}` });
        setTestingApi(false);
        return;
      }
      const checked = validateAndDedupeRecords(
        newId,
        safeName,
        parsed.records,
        new Set<string>(),
        retentionDays,
        !isSignedIn,
      );
      onAddSource(
        {
          id: newId,
          ownerId: currentUserId || 'local',
          name: safeName,
          type: 'rest',
          endpoint: url,
          accessLevel,
          refreshSeconds,
          status: 'active',
          authHeaderType,
          secretRef: authHeaderType === 'none' ? undefined : cleanedRef,
          retentionDays,
          description:
            description.trim() ||
            `实时拉取（有效 ${checked.accepted.length} / 去重 ${checked.dedupedCount} / 隔离 ${checked.quarantined.length}）。`,
          sampleFields: parsed.fields.map((f) => f.key),
        },
        checked.accepted,
        parsed.fields,
        { dedupedCount: checked.dedupedCount, quarantined: checked.quarantined },
      );
      resetForm();
      setMode('none');
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: `请求失败（可能是跨域 CORS 或需要服务端密钥代理）：${err instanceof Error ? err.message : '未知错误'}`,
      });
    } finally {
      setTestingApi(false);
    }
  };

  const handleSubmitWebhook = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedRef = sanitizeSecretRef(secretRef);
    if (cleanedRef.length < 2) {
      setStatusMessage({
        type: 'error',
        text: '请填写 Webhook 签名密钥引用名（2-40 位大写字母、数字或下划线，如 ORDERS_SIGNING_KEY）。',
      });
      return;
    }
    const newId = sanitizeId(`wh_${Date.now()}`);
    const safeUrl = endpoint.trim() || `${window.location.origin}/api/ingest/webhook/${newId}`;
    onAddSource({
      id: newId,
      ownerId: currentUserId || 'local',
      name: name.trim() || 'Webhook 推送源',
      type: 'webhook',
      endpoint: safeUrl,
      accessLevel,
      refreshSeconds: 0,
      status: 'active',
      secretRef: cleanedRef,
      retentionDays,
      description:
        description.trim() ||
        `已启用 HMAC-SHA256 验签、±300s 防重放与幂等去重（保留 ${retentionDays} 天）。`,
      sampleFields: ['timestamp', 'value', 'latency', 'region'],
    });
    resetForm();
    setMode('none');
  };

  const handleSubmitDb = (e: React.FormEvent) => {
    e.preventDefault();
    const checked = validateDbConnectionInput(
      {
        dialect: dbDialect,
        dbHost,
        dbPort,
        dbName,
        dbUser,
        secretRef,
        dbSslMode,
        dbCaRef: dbCaRef || undefined,
        dbTimeoutMs: Math.round(dbTimeoutSec * 1000),
        dbMaxRows,
        dbQueryTemplate,
      },
      { requireQuery: true },
    );
    if (!checked.ok) {
      setStatusMessage({ type: 'error', text: checked.error });
      return;
    }
    const cfg = checked.value;
    const newId = sanitizeId(`${cfg.dialect}_${Date.now()}`);
    const displayEndpoint = buildDbDisplayEndpoint(cfg.dialect, cfg.dbHost, cfg.dbPort, cfg.dbName);
    const newSource: DataSourceConfig = {
      id: newId,
      ownerId: currentUserId || 'local',
      name: name.trim() || `${cfg.dialect === 'postgres' ? 'PostgreSQL' : 'MySQL'} 分析库`,
      type: cfg.dialect,
      endpoint: displayEndpoint,
      accessLevel,
      refreshSeconds: 0,
      status: 'active',
      retentionDays,
      secretRef: cfg.secretRef,
      dbHost: cfg.dbHost,
      dbPort: cfg.dbPort,
      dbName: cfg.dbName,
      dbUser: cfg.dbUser,
      dbSslMode: cfg.dbSslMode,
      dbCaRef: cfg.dbCaRef,
      dbQueryTemplate: cfg.querySql,
      dbTimeoutMs: cfg.dbTimeoutMs,
      dbMaxRows: cfg.dbMaxRows,
      dbReadOnlyEnforced: true,
      lastHealthStatus: 'untested',
      description:
        description.trim() ||
        `只读沙箱直连（${cfg.dbSslMode === 'verify-full' ? '严格 SSL 校验' : 'CA 证书校验'} · 超时 ${Math.round(cfg.dbTimeoutMs / 1000)}s · 上限 ${cfg.dbMaxRows} 行）。`,
      sampleFields: [],
    };
    onAddSource(newSource);
    setDbPanelSourceId(newId);
    setDbPanelTab('health');
    resetForm();
    setMode('none');
  };

  const handleRunHealthCheck = async (src: DataSourceConfig) => {
    setDbPanelSourceId(src.id);
    setDbPanelTab('health');
    setCheckingHealthId(src.id);
    try {
      const result = await onCheckDbHealth(src);
      if (result) {
        setHealthResults((prev) => ({ ...prev, [src.id]: result }));
      }
    } finally {
      setCheckingHealthId(null);
    }
  };

  const handleOpenPreview = (src: DataSourceConfig) => {
    setDbPanelSourceId(src.id);
    setDbPanelTab('preview');
    if (isDbDialect(src.type)) {
      setPreviewSqlDrafts((prev) => ({
        ...prev,
        [src.id]: prev[src.id] ?? src.dbQueryTemplate ?? DEFAULT_DB_QUERIES[src.type as DbDialect],
      }));
    }
  };

  const handleRunPreview = async (src: DataSourceConfig) => {
    if (!isDbDialect(src.type)) return;
    const sqlDraft = previewSqlDrafts[src.id] ?? src.dbQueryTemplate ?? DEFAULT_DB_QUERIES[src.type];
    const check = validateReadOnlySql(sqlDraft, src.type);
    if (!check.ok) {
      setPreviewErrors((prev) => ({ ...prev, [src.id]: check.error }));
      return;
    }
    setPreviewLoadingId(src.id);
    setPreviewErrors((prev) => {
      const next = { ...prev };
      delete next[src.id];
      return next;
    });
    try {
      const result = await onPreviewDbSource(src, check.sql);
      setPreviewResults((prev) => ({ ...prev, [src.id]: result }));
    } catch (err) {
      setPreviewErrors((prev) => ({
        ...prev,
        [src.id]: err instanceof Error ? err.message : '抽样预览失败',
      }));
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const handleExportSourceArchive = (src: DataSourceConfig) => {
    const srcRecords = dataBySource[src.id] || [];
    const srcRollups = rollups.filter((r) => r.sourceId === src.id);
    exportColdArchiveNdjson(src.name, srcRecords, srcRollups);
  };

  return (
    <div className="space-y-6">
      {/* Segmented Navigation Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab('sources')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'sources'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
            }`}
          >
            数据源与接入（{sources.length}）
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('quarantine')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'quarantine'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
            }`}
          >
            隔离队列（{pendingQuarantineCount}）
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('storage')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'storage'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
            }`}
          >
            存储分层与归档
          </button>
        </div>

        {activeTab === 'sources' && canManageSources && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                resetForm();
                setMode(mode === 'csv' ? 'none' : 'csv');
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <Upload className="w-3.5 h-3.5" />
              导入 CSV / JSON
            </button>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setMode(mode === 'rest' ? 'none' : 'rest');
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
            >
              <Globe className="w-3.5 h-3.5" />
              接入 REST API
            </button>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setMode(mode === 'webhook' ? 'none' : 'webhook');
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
            >
              <Plus className="w-3.5 h-3.5" />
              新增 Webhook
            </button>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setMode(mode === 'db' ? 'none' : 'db');
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
            >
              <Server className="w-3.5 h-3.5" />
              直连 PG / MySQL
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: Sources & Ingestion */}
      {activeTab === 'sources' && (
        <div className="space-y-6">
          {mode === 'csv' && (
            <form onSubmit={handleSubmitCsv} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 dark:bg-slate-900 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">导入本地 CSV / JSON 数据集</h3>
                  <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                    自动执行时间戳、数值范围与幂等指纹去重；异常记录进入隔离队列，不污染主统计。
                  </p>
                </div>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg cursor-pointer hover:bg-blue-100 whitespace-nowrap shrink-0 dark:text-blue-300 dark:bg-blue-950/40 dark:border-blue-800/60">
                  <Upload className="w-3.5 h-3.5" />
                  选择文件
                  <input type="file" accept=".csv,.json,.txt" onChange={handleFileUpload} className="hidden" />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="数据源名称（如：2026Q4 销售报表）"
                  maxLength={80}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="简要描述（可选）"
                  maxLength={200}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <select
                  value={accessLevel}
                  onChange={(e) => setAccessLevel(e.target.value as AccessLevel)}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value="public">访问级别：公开</option>
                  <option value="analyst">访问级别：分析师及以上</option>
                  <option value="admin">访问级别：仅管理员</option>
                </select>
                <select
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value) as RetentionDays)}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value={7}>热样本保留：7 天</option>
                  <option value={30}>热样本保留：30 天</option>
                  <option value={90}>热样本保留：90 天</option>
                </select>
              </div>

              <textarea
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setFieldTypeOverrides({});
                }}
                rows={6}
                className="w-full p-3 text-xs font-mono bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-blue-600"
                placeholder="粘贴 CSV（含表头）或 JSON 数组..."
              />

              {csvPreview && !csvPreview.error && csvPreview.records.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden bg-slate-50/50 dark:bg-slate-900/50">
                  <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-200 tabular-nums">
                      导入前预览（共 {csvPreview.records.length} 条，展示前 {Math.min(5, csvPreview.records.length)} 条）
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                      时间口径：{csvPreview.timestampMode === 'parsed' ? '已解析真实时间' : '自动生成序列时间'}
                      {csvPreview.invalidNumericCount ? ` · 非法数值 ${csvPreview.invalidNumericCount}` : ''}
                      {csvPreview.missingNumericCount ? ` · 空值 ${csvPreview.missingNumericCount}` : ''}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-100/80 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700">
                          {csvPreview.fields.slice(0, 8).map((f) => (
                            <th key={f.key} className="px-3 py-2 font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span>{f.label}</span>
                                <button
                                  type="button"
                                  onClick={() => handleToggleFieldType(f.key, f.isNumeric)}
                                  title="点击切换该列解析类型"
                                  className="px-1.5 py-0.5 text-[10px] font-normal rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-blue-500 cursor-pointer"
                                >
                                  {f.isNumeric ? '数值' : '文本'}
                                </button>
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {csvPreview.records.slice(0, 5).map((row) => (
                          <tr key={row.id} className="border-b last:border-b-0 border-slate-200/70 dark:border-slate-800">
                            {csvPreview.fields.slice(0, 8).map((f) => {
                              const cell = row[f.key];
                              const display =
                                cell === undefined || cell === null || cell === ''
                                  ? '—'
                                  : typeof cell === 'number'
                                    ? String(cell)
                                    : String(cell).replace(/\s+/g, ' ').slice(0, 28);
                              return (
                                <td
                                  key={f.key}
                                  className={`px-3 py-1.5 whitespace-nowrap font-mono tabular-nums ${
                                    display === '—'
                                      ? 'text-slate-400 dark:text-slate-500'
                                      : 'text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  {display}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {csvPreview.warnings && csvPreview.warnings.length > 0 && (
                    <p className="px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 border-t border-amber-200/70 dark:border-amber-800/50">
                      {csvPreview.warnings.join(' ')}
                    </p>
                  )}
                </div>
              )}

              {statusMessage && (
                <p className={`text-xs ${statusMessage.type === 'error' ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                  {statusMessage.text}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setMode('none')} className="px-3 py-1.5 text-sm text-slate-600 dark:text-slate-300 cursor-pointer">
                  取消
                </button>
                <button type="submit" className="px-4 py-1.5 text-sm font-medium text-white bg-slate-900 dark:bg-blue-600 rounded-lg hover:bg-slate-800 dark:hover:bg-blue-500 cursor-pointer">
                  确认导入并校验
                </button>
              </div>
            </form>
          )}

          {mode === 'rest' && (
            <form onSubmit={handleSubmitRest} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 dark:bg-slate-900 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">接入外部 REST API（防 SSRF + 服务端密钥代理）</h3>
                <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                  仅登记环境变量引用名，明文密钥由服务端 <span className="font-mono">INGEST_SECRET_&lt;REF&gt;</span> 注入，浏览器与数据库均不保存密钥值。
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="数据源名称"
                  maxLength={80}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <input
                  type="url"
                  required
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  placeholder="https://api.example.com/metrics.json"
                  maxLength={500}
                  className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <select
                  value={accessLevel}
                  onChange={(e) => setAccessLevel(e.target.value as AccessLevel)}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value="public">访问级别：公开</option>
                  <option value="analyst">访问级别：分析师及以上</option>
                  <option value="admin">访问级别：仅管理员</option>
                </select>
                <select
                  value={authHeaderType}
                  onChange={(e) => setAuthHeaderType(e.target.value as AuthHeaderType)}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value="none">鉴权方式：无鉴权</option>
                  <option value="bearer">鉴权方式：Authorization Bearer</option>
                  <option value="apiKey">鉴权方式：X-API-Key</option>
                </select>
                <input
                  type="text"
                  value={secretRef}
                  disabled={authHeaderType === 'none'}
                  onChange={(e) => setSecretRef(sanitizeSecretRef(e.target.value))}
                  placeholder="密钥引用名（如 ORDERS_API_TOKEN）"
                  maxLength={40}
                  className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-400 dark:bg-slate-900 dark:border-slate-800 dark:disabled:bg-slate-800/50 dark:disabled:text-slate-500"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={refreshSeconds}
                    onChange={(e) => setRefreshSeconds(Number(e.target.value))}
                    className="h-9 px-2.5 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  >
                    <option value={15}>15 秒刷新</option>
                    <option value={30}>30 秒刷新</option>
                    <option value={60}>60 秒刷新</option>
                    <option value={300}>5 分钟刷新</option>
                  </select>
                  <select
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(Number(e.target.value) as RetentionDays)}
                    className="h-9 px-2.5 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  >
                    <option value={7}>保留 7 天</option>
                    <option value={30}>保留 30 天</option>
                    <option value={90}>保留 90 天</option>
                  </select>
                </div>
              </div>
              {authHeaderType !== 'none' && secretRef && (
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  服务端读取环境变量：INGEST_SECRET_{secretRef}
                </p>
              )}
              {isSignedIn && authHeaderType !== 'none' && !isEnvWhitelistedAdmin && (
                <p
                  role="status"
                  className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-lg px-3 py-2 leading-relaxed"
                >
                  带认证密钥的服务端代理仅放行环境变量 <span className="font-mono">ADMIN_EMAIL_WHITELIST</span> 中的管理员邮箱
                  {hasEnvWhitelist ? '（当前账号未在白名单内，请求将返回 403）' : '（当前尚未配置白名单）'}
                  。公开无鉴权 REST 接口与 CSV 导入不受影响。
                </p>
              )}
              {statusMessage && (
                <p className={`text-xs ${statusMessage.type === 'error' ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                  {statusMessage.text}
                </p>
              )}
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setMode('none')} className="px-3 py-1.5 text-sm text-slate-600 cursor-pointer dark:text-slate-300">
                  取消
                </button>
                <button
                  type="submit"
                  disabled={testingApi}
                  className="px-4 py-1.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  {testingApi ? '正在拉取验证...' : '拉取并接入'}
                </button>
              </div>
            </form>
          )}

          {mode === 'webhook' && (
            <form onSubmit={handleSubmitWebhook} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 dark:bg-slate-900 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">注册受签名保护的 Webhook 接入点</h3>
                <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                  接收端强制校验 <span className="font-mono">X-Shulan-Signature</span>（HMAC-SHA256）、<span className="font-mono">X-Shulan-Timestamp</span>（±300s 防重放）与 <span className="font-mono">X-Idempotency-Key</span>。
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="连接名称"
                  maxLength={80}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <input
                  type="text"
                  required
                  value={secretRef}
                  onChange={(e) => setSecretRef(sanitizeSecretRef(e.target.value))}
                  placeholder="签名密钥引用名（如 ORDER_HOOK）"
                  maxLength={40}
                  className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <select
                  value={accessLevel}
                  onChange={(e) => setAccessLevel(e.target.value as AccessLevel)}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value="public">访问级别：公开</option>
                  <option value="analyst">访问级别：分析师及以上</option>
                  <option value="admin">访问级别：仅管理员</option>
                </select>
                <select
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value) as RetentionDays)}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value={7}>热样本保留：7 天</option>
                  <option value={30}>热样本保留：30 天</option>
                  <option value={90}>热样本保留：90 天</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  placeholder="回调说明或来源系统标识（留空自动生成平台接收地址）"
                  maxLength={500}
                  className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="用途说明"
                  maxLength={200}
                  className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                />
              </div>
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 font-mono leading-relaxed dark:text-slate-300 dark:bg-slate-800/60 dark:border-slate-800">
                POST /api/ingest/webhook/&lt;sourceId&gt;?secretRef={secretRef || 'ORDER_HOOK'} · 环境变量：WEBHOOK_SECRET_{secretRef || 'ORDER_HOOK'}
              </div>
              {statusMessage && <p className="text-xs text-red-600 dark:text-red-400">{statusMessage.text}</p>}
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setMode('none')} className="px-3 py-1.5 text-sm text-slate-600 cursor-pointer dark:text-slate-300">
                  取消
                </button>
                <button type="submit" className="px-4 py-1.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500">
                  保存配置
                </button>
              </div>
            </form>
          )}

          {mode === 'db' && (
            <form onSubmit={handleSubmitDb} className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 dark:bg-slate-900 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">接入外部 PostgreSQL / MySQL（只读沙箱直连）</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  仅保存密钥引用名与连接元信息；密码与可选自定义 CA 均由服务端环境变量读取，默认强制校验 SSL 证书并运行于只读事务沙箱内。
                </p>
              </div>

              {isSignedIn && !isEnvWhitelistedAdmin && (
                <p
                  role="status"
                  className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-lg px-3 py-2 leading-relaxed"
                >
                  外部数据库直连的健康检查与只读预览仅限服务端 <span className="font-mono">ADMIN_EMAIL_WHITELIST</span> 管理员调用
                  {hasEnvWhitelist ? '（当前账号未在白名单内，将返回 403）' : '（部署环境中尚未配置白名单）'}
                  。日常分析可继续使用内置样本与 CSV/JSON 导入。
                </p>
              )}

              {/* Section 1: Connection & Secret Ref */}
              <div className="space-y-2.5">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-200">1. 连接参数与环境变量密钥引用（无明文密码输入）</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <select
                    value={dbDialect}
                    onChange={(e) => {
                      const next = e.target.value as DbDialect;
                      setDbDialect(next);
                      setDbPort(DEFAULT_DB_PORTS[next]);
                      setDbQueryTemplate(DEFAULT_DB_QUERIES[next]);
                    }}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  >
                    <option value="postgres">类型：PostgreSQL</option>
                    <option value="mysql">类型：MySQL</option>
                  </select>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="数据源名称（如：订单分析只读库）"
                    maxLength={80}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <input
                    type="text"
                    required
                    value={dbHost}
                    onChange={(e) => setDbHost(e.target.value)}
                    placeholder="主机地址（如 db.example.com）"
                    maxLength={253}
                    className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <input
                    type="number"
                    required
                    min={1}
                    max={65535}
                    value={dbPort}
                    onChange={(e) => setDbPort(Number(e.target.value))}
                    placeholder="端口"
                    className="h-9 px-3 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <input
                    type="text"
                    required
                    value={dbName}
                    onChange={(e) => setDbName(e.target.value)}
                    placeholder="数据库名（如 analytics）"
                    maxLength={128}
                    className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <input
                    type="text"
                    required
                    value={dbUser}
                    onChange={(e) => setDbUser(e.target.value)}
                    placeholder="只读用户名（如 analytics_ro）"
                    maxLength={128}
                    className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <input
                    type="text"
                    required
                    value={secretRef}
                    onChange={(e) => setSecretRef(sanitizeSecretRef(e.target.value))}
                    placeholder="密码引用名（如 ANALYTICS_RO）"
                    maxLength={40}
                    className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <select
                    value={accessLevel}
                    onChange={(e) => setAccessLevel(e.target.value as AccessLevel)}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  >
                    <option value="analyst">访问级别：分析师及以上</option>
                    <option value="admin">访问级别：仅管理员</option>
                    <option value="public">访问级别：公开</option>
                  </select>
                </div>
                <p className="text-[11px] text-slate-500 font-mono dark:text-slate-400">
                  服务端读取密码环境变量：{DB_SECRET_PREFIX}{secretRef || 'ANALYTICS_RO'}（保存时不会写入密码值）
                </p>
              </div>

              {/* Section 2: SSL & Optional Custom CA */}
              <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800/80">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-200">2. SSL 传输加密校验</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <select
                    value={dbSslMode}
                    onChange={(e) => setDbSslMode(e.target.value as DbSslMode)}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  >
                    <option value="verify-full">严格校验：验证 CA 证书与主机名（推荐）</option>
                    <option value="verify-ca">CA 校验：验证证书链（跳过主机名匹配）</option>
                  </select>
                  <input
                    type="text"
                    value={dbCaRef}
                    onChange={(e) => setDbCaRef(sanitizeSecretRef(e.target.value))}
                    placeholder="可选自定义 CA 引用名（如 CORP_ROOT_CA）"
                    maxLength={40}
                    className="h-9 px-3 text-sm font-mono bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="用途备注（可选）"
                    maxLength={200}
                    className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                </div>
                {dbCaRef && (
                  <p className="text-[11px] text-slate-500 font-mono dark:text-slate-400">
                    服务端读取自定义根证书：{DB_CA_PREFIX}{dbCaRef}（PEM 格式，多行换行可用 \n 转义）
                  </p>
                )}
              </div>

              {/* Section 3: Read-only Sandbox Policy */}
              <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800/80">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200">3. 只读沙箱策略（会话只读事务 + 单条 SELECT/WITH 白名单）</span>
                  <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                    <label className="inline-flex items-center gap-1.5">
                      <span>超时</span>
                      <input
                        type="number"
                        min={MIN_DB_TIMEOUT_MS / 1000}
                        max={MAX_DB_TIMEOUT_MS / 1000}
                        value={dbTimeoutSec}
                        onChange={(e) => setDbTimeoutSec(Number(e.target.value))}
                        className="w-16 h-7 px-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded dark:bg-slate-900 dark:border-slate-800"
                      />
                      <span>秒</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <span>预览上限</span>
                      <input
                        type="number"
                        min={MIN_DB_MAX_ROWS}
                        max={MAX_DB_MAX_ROWS}
                        value={dbMaxRows}
                        onChange={(e) => setDbMaxRows(Number(e.target.value))}
                        className="w-16 h-7 px-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded dark:bg-slate-900 dark:border-slate-800"
                      />
                      <span>行</span>
                    </label>
                  </div>
                </div>
                <textarea
                  value={dbQueryTemplate}
                  onChange={(e) => setDbQueryTemplate(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600 dark:bg-slate-800/60 dark:border-slate-800 dark:focus:bg-slate-900"
                  placeholder="仅允许单条 SELECT 或 WITH 只读查询..."
                />
                {!dbSqlLiveCheck.ok && (
                  <p className="text-xs text-red-600 dark:text-red-400">{dbSqlLiveCheck.error}</p>
                )}
                {dbSqlLiveCheck.ok && (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400">SQL 白名单校验通过：执行时将自动包覆只读事务、超时与行数上限。</p>
                )}
              </div>

              {statusMessage && (
                <p className={`text-xs ${statusMessage.type === 'error' ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                  {statusMessage.text}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setMode('none')} className="px-3 py-1.5 text-sm text-slate-600 cursor-pointer dark:text-slate-300">
                  取消
                </button>
                <button type="submit" className="px-4 py-1.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500">
                  保存直连配置
                </button>
              </div>
            </form>
          )}

          {/* Sources Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                    <th className="py-3 px-5 whitespace-nowrap">数据源与安全引用</th>
                    <th className="py-3 px-4 whitespace-nowrap">接入方式</th>
                    <th className="py-3 px-4 whitespace-nowrap">访问权限</th>
                    <th className="py-3 px-4 whitespace-nowrap text-right">样本 / 去重 / 隔离</th>
                    <th className="py-3 px-4 whitespace-nowrap">状态与断点</th>
                    <th className="py-3 px-5 whitespace-nowrap text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm dark:divide-slate-800/80">
                  {sources.map((src) => {
                    const TypeIcon = TYPE_META[src.type].icon;
                    const rowCount = (dataBySource[src.id] || []).length;
                    const cp = checkpointsBySource[src.id];
                    const retryCountdown = formatRetryCountdown(cp?.nextRetryAt);
                    const scenario = webhookScenarioBySource[src.id] || 'valid';
                    return (
                      <tr key={src.id} className="hover:bg-slate-50/70 transition-colors dark:hover:bg-slate-800/70">
                        <td className="py-3.5 px-5 max-w-xs">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{src.name}</div>
                          <div className="text-xs text-slate-500 mt-0.5 truncate dark:text-slate-400">{src.description}</div>
                          <div className="text-[11px] text-slate-400 mt-1 font-mono tabular-nums flex flex-wrap items-center gap-x-3 gap-y-0.5">
                            {isDbDialect(src.type) ? (
                              <>
                                <span>{src.dbSslMode === 'verify-ca' ? 'CA校验' : '严格SSL校验'}</span>
                                {src.secretRef && <span>{DB_SECRET_PREFIX}{src.secretRef}</span>}
                                {src.dbCaRef && <span>{DB_CA_PREFIX}{src.dbCaRef}</span>}
                                <span>上限 {src.dbMaxRows || 100} 行 / {Math.round((src.dbTimeoutMs || 5000) / 1000)}s</span>
                              </>
                            ) : (
                              <>
                                <span>保留 {src.retentionDays || 30} 天</span>
                                {src.secretRef && (
                                  <span>
                                    {src.type === 'webhook' ? 'WEBHOOK_SECRET_' : 'INGEST_SECRET_'}
                                    {src.secretRef}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap dark:text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <TypeIcon className="w-3.5 h-3.5 text-slate-400" />
                            {TYPE_META[src.type].label}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap dark:text-slate-300">
                          {ACCESS_LEVEL_LABELS[src.accessLevel]}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-mono tabular-nums text-right whitespace-nowrap">
                          {isDbDialect(src.type) ? (
                            <span className="text-slate-500 dark:text-slate-400">手动抽样</span>
                          ) : (
                            <>
                              <span className="text-slate-900 font-medium dark:text-slate-100">{rowCount}</span>
                              <span className="text-slate-300 mx-1">/</span>
                              <span className="text-slate-600 dark:text-slate-300">{cp?.dedupedCount || 0}</span>
                              <span className="text-slate-300 mx-1">/</span>
                              <span className={(cp?.quarantinedCount || 0) > 0 ? 'text-amber-700 font-medium dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}>
                                {cp?.quarantinedCount || 0}
                              </span>
                            </>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                          {isDbDialect(src.type) ? (
                            <div>
                              {src.lastHealthStatus === 'healthy' ? (
                                <span className="text-emerald-700 font-medium dark:text-emerald-400">
                                  健康{typeof src.lastHealthLatencyMs === 'number' ? ` · ${src.lastHealthLatencyMs}ms` : ''}
                                </span>
                              ) : src.lastHealthStatus === 'degraded' ? (
                                <span className="text-amber-700 font-medium dark:text-amber-400">权限/SSL 警示</span>
                              ) : src.lastHealthStatus === 'error' ? (
                                <span className="text-red-600 font-medium dark:text-red-400">连接异常</span>
                              ) : (
                                <span className="text-slate-500 dark:text-slate-400">未检测</span>
                              )}
                              {src.lastHealthCheckedAt && (
                                <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                                  {formatMonthDayTime(src.lastHealthCheckedAt)}
                                </div>
                              )}
                            </div>
                          ) : (
                            <>
                              {src.status === 'active' ? (
                                <span className="text-emerald-700 font-medium dark:text-emerald-400">活跃</span>
                              ) : src.status === 'paused' ? (
                                <span className="text-amber-700 font-medium dark:text-amber-400">已暂停</span>
                              ) : (
                                <span className="text-red-600 font-medium dark:text-red-400">退避中</span>
                              )}
                              {cp && cp.consecutiveFailures > 0 && (
                                <div className="text-[11px] text-red-600 mt-0.5 tabular-nums dark:text-red-400">
                                  失败 {cp.consecutiveFailures} 次{retryCountdown ? ` · ${retryCountdown}` : ''}
                                </div>
                              )}
                              {cp?.cursor && (
                                <div className="text-[11px] text-slate-400 mt-0.5 font-mono truncate max-w-[140px]" title={cp.cursor}>
                                  游标 {cp.cursor}
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2.5">
                            {isDbDialect(src.type) ? (
                              canManageSources && (
                                <>
                                  <button
                                    type="button"
                                    disabled={checkingHealthId === src.id}
                                    onClick={() => void handleRunHealthCheck(src)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50 cursor-pointer dark:text-blue-400"
                                  >
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                    {checkingHealthId === src.id ? '检测中...' : '健康检查'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenPreview(src)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer dark:text-slate-200 dark:hover:text-slate-100"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    抽样预览
                                  </button>
                                </>
                              )
                            ) : (
                              <button
                                type="button"
                                onClick={() => onInspectSource(src.id)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer dark:text-blue-400"
                              >
                                分析
                                <ArrowRight className="w-3 h-3" />
                              </button>
                            )}
                            {canManageSources && src.type === 'rest' && (
                              <button
                                type="button"
                                onClick={() => onSyncRestSource(src, true)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer dark:text-slate-200 dark:hover:text-slate-100"
                              >
                                <RefreshCw className="w-3 h-3" />
                                {cp && cp.consecutiveFailures > 0 ? '重试续传' : '立即拉取'}
                              </button>
                            )}
                            {canManageSources && src.type === 'webhook' && (
                              <div className="inline-flex items-center gap-1">
                                <select
                                  aria-label="Webhook 安全演练场景"
                                  value={scenario}
                                  onChange={(e) =>
                                    setWebhookScenarioBySource((prev) => ({
                                      ...prev,
                                      [src.id]: e.target.value as WebhookTestScenario,
                                    }))
                                  }
                                  className="h-7 px-1.5 text-[11px] bg-white border border-slate-200 rounded text-slate-700 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                                >
                                  <option value="valid">正常签名</option>
                                  <option value="duplicate">重复请求</option>
                                  <option value="invalid_payload">脏数据</option>
                                  <option value="invalid_signature">错误签名</option>
                                  <option value="expired_timestamp">过期时间戳</option>
                                </select>
                                <button
                                  type="button"
                                  onClick={() => onTestWebhookEvent(src, scenario)}
                                  className="h-7 px-2 text-[11px] font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700"
                                >
                                  演练
                                </button>
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => handleExportSourceArchive(src)}
                              title="导出 NDJSON 冷归档"
                              className="text-slate-400 hover:text-slate-800 cursor-pointer"
                            >
                              <Archive className="w-3.5 h-3.5" />
                            </button>
                            {canManageSources && !src.isBuiltin && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onToggleSourceStatus(src)}
                                  title={src.status === 'active' ? '暂停' : '启用'}
                                  className="text-slate-500 hover:text-slate-900 cursor-pointer dark:text-slate-400 dark:hover:text-slate-100"
                                >
                                  {src.status === 'active' ? (
                                    <PauseCircle className="w-4 h-4" />
                                  ) : (
                                    <PlayCircle className="w-4 h-4" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteSource(src.id)}
                                  title="删除"
                                  className="text-red-600 hover:text-red-700 cursor-pointer dark:text-red-400"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Inline DB Diagnostics & Manual Read-Only Sample Preview Panel */}
          {activeDbPanelSource && isDbDialect(activeDbPanelSource.type) && canManageSources && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
                <div className="flex items-center gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {activeDbPanelSource.name} · {activeDbPanelSource.type === 'postgres' ? 'PostgreSQL' : 'MySQL'} 诊断与只读预览
                    </h3>
                    <p className="text-[11px] text-slate-500 font-mono mt-0.5 dark:text-slate-400">{activeDbPanelSource.endpoint}</p>
                  </div>
                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg ml-2 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => setDbPanelTab('health')}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                        dbPanelTab === 'health' ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      健康检查
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenPreview(activeDbPanelSource)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                        dbPanelTab === 'preview' ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      抽样预览
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDbPanelSourceId(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="关闭诊断面板"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {dbPanelTab === 'health' && (
                <div className="p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      执行一次连通性探测、SSL 证书握手校验、会话只读事务确认与账号高权限自检。
                    </p>
                    <button
                      type="button"
                      disabled={checkingHealthId === activeDbPanelSource.id}
                      onClick={() => void handleRunHealthCheck(activeDbPanelSource)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
                    >
                      <Activity className="w-3.5 h-3.5" />
                      {checkingHealthId === activeDbPanelSource.id ? '正在检测...' : '立即执行体检'}
                    </button>
                  </div>

                  {(() => {
                    const hr = healthResults[activeDbPanelSource.id];
                    if (!hr) {
                      return (
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-600 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-300">
                          {activeDbPanelSource.lastHealthMessage
                            ? `上次检测结果：${activeDbPanelSource.lastHealthMessage}（点击「立即执行体检」刷新完整指标）`
                            : `尚未执行健康检查。请确保服务端已配置环境变量 ${DB_SECRET_PREFIX}${activeDbPanelSource.secretRef || 'REF'} 后点击「立即执行体检」。`}
                        </div>
                      );
                    }
                    const tone =
                      hr.status === 'healthy'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800/60 dark:text-emerald-300'
                        : hr.status === 'degraded'
                          ? 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-300'
                          : 'bg-red-50 border-red-200 text-red-700 dark:bg-red-950/40 dark:border-red-800/60 dark:text-red-300';
                    return (
                      <div className="space-y-4">
                        <div className={`border rounded-lg p-3.5 text-xs ${tone}`}>
                          {hr.message}
                        </div>
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                          <div className="border border-slate-200 rounded-lg p-3 dark:border-slate-800">
                            <div className="text-slate-500 dark:text-slate-400">往返延迟</div>
                            <div className="font-semibold text-slate-900 mt-1 font-mono tabular-nums dark:text-slate-100">{hr.latencyMs} ms</div>
                          </div>
                          <div className="border border-slate-200 rounded-lg p-3 dark:border-slate-800">
                            <div className="text-slate-500 dark:text-slate-400">SSL 加密校验</div>
                            <div className={`font-semibold mt-1 ${hr.sslVerified ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                              {hr.sslVerified ? `${hr.sslProtocol || 'TLS'} 已验证` : '未确认'}
                              {hr.customCaUsed ? '（自定义 CA）' : ''}
                            </div>
                          </div>
                          <div className="border border-slate-200 rounded-lg p-3 dark:border-slate-800">
                            <div className="text-slate-500 dark:text-slate-400">会话只读事务</div>
                            <div className={`font-semibold mt-1 ${hr.readOnlyTransactionVerified ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                              {hr.readOnlyTransactionVerified ? '已强制生效' : '未确认'}
                            </div>
                          </div>
                          <div className="border border-slate-200 rounded-lg p-3 dark:border-slate-800">
                            <div className="text-slate-500 dark:text-slate-400">账号权限自检</div>
                            <div
                              className={`font-semibold mt-1 ${
                                hr.readOnlyPrivilegeStatus === 'verified'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : hr.readOnlyPrivilegeStatus === 'warning'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {hr.readOnlyPrivilegeStatus === 'verified'
                                ? '符合最小只读权限'
                                : hr.readOnlyPrivilegeStatus === 'warning'
                                  ? '存在写入/高权限警示'
                                  : '无法自检（权限受限）'}
                            </div>
                          </div>
                        </div>
                        {(hr.serverVersion || hr.sslCipher) && (
                          <div className="text-[11px] text-slate-500 font-mono flex flex-wrap gap-x-5 gap-y-1 dark:text-slate-400">
                            {hr.serverVersion && <span>版本：{hr.serverVersion}</span>}
                            {hr.sslCipher && <span>加密套件：{hr.sslCipher}</span>}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {dbPanelTab === 'preview' && (
                <div className="p-5 space-y-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-600 dark:text-slate-300">
                        手动只读抽样 SQL（上限 {activeDbPanelSource.dbMaxRows || 100} 行 · 超时 {Math.round((activeDbPanelSource.dbTimeoutMs || 5000) / 1000)}s · 查询结果不落库）
                      </span>
                      <button
                        type="button"
                        disabled={previewLoadingId === activeDbPanelSource.id}
                        onClick={() => void handleRunPreview(activeDbPanelSource)}
                        className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {previewLoadingId === activeDbPanelSource.id ? '查询中...' : '执行只读抽样'}
                      </button>
                    </div>
                    <textarea
                      value={
                        previewSqlDrafts[activeDbPanelSource.id] ??
                        activeDbPanelSource.dbQueryTemplate ??
                        DEFAULT_DB_QUERIES[activeDbPanelSource.type]
                      }
                      onChange={(e) =>
                        setPreviewSqlDrafts((prev) => ({
                          ...prev,
                          [activeDbPanelSource.id]: e.target.value,
                        }))
                      }
                      rows={3}
                      maxLength={2000}
                      className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600 dark:bg-slate-800/60 dark:border-slate-800 dark:focus:bg-slate-900"
                    />
                  </div>

                  {previewErrors[activeDbPanelSource.id] && (
                    <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700 dark:bg-red-950/40 dark:border-red-800/60 dark:text-red-300">
                      {previewErrors[activeDbPanelSource.id]}
                    </div>
                  )}

                  {(() => {
                    const pr = previewResults[activeDbPanelSource.id];
                    if (!pr) return null;
                    return (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                          <span className="font-mono tabular-nums">
                            返回 {pr.rowCount} 行{pr.truncated ? `（已按上限 ${pr.maxRowsApplied} 行截断）` : ''} · 耗时 {pr.durationMs} ms
                          </span>
                          {pr.redactedColumns.length > 0 && (
                            <span className="text-amber-700 dark:text-amber-400">
                              已自动脱敏受限列：{pr.redactedColumns.join('、')}
                            </span>
                          )}
                        </div>
                        {pr.rows.length === 0 ? (
                          <div className="bg-slate-50 border border-slate-200 rounded-lg p-6 text-center text-xs text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                            查询成功，未返回数据行。
                          </div>
                        ) : (
                          <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-80 dark:border-slate-800">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium font-mono dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-300">
                                  {pr.columns.map((col) => (
                                    <th key={col} className="py-2 px-3 whitespace-nowrap">{col}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-slate-800/80">
                                {pr.rows.map((row, idx) => (
                                  <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                                    {pr.columns.map((col) => (
                                      <td key={col} className="py-2 px-3 whitespace-nowrap text-slate-800 max-w-xs truncate dark:text-slate-200">
                                        {row[col] === null || row[col] === undefined ? (
                                          <span className="text-slate-300">NULL</span>
                                        ) : (
                                          String(row[col])
                                        )}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Quarantine Queue */}
      {activeTab === 'quarantine' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">异常数据隔离队列</h2>
              <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                未通过签名校验、超出防重放窗口、幂等重复或字段类型异常的记录会拦截至此，绝不污染统计报表。
              </p>
            </div>
            {canManageSources && resolvedQuarantineCount > 0 && (
              <button
                type="button"
                onClick={onClearResolvedQuarantine}
                className="h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
              >
                清理已处理（{resolvedQuarantineCount}）
              </button>
            )}
          </div>

          {!canManageSources && (
            <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-300">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>当前角色为观察者，隔离队列原始载荷仅限分析师及以上角色查看与处置。</span>
            </div>
          )}

          {canManageSources && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
              {quarantineItems.length === 0 ? (
                <div className="py-12 px-6 text-center text-sm text-slate-500 dark:text-slate-400">
                  当前隔离队列为空。可通过「新增 Webhook」发起「脏数据 / 错误签名 / 重复请求」演练验证拦截效果。
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                        <th className="py-3 px-4 whitespace-nowrap">来源</th>
                        <th className="py-3 px-4 whitespace-nowrap">拦截原因</th>
                        <th className="py-3 px-4">异常详情与载荷片段</th>
                        <th className="py-3 px-4 whitespace-nowrap">状态</th>
                        <th className="py-3 px-4 whitespace-nowrap">
                          时间 <span className="font-normal text-slate-400">({getLocalTimezoneLabel()})</span>
                        </th>
                        <th className="py-3 px-4 whitespace-nowrap text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800/80">
                      {quarantineItems.map((item) => (
                        <tr key={item.itemId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                          <td className="py-3 px-4 whitespace-nowrap font-medium text-slate-900 dark:text-slate-100">
                            {item.sourceName || item.sourceId}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap text-amber-700 font-medium dark:text-amber-400">
                            {QUARANTINE_REASON_LABELS[item.reasonCode] || item.reasonCode}
                          </td>
                          <td className="py-3 px-4 max-w-md">
                            <div className="text-slate-700 dark:text-slate-200">{item.reasonMessage}</div>
                            <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5" title={item.rawPreview}>
                              {item.rawPreview}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {item.status === 'pending' ? (
                              <span className="text-amber-700 font-medium dark:text-amber-400">待处置</span>
                            ) : item.status === 'replayed' ? (
                              <span className="text-emerald-700 font-medium dark:text-emerald-400">已修正重放</span>
                            ) : (
                              <span className="text-slate-400">已丢弃</span>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {formatMonthDayTime(item.createdAt)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2.5">
                              {item.status === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onReplayQuarantineItem(item)}
                                    className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 font-medium cursor-pointer dark:text-blue-400"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    修正重放
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onDismissQuarantineItem(item)}
                                    className="text-slate-600 hover:text-slate-900 cursor-pointer dark:text-slate-300 dark:hover:text-slate-100"
                                  >
                                    丢弃
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => onDeleteQuarantineItem(item)}
                                title="删除记录"
                                className="text-red-600 hover:text-red-700 cursor-pointer dark:text-red-400"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Storage Tiering & Archive */}
      {activeTab === 'storage' && (
        <div className="space-y-6">
          {/* Summary metrics strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">当前热样本总条数</div>
              <div className="text-2xl font-semibold text-slate-900 mt-1 tabular-nums dark:text-slate-100">{totalHotRecords}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">公开预聚合桶数量</div>
              <div className="text-2xl font-semibold text-slate-900 mt-1 tabular-nums dark:text-slate-100">{rollups.length}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">待处置隔离记录</div>
              <div className="text-2xl font-semibold text-amber-700 mt-1 tabular-nums dark:text-amber-400">{pendingQuarantineCount}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">累计幂等去重拦截</div>
              <div className="text-2xl font-semibold text-slate-900 mt-1 tabular-nums dark:text-slate-100">{totalDeduped}</div>
            </div>
          </div>

          {/* Archive & Rollup Actions */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4 dark:bg-slate-900 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-200">目标数据源</span>
              <select
                value={selectedStorageSource?.id || ''}
                onChange={(e) => setStorageSourceId(e.target.value)}
                className="h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canManageSources && selectedStorageSource && (
                <>
                  <button
                    type="button"
                    onClick={() => onGenerateRollups(selectedStorageSource.id, 'minute')}
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    生成分钟聚合桶
                  </button>
                  <button
                    type="button"
                    onClick={() => onGenerateRollups(selectedStorageSource.id, 'hour')}
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
                  >
                    生成小时聚合桶
                  </button>
                </>
              )}
              {selectedStorageSource && (
                <button
                  type="button"
                  onClick={() => handleExportSourceArchive(selectedStorageSource)}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap shrink-0 dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  <Archive className="w-3.5 h-3.5" />
                  导出冷归档（NDJSON）
                </button>
              )}
              {canManageSources && (
                <button
                  type="button"
                  disabled={cleaningUp}
                  onClick={onCleanupExpired}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 dark:text-red-300 dark:bg-slate-900 dark:border-red-800/60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {cleaningUp ? '正在清理...' : '清理过期数据'}
                </button>
              )}
            </div>
          </div>

          {/* Storage Allocation Matrix */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">数据流分层与存储策略</h3>
              <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                面向托管免费版的轻量分层方案：控制面与近期热样本驻留 Firestore，预留可插拔归档与分析存储演进路径。
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                    <th className="py-2.5 px-5 whitespace-nowrap">数据类型</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">当前存储层</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">保留周期</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">安全与隔离边界</th>
                    <th className="py-2.5 px-5 whitespace-nowrap">大规模演进方向</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {STORAGE_LAYERS.map((layer) => (
                    <tr key={layer.category} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                      <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">{layer.category}</td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap dark:text-slate-200">{layer.store}</td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap tabular-nums dark:text-slate-300">{layer.retention}</td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{layer.boundary}</td>
                      <td className="py-3 px-5 text-slate-500 whitespace-nowrap dark:text-slate-400">{layer.scalePath}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Public Rollup Buckets Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">近期公开预聚合桶（Rollups）</h3>
              <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                仅包含公开运营与性能指标，安全规则层禁止写入 revenue、avgOrderValue、arpu、customerTag 等敏感字段。
              </p>
            </div>
            {rollups.length === 0 ? (
              <div className="py-10 px-5 text-center text-xs text-slate-500 dark:text-slate-400">
                暂未生成聚合桶。点击上方「生成分钟聚合桶」或「生成小时聚合桶」即可基于当前热样本计算并同步。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                      <th className="py-2.5 px-5 whitespace-nowrap">时间桶</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">粒度</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">指标</th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">样本数</th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">均值</th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">最小 ~ 最大</th>
                      <th className="py-2.5 px-5 text-right whitespace-nowrap">异常点数</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-slate-800/80">
                    {rollups.slice(0, 20).map((b) => (
                      <tr key={b.bucketId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                        <td className="py-2.5 px-5 text-slate-900 whitespace-nowrap dark:text-slate-100">{b.bucketKey}</td>
                        <td className="py-2.5 px-4 text-slate-600 font-sans whitespace-nowrap dark:text-slate-300">
                          {b.granularity === 'hour' ? '小时' : '分钟'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap dark:text-slate-200">{b.metric}</td>
                        <td className="py-2.5 px-4 text-right text-slate-900 dark:text-slate-100">{b.count}</td>
                        <td className="py-2.5 px-4 text-right text-slate-900 dark:text-slate-100">{b.mean}</td>
                        <td className="py-2.5 px-4 text-right text-slate-600 dark:text-slate-300">
                          {b.min} ~ {b.max}
                        </td>
                        <td className={`py-2.5 px-5 text-right ${b.anomalyCount > 0 ? 'text-amber-700 font-medium dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}>
                          {b.anomalyCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
