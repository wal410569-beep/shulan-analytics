import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { AlertTriangle, X } from 'lucide-react';
import {
  ADMIN_ONLY_FIELDS,
  ANALYST_ONLY_FIELDS,
  CHART_THEMES,
  QUARANTINE_REASON_LABELS,
  ROLE_LABELS,
  WORKSPACE_ROLE_LABELS,
  toUiRole,
  type AiRootCauseDiagnosis,
  type AlertDeliveryLogRecord,
  type AlertEventRecord,
  type AlertRuleConfig,
  type AlertStatus,
  type AuditAction,
  type AuditLogRecord,
  type AuditOutcome,
  type ChartThemeId,
  type DashboardConfig,
  type DataRecord,
  type DataSourceConfig,
  type DataTier,
  type DbHealthCheckResult,
  type DbPreviewResult,
  type DegradeReason,
  type FieldDefinition,
  type IngestionCheckpointRecord,
  type MetricRollupRecord,
  type NavSection,
  type OpsMetricsSnapshot,
  type QuarantineItemRecord,
  type RolePolicyConfig,
  type RootCauseAttribution,
  type ServerAuthSession,
  type SystemHealthBannerState,
  type UserProfileRecord,
  type UserRole,
  type WidgetConfig,
  type WorkspaceMemberRecord,
  type WorkspaceRole,
  type WorkspaceSummary,
} from './types';
import { auth, googleProvider, testConnection } from './lib/firebase';
import {
  BUILTIN_FIELDS,
  BUILTIN_SOURCES,
  DEFAULT_ALERT_RULES,
  DEFAULT_DASHBOARD,
  DEFAULT_POLICIES,
  createDataPoint,
  generateInitialSeries,
} from './lib/datasets';
import {
  buildFieldsFromKeys,
  fetchAndParseSource,
  parseCsvOrJson,
  reconcileTimeSeries,
  sanitizeId,
} from './lib/stats';
import { formatClockTime } from './lib/format';
import {
  evaluateAlertRuleOnPoint,
  type AlertRuleStreakState,
} from './lib/alertEngine';
import { exportWorkspaceBackupJson } from './lib/exportUtils';
import {
  computeBackoffMs,
  computePublicRollups,
  redactSensitivePreview,
  validateAndDedupeRecords,
} from './lib/ingestion';
import {
  addWorkspaceMember,
  cleanupExpiredWorkspaceRecords,
  createAlertDeliveryLog,
  createQuarantineItems,
  createWorkspaceAlertEvent,
  createWorkspaceAtomic,
  createWorkspaceAuditLog,
  createWorkspaceDataSource,
  deleteQuarantineItem,
  ensureUserProfile,
  fetchAlertDeliveries,
  fetchAllUsersForAdmin,
  fetchTieredDataset,
  fetchUserWorkspaces,
  fetchWorkspaceAlertRules,
  fetchWorkspaceAlerts,
  fetchWorkspaceAuditLogs,
  fetchWorkspaceCheckpoints,
  fetchWorkspaceDashboards,
  fetchWorkspaceDataSources,
  fetchWorkspaceMemberSelf,
  fetchWorkspaceMembers,
  fetchWorkspacePolicies,
  fetchWorkspaceQuarantine,
  fetchWorkspaceRollups,
  persistTieredRecords,
  removeWorkspaceAlertRule,
  removeWorkspaceDashboard,
  removeWorkspaceDataSource,
  removeWorkspaceMember,
  saveWorkspaceAlertRule,
  saveWorkspaceCheckpoint,
  saveWorkspaceDashboard,
  saveWorkspaceRolePolicy,
  saveWorkspaceRollups,
  updateQuarantineStatus,
  updateWorkspaceAlertEvent,
  updateWorkspaceAlertStatus,
  updateWorkspaceDataSource,
  updateWorkspaceMember,
} from './lib/persistence';
import {
  checkDbSourceHealthOnServer,
  deliverAlertWebhookOnServer,
  diagnoseAlertRootCauseOnServer,
  fetchOpsMetrics,
  fetchServerSession,
  previewDbSourceOnServer,
  proxyExternalSourceOnServer,
  runWebhookTestOnServer,
  type WebhookTestScenario,
} from './lib/securityApi';
import { buildDiagnosisRequestPayload } from './lib/aiDiagnosis';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { SystemHealthBanner } from './components/SystemHealthBanner';
import { ExportModal } from './components/ExportModal';
import { AlertDrawer } from './components/AlertDrawer';
import { WidgetModal } from './components/WidgetModal';
import { DashboardView } from './components/views/DashboardView';
import { ExplorerView } from './components/views/ExplorerView';
import { DataSourcesView } from './components/views/DataSourcesView';
import { AlertsView } from './components/views/AlertsView';
import { PermissionsView } from './components/views/PermissionsView';
import { OpsCenterView } from './components/views/OpsCenterView';

const DEFAULT_LOCAL_WORKSPACE: WorkspaceSummary = {
  id: 'local-demo',
  ownerId: 'local',
  name: '演示工作区',
  description: '本地体验模式，登录后启用多工作区隔离与云端分级鉴权。',
  role: 'owner',
  isDefaultLocal: true,
};

const ROLE_RANK: Record<UserRole, number> = { viewer: 0, analyst: 1, admin: 2 };

function stripUnauthorizedFields(records: DataRecord[], tier: DataTier): DataRecord[] {
  if (tier === 'admin') return records;
  const blocked = new Set<string>([
    ...ADMIN_ONLY_FIELDS,
    ...(tier === 'public' ? ANALYST_ONLY_FIELDS : []),
  ]);
  return records.map((rec) => {
    const out: DataRecord = {
      id: rec.id,
      timestamp: rec.timestamp,
      label: rec.label,
      region: rec.region,
      category: rec.category,
      isAnomaly: rec.isAnomaly,
      anomalyMetric: rec.anomalyMetric,
    };
    Object.entries(rec).forEach(([k, v]) => {
      if (!blocked.has(k) && !(k in out)) {
        out[k] = v;
      }
    });
    return out;
  });
}

const RO_CACHE_PREFIX = 'shulan_ro_cache_';

interface ReadOnlyWorkspaceCache {
  savedAt: string;
  dashboards: DashboardConfig[];
  sources: DataSourceConfig[];
  rules: AlertRuleConfig[];
  alerts: AlertEventRecord[];
  policies: Record<'analyst' | 'viewer', RolePolicyConfig>;
  sampleEcommerce: DataRecord[];
}

function classifyDegradeReason(err: unknown): DegradeReason {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
  const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
  if (msg.includes('quota') || msg.includes('resource-exhausted') || msg.includes('429')) {
    return 'quota_exceeded';
  }
  if (msg.includes('offline') || msg.includes('network') || msg.includes('failed to fetch')) {
    return 'offline';
  }
  if (msg.includes('json') || msg.includes('invalid') || msg.includes('format')) {
    return 'data_format';
  }
  return 'firestore_unavailable';
}

function saveReadOnlyCache(wsId: string, payload: ReadOnlyWorkspaceCache): void {
  try {
    window.localStorage.setItem(`${RO_CACHE_PREFIX}${sanitizeId(wsId)}`, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

function loadReadOnlyCache(wsId: string): ReadOnlyWorkspaceCache | null {
  try {
    const raw = window.localStorage.getItem(`${RO_CACHE_PREFIX}${sanitizeId(wsId)}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ReadOnlyWorkspaceCache;
    if (!parsed || typeof parsed.savedAt !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearReadOnlyCaches(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(RO_CACHE_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // ignore storage errors
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Auth, server-verified session & platform directory
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileRecord | null>(null);
  const [serverSession, setServerSession] = useState<ServerAuthSession | null>(null);
  const [platformUsers, setPlatformUsers] = useState<UserProfileRecord[]>([]);

  // Multi-workspace isolation state
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([DEFAULT_LOCAL_WORKSPACE]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(DEFAULT_LOCAL_WORKSPACE.id);
  const activeWorkspaceIdRef = useRef<string>(DEFAULT_LOCAL_WORKSPACE.id);
  useEffect(() => {
    activeWorkspaceIdRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMemberRecord[]>([]);
  const [tierSyncing, setTierSyncing] = useState(false);

  // Strictly downward-only UI preview role
  const [previewRole, setPreviewRole] = useState<UserRole>('viewer');

  // Workspace policies
  const [policies, setPolicies] = useState<Record<'analyst' | 'viewer', RolePolicyConfig>>(DEFAULT_POLICIES);

  // Data Sources & live series state
  const [sources, setSources] = useState<DataSourceConfig[]>(BUILTIN_SOURCES);
  const [fieldsBySource, setFieldsBySource] = useState<Record<string, FieldDefinition[]>>(BUILTIN_FIELDS);
  const [dataBySource, setDataBySource] = useState<Record<string, DataRecord[]>>(() => ({
    ecommerce: generateInitialSeries('ecommerce', 24),
    cloud_ops: generateInitialSeries('cloud_ops', 24),
    user_growth: generateInitialSeries('user_growth', 24),
  }));

  // Dashboards
  const [dashboards, setDashboards] = useState<DashboardConfig[]>([DEFAULT_DASHBOARD]);
  const [activeDashboardId, setActiveDashboardId] = useState<string>(DEFAULT_DASHBOARD.id);

  // Alerts, delivery logs & rules
  const [rules, setRules] = useState<AlertRuleConfig[]>(DEFAULT_ALERT_RULES);
  const [alerts, setAlerts] = useState<AlertEventRecord[]>([]);
  const [deliveriesByAlert, setDeliveriesByAlert] = useState<Record<string, AlertDeliveryLogRecord[]>>({});
  const deliveriesRef = useRef<Record<string, AlertDeliveryLogRecord[]>>({});
  deliveriesRef.current = deliveriesByAlert;
  const [focusedAlertId, setFocusedAlertId] = useState<string | null>(null);
  const alertsRef = useRef<AlertEventRecord[]>([]);
  useEffect(() => {
    alertsRef.current = alerts;
  }, [alerts]);

  // Audit logs, ops metrics & degraded-mode health state
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [opsMetrics, setOpsMetrics] = useState<OpsMetricsSnapshot | null>(null);
  const [opsLoading, setOpsLoading] = useState(false);
  const [opsError, setOpsError] = useState<string | null>(null);
  const [systemHealth, setSystemHealth] = useState<SystemHealthBannerState>(() => ({
    mode: typeof navigator !== 'undefined' && !navigator.onLine ? 'degraded' : 'online',
    reason: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'none',
    message:
      typeof navigator !== 'undefined' && !navigator.onLine
        ? '当前浏览器处于离线状态，已切换为本地只读缓存视图。'
        : '',
  }));
  const [retryingSync, setRetryingSync] = useState(false);

  // Ingestion checkpoints, quarantine queue & public metric rollups
  const [checkpointsBySource, setCheckpointsBySource] = useState<
    Record<string, IngestionCheckpointRecord>
  >({});
  const [quarantineItems, setQuarantineItems] = useState<QuarantineItemRecord[]>([]);
  const [rollups, setRollups] = useState<MetricRollupRecord[]>([]);
  const [cleaningUp, setCleaningUp] = useState(false);
  const seenFingerprintsRef = useRef<Record<string, Set<string>>>({});

  // Live streaming controls
  const [isStreaming, setIsStreaming] = useState(true);
  const [streamIntervalMs, setStreamIntervalMs] = useState(5000);
  const seqRef = useRef(24);
  const alertStreakRef = useRef<Map<string, AlertRuleStreakState>>(new Map());

  // UI overlays & chart color theme preference
  const [chartTheme, setChartTheme] = useState<ChartThemeId>(() => {
    try {
      const saved = window.localStorage.getItem('shulan_chart_theme') as ChartThemeId | null;
      return saved && saved in CHART_THEMES ? saved : 'techBlue';
    } catch {
      return 'techBlue';
    }
  });
  const handleChangeChartTheme = useCallback((theme: ChartThemeId) => {
    setChartTheme(theme);
    try {
      window.localStorage.setItem('shulan_chart_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, []);
  const [exportOpen, setExportOpen] = useState(false);
  const [alertsDrawerOpen, setAlertsDrawerOpen] = useState(false);
  const [widgetModalOpen, setWidgetModalOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<WidgetConfig | null>(null);
  const [selectedExplorerSource, setSelectedExplorerSource] = useState<string>('ecommerce');
  const [toast, setToast] = useState<{
    id: string;
    title: string;
    message: string;
    severity: 'critical' | 'warning' | 'info';
  } | null>(null);
  const chartElRef = useRef<HTMLElement | null>(null);

  const showToast = useCallback(
    (title: string, message: string, severity: 'critical' | 'warning' | 'info' = 'info') => {
      setToast({ id: String(Date.now()), title, message, severity });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Startup Firestore connection check & browser online/offline listeners
  useEffect(() => {
    void testConnection().catch((err) => {
      setSystemHealth((prev) => ({
        mode: 'degraded',
        reason: classifyDegradeReason(err),
        message: '云端数据库暂不可达，已启用本地只读缓存降级保护。',
        lastSyncedAt: prev.lastSyncedAt,
      }));
    });
    const onOnline = () => {
      setSystemHealth((prev) =>
        prev.reason === 'offline' ? { mode: 'online', reason: 'none', message: '', lastSyncedAt: prev.lastSyncedAt } : prev,
      );
    };
    const onOffline = () => {
      setSystemHealth((prev) => ({
        mode: 'degraded',
        reason: 'offline',
        message: '网络连接已断开，当前展示只读缓存数据，恢复后可手动重试同步。',
        lastSyncedAt: prev.lastSyncedAt,
      }));
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0] || DEFAULT_LOCAL_WORKSPACE,
    [workspaces, activeWorkspaceId],
  );

  const isPlatformAdmin = Boolean(
    user && (userProfile?.role === 'admin' || serverSession?.isEnvWhitelistedAdmin),
  );

  const trueWorkspaceRole: WorkspaceRole = useMemo(() => {
    if (!user || activeWorkspace.isDefaultLocal) return 'owner';
    if (isPlatformAdmin) return activeWorkspace.role === 'owner' ? 'owner' : 'admin';
    return activeWorkspace.role;
  }, [user, activeWorkspace, isPlatformAdmin]);

  const trueRole: UserRole = toUiRole(trueWorkspaceRole);

  // Strict downward-only preview role clamping when signed in
  const effectiveRole: UserRole = useMemo(() => {
    if (!user) return previewRole;
    return ROLE_RANK[previewRole] <= ROLE_RANK[trueRole] ? previewRole : trueRole;
  }, [user, previewRole, trueRole]);

  const handleChangePreviewRole = useCallback(
    (role: UserRole) => {
      if (user && ROLE_RANK[role] > ROLE_RANK[trueRole]) {
        showToast('禁止越权预览', `当前真实角色为「${ROLE_LABELS[trueRole]}」，仅可向下预览较低权限视图。`, 'warning');
        return;
      }
      setPreviewRole(role);
    },
    [user, trueRole, showToast],
  );

  // Hydrate a specific isolated workspace
  const hydrateWorkspace = useCallback(
    async (
      ws: WorkspaceSummary,
      currentUser: User,
      platformAdminFlag: boolean,
    ) => {
      const isWsAdmin = platformAdminFlag || ws.role === 'owner' || ws.role === 'admin';
      const selfMember = await fetchWorkspaceMemberSelf(ws.id, currentUser.uid).catch(() => null);
      const effectiveWsRole: WorkspaceRole = selfMember?.role || ws.role;
      setPreviewRole(toUiRole(platformAdminFlag ? 'admin' : effectiveWsRole));

      const [cloudDash, cloudSources, cloudRules, cloudAlerts, cloudPolicies] = await Promise.all([
        fetchWorkspaceDashboards(ws.id, currentUser.uid, isWsAdmin),
        fetchWorkspaceDataSources(ws.id, currentUser.uid, effectiveWsRole, platformAdminFlag),
        fetchWorkspaceAlertRules(ws.id, currentUser.uid, isWsAdmin),
        fetchWorkspaceAlerts(ws.id, currentUser.uid, isWsAdmin),
        fetchWorkspacePolicies(ws.id),
      ]);

      if (cloudDash.length > 0) {
        setDashboards([DEFAULT_DASHBOARD, ...cloudDash]);
        setActiveDashboardId(cloudDash[0].id);
      } else {
        setDashboards([DEFAULT_DASHBOARD]);
        setActiveDashboardId(DEFAULT_DASHBOARD.id);
      }

      if (cloudSources.length > 0) {
        setSources([...BUILTIN_SOURCES, ...cloudSources]);
        setFieldsBySource((prev) => {
          const next = { ...prev };
          cloudSources.forEach((src) => {
            if (!next[src.id] && src.sampleFields.length > 0) {
              next[src.id] = buildFieldsFromKeys(src.sampleFields);
            }
          });
          return next;
        });
      } else {
        setSources(BUILTIN_SOURCES);
      }

      setRules(cloudRules.length > 0 ? cloudRules : DEFAULT_ALERT_RULES);
      setAlerts(cloudAlerts);

      if (cloudPolicies.length > 0) {
        setPolicies(() => {
          const next = { ...DEFAULT_POLICIES };
          cloudPolicies.forEach((p) => {
            next[p.role] = p;
          });
          return next;
        });
      } else {
        setPolicies(DEFAULT_POLICIES);
      }

      if (isWsAdmin) {
        const wsMembers = await fetchWorkspaceMembers(ws.id).catch(() => []);
        setWorkspaceMembers(wsMembers);
      } else if (selfMember) {
        setWorkspaceMembers([selfMember]);
      } else {
        setWorkspaceMembers([]);
      }

      const canReadQuarantine =
        platformAdminFlag || effectiveWsRole === 'owner' || effectiveWsRole === 'admin' || effectiveWsRole === 'analyst';
      const [wsCheckpoints, wsRollups, wsQuarantine, wsAuditLogs] = await Promise.all([
        fetchWorkspaceCheckpoints(ws.id).catch(() => ({})),
        fetchWorkspaceRollups(ws.id).catch(() => []),
        canReadQuarantine ? fetchWorkspaceQuarantine(ws.id).catch(() => []) : Promise.resolve([]),
        fetchWorkspaceAuditLogs(ws.id, currentUser.uid, canReadQuarantine).catch(() => []),
      ]);
      setCheckpointsBySource(wsCheckpoints);
      setRollups(wsRollups);
      setQuarantineItems(wsQuarantine);
      setAuditLogs(wsAuditLogs);
      seenFingerprintsRef.current = {};

      // Attempt to read physically tiered dataset records if already synced in this workspace
      let hydratedEcom: DataRecord[] = [];
      try {
        const tieredRecords = await fetchTieredDataset(
          ws.id,
          'ecommerce',
          effectiveWsRole,
          platformAdminFlag,
        );
        if (tieredRecords.length > 0) {
          hydratedEcom = tieredRecords;
          setDataBySource((prev) => ({
            ...prev,
            ecommerce: tieredRecords,
          }));
        }
      } catch {
        // Keep in-memory stream fallback cleanly if tiered collection is not yet populated
      }

      const nextDash = cloudDash.length > 0 ? [DEFAULT_DASHBOARD, ...cloudDash] : [DEFAULT_DASHBOARD];
      const nextSources = cloudSources.length > 0 ? [...BUILTIN_SOURCES, ...cloudSources] : BUILTIN_SOURCES;
      const nextRules = cloudRules.length > 0 ? cloudRules : DEFAULT_ALERT_RULES;
      const nextPolicies =
        cloudPolicies.length > 0
          ? cloudPolicies.reduce((acc, p) => ({ ...acc, [p.role]: p }), { ...DEFAULT_POLICIES })
          : DEFAULT_POLICIES;
      const cacheTier: DataTier = platformAdminFlag || effectiveWsRole === 'owner' || effectiveWsRole === 'admin'
        ? 'admin'
        : effectiveWsRole === 'analyst'
          ? 'analyst'
          : 'public';
      const syncedAt = new Date().toISOString();
      saveReadOnlyCache(ws.id, {
        savedAt: syncedAt,
        dashboards: nextDash,
        sources: nextSources,
        rules: nextRules,
        alerts: cloudAlerts,
        policies: nextPolicies,
        sampleEcommerce: stripUnauthorizedFields(hydratedEcom.slice(-24), cacheTier),
      });
      setSystemHealth({ mode: 'online', reason: 'none', message: '', lastSyncedAt: syncedAt });
    },
    [],
  );

  // Auth listener & initial cloud hydration
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (!nextUser || !nextUser.email) {
        setUserProfile(null);
        setServerSession(null);
        setPlatformUsers([]);
        setWorkspaces([DEFAULT_LOCAL_WORKSPACE]);
        setActiveWorkspaceId(DEFAULT_LOCAL_WORKSPACE.id);
        setWorkspaceMembers([]);
        setCheckpointsBySource({});
        setQuarantineItems([]);
        setRollups([]);
        setDeliveriesByAlert({});
        setAuditLogs([]);
        setOpsMetrics(null);
        setOpsError(null);
        seenFingerprintsRef.current = {};
        alertStreakRef.current.clear();
        setAuthReady(true);
        return;
      }

      try {
        const verified = await fetchServerSession(nextUser);
        setServerSession(verified);

        const profile = await ensureUserProfile(
          nextUser.uid,
          nextUser.email,
          nextUser.displayName || nextUser.email.split('@')[0],
          nextUser.emailVerified,
          Boolean(verified?.isEnvWhitelistedAdmin),
        );
        setUserProfile(profile);

        const platformAdminFlag =
          profile.role === 'admin' || Boolean(verified?.isEnvWhitelistedAdmin);

        let userWorkspaces = await fetchUserWorkspaces(nextUser.uid, platformAdminFlag);
        if (userWorkspaces.length === 0) {
          const defaultWs = await createWorkspaceAtomic(
            profile,
            `${profile.displayName}的工作区`,
            '默认独立隔离工作区',
            `ws_${sanitizeId(nextUser.uid).slice(0, 24)}`,
          );
          userWorkspaces = [defaultWs];
        }

        setWorkspaces(userWorkspaces);
        const initialWs =
          userWorkspaces.find((w) => w.id === profile.defaultWorkspaceId) || userWorkspaces[0];
        setActiveWorkspaceId(initialWs.id);

        if (platformAdminFlag) {
          const allUsers = await fetchAllUsersForAdmin().catch(() => []);
          setPlatformUsers(allUsers);
        } else {
          setPlatformUsers([]);
        }

        await hydrateWorkspace(initialWs, nextUser, platformAdminFlag);
        // Record sign-in audit event
        const loginEntry: AuditLogRecord = {
          logId: sanitizeId(`aud_${Date.now()}_login`),
          action: 'auth.login',
          actorUid: nextUser.uid,
          actorEmail: nextUser.email,
          actorRole: platformAdminFlag ? 'admin' : initialWs.role,
          targetType: 'workspace',
          targetId: initialWs.id,
          targetLabel: initialWs.name,
          outcome: 'success',
          summary: `登录并加载工作区「${initialWs.name}」`,
          createdAt: new Date().toISOString(),
        };
        setAuditLogs((prev) => [loginEntry, ...prev].slice(0, 100));
        void createWorkspaceAuditLog(initialWs.id, loginEntry).catch(() => undefined);
      } catch (err) {
        console.error('Failed to hydrate cloud workspace:', err);
        const reason = classifyDegradeReason(err);
        const cached = loadReadOnlyCache(activeWorkspaceIdRef.current);
        if (cached) {
          setDashboards(cached.dashboards);
          setSources(cached.sources);
          setRules(cached.rules);
          setAlerts(cached.alerts);
          setPolicies(cached.policies);
          if (cached.sampleEcommerce.length > 0) {
            setDataBySource((prev) => ({ ...prev, ecommerce: cached.sampleEcommerce }));
          }
        }
        setSystemHealth({
          mode: 'degraded',
          reason,
          message: cached
            ? '无法连接云端工作区，已回退到上次同步的脱敏只读缓存。'
            : '无法连接云端工作区，当前以本地演示数据运行，请稍后重试。',
          lastSyncedAt: cached?.savedAt,
        });
        showToast('同步异常', '部分云端工作区数据未能读取，已启用只读降级提示。', 'warning');
      } finally {
        setAuthReady(true);
      }
    });

    return unsubscribe;
  }, [hydrateWorkspace, showToast]);

  const handleSelectWorkspace = useCallback(
    async (wsId: string) => {
      if (wsId === activeWorkspaceId) return;
      const target = workspaces.find((w) => w.id === wsId);
      if (!target) return;
      setActiveWorkspaceId(target.id);
      if (user && !target.isDefaultLocal) {
        // Clear previous workspace collections immediately to avoid cross-tenant leakage in UI
        setDashboards([DEFAULT_DASHBOARD]);
        setSources(BUILTIN_SOURCES);
        setRules(DEFAULT_ALERT_RULES);
        setAlerts([]);
        setWorkspaceMembers([]);
        setCheckpointsBySource({});
        setQuarantineItems([]);
        setRollups([]);
        seenFingerprintsRef.current = {};
        setSelectedExplorerSource('ecommerce');
        try {
          await hydrateWorkspace(target, user, isPlatformAdmin);
          showToast('已切换工作区', `当前已切换至「${target.name}」。`, 'info');
        } catch {
          showToast('切换受阻', '无权访问该工作区，或成员资格已被移除。', 'warning');
        }
      }
    },
    [activeWorkspaceId, workspaces, user, isPlatformAdmin, hydrateWorkspace, showToast],
  );

  const handleCreateWorkspace = useCallback(
    async (name: string, description: string) => {
      if (!user || !userProfile) return;
      try {
        const ws = await createWorkspaceAtomic(userProfile, name, description);
        setWorkspaces((prev) => [...prev, ws]);
        setActiveWorkspaceId(ws.id);
        setDashboards([DEFAULT_DASHBOARD]);
        setActiveDashboardId(DEFAULT_DASHBOARD.id);
        setSources(BUILTIN_SOURCES);
        setRules(DEFAULT_ALERT_RULES);
        setAlerts([]);
        setCheckpointsBySource({});
        setQuarantineItems([]);
        setRollups([]);
        seenFingerprintsRef.current = {};
        await hydrateWorkspace(ws, user, isPlatformAdmin);
        showToast('工作区已创建', `「${ws.name}」已启用独立成员门禁与数据分级隔离。`, 'info');
      } catch (err) {
        console.error(err);
        showToast('创建失败', '未能创建新工作区，请检查网络或权限后重试。', 'warning');
      }
    },
    [user, userProfile, isPlatformAdmin, hydrateWorkspace, showToast],
  );

  const activePolicy = effectiveRole === 'admin' ? null : policies[effectiveRole];

  const myMemberRecord = useMemo(
    () => (user ? workspaceMembers.find((m) => m.userId === user.uid) : undefined),
    [user, workspaceMembers],
  );

  const canExport = useMemo(() => {
    if (effectiveRole === 'admin') return true;
    if (user && myMemberRecord && myMemberRecord.canExport) return true;
    if (user && userProfile && userProfile.role === effectiveRole && userProfile.canExport) return true;
    return Boolean(activePolicy?.canExport);
  }, [effectiveRole, user, myMemberRecord, userProfile, activePolicy]);

  const canCreateDashboard = effectiveRole === 'admin' || Boolean(activePolicy?.canCreateDashboard);
  const canManageSources = effectiveRole === 'admin' || Boolean(activePolicy?.canManageSources);
  const canManageAlerts = effectiveRole === 'admin' || Boolean(activePolicy?.canManageAlerts);

  // Enforce hard tier masking alongside workspace UI masking policy
  const activeTier: DataTier = useMemo(() => {
    if (effectiveRole === 'admin') return 'admin';
    if (effectiveRole === 'analyst') return 'analyst';
    return 'public';
  }, [effectiveRole]);

  const maskedFields = useMemo(() => {
    if (effectiveRole === 'admin') return [];
    const set = new Set<string>(activePolicy?.maskedFields || []);
    if (effectiveRole === 'viewer') {
      ANALYST_ONLY_FIELDS.forEach((f) => set.add(f));
      ADMIN_ONLY_FIELDS.forEach((f) => set.add(f));
    } else if (effectiveRole === 'analyst') {
      ADMIN_ONLY_FIELDS.forEach((f) => set.add(f));
    }
    return Array.from(set);
  }, [effectiveRole, activePolicy]);

  // Strip unauthorized sensitive keys before passing datasets into views
  const scopedDataBySource = useMemo(() => {
    const out: Record<string, DataRecord[]> = {};
    Object.entries(dataBySource).forEach(([srcId, list]) => {
      out[srcId] = stripUnauthorizedFields(list, activeTier);
    });
    return out;
  }, [dataBySource, activeTier]);

  const visibleSources = useMemo(() => {
    return sources.filter((src) => {
      if (effectiveRole === 'admin') return true;
      if (src.ownerId === user?.uid) return true;
      if (src.accessLevel === 'public') return true;
      if (src.accessLevel === 'analyst' && effectiveRole === 'analyst') return true;
      return false;
    });
  }, [sources, effectiveRole, user]);

  // Append-only audit logger (local preview + Firestore persistence when signed in)
  const recordAuditLog = useCallback(
    (
      action: AuditAction,
      targetType: string,
      targetId: string,
      targetLabel: string,
      outcome: AuditOutcome,
      summary: string,
    ) => {
      const entry: AuditLogRecord = {
        logId: sanitizeId(`aud_${Date.now()}_${Math.floor(Math.random() * 10000)}`),
        action,
        actorUid: user?.uid || 'local',
        actorEmail: user?.email || 'local@demo',
        actorRole: user ? trueWorkspaceRole : effectiveRole,
        targetType,
        targetId,
        targetLabel,
        outcome,
        summary,
        createdAt: new Date().toISOString(),
      };
      setAuditLogs((prev) => [entry, ...prev].slice(0, 100));
      if (user && !activeWorkspace.isDefaultLocal && systemHealth.reason !== 'offline') {
        void createWorkspaceAuditLog(activeWorkspace.id, entry).catch((err) =>
          console.warn('Audit log write warning:', err),
        );
      }
    },
    [user, trueWorkspaceRole, effectiveRole, activeWorkspace, systemHealth.reason],
  );

  // Delivery dispatch helper (uses server proxy when signed in, safe simulation otherwise)
  const dispatchAlertDelivery = useCallback(
    async (
      alert: AlertEventRecord,
      rule: AlertRuleConfig | undefined,
      mode: 'auto' | 'manual_retry' | 'simulation',
      simulateOutcome?: 'success' | 'retry_success' | 'fail',
    ) => {
      const nowIso = new Date().toISOString();
      const targetUrl = rule?.webhookUrl?.trim();
      const shouldSimulate = mode === 'simulation' || !targetUrl || Boolean(simulateOutcome);
      const nextAttemptBase = (alert.deliveryAttempts ?? 0) + 1;

      const previousRealDelivery = (deliveriesRef.current[alert.id] || []).find(
        (d) => d.deliveryId && d.mode !== 'simulation',
      );
      const stableRetryId =
        mode === 'manual_retry'
          ? previousRealDelivery?.deliveryId || `dlv_${sanitizeId(alert.id).slice(0, 48)}_retry`
          : undefined;

      let ok = false;
      let deliveryId =
        stableRetryId || sanitizeId(`dlv_${Date.now()}_${Math.floor(Math.random() * 10000)}`);
      let attempts = 1;
      let httpStatus = 200;
      let durationMs = 18;
      let targetHost = 'simulation.local';
      let errorMessage: string | undefined;

      if (user) {
        try {
          const res = await deliverAlertWebhookOnServer(user, {
            alertId: alert.id,
            ruleName: alert.ruleName,
            severity: alert.severity,
            message: alert.message,
            actualValue: alert.actualValue,
            thresholdValue: alert.thresholdValue,
            webhookUrl: shouldSimulate ? undefined : targetUrl,
            webhookSecretRef: rule?.webhookSecretRef,
            mode: shouldSimulate ? 'simulation' : mode,
            simulate: shouldSimulate,
            simulateOutcome: simulateOutcome || 'retry_success',
            deliveryId: shouldSimulate ? undefined : stableRetryId,
          });
          ok = res.ok;
          deliveryId = res.deliveryId;
          attempts = res.attempts;
          httpStatus = res.httpStatus ?? (res.ok ? 200 : 502);
          durationMs = res.durationMs;
          targetHost = res.targetHost;
          errorMessage = res.errorMessage;
        } catch (err) {
          ok = false;
          httpStatus = 0;
          durationMs = 0;
          errorMessage = err instanceof Error ? err.message : '服务端投递代理异常';
        }
      } else {
        if (simulateOutcome === 'fail') {
          ok = false;
          attempts = 3;
          httpStatus = 502;
          durationMs = 1420;
          errorMessage = '模拟目标网关 502 Bad Gateway（已重试 3 次）';
        } else {
          ok = true;
          attempts = simulateOutcome === 'retry_success' ? 2 : 1;
          httpStatus = 200;
          durationMs = simulateOutcome === 'retry_success' ? 420 : 38;
        }
      }

      const logEntry: AlertDeliveryLogRecord = {
        deliveryId,
        alertId: alert.id,
        attempt: nextAttemptBase + Math.max(0, attempts - 1),
        status: ok ? 'sent' : 'failed',
        httpStatus,
        durationMs,
        targetHost,
        errorMessage,
        mode: shouldSimulate ? 'simulation' : mode,
        triggeredBy: user?.uid || 'local',
        createdAt: nowIso,
      };

      setDeliveriesByAlert((prev) => ({
        ...prev,
        [alert.id]: [logEntry, ...(prev[alert.id] || [])].slice(0, 20),
      }));

      const patch: Partial<AlertEventRecord> = {
        deliveryStatus: ok ? 'sent' : 'failed',
        deliveryAttempts: (alert.deliveryAttempts ?? 0) + attempts,
        lastDeliveryAt: nowIso,
        lastDeliveryError: ok ? '' : errorMessage || '投递失败',
      };
      setAlerts((prev) => prev.map((a) => (a.id === alert.id ? { ...a, ...patch } : a)));

      if (user && !activeWorkspace.isDefaultLocal && !alert.localOnly && trueRole !== 'viewer') {
        void createAlertDeliveryLog(activeWorkspace.id, logEntry).catch((err) =>
          console.warn('Delivery log persist warning:', err),
        );
        void updateWorkspaceAlertEvent(activeWorkspace.id, alert.id, patch).catch((err) =>
          console.warn('Alert delivery patch warning:', err),
        );
      }

      if (mode !== 'auto') {
        recordAuditLog(
          'alert.deliver_retry',
          'alert',
          alert.id,
          alert.ruleName,
          ok ? 'success' : 'failed',
          ok
            ? `通知投递成功（耗时 ${durationMs}ms，尝试 ${attempts} 次）`
            : `通知投递失败：${errorMessage || '目标不可达'}`,
        );
      }

      return { ok, errorMessage, attempts, durationMs };
    },
    [user, activeWorkspace, trueRole, recordAuditLog],
  );

  // Alert state machine evaluator (min samples, consecutive breaches, rule+dimension merge, escalation, auto-resolve)
  const evaluateRulesOnPoint = useCallback(
    (sourceId: string, point: DataRecord, history: DataRecord[], options?: { ignoreMinSamples?: boolean }) => {
      const src = sources.find((s) => s.id === sourceId);
      const sourceName = src?.name || sourceId;
      const nowMs = Date.now();
      const matchingRules = rules.filter((r) => r.enabled && r.sourceId === sourceId);
      let workingAlerts = [...alertsRef.current];

      matchingRules.forEach((rule) => {
        const outcome = evaluateAlertRuleOnPoint({
          rule,
          sourceName,
          point,
          history,
          activeAlerts: workingAlerts,
          streakMap: alertStreakRef.current,
          nowMs,
          ownerId: user?.uid || 'local',
          localOnly: !user || Boolean(activeWorkspace.isDefaultLocal),
          ignoreMinSamples: options?.ignoreMinSamples,
        });

        if (outcome.kind === 'none') return;

        if (outcome.kind === 'trigger_new') {
          workingAlerts = [outcome.event, ...workingAlerts].slice(0, 60);
          setAlerts((prev) => [outcome.event, ...prev].slice(0, 60));
          showToast(rule.name, outcome.event.message, outcome.event.severity);

          if (user && !activeWorkspace.isDefaultLocal && trueRole !== 'viewer') {
            void createWorkspaceAlertEvent(activeWorkspace.id, outcome.event).catch((err) =>
              console.error('Failed saving alert:', err),
            );
          }
          if (outcome.shouldNotify) {
            void dispatchAlertDelivery(outcome.event, rule, 'auto');
          }
          return;
        }

        if (outcome.kind === 'merge_silent' || outcome.kind === 'merge_notify') {
          workingAlerts = workingAlerts.map((a) =>
            a.id === outcome.eventId ? { ...a, ...outcome.patch } : a,
          );
          setAlerts((prev) =>
            prev.map((a) => (a.id === outcome.eventId ? { ...a, ...outcome.patch } : a)),
          );
          const mergedEvent = workingAlerts.find((a) => a.id === outcome.eventId);

          if (outcome.kind === 'merge_notify' && mergedEvent) {
            showToast(
              outcome.escalatedNow ? `告警已升级：${rule.name}` : `持续异常：${rule.name}`,
              mergedEvent.message,
              outcome.newSeverity,
            );
            if (outcome.escalatedNow && rule.notifyWebhook) {
              void dispatchAlertDelivery(mergedEvent, rule, 'auto');
            }
          }

          if (user && !activeWorkspace.isDefaultLocal && mergedEvent && !mergedEvent.localOnly && trueRole !== 'viewer') {
            void updateWorkspaceAlertEvent(activeWorkspace.id, outcome.eventId, outcome.patch).catch((err) =>
              console.warn('Alert merge update warning:', err),
            );
          }
          return;
        }

        if (outcome.kind === 'auto_resolve') {
          workingAlerts = workingAlerts.map((a) =>
            a.id === outcome.eventId ? { ...a, ...outcome.patch } : a,
          );
          setAlerts((prev) =>
            prev.map((a) => (a.id === outcome.eventId ? { ...a, ...outcome.patch } : a)),
          );
          const resolvedEvent = workingAlerts.find((a) => a.id === outcome.eventId);
          showToast('异常已自动恢复', `${rule.name} 连续回归正常区间，已自动解除告警。`, 'info');
          if (user && !activeWorkspace.isDefaultLocal && resolvedEvent && !resolvedEvent.localOnly && trueRole !== 'viewer') {
            void updateWorkspaceAlertEvent(activeWorkspace.id, outcome.eventId, outcome.patch).catch((err) =>
              console.warn('Alert auto-resolve warning:', err),
            );
          }
        }
      });
    },
    [rules, sources, user, activeWorkspace, trueRole, showToast, dispatchAlertDelivery],
  );

  // Real-time streaming tick loop (automatically pauses when tab is hidden)
  useEffect(() => {
    if (!isStreaming) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      seqRef.current += 1;
      const seq = seqRef.current;
      const now = new Date();

      setDataBySource((prev) => {
        const next = { ...prev };
        ['ecommerce', 'cloud_ops', 'user_growth'].forEach((srcId) => {
          const hist = prev[srcId] || [];
          const pt = createDataPoint(srcId, now, seq, false);
          next[srcId] = [...hist.slice(-39), pt];
          window.setTimeout(() => evaluateRulesOnPoint(srcId, pt, hist), 0);
        });
        return next;
      });
    }, streamIntervalMs);

    return () => window.clearInterval(timer);
  }, [isStreaming, streamIntervalMs, evaluateRulesOnPoint]);

  const getSeenSet = useCallback((sourceId: string) => {
    if (!seenFingerprintsRef.current[sourceId]) {
      seenFingerprintsRef.current[sourceId] = new Set<string>();
    }
    return seenFingerprintsRef.current[sourceId];
  }, []);

  const persistCheckpointBestEffort = useCallback(
    (checkpoint: IngestionCheckpointRecord) => {
      setCheckpointsBySource((prev) => ({ ...prev, [checkpoint.sourceId]: checkpoint }));
      if (user && !activeWorkspace.isDefaultLocal && trueRole !== 'viewer') {
        void saveWorkspaceCheckpoint(activeWorkspace.id, checkpoint).catch((err) =>
          console.warn('Checkpoint save warning:', err),
        );
      }
    },
    [user, activeWorkspace, trueRole],
  );

  const appendQuarantineItems = useCallback(
    (items: QuarantineItemRecord[]) => {
      if (items.length === 0) return;
      setQuarantineItems((prev) => [...items, ...prev].slice(0, 80));
      if (user && !activeWorkspace.isDefaultLocal && trueRole !== 'viewer') {
        void createQuarantineItems(activeWorkspace.id, items).catch((err) =>
          console.warn('Quarantine persist warning:', err),
        );
      }
    },
    [user, activeWorkspace, trueRole],
  );

  // Sync REST API source via anti-SSRF server proxy with secretRef injection, cursor checkpoint & exponential backoff
  const handleSyncRestSource = useCallback(
    async (source: DataSourceConfig, silent = false, force = false) => {
      if (source.type !== 'rest' || !/^https?:\/\//i.test(source.endpoint)) return;
      const existingCp: IngestionCheckpointRecord = checkpointsBySource[source.id] || {
        sourceId: source.id,
        cursor: '',
        consecutiveFailures: 0,
        acceptedCount: 0,
        dedupedCount: 0,
        quarantinedCount: 0,
      };
      if (!force && existingCp.nextRetryAt) {
        const retryMs = Date.parse(existingCp.nextRetryAt);
        if (!Number.isNaN(retryMs) && Date.now() < retryMs) {
          return;
        }
      }
      try {
        let rawBodyText = '';
        let nextCursor = existingCp.cursor;
        let secretInjected = false;
        if (user) {
          const proxied = await proxyExternalSourceOnServer(user, source.endpoint, {
            secretRef: source.secretRef,
            authHeaderType: source.authHeaderType,
            cursor: existingCp.cursor || undefined,
            workspaceId: activeWorkspace.isDefaultLocal ? undefined : activeWorkspace.id,
          });
          rawBodyText = proxied.body;
          if (proxied.nextCursor) nextCursor = proxied.nextCursor;
          secretInjected = Boolean(proxied.secretInjected);
        }
        const parsed = user ? parseCsvOrJson(rawBodyText) : await fetchAndParseSource(source.endpoint);
        if (parsed.error || parsed.records.length === 0) {
          throw new Error(parsed.error || '未返回有效数据');
        }
        const checked = validateAndDedupeRecords(
          source.id,
          source.name,
          parsed.records,
          getSeenSet(source.id),
          source.retentionDays || 30,
          !user || activeWorkspace.isDefaultLocal,
        );
        if (checked.quarantined.length > 0) {
          appendQuarantineItems(checked.quarantined);
        }
        if (checked.accepted.length > 0) {
          setDataBySource((prev) => {
            const hist = prev[source.id] || [];
            const reconciled = reconcileTimeSeries([...hist, ...checked.accepted], {
              windowMode: 'all',
            });
            const merged = reconciled.records.slice(-100);
            const latest = merged[merged.length - 1];
            if (latest) {
              window.setTimeout(() => evaluateRulesOnPoint(source.id, latest, hist), 0);
            }
            return { ...prev, [source.id]: merged };
          });
          setFieldsBySource((prev) => ({ ...prev, [source.id]: parsed.fields }));
        }
        setSources((prev) =>
          prev.map((s) => (s.id === source.id ? { ...s, status: 'active' } : s)),
        );
        persistCheckpointBestEffort({
          sourceId: source.id,
          cursor: nextCursor,
          lastSuccessAt: new Date().toISOString(),
          consecutiveFailures: 0,
          acceptedCount: existingCp.acceptedCount + checked.accepted.length,
          dedupedCount: existingCp.dedupedCount + checked.dedupedCount,
          quarantinedCount: existingCp.quarantinedCount + checked.quarantined.length,
        });
        if (!silent) {
          showToast(
            'REST 数据已刷新',
            `「${source.name}」新增 ${checked.accepted.length} 条，去重 ${checked.dedupedCount} 条，隔离 ${checked.quarantined.length} 条${secretInjected ? '（已注入服务端密钥）' : ''}。`,
            checked.quarantined.length > 0 ? 'warning' : 'info',
          );
        }
      } catch (err) {
        const failures = existingCp.consecutiveFailures + 1;
        const backoffMs = computeBackoffMs(failures);
        const errMsg = err instanceof Error ? err.message : '未知错误';
        setSources((prev) =>
          prev.map((s) => (s.id === source.id ? { ...s, status: 'error' } : s)),
        );
        persistCheckpointBestEffort({
          ...existingCp,
          consecutiveFailures: failures,
          lastError: errMsg,
          nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
        });
        if (!silent) {
          showToast(
            '拉取失败，已进入指数退避',
            `${source.name}：${errMsg}（将在 ${Math.round(backoffMs / 1000)} 秒后允许自动重试）。`,
            'warning',
          );
        }
      }
    },
    [
      user,
      activeWorkspace,
      checkpointsBySource,
      getSeenSet,
      appendQuarantineItems,
      evaluateRulesOnPoint,
      persistCheckpointBestEffort,
      showToast,
    ],
  );

  // Periodic polling for active custom REST API sources (pauses while tab is hidden)
  useEffect(() => {
    const activeRest = sources.filter(
      (s) => s.type === 'rest' && s.status !== 'paused' && s.refreshSeconds > 0,
    );
    if (activeRest.length === 0) return;

    const timers = activeRest.map((src) =>
      window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void handleSyncRestSource(src, true, false);
      }, Math.max(10, src.refreshSeconds) * 1000),
    );
    return () => timers.forEach((t) => window.clearInterval(t));
  }, [sources, handleSyncRestSource]);

  const handleTestWebhookEvent = useCallback(
    async (source: DataSourceConfig, scenario: WebhookTestScenario) => {
      const existingCp: IngestionCheckpointRecord = checkpointsBySource[source.id] || {
        sourceId: source.id,
        cursor: '',
        consecutiveFailures: 0,
        acceptedCount: 0,
        dedupedCount: 0,
        quarantinedCount: 0,
      };
      const defaultWebhookFields: FieldDefinition[] = [
        { key: 'value', label: '事件指标值', unit: '', isNumeric: true, color: '#2563EB' },
        { key: 'latency', label: '处理耗时', unit: 'ms', isNumeric: true, color: '#D97706' },
      ];
      const retentionDays = source.retentionDays || 30;
      const nowIso = new Date().toISOString();

      if (user) {
        const res = await runWebhookTestOnServer(user, {
          sourceId: source.id,
          secretRef: source.secretRef,
          scenario,
        });
        if (res.ok && res.record) {
          const acceptedRec: DataRecord = {
            ...res.record,
            expiresAt: new Date(Date.now() + retentionDays * 86_400_000).toISOString(),
          };
          setFieldsBySource((prev) => ({
            ...prev,
            [source.id]: prev[source.id] || defaultWebhookFields,
          }));
          setDataBySource((prev) => {
            const hist = prev[source.id] || [];
            window.setTimeout(() => evaluateRulesOnPoint(source.id, acceptedRec, hist), 0);
            return { ...prev, [source.id]: [...hist.slice(-39), acceptedRec] };
          });
          persistCheckpointBestEffort({
            ...existingCp,
            lastSuccessAt: nowIso,
            consecutiveFailures: 0,
            acceptedCount: existingCp.acceptedCount + 1,
          });
          showToast(
            'Webhook 验签通过',
            `「${source.name}」已接收事件（指标值 ${String(acceptedRec.value ?? '-')}）${res.usedEnvSecret ? ' · 使用环境变量密钥' : ' · 使用服务端临时演练密钥'}。`,
            acceptedRec.isAnomaly ? 'warning' : 'info',
          );
          return;
        }
        const reasonCode = res.reasonCode || 'INVALID_SCHEMA';
        if (reasonCode === 'DUPLICATE_EVENT') {
          persistCheckpointBestEffort({
            ...existingCp,
            dedupedCount: existingCp.dedupedCount + 1,
            quarantinedCount: existingCp.quarantinedCount + 1,
          });
        } else {
          persistCheckpointBestEffort({
            ...existingCp,
            quarantinedCount: existingCp.quarantinedCount + 1,
          });
        }
        appendQuarantineItems([
          {
            itemId: sanitizeId(`qr_${Date.now()}_${Math.floor(Math.random() * 10000)}`),
            sourceId: source.id,
            sourceName: source.name,
            reasonCode,
            reasonMessage: res.error || 'Webhook 安全校验未通过',
            rawPreview: redactSensitivePreview(res.rawPreview || '{}', 950),
            status: 'pending',
            expiresAt: new Date(Date.now() + Math.min(retentionDays, 30) * 86_400_000).toISOString(),
            createdAt: nowIso,
            localOnly: activeWorkspace.isDefaultLocal,
          },
        ]);
        showToast(
          `已拦截：${QUARANTINE_REASON_LABELS[reasonCode]}`,
          res.error || '异常请求已进入隔离队列，未写入业务指标。',
          'warning',
        );
        return;
      }

      // Offline demo simulation when not signed in
      const regions = ['华东', '华北', '华南', '西南'];
      const now = new Date();
      const idx = Math.floor(Math.random() * 1000);
      if (scenario === 'valid') {
        const isSpike = Math.random() < 0.25;
        const val = Math.round((isSpike ? 240 : 85) + Math.random() * 40);
        const pt: DataRecord = {
          id: `wh_${now.getTime()}_${idx}`,
          timestamp: now.toISOString(),
          label: formatClockTime(now),
          region: regions[idx % regions.length],
          category: 'Webhook 推送',
          value: val,
          latency: Math.round(45 + Math.random() * (isSpike ? 280 : 60)),
          isAnomaly: isSpike,
          idempotencyKey: `wh_local_${now.getTime()}_${idx}`,
          expiresAt: new Date(Date.now() + retentionDays * 86_400_000).toISOString(),
        };
        setFieldsBySource((prev) => ({
          ...prev,
          [source.id]: prev[source.id] || defaultWebhookFields,
        }));
        setDataBySource((prev) => {
          const hist = prev[source.id] || [];
          window.setTimeout(() => evaluateRulesOnPoint(source.id, pt, hist), 0);
          return { ...prev, [source.id]: [...hist.slice(-39), pt] };
        });
        persistCheckpointBestEffort({
          ...existingCp,
          lastSuccessAt: nowIso,
          acceptedCount: existingCp.acceptedCount + 1,
        });
        showToast(
          '本地演示已接收事件',
          `「${source.name}」新增一条事件（指标值 ${val}）。登录后将经服务端执行真实 HMAC-SHA256 验签。`,
          isSpike ? 'warning' : 'info',
        );
        return;
      }

      const reasonMap: Record<Exclude<WebhookTestScenario, 'valid'>, { code: QuarantineItemRecord['reasonCode']; msg: string; raw: string }> = {
        duplicate: {
          code: 'DUPLICATE_EVENT',
          msg: '检测到重复事件幂等键 dup_fixed，已幂等拦截',
          raw: JSON.stringify({ idempotencyKey: `dup_fixed_${source.id}`, value: 108 }),
        },
        invalid_payload: {
          code: 'MISSING_TIMESTAMP',
          msg: '缺少可解析的时间戳字段 timestamp 且指标值为负数 (-42)',
          raw: JSON.stringify({ timestamp: 'not-a-valid-date', value: -42, region: regions[idx % 4] }),
        },
        invalid_signature: {
          code: 'SIGNATURE_INVALID',
          msg: 'Webhook HMAC-SHA256 签名校验失败',
          raw: JSON.stringify({ header: 'sha256=0000...0000', value: 120 }),
        },
        expired_timestamp: {
          code: 'REPLAY_EXPIRED',
          msg: 'Webhook 时间戳超出 ±300 秒防重放窗口',
          raw: JSON.stringify({ timestampOffsetSec: -900, value: 96 }),
        },
      };
      const detail = reasonMap[scenario];
      appendQuarantineItems([
        {
          itemId: sanitizeId(`qr_${Date.now()}_${Math.floor(Math.random() * 10000)}`),
          sourceId: source.id,
          sourceName: source.name,
          reasonCode: detail.code,
          reasonMessage: detail.msg,
          rawPreview: detail.raw,
          status: 'pending',
          expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          createdAt: nowIso,
          localOnly: true,
        },
      ]);
      persistCheckpointBestEffort({
        ...existingCp,
        dedupedCount: existingCp.dedupedCount + (scenario === 'duplicate' ? 1 : 0),
        quarantinedCount: existingCp.quarantinedCount + 1,
      });
      showToast(`已拦截：${QUARANTINE_REASON_LABELS[detail.code]}`, detail.msg, 'warning');
    },
    [
      user,
      activeWorkspace,
      checkpointsBySource,
      evaluateRulesOnPoint,
      persistCheckpointBestEffort,
      appendQuarantineItems,
      showToast,
    ],
  );

  const handleInjectAnomaly = useCallback(() => {
    seqRef.current += 1;
    const seq = seqRef.current;
    const now = new Date();
    ['ecommerce', 'cloud_ops'].forEach((srcId) => {
      const spikePt = createDataPoint(srcId, now, seq, true);
      setDataBySource((prev) => {
        const hist = prev[srcId] || [];
        window.setTimeout(() => evaluateRulesOnPoint(srcId, spikePt, hist, { ignoreMinSamples: true }), 0);
        return { ...prev, [srcId]: [...hist.slice(-39), spikePt] };
      });
    });
  }, [evaluateRulesOnPoint]);

  // Deterministic drill: fires repeated breach points so users see single -> sustained merge & severity escalation
  const handleDrillSustainedEscalation = useCallback(() => {
    const targetRule =
      rules.find((r) => r.enabled && r.sourceId === 'ecommerce' && r.id === 'rule_refund_high') ||
      rules.find((r) => r.enabled && r.sourceId === 'ecommerce') ||
      rules.find((r) => r.enabled);
    if (!targetRule) {
      showToast('无可用规则', '请先启用至少一条预警规则后再运行演练。', 'warning');
      return;
    }
    const baseHistory = dataBySource[targetRule.sourceId] || [];
    const streakCount = Math.max(3, (targetRule.escalateAfterCount ?? 3) + 1);
    const createdPoints: DataRecord[] = [];
    const nowBase = Date.now();
    const breachVal =
      targetRule.mode === 'zscore'
        ? 98000
        : targetRule.operator === 'lt'
          ? Math.max(0, targetRule.threshold - 5)
          : targetRule.threshold * 2.1 + 2;

    for (let i = 0; i < streakCount; i += 1) {
      seqRef.current += 1;
      const ts = new Date(nowBase + i * 1000);
      const pt = createDataPoint(targetRule.sourceId, ts, seqRef.current, true);
      pt.region = '华东';
      pt.category = '数码3C';
      pt[targetRule.metric] = Number((breachVal + i * 0.6).toFixed(2));
      if (targetRule.sourceId === 'ecommerce') {
        const nextOrders = Math.max(95, Math.round((Number(pt.orders) || 320) * 0.58));
        const nextAov = Number(pt.avgOrderValue) || 248;
        pt.orders = nextOrders;
        pt.revenue = Math.round(nextOrders * nextAov);
        pt.conversionRate = 1.4;
        pt.refundRate = Number((targetRule.metric === 'refundRate' ? breachVal + i * 0.5 : 8.6 + i * 0.4).toFixed(2));
      }
      createdPoints.push(pt);
    }

    setDataBySource((prev) => ({
      ...prev,
      [targetRule.sourceId]: [...(prev[targetRule.sourceId] || []).slice(-(40 - streakCount)), ...createdPoints],
    }));

    // Step through state machine synchronously with virtual timestamps past cooldown so escalation triggers visibly
    let workingAlerts = [...alertsRef.current];
    const sourceName = sources.find((s) => s.id === targetRule.sourceId)?.name || targetRule.sourceId;
    createdPoints.forEach((pt, idx) => {
      const outcome = evaluateAlertRuleOnPoint({
        rule: targetRule,
        sourceName,
        point: pt,
        history: [...baseHistory, ...createdPoints.slice(0, idx)],
        activeAlerts: workingAlerts,
        streakMap: alertStreakRef.current,
        nowMs: nowBase + (idx + 1) * ((targetRule.cooldownSeconds ?? 60) * 1000 + 5000),
        ownerId: user?.uid || 'local',
        localOnly: !user || Boolean(activeWorkspace.isDefaultLocal),
        ignoreMinSamples: true,
      });
      if (outcome.kind === 'trigger_new') {
        workingAlerts = [outcome.event, ...workingAlerts].slice(0, 60);
        if (user && !activeWorkspace.isDefaultLocal && trueRole !== 'viewer') {
          void createWorkspaceAlertEvent(activeWorkspace.id, outcome.event).catch(() => undefined);
        }
      } else if (outcome.kind === 'merge_silent' || outcome.kind === 'merge_notify') {
        workingAlerts = workingAlerts.map((a) => (a.id === outcome.eventId ? { ...a, ...outcome.patch } : a));
        const merged = workingAlerts.find((a) => a.id === outcome.eventId);
        if (user && !activeWorkspace.isDefaultLocal && merged && !merged.localOnly && trueRole !== 'viewer') {
          void updateWorkspaceAlertEvent(activeWorkspace.id, outcome.eventId, outcome.patch).catch(() => undefined);
        }
      }
    });
    alertsRef.current = workingAlerts;
    setAlerts(workingAlerts);
    const drillTarget = workingAlerts.find((a) => a.ruleId === targetRule.id && a.status !== 'resolved');
    if (drillTarget) {
      setFocusedAlertId(drillTarget.id);
    }
    showToast(
      '持续升级演练已完成',
      `规则「${targetRule.name}」已连续触发 ${streakCount} 次并合并升级，请查看右侧原因定位与升级标记。`,
      'warning',
    );
  }, [rules, dataBySource, sources, user, activeWorkspace, trueRole, showToast]);

  // Deterministic drill: marks active alerts recovered via consecutive normal points
  const handleDrillAutoResolve = useCallback(() => {
    const active = alertsRef.current.filter((a) => a.status !== 'resolved');
    if (active.length === 0) {
      showToast('当前无待处理告警', '请先运行「注入测试异常」或「演练持续升级」。', 'info');
      return;
    }
    let workingAlerts = [...alertsRef.current];
    let resolvedCount = 0;
    const nowBase = Date.now();
    active.forEach((al) => {
      const rule = rules.find((r) => r.id === al.ruleId);
      if (!rule) return;
      const srcId = rule.sourceId;
      const sourceName = sources.find((s) => s.id === srcId)?.name || srcId;
      const hist = dataBySource[srcId] || [];
      const steps = Math.max(2, rule.recoveryStreak ?? 2);
      for (let i = 0; i < steps; i += 1) {
        const pt = createDataPoint(srcId, new Date(nowBase + i * 1000), seqRef.current + i + 1, false);
        pt.region = al.dimensionKey === 'region' && al.dimensionValue ? al.dimensionValue : pt.region;
        pt.category = al.dimensionKey === 'category' && al.dimensionValue ? al.dimensionValue : pt.category;
        if (rule.mode === 'threshold') {
          pt[rule.metric] = rule.operator === 'lt' ? rule.threshold + 10 : Math.max(0.1, rule.threshold * 0.4);
        }
        const outcome = evaluateAlertRuleOnPoint({
          rule: { ...rule, autoResolve: true },
          sourceName,
          point: pt,
          history: hist,
          activeAlerts: workingAlerts,
          streakMap: alertStreakRef.current,
          nowMs: nowBase + (i + 1) * 1000,
          ownerId: user?.uid || 'local',
          localOnly: !user || Boolean(activeWorkspace.isDefaultLocal),
          ignoreMinSamples: true,
        });
        if (outcome.kind === 'auto_resolve') {
          workingAlerts = workingAlerts.map((a) => (a.id === outcome.eventId ? { ...a, ...outcome.patch } : a));
          resolvedCount += 1;
          if (user && !activeWorkspace.isDefaultLocal && !al.localOnly && trueRole !== 'viewer') {
            void updateWorkspaceAlertEvent(activeWorkspace.id, outcome.eventId, outcome.patch).catch(() => undefined);
          }
        }
      }
    });
    alertsRef.current = workingAlerts;
    setAlerts(workingAlerts);
    showToast(
      resolvedCount > 0 ? '自动恢复演练完成' : '未满足恢复条件',
      resolvedCount > 0
        ? `已通过连续正常样本自动解除 ${resolvedCount} 条活跃告警。`
        : '部分活跃告警未关联启用规则，可手动点击解决。',
      'info',
    );
  }, [rules, sources, dataBySource, user, activeWorkspace, trueRole, showToast]);

  const handleLoadDeliveries = useCallback(
    (alertId: string) => {
      if (!user || activeWorkspace.isDefaultLocal) return;
      void fetchAlertDeliveries(activeWorkspace.id, alertId)
        .then((rows) => {
          if (rows.length > 0) {
            setDeliveriesByAlert((prev) => {
              const merged = new Map<string, AlertDeliveryLogRecord>();
              rows.forEach((r) => merged.set(r.deliveryId, r));
              (prev[alertId] || []).forEach((r) => {
                if (!merged.has(r.deliveryId)) merged.set(r.deliveryId, r);
              });
              return {
                ...prev,
                [alertId]: Array.from(merged.values()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
              };
            });
          }
        })
        .catch(() => undefined);
    },
    [user, activeWorkspace],
  );

  const handleRetryAlertDelivery = useCallback(
    async (alert: AlertEventRecord, simulate?: 'retry_success' | 'fail') => {
      const rule = rules.find((r) => r.id === alert.ruleId);
      const res = await dispatchAlertDelivery(
        alert,
        rule,
        simulate ? 'simulation' : 'manual_retry',
        simulate,
      );
      showToast(
        res.ok ? '通知投递成功' : '通知投递失败',
        res.ok
          ? `已完成发送（耗时 ${res.durationMs}ms，尝试 ${res.attempts} 次）。`
          : res.errorMessage || '已记录失败状态，可在抽屉内手动重试。',
        res.ok ? 'info' : 'warning',
      );
    },
    [rules, dispatchAlertDelivery, showToast],
  );

  const handleRefreshOpsMetrics = useCallback(async () => {
    if (!user) return;
    setOpsLoading(true);
    setOpsError(null);
    try {
      const snap = await fetchOpsMetrics(user);
      setOpsMetrics(snap);
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : '读取服务端运行指标失败');
    } finally {
      setOpsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (activeSection === 'ops' && user) {
      void handleRefreshOpsMetrics();
    }
  }, [activeSection, user, handleRefreshOpsMetrics]);

  const handleExportBackup = useCallback(() => {
    exportWorkspaceBackupJson({
      workspaceName: activeWorkspace.name,
      exportedAt: new Date().toISOString(),
      retentionPolicy: {
        hotSamples: '7 / 30 / 90 天',
        quarantine: '最长 30 天',
        rollups: '90 天滚动保留',
        alertsAndDeliveries: '180 天',
        auditLogs: '365 天（仅追加）',
      },
      dashboards,
      sources: sources.map(({ endpoint: _ep, ...rest }) => rest),
      alertRules: rules,
      policies,
    });
    recordAuditLog(
      'lifecycle.backup',
      'workspace',
      activeWorkspace.id,
      activeWorkspace.name,
      'success',
      `导出工作区配置快照（仪表盘 ${dashboards.length}，数据源 ${sources.length}，规则 ${rules.length}）`,
    );
    showToast('配置备份已下载', '已导出不含外部密钥的 JSON 工作区配置快照。', 'info');
  }, [activeWorkspace, dashboards, sources, rules, policies, recordAuditLog, showToast]);

  const handleRetrySync = useCallback(async () => {
    if (retryingSync) return;
    setRetryingSync(true);
    try {
      await testConnection();
      if (user && !activeWorkspace.isDefaultLocal) {
        await hydrateWorkspace(activeWorkspace, user, isPlatformAdmin);
      } else {
        setSystemHealth((prev) => ({
          mode: 'online',
          reason: 'none',
          message: '',
          lastSyncedAt: prev.lastSyncedAt || new Date().toISOString(),
        }));
      }
      showToast('已恢复连接', '工作区数据同步已恢复正常。', 'info');
    } catch (err) {
      const reason = classifyDegradeReason(err);
      setSystemHealth((prev) => ({
        mode: 'degraded',
        reason,
        message: '重试仍未连接到云端，继续保持只读缓存降级保护。',
        lastSyncedAt: prev.lastSyncedAt,
      }));
      showToast('重连暂未成功', '请检查网络状态后再次点击重试。', 'warning');
    } finally {
      setRetryingSync(false);
    }
  }, [retryingSync, user, activeWorkspace, isPlatformAdmin, hydrateWorkspace, showToast]);

  // Auth actions
  const handleSignIn = async () => {
    if (isSigningIn) return;
    setIsSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        showToast('已取消登录', '您关闭了登录弹窗，当前仍可继续使用本地演示工作台。', 'info');
      } else if (code === 'auth/popup-blocked') {
        showToast('登录弹窗被拦截', '请允许浏览器弹出窗口后再次尝试登录。', 'warning');
      } else if (code === 'auth/network-request-failed') {
        showToast('网络异常', '连接身份验证服务超时，请检查网络后重试。', 'warning');
      } else {
        console.warn('Sign-in warning:', err);
        showToast('登录未能完成', '请确认浏览器未拦截弹窗，或稍后重试。', 'warning');
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (user && !activeWorkspace.isDefaultLocal) {
      recordAuditLog('auth.logout', 'workspace', activeWorkspace.id, activeWorkspace.name, 'success', '退出登录并清空本地只读缓存');
    }
    await signOut(auth);
    clearReadOnlyCaches();
    setDashboards([DEFAULT_DASHBOARD]);
    setActiveDashboardId(DEFAULT_DASHBOARD.id);
    setSources(BUILTIN_SOURCES);
    setRules(DEFAULT_ALERT_RULES);
    setAlerts([]);
    setDeliveriesByAlert({});
    setAuditLogs([]);
    setOpsMetrics(null);
    setOpsError(null);
    setCheckpointsBySource({});
    setQuarantineItems([]);
    setRollups([]);
    seenFingerprintsRef.current = {};
    alertStreakRef.current.clear();
    setPreviewRole('viewer');
  };

  // Explicit 3-tier snapshot sync (bounded to 10 docs for quota efficiency)
  const handleSyncTieredData = async () => {
    if (!user || activeWorkspace.isDefaultLocal || tierSyncing) return;
    setTierSyncing(true);
    try {
      const canWriteAdminTier = isPlatformAdmin || trueWorkspaceRole === 'owner' || trueWorkspaceRole === 'admin';
      const count = await persistTieredRecords(
        activeWorkspace.id,
        'ecommerce',
        dataBySource.ecommerce || [],
        canWriteAdminTier,
      );
      showToast(
        '分级同步完成',
        `已将最新 ${count} 条样本物理拆分为 public / analyst${canWriteAdminTier ? ' / admin' : ''} 三档文档写入当前工作区。`,
        'info',
      );
    } catch (err) {
      console.error(err);
      showToast('分级同步受阻', '当前角色无权写入受保护的数据分级集合。', 'warning');
    } finally {
      setTierSyncing(false);
    }
  };

  // Dashboard CRUD (workspace-scoped)
  const handleCreateDashboard = (title: string, visibility: 'private' | 'team') => {
    const newDash: DashboardConfig = {
      id: sanitizeId(`dash_${Date.now()}`),
      ownerId: user?.uid || 'local',
      title,
      description: '自定义统计分析视图',
      visibility,
      widgets: [],
    };
    setDashboards((prev) => [...prev, newDash]);
    setActiveDashboardId(newDash.id);
    if (user && !activeWorkspace.isDefaultLocal) {
      void saveWorkspaceDashboard(activeWorkspace.id, newDash, true).catch((err) => console.error(err));
    }
    showToast('已创建仪表盘', `「${title}」已就绪，可添加图表组件。`, 'info');
  };

  const handleDeleteDashboard = (id: string) => {
    setDashboards((prev) => {
      const remaining = prev.filter((d) => d.id !== id);
      if (activeDashboardId === id && remaining[0]) {
        setActiveDashboardId(remaining[0].id);
      }
      return remaining;
    });
    if (user && !activeWorkspace.isDefaultLocal && !id.startsWith('default-')) {
      void removeWorkspaceDashboard(activeWorkspace.id, id).catch((err) => console.error(err));
    }
  };

  const handleUpdateWidgets = (dashboardId: string, widgets: WidgetConfig[]) => {
    const target = dashboards.find((d) => d.id === dashboardId);
    if (!target) return;

    if (target.isDefaultLocal && user && !activeWorkspace.isDefaultLocal) {
      const forked: DashboardConfig = {
        ...target,
        id: sanitizeId(`dash_${Date.now()}`),
        ownerId: user.uid,
        title: `${target.title}（副本）`,
        isDefaultLocal: false,
        widgets,
      };
      setDashboards((prev) => [...prev, forked]);
      setActiveDashboardId(forked.id);
      void saveWorkspaceDashboard(activeWorkspace.id, forked, true).catch((err) => console.error(err));
      showToast('已保存工作区副本', '默认模板不可覆盖，已保存至当前工作区。', 'info');
      return;
    }

    const updated = { ...target, widgets };
    setDashboards((prev) => prev.map((d) => (d.id === dashboardId ? updated : d)));
    if (user && !activeWorkspace.isDefaultLocal && !target.isDefaultLocal) {
      void saveWorkspaceDashboard(activeWorkspace.id, updated, false).catch((err) => console.error(err));
    }
  };

  const handleSaveWidget = (widget: WidgetConfig) => {
    const dash = dashboards.find((d) => d.id === activeDashboardId) || dashboards[0];
    if (!dash) return;
    const exists = dash.widgets.some((w) => w.id === widget.id);
    const nextWidgets = exists
      ? dash.widgets.map((w) => (w.id === widget.id ? widget : w))
      : [...dash.widgets, widget];
    handleUpdateWidgets(dash.id, nextWidgets);
  };

  // Data Sources CRUD (workspace-scoped)
  const handleAddSource = (
    source: DataSourceConfig,
    records?: DataRecord[],
    fields?: FieldDefinition[],
    meta?: { dedupedCount: number; quarantined: QuarantineItemRecord[] },
  ) => {
    setSources((prev) => [...prev, source]);
    if (records && fields) {
      setDataBySource((prev) => ({ ...prev, [source.id]: records }));
      setFieldsBySource((prev) => ({ ...prev, [source.id]: fields }));
      setSelectedExplorerSource(source.id);
    }
    if (meta && meta.quarantined.length > 0) {
      appendQuarantineItems(meta.quarantined);
    }
    persistCheckpointBestEffort({
      sourceId: source.id,
      cursor: '',
      lastSuccessAt: records && records.length > 0 ? new Date().toISOString() : undefined,
      consecutiveFailures: 0,
      acceptedCount: records?.length || 0,
      dedupedCount: meta?.dedupedCount || 0,
      quarantinedCount: meta?.quarantined.length || 0,
    });
    if (user && !activeWorkspace.isDefaultLocal) {
      void createWorkspaceDataSource(activeWorkspace.id, { ...source, ownerId: user.uid }).catch((err) =>
        console.error(err),
      );
    }
    recordAuditLog('source.create', 'source', source.id, source.name, 'success', `接入数据源（类型 ${source.type}）`);
    showToast(
      '数据源已接入',
      meta
        ? `「${source.name}」有效 ${records?.length || 0} 条，去重 ${meta.dedupedCount} 条，隔离 ${meta.quarantined.length} 条。`
        : `「${source.name}」已添加到当前工作区。`,
      meta && meta.quarantined.length > 0 ? 'warning' : 'info',
    );
  };

  const handleReplayQuarantineItem = (item: QuarantineItemRecord) => {
    try {
      const parsed = JSON.parse(item.rawPreview) as Record<string, unknown>;
      const now = new Date();
      const repaired: DataRecord = {
        id: sanitizeId(`rp_${now.getTime()}_${item.itemId.slice(-6)}`),
        timestamp: now.toISOString(),
        label: formatClockTime(now),
        region: typeof parsed.region === 'string' && parsed.region ? parsed.region : '华东',
        category: typeof parsed.category === 'string' && parsed.category ? parsed.category : '修正重放',
        value: Number.isFinite(Number(parsed.value)) ? Math.abs(Number(parsed.value)) : 100,
        latency: Number.isFinite(Number(parsed.latency)) ? Math.abs(Number(parsed.latency)) : 60,
        isAnomaly: false,
        idempotencyKey: `replay_${item.itemId}`,
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      };
      setDataBySource((prev) => ({
        ...prev,
        [item.sourceId]: [...(prev[item.sourceId] || []).slice(-99), repaired],
      }));
      setFieldsBySource((prev) => ({
        ...prev,
        [item.sourceId]: prev[item.sourceId] || [
          { key: 'value', label: '事件指标值', unit: '', isNumeric: true, color: '#2563EB' },
          { key: 'latency', label: '处理耗时', unit: 'ms', isNumeric: true, color: '#D97706' },
        ],
      }));
      setQuarantineItems((prev) =>
        prev.map((q) => (q.itemId === item.itemId ? { ...q, status: 'replayed' } : q)),
      );
      if (user && !activeWorkspace.isDefaultLocal && !item.localOnly && trueRole !== 'viewer') {
        void updateQuarantineStatus(activeWorkspace.id, item.itemId, 'replayed').catch((err) =>
          console.warn(err),
        );
      }
      showToast('已修正并重放', `隔离记录已修复时间戳与数值边界，并注入「${item.sourceName}」。`, 'info');
    } catch {
      showToast('重放失败', '原始载荷片段无法解析为 JSON，建议直接丢弃。', 'warning');
    }
  };

  const handleDismissQuarantineItem = (item: QuarantineItemRecord) => {
    setQuarantineItems((prev) =>
      prev.map((q) => (q.itemId === item.itemId ? { ...q, status: 'dismissed' } : q)),
    );
    if (user && !activeWorkspace.isDefaultLocal && !item.localOnly && trueRole !== 'viewer') {
      void updateQuarantineStatus(activeWorkspace.id, item.itemId, 'dismissed').catch((err) =>
        console.warn(err),
      );
    }
  };

  const handleDeleteQuarantineItem = (item: QuarantineItemRecord) => {
    setQuarantineItems((prev) => prev.filter((q) => q.itemId !== item.itemId));
    if (user && !activeWorkspace.isDefaultLocal && !item.localOnly && trueRole === 'admin') {
      void deleteQuarantineItem(activeWorkspace.id, item.itemId).catch((err) => console.warn(err));
    }
  };

  const handleClearResolvedQuarantine = () => {
    const resolved = quarantineItems.filter((q) => q.status !== 'pending');
    setQuarantineItems((prev) => prev.filter((q) => q.status === 'pending'));
    if (user && !activeWorkspace.isDefaultLocal && trueRole === 'admin') {
      resolved
        .filter((q) => !q.localOnly)
        .slice(0, 20)
        .forEach((q) => {
          void deleteQuarantineItem(activeWorkspace.id, q.itemId).catch((err) => console.warn(err));
        });
    }
    showToast('已清理', `已移除 ${resolved.length} 条已处置隔离记录。`, 'info');
  };

  const handleGenerateRollups = (sourceId: string, granularity: 'minute' | 'hour') => {
    const records = scopedDataBySource[sourceId] || [];
    const fields = fieldsBySource[sourceId] || [];
    const computed = computePublicRollups(sourceId, records, fields, granularity, 90);
    if (computed.length === 0) {
      showToast('无可聚合指标', '当前数据源没有公开数值字段或样本为空。', 'warning');
      return;
    }
    setRollups((prev) => {
      const map = new Map<string, MetricRollupRecord>();
      computed.forEach((b) => map.set(b.bucketId, b));
      prev.forEach((b) => {
        if (!map.has(b.bucketId)) map.set(b.bucketId, b);
      });
      return Array.from(map.values())
        .sort((a, b) => (a.bucketKey < b.bucketKey ? 1 : -1))
        .slice(0, 60);
    });
    if (user && !activeWorkspace.isDefaultLocal && trueRole !== 'viewer') {
      void saveWorkspaceRollups(activeWorkspace.id, computed).catch((err) => console.warn(err));
    }
    showToast(
      '聚合桶已更新',
      `已生成 ${computed.length} 个${granularity === 'hour' ? '小时' : '分钟'}级公开聚合桶（已过滤全部敏感字段）。`,
      'info',
    );
  };

  const handleCleanupExpired = async () => {
    if (cleaningUp) return;
    setCleaningUp(true);
    try {
      const nowMs = Date.now();
      let localRemoved = 0;
      setQuarantineItems((prev) => {
        const next = prev.filter((q) => !q.expiresAt || Date.parse(q.expiresAt) > nowMs);
        localRemoved += prev.length - next.length;
        return next;
      });
      setRollups((prev) => {
        const next = prev.filter((r) => !r.expiresAt || Date.parse(r.expiresAt) > nowMs);
        localRemoved += prev.length - next.length;
        return next;
      });
      let cloudRemoved = 0;
      if (user && !activeWorkspace.isDefaultLocal && trueRole !== 'viewer') {
        const res = await cleanupExpiredWorkspaceRecords(
          activeWorkspace.id,
          sources.map((s) => s.id),
          isPlatformAdmin || trueRole === 'admin',
        );
        cloudRemoved = res.deletedCount;
      }
      showToast(
        '保留周期清理完成',
        `已扫描并清理过期记录：云端 ${cloudRemoved} 条，本地缓存 ${localRemoved} 条。`,
        'info',
      );
      recordAuditLog(
        'lifecycle.cleanup',
        'workspace',
        activeWorkspace.id,
        activeWorkspace.name,
        'success',
        `清理过期记录：云端 ${cloudRemoved} 条，本地 ${localRemoved} 条`,
      );
    } catch (err) {
      console.warn(err);
      showToast('清理未完全成功', '部分集合权限不足或暂未创建索引，请稍后再试。', 'warning');
      recordAuditLog('lifecycle.cleanup', 'workspace', activeWorkspace.id, activeWorkspace.name, 'failed', '清理过程中出现异常');
    } finally {
      setCleaningUp(false);
    }
  };

  const handleToggleSourceStatus = (source: DataSourceConfig) => {
    const next: DataSourceConfig = {
      ...source,
      status: source.status === 'active' ? 'paused' : 'active',
    };
    setSources((prev) => prev.map((s) => (s.id === source.id ? next : s)));
    if (user && !activeWorkspace.isDefaultLocal && !source.isBuiltin) {
      void updateWorkspaceDataSource(activeWorkspace.id, next).catch((err) => console.error(err));
    }
    recordAuditLog('source.update', 'source', source.id, source.name, 'success', `切换状态为 ${next.status}`);
  };

  const handleDeleteSource = (sourceId: string) => {
    const target = sources.find((s) => s.id === sourceId);
    setSources((prev) => prev.filter((s) => s.id !== sourceId));
    if (selectedExplorerSource === sourceId) setSelectedExplorerSource('ecommerce');
    if (user && !activeWorkspace.isDefaultLocal) {
      void removeWorkspaceDataSource(activeWorkspace.id, sourceId).catch((err) => console.error(err));
    }
    recordAuditLog('source.delete', 'source', sourceId, target?.name || sourceId, 'success', '删除数据源配置');
  };

  const handleCheckDbHealth = useCallback(
    async (source: DataSourceConfig): Promise<DbHealthCheckResult | null> => {
      if (source.type !== 'postgres' && source.type !== 'mysql') return null;
      if (!user) {
        showToast('需要登录', '数据库连接健康检查须通过服务端身份校验，请先登录账号。', 'warning');
        return null;
      }
      if (!source.dbHost || !source.dbName || !source.dbUser || !source.secretRef) {
        showToast('配置不完整', '请确认主机、数据库名、用户名与密钥引用名均已填写。', 'warning');
        return null;
      }
      try {
        const result = await checkDbSourceHealthOnServer(user, {
          dialect: source.type,
          dbHost: source.dbHost,
          dbPort: source.dbPort || (source.type === 'postgres' ? 5432 : 3306),
          dbName: source.dbName,
          dbUser: source.dbUser,
          secretRef: source.secretRef,
          dbSslMode: source.dbSslMode === 'verify-ca' ? 'verify-ca' : 'verify-full',
          dbCaRef: source.dbCaRef,
          dbTimeoutMs: source.dbTimeoutMs || 5000,
          dbMaxRows: source.dbMaxRows || 100,
        });
        const updated: DataSourceConfig = {
          ...source,
          lastHealthStatus: result.status,
          lastHealthCheckedAt: result.checkedAt,
          lastHealthLatencyMs: result.latencyMs,
          lastHealthMessage: result.message.slice(0, 240),
        };
        setSources((prev) => prev.map((s) => (s.id === source.id ? updated : s)));
        if (!activeWorkspace.isDefaultLocal && !source.isBuiltin) {
          void updateWorkspaceDataSource(activeWorkspace.id, updated).catch((err) => console.error(err));
        }
        recordAuditLog(
          'source.update',
          'source',
          source.id,
          source.name,
          result.ok ? 'success' : 'failed',
          `数据库健康检查：${result.status}（${result.latencyMs}ms）`,
        );
        showToast(
          result.status === 'healthy' ? '连接健康' : result.status === 'degraded' ? '连接存在警示' : '连接异常',
          result.message,
          result.status === 'healthy' ? 'info' : 'warning',
        );
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '数据库连接健康检查失败';
        showToast('体检未完成', msg, 'warning');
        return null;
      }
    },
    [user, activeWorkspace, recordAuditLog, showToast],
  );

  const handlePreviewDbSource = useCallback(
    async (source: DataSourceConfig, querySql?: string): Promise<DbPreviewResult> => {
      if (source.type !== 'postgres' && source.type !== 'mysql') {
        throw new Error('仅 PostgreSQL 或 MySQL 数据源支持 SQL 抽样预览');
      }
      if (!user) {
        throw new Error('请先登录后再执行数据库只读抽样预览');
      }
      if (!source.dbHost || !source.dbName || !source.dbUser || !source.secretRef) {
        throw new Error('数据库连接参数不完整，请重新检查配置');
      }
      const res = await previewDbSourceOnServer(user, {
        dialect: source.type,
        dbHost: source.dbHost,
        dbPort: source.dbPort || (source.type === 'postgres' ? 5432 : 3306),
        dbName: source.dbName,
        dbUser: source.dbUser,
        secretRef: source.secretRef,
        dbSslMode: source.dbSslMode === 'verify-ca' ? 'verify-ca' : 'verify-full',
        dbCaRef: source.dbCaRef,
        dbTimeoutMs: source.dbTimeoutMs || 5000,
        dbMaxRows: source.dbMaxRows || 100,
        querySql: querySql || source.dbQueryTemplate,
      });
      recordAuditLog(
        'source.update',
        'source',
        source.id,
        source.name,
        'success',
        `手动只读抽样预览返回 ${res.rowCount} 行（${res.durationMs}ms）`,
      );
      return res;
    },
    [user, recordAuditLog],
  );

  // Alert Rules & Alert Events CRUD (workspace-scoped)
  const handleAddRule = (rule: AlertRuleConfig) => {
    const bound = { ...rule, ownerId: user?.uid || 'local' };
    setRules((prev) => [...prev, bound]);
    if (user && !activeWorkspace.isDefaultLocal) {
      void saveWorkspaceAlertRule(activeWorkspace.id, bound, true).catch((err) => console.error(err));
    }
    recordAuditLog('alert.rule_change', 'alertRule', rule.id, rule.name, 'success', `新建规则（维度 ${rule.dimensionKey || 'none'}）`);
    showToast('规则已创建', `已启用「${rule.name}」异常检测。`, 'info');
  };

  const handleToggleRule = (rule: AlertRuleConfig) => {
    const next = { ...rule, enabled: !rule.enabled };
    setRules((prev) => prev.map((r) => (r.id === rule.id ? next : r)));
    if (user && !activeWorkspace.isDefaultLocal && rule.ownerId === user.uid) {
      void saveWorkspaceAlertRule(activeWorkspace.id, next, false).catch((err) => console.error(err));
    }
    recordAuditLog('alert.rule_change', 'alertRule', rule.id, rule.name, 'success', next.enabled ? '启用规则' : '暂停规则');
  };

  const handleDeleteRule = (ruleId: string) => {
    const target = rules.find((r) => r.id === ruleId);
    setRules((prev) => prev.filter((r) => r.id !== ruleId));
    if (user && !activeWorkspace.isDefaultLocal && target?.ownerId === user.uid) {
      void removeWorkspaceAlertRule(activeWorkspace.id, ruleId).catch((err) => console.error(err));
    }
    recordAuditLog('alert.rule_change', 'alertRule', ruleId, target?.name || ruleId, 'success', '删除规则');
  };

  const handleUpdateAlertStatus = (alertId: string, status: AlertStatus) => {
    const target = alerts.find((a) => a.id === alertId);
    const iso = new Date().toISOString();
    const handlerName = userProfile?.displayName || user?.email || '本地演示用户';
    const handlerUid = user?.uid || 'local';
    setAlerts((prev) =>
      prev.map((a) =>
        a.id === alertId
          ? {
              ...a,
              status,
              handledBy: handlerUid,
              handledByName: handlerName,
              handledAt: iso,
              ...(status === 'resolved' ? { resolvedAt: iso, autoResolved: false } : {}),
              updatedAt: iso,
            }
          : a,
      ),
    );
    if (user && !activeWorkspace.isDefaultLocal && target && !target.localOnly) {
      void updateWorkspaceAlertStatus(activeWorkspace.id, alertId, status, {
        uid: handlerUid,
        name: handlerName,
      }).catch((err) => console.error(err));
    }
    recordAuditLog(
      'alert.handle',
      'alert',
      alertId,
      target?.ruleName || alertId,
      'success',
      `人工将告警状态变更为 ${status === 'acknowledged' ? '已知晓' : status === 'resolved' ? '已解决' : '待处理'}`,
    );
  };

  const handleAcknowledgeAll = () => {
    alerts
      .filter((a) => a.status === 'open')
      .forEach((a) => handleUpdateAlertStatus(a.id, 'acknowledged'));
  };

  const handleDiagnoseAlert = useCallback(
    async (
      alert: AlertEventRecord,
      attribution: RootCauseAttribution,
      records: DataRecord[],
      fields: FieldDefinition[],
    ): Promise<AiRootCauseDiagnosis> => {
      if (!user) {
        throw new Error('请先登录后再发起 AI 根因诊断');
      }
      if (!canManageAlerts) {
        throw new Error('当前角色仅支持查看历史诊断结论，无权触发或保存新诊断');
      }
      const actorName = userProfile?.displayName || user.email || '分析师';
      const payload = buildDiagnosisRequestPayload({
        alert,
        attribution,
        records,
        fields,
        maskedFields,
      });
      const diagnosis = await diagnoseAlertRootCauseOnServer(user, {
        ...payload,
        actorName,
        workspaceId: activeWorkspace.isDefaultLocal ? undefined : activeWorkspace.id,
      });
      const iso = new Date().toISOString();
      setAlerts((prev) =>
        prev.map((a) =>
          a.id === alert.id
            ? {
                ...a,
                aiDiagnosis: diagnosis,
                updatedAt: iso,
              }
            : a,
        ),
      );
      if (!activeWorkspace.isDefaultLocal && !alert.localOnly) {
        await updateWorkspaceAlertEvent(activeWorkspace.id, alert.id, {
          aiDiagnosis: diagnosis,
        }).catch((err) => {
          console.error('[aiDiagnosis] persist failed:', err);
          showToast(
            '诊断已生成但未落库',
            '结论已在当前视图展示，同步至云端告警记录失败，请检查网络或权限。',
            'warning',
          );
        });
      }
      showToast('AI 根因诊断已完成', `已生成并关联至「${alert.ruleName}」。`, 'info');
      return diagnosis;
    },
    [user, canManageAlerts, userProfile, maskedFields, activeWorkspace, showToast],
  );

  // Workspace RBAC Policy & Member CRUD
  const handleUpdatePolicy = (policy: RolePolicyConfig) => {
    setPolicies((prev) => ({ ...prev, [policy.role]: policy }));
    if (user && !activeWorkspace.isDefaultLocal && (isPlatformAdmin || trueRole === 'admin')) {
      void saveWorkspaceRolePolicy(activeWorkspace.id, policy, user.uid).catch((err) =>
        console.error(err),
      );
    }
    recordAuditLog(
      'permission.update',
      'policy',
      policy.role,
      ROLE_LABELS[policy.role],
      'success',
      `更新角色策略（导出=${policy.canExport ? '开' : '关'}，脱敏字段=${policy.maskedFields.length}）`,
    );
  };

  const handleAddMember = async (member: {
    userId: string;
    email: string;
    displayName: string;
    department: string;
    role: Exclude<WorkspaceRole, 'owner'>;
    canExport: boolean;
  }) => {
    if (!user || activeWorkspace.isDefaultLocal) return;
    try {
      await addWorkspaceMember(activeWorkspace.id, activeWorkspace.name, member, user.uid);
      setWorkspaceMembers((prev) => [
        ...prev,
        {
          ...member,
          grantedBy: user.uid,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);
      recordAuditLog('permission.update', 'member', member.userId, member.displayName, 'success', `添加成员并授予「${WORKSPACE_ROLE_LABELS[member.role]}」`);
      showToast('已添加成员', `${member.displayName} 已加入「${activeWorkspace.name}」。`, 'info');
    } catch (err) {
      console.error(err);
      showToast('添加失败', '请确认成员 UID 有效且您具备对应管理权限。', 'warning');
    }
  };

  const handleUpdateMember = (
    uid: string,
    role: Exclude<WorkspaceRole, 'owner'>,
    canExportFlag: boolean,
    department: string,
    displayName: string,
  ) => {
    setWorkspaceMembers((prev) =>
      prev.map((m) => (m.userId === uid ? { ...m, role, canExport: canExportFlag } : m)),
    );
    if (user && !activeWorkspace.isDefaultLocal && (isPlatformAdmin || trueRole === 'admin')) {
      void updateWorkspaceMember(
        activeWorkspace.id,
        uid,
        role,
        canExportFlag,
        department,
        displayName,
      ).catch((err) => console.error(err));
      recordAuditLog('permission.update', 'member', uid, displayName, 'success', `调整角色为「${WORKSPACE_ROLE_LABELS[role]}」`);
      showToast(
        '已更新成员权限',
        `${displayName} 当前工作区角色为「${WORKSPACE_ROLE_LABELS[role]}」。`,
        'info',
      );
    }
  };

  const handleRemoveMember = (uid: string, displayName: string) => {
    if (!user || activeWorkspace.isDefaultLocal) return;
    void removeWorkspaceMember(activeWorkspace.id, uid)
      .then(() => {
        setWorkspaceMembers((prev) => prev.filter((m) => m.userId !== uid));
        recordAuditLog('permission.update', 'member', uid, displayName, 'success', '移除工作区成员');
        showToast('已移除成员', `${displayName} 已即时失去当前工作区全部访问权限。`, 'info');
      })
      .catch((err) => {
        console.error(err);
        showToast('移除失败', '当前权限不足或无法移除工作区所有者。', 'warning');
      });
  };

  const openAlertsCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        openAlertsCount={openAlertsCount}
        userProfile={userProfile}
        workspaces={workspaces}
        activeWorkspaceId={activeWorkspace.id}
        onSelectWorkspace={(id) => void handleSelectWorkspace(id)}
        onCreateWorkspace={(name, desc) => void handleCreateWorkspace(name, desc)}
        isAuthReady={authReady}
        isSigningIn={isSigningIn}
        isSignedIn={Boolean(user)}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="lg:pl-60 min-h-screen flex flex-col">
        <TopBar
          activeSection={activeSection}
          openAlertsCount={openAlertsCount}
          canExport={canExport}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenAlerts={() => setAlertsDrawerOpen(true)}
          onOpenExport={() => setExportOpen(true)}
        />

        <SystemHealthBanner
          health={systemHealth}
          retrying={retryingSync}
          onRetry={() => void handleRetrySync()}
        />

        <main className="flex-1 px-4 sm:px-6 py-6 max-w-[1440px] w-full mx-auto">
          {activeSection === 'dashboard' && (
            <DashboardView
              dashboards={dashboards}
              activeDashboardId={activeDashboardId}
              onSelectDashboard={setActiveDashboardId}
              onCreateDashboard={handleCreateDashboard}
              onDeleteDashboard={handleDeleteDashboard}
              onUpdateWidgets={handleUpdateWidgets}
              onOpenAddWidget={() => {
                setEditingWidget(null);
                setWidgetModalOpen(true);
              }}
              onEditWidget={(widget) => {
                setEditingWidget(widget);
                setWidgetModalOpen(true);
              }}
              canEditDashboard={canCreateDashboard}
              isSignedIn={Boolean(user)}
              sources={visibleSources}
              restrictedSourceIds={sources
                .filter((src) => !visibleSources.some((v) => v.id === src.id))
                .map((src) => src.id)}
              dataBySource={scopedDataBySource}
              fieldsBySource={fieldsBySource}
              maskedFields={maskedFields}
              isStreaming={isStreaming}
              onToggleStream={() => setIsStreaming((prev) => !prev)}
              streamIntervalMs={streamIntervalMs}
              onChangeInterval={setStreamIntervalMs}
              onInjectAnomaly={handleInjectAnomaly}
              openAlertsCount={openAlertsCount}
              chartTheme={chartTheme}
              onChangeChartTheme={handleChangeChartTheme}
              firstChartContainerRef={(el) => {
                chartElRef.current = el;
              }}
            />
          )}

          {activeSection === 'explorer' && (
            <ExplorerView
              sources={visibleSources}
              selectedSourceId={selectedExplorerSource}
              onSelectSource={setSelectedExplorerSource}
              dataBySource={scopedDataBySource}
              fieldsBySource={fieldsBySource}
              maskedFields={maskedFields}
              chartTheme={chartTheme}
              onChangeChartTheme={handleChangeChartTheme}
              chartContainerRef={(el) => {
                chartElRef.current = el;
              }}
            />
          )}

          {activeSection === 'sources' && (
            <DataSourcesView
              sources={visibleSources}
              dataBySource={scopedDataBySource}
              checkpointsBySource={checkpointsBySource}
              quarantineItems={quarantineItems}
              rollups={rollups}
              canManageSources={canManageSources}
              isSignedIn={Boolean(user)}
              isEnvWhitelistedAdmin={Boolean(serverSession?.isEnvWhitelistedAdmin)}
              hasEnvWhitelist={Boolean(serverSession?.hasEnvWhitelist)}
              currentUserId={user?.uid || 'local'}
              onAddSource={handleAddSource}
              onToggleSourceStatus={handleToggleSourceStatus}
              onDeleteSource={handleDeleteSource}
              onInspectSource={(srcId) => {
                setSelectedExplorerSource(srcId);
                setActiveSection('explorer');
              }}
              onSyncRestSource={(src, force) => void handleSyncRestSource(src, false, force)}
              onTestWebhookEvent={(src, scenario) => void handleTestWebhookEvent(src, scenario)}
              onCheckDbHealth={handleCheckDbHealth}
              onPreviewDbSource={handlePreviewDbSource}
              onReplayQuarantineItem={handleReplayQuarantineItem}
              onDismissQuarantineItem={handleDismissQuarantineItem}
              onDeleteQuarantineItem={handleDeleteQuarantineItem}
              onClearResolvedQuarantine={handleClearResolvedQuarantine}
              onGenerateRollups={handleGenerateRollups}
              onCleanupExpired={() => void handleCleanupExpired()}
              cleaningUp={cleaningUp}
            />
          )}

          {activeSection === 'alerts' && (
            <AlertsView
              rules={rules}
              alerts={alerts}
              sources={visibleSources}
              dataBySource={scopedDataBySource}
              fieldsBySource={fieldsBySource}
              maskedFields={maskedFields}
              deliveriesByAlert={deliveriesByAlert}
              onLoadDeliveries={handleLoadDeliveries}
              onRetryDelivery={(al, sim) => void handleRetryAlertDelivery(al, sim)}
              onDiagnoseAlert={handleDiagnoseAlert}
              isSignedIn={Boolean(user)}
              isEnvWhitelistedAdmin={Boolean(serverSession?.isEnvWhitelistedAdmin)}
              hasEnvWhitelist={Boolean(serverSession?.hasEnvWhitelist)}
              canManageAlerts={canManageAlerts}
              currentUserId={user?.uid || 'local'}
              focusedAlertId={focusedAlertId}
              onClearFocusedAlert={() => setFocusedAlertId(null)}
              onAddRule={handleAddRule}
              onToggleRule={handleToggleRule}
              onDeleteRule={handleDeleteRule}
              onUpdateAlertStatus={handleUpdateAlertStatus}
              onInjectAnomaly={handleInjectAnomaly}
              onDrillSustainedEscalation={handleDrillSustainedEscalation}
              onDrillAutoResolve={handleDrillAutoResolve}
            />
          )}

          {activeSection === 'ops' && (
            <OpsCenterView
              workspaceName={activeWorkspace.name}
              isSignedIn={Boolean(user)}
              isAdmin={isPlatformAdmin || trueRole === 'admin'}
              opsMetrics={opsMetrics}
              opsLoading={opsLoading}
              opsError={opsError}
              onRefreshOpsMetrics={() => void handleRefreshOpsMetrics()}
              auditLogs={auditLogs}
              alerts={alerts}
              checkpointsBySource={checkpointsBySource}
              quarantineItems={quarantineItems}
              onExportBackup={handleExportBackup}
              onCleanupExpired={() => void handleCleanupExpired()}
              cleaningUp={cleaningUp}
            />
          )}

          {activeSection === 'permissions' && (
            <PermissionsView
              workspace={activeWorkspace}
              trueRole={trueRole}
              trueWorkspaceRole={trueWorkspaceRole}
              effectiveRole={effectiveRole}
              isSignedIn={Boolean(user)}
              isPlatformAdmin={isPlatformAdmin}
              serverSession={serverSession}
              policies={policies}
              onUpdatePolicy={handleUpdatePolicy}
              members={workspaceMembers}
              platformUsers={platformUsers}
              onAddMember={(m) => void handleAddMember(m)}
              onUpdateMember={handleUpdateMember}
              onRemoveMember={handleRemoveMember}
              onSyncTieredData={() => void handleSyncTieredData()}
              tierSyncing={tierSyncing}
              previewRole={previewRole}
              onChangePreviewRole={handleChangePreviewRole}
            />
          )}
        </main>
      </div>

      {/* Modals & Drawers */}
      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        user={user}
        sources={visibleSources}
        selectedSourceId={selectedExplorerSource}
        onChangeSource={setSelectedExplorerSource}
        records={scopedDataBySource[selectedExplorerSource] || []}
        fields={fieldsBySource[selectedExplorerSource] || []}
        maskedFields={maskedFields}
        canExport={canExport}
        roleLabel={ROLE_LABELS[effectiveRole]}
        requestedTier={activeTier}
        workspaceId={activeWorkspace.isDefaultLocal ? undefined : activeWorkspace.id}
        chartContainerRef={chartElRef.current}
        onExported={(format, srcName, detail) =>
          recordAuditLog(
            'data.export',
            'source',
            selectedExplorerSource,
            srcName,
            'success',
            `${detail || '导出数据'} · 格式 ${format.toUpperCase()}`,
          )
        }
      />

      <AlertDrawer
        open={alertsDrawerOpen}
        onClose={() => setAlertsDrawerOpen(false)}
        alerts={alerts}
        onUpdateStatus={handleUpdateAlertStatus}
        onAcknowledgeAll={handleAcknowledgeAll}
        onGoToRules={() => setActiveSection('alerts')}
        onInspectAlert={(alertId) => {
          setFocusedAlertId(alertId);
          setActiveSection('alerts');
        }}
      />

      <WidgetModal
        open={widgetModalOpen}
        onClose={() => {
          setWidgetModalOpen(false);
          setEditingWidget(null);
        }}
        onSave={handleSaveWidget}
        editingWidget={editingWidget}
        sources={visibleSources}
        fieldsBySource={fieldsBySource}
      />

      {/* Toast notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 max-w-sm w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg p-4 flex items-start gap-3"
        >
          <AlertTriangle
            className={`w-4 h-4 shrink-0 mt-0.5 ${
              toast.severity === 'critical'
                ? 'text-red-600 dark:text-red-400'
                : toast.severity === 'warning'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-blue-600 dark:text-blue-400'
            }`}
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{toast.title}</p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">{toast.message}</p>
            {toast.severity !== 'info' && (
              <button
                type="button"
                onClick={() => {
                  setToast(null);
                  setAlertsDrawerOpen(true);
                }}
                className="mt-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 cursor-pointer"
              >
                查看详情
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="关闭提示"
            className="text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
