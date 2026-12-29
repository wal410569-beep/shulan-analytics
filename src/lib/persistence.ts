import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  Timestamp,
  type DocumentData,
} from 'firebase/firestore';
import {
  ADMIN_ONLY_FIELDS,
  ANALYST_ONLY_FIELDS,
  type AlertDeliveryLogRecord,
  type AlertDeliveryMode,
  type AlertDeliveryStatus,
  type AlertDimensionKey,
  type AlertEventRecord,
  type AlertIncidentType,
  type AlertRuleConfig,
  type AuditAction,
  type AuditLogRecord,
  type AuditOutcome,
  type AuthHeaderType,
  type DashboardConfig,
  type DataRecord,
  type DataSourceConfig,
  type IngestionCheckpointRecord,
  type MetricRollupRecord,
  type QuarantineItemRecord,
  type QuarantineReasonCode,
  type QuarantineStatus,
  type RetentionDays,
  type RolePolicyConfig,
  type UserProfileRecord,
  type UserRole,
  type WorkspaceMemberRecord,
  type WorkspaceRole,
  type WorkspaceSummary,
} from '../types';
import { DEFAULT_POLICIES } from './datasets';
import { db, handleFirestoreError, OperationType } from './firebase';
import { sanitizeId } from './stats';
import { redactSensitivePreview } from './ingestion';
import { normalizeAiDiagnosisResult } from './aiDiagnosis';
import { clampInt } from './format.ts';

const PUBLIC_NUMERIC_KEYS = [
  'orders',
  'conversionRate',
  'refundRate',
  'qps',
  'latencyP99',
  'errorRate',
  'cpuPct',
  'memoryPct',
  'dau',
  'newSignups',
  'retentionRate',
  'churnRate',
] as const;

const ANALYST_NUMERIC_KEYS = ['revenue', 'avgOrderValue', 'arpu'] as const;

function tsToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  return typeof val === 'string' ? val : new Date().toISOString();
}

function mapUserProfile(data: DocumentData): UserProfileRecord {
  return {
    userId: String(data.userId ?? ''),
    email: String(data.email ?? ''),
    displayName: String(data.displayName ?? ''),
    department: String(data.department ?? ''),
    role: (data.role as UserRole) || 'viewer',
    canExport: Boolean(data.canExport),
    defaultWorkspaceId: typeof data.defaultWorkspaceId === 'string' ? data.defaultWorkspaceId : undefined,
    createdAt: tsToIso(data.createdAt),
    updatedAt: tsToIso(data.updatedAt),
  };
}

function mapMember(data: DocumentData): WorkspaceMemberRecord {
  return {
    userId: String(data.userId ?? ''),
    email: String(data.email ?? ''),
    displayName: String(data.displayName ?? ''),
    department: String(data.department ?? ''),
    role: (data.role as WorkspaceRole) || 'viewer',
    canExport: Boolean(data.canExport),
    grantedBy: String(data.grantedBy ?? ''),
    createdAt: tsToIso(data.createdAt),
    updatedAt: tsToIso(data.updatedAt),
  };
}

function mapDashboard(id: string, data: DocumentData): DashboardConfig {
  return {
    id,
    ownerId: String(data.ownerId ?? ''),
    title: String(data.title ?? ''),
    description: String(data.description ?? ''),
    visibility: data.visibility === 'team' ? 'team' : 'private',
    widgets: Array.isArray(data.widgets) ? (data.widgets as DashboardConfig['widgets']) : [],
    createdAt: tsToIso(data.createdAt),
    updatedAt: tsToIso(data.updatedAt),
  };
}

function mapDataSource(id: string, data: DocumentData): DataSourceConfig {
  const rawRetention = Number(data.retentionDays);
  const retentionDays: RetentionDays =
    rawRetention === 7 || rawRetention === 90 ? rawRetention : 30;
  const authHeaderType: AuthHeaderType =
    data.authHeaderType === 'bearer' || data.authHeaderType === 'apiKey'
      ? data.authHeaderType
      : 'none';
  const dbSslMode =
    data.dbSslMode === 'verify-ca' || data.dbSslMode === 'verify-full'
      ? data.dbSslMode
      : undefined;
  const lastHealthStatus =
    data.lastHealthStatus === 'healthy' ||
    data.lastHealthStatus === 'degraded' ||
    data.lastHealthStatus === 'error' ||
    data.lastHealthStatus === 'untested'
      ? data.lastHealthStatus
      : undefined;
  return {
    id,
    ownerId: String(data.ownerId ?? ''),
    name: String(data.name ?? ''),
    type: (data.type as DataSourceConfig['type']) || 'rest',
    endpoint: String(data.endpoint ?? ''),
    accessLevel: (data.accessLevel as DataSourceConfig['accessLevel']) || 'public',
    refreshSeconds: Number(data.refreshSeconds ?? 10),
    status: (data.status as DataSourceConfig['status']) || 'active',
    description: String(data.description ?? ''),
    sampleFields: Array.isArray(data.sampleFields)
      ? (data.sampleFields as string[]).slice(0, 20)
      : [],
    secretRef: typeof data.secretRef === 'string' && data.secretRef ? data.secretRef : undefined,
    authHeaderType,
    retentionDays,
    dbHost: typeof data.dbHost === 'string' && data.dbHost ? data.dbHost : undefined,
    dbPort: typeof data.dbPort === 'number' && Number.isFinite(data.dbPort) ? data.dbPort : undefined,
    dbName: typeof data.dbName === 'string' && data.dbName ? data.dbName : undefined,
    dbUser: typeof data.dbUser === 'string' && data.dbUser ? data.dbUser : undefined,
    dbSslMode,
    dbCaRef: typeof data.dbCaRef === 'string' && data.dbCaRef ? data.dbCaRef : undefined,
    dbQueryTemplate:
      typeof data.dbQueryTemplate === 'string' && data.dbQueryTemplate ? data.dbQueryTemplate : undefined,
    dbTimeoutMs:
      typeof data.dbTimeoutMs === 'number' && Number.isFinite(data.dbTimeoutMs)
        ? data.dbTimeoutMs
        : undefined,
    dbMaxRows:
      typeof data.dbMaxRows === 'number' && Number.isFinite(data.dbMaxRows)
        ? data.dbMaxRows
        : undefined,
    dbReadOnlyEnforced:
      typeof data.dbReadOnlyEnforced === 'boolean' ? data.dbReadOnlyEnforced : undefined,
    lastHealthStatus,
    lastHealthCheckedAt:
      typeof data.lastHealthCheckedAt === 'string' && data.lastHealthCheckedAt
        ? data.lastHealthCheckedAt
        : undefined,
    lastHealthLatencyMs:
      typeof data.lastHealthLatencyMs === 'number' && Number.isFinite(data.lastHealthLatencyMs)
        ? data.lastHealthLatencyMs
        : undefined,
    lastHealthMessage:
      typeof data.lastHealthMessage === 'string' && data.lastHealthMessage
        ? data.lastHealthMessage
        : undefined,
    createdAt: tsToIso(data.createdAt),
    updatedAt: tsToIso(data.updatedAt),
  };
}

function buildDashboardFields(dashboard: DashboardConfig) {
  return {
    title: dashboard.title.slice(0, 80) || '仪表盘',
    description: dashboard.description.slice(0, 300),
    visibility: dashboard.visibility,
    widgets: dashboard.widgets.slice(0, 20).map((w) => ({
      id: sanitizeId(w.id),
      title: w.title.slice(0, 80),
      chartType: w.chartType,
      sourceId: sanitizeId(w.sourceId),
      xField: w.xField.slice(0, 60),
      yFields: w.yFields.slice(0, 6),
      colSpan: w.colSpan === 2 ? 2 : 1,
      showAnomalyMarkers: Boolean(w.showAnomalyMarkers),
    })),
    updatedAt: serverTimestamp(),
  };
}

function buildDataSourceFields(source: DataSourceConfig) {
  const safeSecretRef = source.secretRef
    ? source.secretRef.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 40)
    : '';
  const safeCaRef = source.dbCaRef
    ? source.dbCaRef.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 40)
    : '';
  const retentionDays: RetentionDays =
    source.retentionDays === 7 || source.retentionDays === 90 ? source.retentionDays : 30;
  const authHeaderType: AuthHeaderType =
    source.authHeaderType === 'bearer' || source.authHeaderType === 'apiKey'
      ? source.authHeaderType
      : 'none';
  const isDb = source.type === 'postgres' || source.type === 'mysql';
  return {
    name: source.name.slice(0, 80),
    type: source.type,
    endpoint: source.endpoint.slice(0, 500),
    accessLevel: source.accessLevel,
    refreshSeconds: clampInt(source.refreshSeconds, 0, 86400),
    status: source.status,
    description: source.description.slice(0, 300),
    sampleFields: source.sampleFields.slice(0, 20).map((s) => String(s).slice(0, 60)),
    ...(safeSecretRef ? { secretRef: safeSecretRef } : {}),
    authHeaderType,
    retentionDays,
    ...(isDb
      ? {
          ...(source.dbHost ? { dbHost: source.dbHost.trim().slice(0, 253) } : {}),
          ...(typeof source.dbPort === 'number' && Number.isFinite(source.dbPort)
            ? { dbPort: clampInt(source.dbPort, 1, 65535) }
            : {}),
          ...(source.dbName ? { dbName: source.dbName.trim().slice(0, 128) } : {}),
          ...(source.dbUser ? { dbUser: source.dbUser.trim().slice(0, 128) } : {}),
          dbSslMode: source.dbSslMode === 'verify-ca' ? 'verify-ca' : 'verify-full',
          ...(safeCaRef ? { dbCaRef: safeCaRef } : {}),
          ...(source.dbQueryTemplate ? { dbQueryTemplate: source.dbQueryTemplate.slice(0, 2000) } : {}),
          dbTimeoutMs: clampInt(source.dbTimeoutMs ?? 5000, 1000, 15000),
          dbMaxRows: clampInt(source.dbMaxRows ?? 100, 1, 500),
          dbReadOnlyEnforced: true,
          lastHealthStatus:
            source.lastHealthStatus === 'healthy' ||
            source.lastHealthStatus === 'degraded' ||
            source.lastHealthStatus === 'error'
              ? source.lastHealthStatus
              : 'untested',
          ...(source.lastHealthCheckedAt
            ? { lastHealthCheckedAt: source.lastHealthCheckedAt.slice(0, 40) }
            : {}),
          ...(typeof source.lastHealthLatencyMs === 'number' && Number.isFinite(source.lastHealthLatencyMs)
            ? { lastHealthLatencyMs: clampInt(source.lastHealthLatencyMs, 0, 120000) }
            : {}),
          ...(source.lastHealthMessage
            ? { lastHealthMessage: source.lastHealthMessage.slice(0, 240) }
            : {}),
        }
      : {}),
    updatedAt: serverTimestamp(),
  };
}

// ---------------------------------------------------------------------------
// User Profile & Platform Admins
// ---------------------------------------------------------------------------

export async function ensureUserProfile(
  uid: string,
  email: string,
  displayName: string,
  emailVerified: boolean,
  isEnvWhitelistedAdmin = false,
): Promise<UserProfileRecord> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return mapUserProfile(snap.data());

    const isBootstrapAdmin = Boolean(emailVerified && isEnvWhitelistedAdmin);
    const role: UserRole = isBootstrapAdmin ? 'admin' : 'viewer';
    const canExport = isBootstrapAdmin;
    const safeName = (displayName || email.split('@')[0] || '用户').slice(0, 80);
    const department = isBootstrapAdmin ? '数据平台部' : '业务观察组';

    await setDoc(ref, {
      userId: uid,
      email: email.slice(0, 200),
      displayName: safeName,
      department,
      role,
      canExport,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const now = new Date().toISOString();
    return {
      userId: uid,
      email,
      displayName: safeName,
      department,
      role,
      canExport,
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchAllUsersForAdmin(): Promise<UserProfileRecord[]> {
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    return snap.docs.map((d) => mapUserProfile(d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// ---------------------------------------------------------------------------
// Workspaces & Master Gate Membership
// ---------------------------------------------------------------------------

export async function fetchUserWorkspaces(
  uid: string,
  isPlatformAdmin: boolean,
): Promise<WorkspaceSummary[]> {
  const path = `users/${uid}/workspaceRefs`;
  try {
    const refsSnap = await getDocs(query(collection(db, 'users', uid, 'workspaceRefs'), limit(25)));
    const map = new Map<string, WorkspaceSummary>();

    await Promise.all(
      refsSnap.docs.map(async (refDoc) => {
        const refData = refDoc.data();
        const wsId = sanitizeId(refDoc.id);
        try {
          const wsSnap = await getDoc(doc(db, 'workspaces', wsId));
          if (!wsSnap.exists()) return;
          const wsData = wsSnap.data();
          const memberSnap = await getDoc(doc(db, 'workspaces', wsId, 'members', uid));
          const role: WorkspaceRole = memberSnap.exists()
            ? ((memberSnap.data().role as WorkspaceRole) || 'viewer')
            : ((refData.role as WorkspaceRole) || 'viewer');
          map.set(wsId, {
            id: wsId,
            ownerId: String(wsData.ownerId ?? ''),
            name: String(wsData.name ?? refData.name ?? '工作区'),
            description: String(wsData.description ?? ''),
            role,
            createdAt: tsToIso(wsData.createdAt),
            updatedAt: tsToIso(wsData.updatedAt),
          });
        } catch {
          // Membership revoked; skip inaccessible workspace silently
        }
      }),
    );

    if (isPlatformAdmin) {
      const adminSnap = await getDocs(query(collection(db, 'workspaces'), limit(30)));
      adminSnap.docs.forEach((d) => {
        if (!map.has(d.id)) {
          const data = d.data();
          map.set(d.id, {
            id: d.id,
            ownerId: String(data.ownerId ?? ''),
            name: String(data.name ?? '工作区'),
            description: String(data.description ?? ''),
            role: 'admin',
            createdAt: tsToIso(data.createdAt),
            updatedAt: tsToIso(data.updatedAt),
          });
        }
      });
    }

    return Array.from(map.values());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createWorkspaceAtomic(
  owner: UserProfileRecord,
  name: string,
  description: string,
  customId?: string,
): Promise<WorkspaceSummary> {
  const wsId = sanitizeId(customId || `ws_${Date.now()}_${owner.userId.slice(0, 6)}`);
  const safeName = name.trim().slice(0, 80) || '新建工作区';
  const safeDesc = description.trim().slice(0, 300);
  const path = `workspaces/${wsId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'workspaces', wsId), {
      ownerId: owner.userId,
      name: safeName,
      description: safeDesc,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'workspaces', wsId, 'members', owner.userId), {
      userId: owner.userId,
      email: owner.email.slice(0, 200),
      displayName: owner.displayName.slice(0, 80),
      department: owner.department.slice(0, 60),
      role: 'owner',
      canExport: true,
      grantedBy: owner.userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', owner.userId, 'workspaceRefs', wsId), {
      workspaceId: wsId,
      name: safeName,
      role: 'owner',
      joinedAt: serverTimestamp(),
    });
    await batch.commit();

    // Seed workspace default policies (best-effort after Master Gate member exists)
    await Promise.all(
      (['analyst', 'viewer'] as const).map((role) =>
        setDoc(doc(db, 'workspaces', wsId, 'policies', role), {
          ownerId: owner.userId,
          role,
          canExport: DEFAULT_POLICIES[role].canExport,
          canCreateDashboard: DEFAULT_POLICIES[role].canCreateDashboard,
          canManageSources: DEFAULT_POLICIES[role].canManageSources,
          canManageAlerts: DEFAULT_POLICIES[role].canManageAlerts,
          maskedFields: DEFAULT_POLICIES[role].maskedFields,
          updatedAt: serverTimestamp(),
        }),
      ),
    );

    if (!owner.defaultWorkspaceId) {
      await updateDoc(doc(db, 'users', owner.userId), {
        defaultWorkspaceId: wsId,
        updatedAt: serverTimestamp(),
      });
    }

    const now = new Date().toISOString();
    return {
      id: wsId,
      ownerId: owner.userId,
      name: safeName,
      description: safeDesc,
      role: 'owner',
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchWorkspaceMemberSelf(
  workspaceId: string,
  uid: string,
): Promise<WorkspaceMemberRecord | null> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/members/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'workspaces', safeWs, 'members', uid));
    return snap.exists() ? mapMember(snap.data()) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchWorkspaceMembers(workspaceId: string): Promise<WorkspaceMemberRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/members`;
  try {
    const snap = await getDocs(query(collection(db, 'workspaces', safeWs, 'members'), limit(50)));
    return snap.docs.map((d) => mapMember(d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addWorkspaceMember(
  workspaceId: string,
  workspaceName: string,
  member: {
    userId: string;
    email: string;
    displayName: string;
    department: string;
    role: Exclude<WorkspaceRole, 'owner'>;
    canExport: boolean;
  },
  actorUid: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeUid = sanitizeId(member.userId);
  const path = `workspaces/${safeWs}/members/${safeUid}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'workspaces', safeWs, 'members', safeUid), {
      userId: safeUid,
      email: member.email.slice(0, 200),
      displayName: member.displayName.slice(0, 80),
      department: member.department.slice(0, 60),
      role: member.role,
      canExport: member.canExport,
      grantedBy: sanitizeId(actorUid),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', safeUid, 'workspaceRefs', safeWs), {
      workspaceId: safeWs,
      name: workspaceName.slice(0, 80),
      role: member.role,
      joinedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateWorkspaceMember(
  workspaceId: string,
  targetUid: string,
  role: Exclude<WorkspaceRole, 'owner'>,
  canExport: boolean,
  department: string,
  displayName: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeUid = sanitizeId(targetUid);
  const path = `workspaces/${safeWs}/members/${safeUid}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'workspaces', safeWs, 'members', safeUid), {
      role,
      canExport,
      department: department.slice(0, 60),
      displayName: displayName.slice(0, 80),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', safeUid, 'workspaceRefs', safeWs), { role });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeWorkspaceMember(
  workspaceId: string,
  targetUid: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeUid = sanitizeId(targetUid);
  const path = `workspaces/${safeWs}/members/${safeUid}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'workspaces', safeWs, 'members', safeUid));
    batch.delete(doc(db, 'users', safeUid, 'workspaceRefs', safeWs));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// 3-Tier Physically Split Dataset Records (public / analyst / admin)
// ---------------------------------------------------------------------------

export async function persistTieredRecords(
  workspaceId: string,
  sourceId: string,
  records: DataRecord[],
  canWriteAdminTier: boolean,
  retentionDays: RetentionDays = 30,
): Promise<number> {
  const safeWs = sanitizeId(workspaceId);
  const safeSrc = sanitizeId(sourceId);
  const slice = records.slice(-25);
  const path = `workspaces/${safeWs}/datasets/${safeSrc}`;
  const defaultExpiry = Timestamp.fromDate(new Date(Date.now() + retentionDays * 86_400_000));

  try {
    const batch = writeBatch(db);
    slice.forEach((rec) => {
      const recordId = sanitizeId(rec.id);
      const parsedExp = rec.expiresAt ? Date.parse(rec.expiresAt) : NaN;
      const expiresAtTs = Number.isNaN(parsedExp) ? defaultExpiry : Timestamp.fromDate(new Date(parsedExp));
      const idemp = rec.idempotencyKey ? String(rec.idempotencyKey).slice(0, 120) : recordId;

      const publicDoc: Record<string, unknown> = {
        recordId,
        sourceId: safeSrc,
        timestamp: String(rec.timestamp).slice(0, 64),
        label: String(rec.label).slice(0, 40),
        region: String(rec.region ?? '').slice(0, 40),
        category: String(rec.category ?? '').slice(0, 60),
        isAnomaly: Boolean(rec.isAnomaly),
        idempotencyKey: idemp,
        expiresAt: expiresAtTs,
        createdAt: serverTimestamp(),
      };
      if (rec.anomalyMetric) {
        publicDoc.anomalyMetric = String(rec.anomalyMetric).slice(0, 60);
      }
      PUBLIC_NUMERIC_KEYS.forEach((key) => {
        const val = rec[key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          publicDoc[key] = val;
        }
      });
      batch.set(doc(db, 'workspaces', safeWs, 'datasets', safeSrc, 'public', recordId), publicDoc);

      const analystDoc: Record<string, unknown> = {
        recordId,
        sourceId: safeSrc,
        timestamp: String(rec.timestamp).slice(0, 64),
        label: String(rec.label).slice(0, 40),
        idempotencyKey: idemp,
        expiresAt: expiresAtTs,
        createdAt: serverTimestamp(),
      };
      let hasAnalystData = false;
      ANALYST_NUMERIC_KEYS.forEach((key) => {
        const val = rec[key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          analystDoc[key] = val;
          hasAnalystData = true;
        }
      });
      if (hasAnalystData) {
        batch.set(doc(db, 'workspaces', safeWs, 'datasets', safeSrc, 'analyst', recordId), analystDoc);
      }

      if (canWriteAdminTier && typeof rec.customerTag === 'string' && rec.customerTag.length > 0) {
        batch.set(doc(db, 'workspaces', safeWs, 'datasets', safeSrc, 'admin', recordId), {
          recordId,
          sourceId: safeSrc,
          timestamp: String(rec.timestamp).slice(0, 64),
          label: String(rec.label).slice(0, 40),
          customerTag: rec.customerTag.slice(0, 80),
          idempotencyKey: idemp,
          expiresAt: expiresAtTs,
          createdAt: serverTimestamp(),
        });
      }
    });
    await batch.commit();
    return slice.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchTieredDataset(
  workspaceId: string,
  sourceId: string,
  wsRole: WorkspaceRole,
  isPlatformAdmin: boolean,
): Promise<DataRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const safeSrc = sanitizeId(sourceId);
  const basePath = `workspaces/${safeWs}/datasets/${safeSrc}`;
  const canReadAnalyst = isPlatformAdmin || wsRole === 'owner' || wsRole === 'admin' || wsRole === 'analyst';
  const canReadAdmin = isPlatformAdmin || wsRole === 'owner' || wsRole === 'admin';

  try {
    const publicSnap = await getDocs(
      query(
        collection(db, 'workspaces', safeWs, 'datasets', safeSrc, 'public'),
        orderBy('timestamp', 'desc'),
        limit(40),
      ),
    );
    const merged = new Map<string, DataRecord>();
    publicSnap.docs.forEach((d) => {
      const data = d.data();
      const rec: DataRecord = {
        id: String(data.recordId ?? d.id),
        timestamp: String(data.timestamp ?? ''),
        label: String(data.label ?? ''),
        region: String(data.region ?? ''),
        category: String(data.category ?? ''),
        isAnomaly: Boolean(data.isAnomaly),
        anomalyMetric: typeof data.anomalyMetric === 'string' ? data.anomalyMetric : undefined,
      };
      PUBLIC_NUMERIC_KEYS.forEach((k) => {
        if (typeof data[k] === 'number') rec[k] = data[k] as number;
      });
      merged.set(rec.id, rec);
    });

    if (canReadAnalyst && merged.size > 0) {
      const analystSnap = await getDocs(
        query(
          collection(db, 'workspaces', safeWs, 'datasets', safeSrc, 'analyst'),
          orderBy('timestamp', 'desc'),
          limit(40),
        ),
      );
      analystSnap.docs.forEach((d) => {
        const data = d.data();
        const existing = merged.get(String(data.recordId ?? d.id));
        if (!existing) return;
        ANALYST_NUMERIC_KEYS.forEach((k) => {
          if (typeof data[k] === 'number') existing[k] = data[k] as number;
        });
      });
    }

    if (canReadAdmin && merged.size > 0) {
      const adminSnap = await getDocs(
        query(
          collection(db, 'workspaces', safeWs, 'datasets', safeSrc, 'admin'),
          orderBy('timestamp', 'desc'),
          limit(40),
        ),
      );
      adminSnap.docs.forEach((d) => {
        const data = d.data();
        const existing = merged.get(String(data.recordId ?? d.id));
        if (!existing) return;
        if (typeof data.customerTag === 'string') existing.customerTag = data.customerTag;
      });
    }

    return Array.from(merged.values()).sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, basePath);
  }
}

// ---------------------------------------------------------------------------
// Workspace-Scoped Dashboards, Sources, Alerts & Policies
// ---------------------------------------------------------------------------

export async function fetchWorkspaceDashboards(
  workspaceId: string,
  uid: string,
  isWsAdmin: boolean,
): Promise<DashboardConfig[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/dashboards`;
  try {
    const map = new Map<string, DashboardConfig>();
    const snaps = isWsAdmin
      ? [await getDocs(query(collection(db, path), limit(30)))]
      : await Promise.all([
          getDocs(query(collection(db, path), where('ownerId', '==', uid), limit(25))),
          getDocs(query(collection(db, path), where('visibility', '==', 'team'), limit(25))),
        ]);
    snaps.forEach((snap) => snap.docs.forEach((d) => map.set(d.id, mapDashboard(d.id, d.data()))));
    return Array.from(map.values());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveWorkspaceDashboard(
  workspaceId: string,
  dashboard: DashboardConfig,
  isNew: boolean,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(dashboard.id);
  const path = `workspaces/${safeWs}/dashboards/${safeId}`;
  try {
    const ref = doc(db, 'workspaces', safeWs, 'dashboards', safeId);
    const fields = buildDashboardFields(dashboard);
    if (isNew) {
      await setDoc(ref, { ...fields, ownerId: dashboard.ownerId, createdAt: serverTimestamp() });
    } else {
      await updateDoc(ref, fields);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function removeWorkspaceDashboard(
  workspaceId: string,
  dashboardId: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(dashboardId);
  try {
    await deleteDoc(doc(db, 'workspaces', safeWs, 'dashboards', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `workspaces/${safeWs}/dashboards/${safeId}`);
  }
}

export async function fetchWorkspaceDataSources(
  workspaceId: string,
  uid: string,
  wsRole: WorkspaceRole,
  isPlatformAdmin: boolean,
): Promise<DataSourceConfig[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/dataSources`;
  const isWsAdmin = isPlatformAdmin || wsRole === 'owner' || wsRole === 'admin';
  try {
    const map = new Map<string, DataSourceConfig>();
    const snaps = isWsAdmin
      ? [await getDocs(query(collection(db, path), limit(40)))]
      : await Promise.all([
          getDocs(query(collection(db, path), where('ownerId', '==', uid), limit(25))),
          getDocs(query(collection(db, path), where('accessLevel', '==', 'public'), limit(25))),
          ...(wsRole === 'analyst'
            ? [getDocs(query(collection(db, path), where('accessLevel', '==', 'analyst'), limit(25)))]
            : []),
        ]);
    snaps.forEach((snap) => snap.docs.forEach((d) => map.set(d.id, mapDataSource(d.id, d.data()))));
    return Array.from(map.values());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createWorkspaceDataSource(
  workspaceId: string,
  source: DataSourceConfig,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(source.id);
  try {
    await setDoc(doc(db, 'workspaces', safeWs, 'dataSources', safeId), {
      ownerId: source.ownerId,
      ...buildDataSourceFields(source),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${safeWs}/dataSources/${safeId}`);
  }
}

export async function updateWorkspaceDataSource(
  workspaceId: string,
  source: DataSourceConfig,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(source.id);
  try {
    await updateDoc(doc(db, 'workspaces', safeWs, 'dataSources', safeId), buildDataSourceFields(source));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${safeWs}/dataSources/${safeId}`);
  }
}

export async function removeWorkspaceDataSource(
  workspaceId: string,
  sourceId: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(sourceId);
  try {
    await deleteDoc(doc(db, 'workspaces', safeWs, 'dataSources', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `workspaces/${safeWs}/dataSources/${safeId}`);
  }
}

export async function fetchWorkspaceAlertRules(
  workspaceId: string,
  uid: string,
  isWsAdmin: boolean,
): Promise<AlertRuleConfig[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/alertRules`;
  try {
    const q = isWsAdmin
      ? query(collection(db, path), limit(50))
      : query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? ''),
        name: String(data.name ?? ''),
        sourceId: String(data.sourceId ?? ''),
        metric: String(data.metric ?? ''),
        mode: data.mode === 'zscore' ? 'zscore' : 'threshold',
        operator: data.operator === 'lt' ? 'lt' : 'gt',
        threshold: Number(data.threshold ?? 0),
        severity: (data.severity as AlertRuleConfig['severity']) || 'warning',
        enabled: Boolean(data.enabled),
        notifyWebhook: Boolean(data.notifyWebhook),
        minSamples: typeof data.minSamples === 'number' ? data.minSamples : undefined,
        consecutiveRequired:
          typeof data.consecutiveRequired === 'number' ? data.consecutiveRequired : undefined,
        cooldownSeconds:
          typeof data.cooldownSeconds === 'number' ? data.cooldownSeconds : undefined,
        dimensionKey:
          data.dimensionKey === 'region' || data.dimensionKey === 'category'
            ? data.dimensionKey
            : 'none',
        escalateAfterCount:
          typeof data.escalateAfterCount === 'number' ? data.escalateAfterCount : undefined,
        autoResolve: typeof data.autoResolve === 'boolean' ? data.autoResolve : true,
        recoveryStreak:
          typeof data.recoveryStreak === 'number' ? data.recoveryStreak : undefined,
        webhookUrl: typeof data.webhookUrl === 'string' && data.webhookUrl ? data.webhookUrl : undefined,
        webhookSecretRef:
          typeof data.webhookSecretRef === 'string' && data.webhookSecretRef
            ? data.webhookSecretRef
            : undefined,
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveWorkspaceAlertRule(
  workspaceId: string,
  rule: AlertRuleConfig,
  isNew: boolean,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(rule.id);
  const path = `workspaces/${safeWs}/alertRules/${safeId}`;
  const safeSecretRef = rule.webhookSecretRef
    ? rule.webhookSecretRef.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 40)
    : '';
  const safeWebhookUrl =
    rule.webhookUrl && /^https?:\/\//i.test(rule.webhookUrl.trim())
      ? rule.webhookUrl.trim().slice(0, 500)
      : '';
  const fields: Record<string, unknown> = {
    name: rule.name.slice(0, 80),
    sourceId: sanitizeId(rule.sourceId),
    metric: rule.metric.slice(0, 60),
    mode: rule.mode,
    operator: rule.operator,
    threshold: Number(rule.threshold),
    severity: rule.severity,
    enabled: rule.enabled,
    notifyWebhook: rule.notifyWebhook,
    minSamples: clampInt(rule.minSamples ?? 5, 1, 500),
    consecutiveRequired: clampInt(rule.consecutiveRequired ?? 2, 1, 20),
    cooldownSeconds: clampInt(rule.cooldownSeconds ?? 60, 0, 86400),
    dimensionKey: rule.dimensionKey || 'none',
    escalateAfterCount: clampInt(rule.escalateAfterCount ?? 3, 0, 100),
    autoResolve: rule.autoResolve ?? true,
    recoveryStreak: clampInt(rule.recoveryStreak ?? 2, 1, 20),
    ...(safeWebhookUrl ? { webhookUrl: safeWebhookUrl } : {}),
    ...(safeSecretRef ? { webhookSecretRef: safeSecretRef } : {}),
    updatedAt: serverTimestamp(),
  };
  try {
    const ref = doc(db, 'workspaces', safeWs, 'alertRules', safeId);
    if (isNew) {
      await setDoc(ref, { ...fields, ownerId: rule.ownerId, createdAt: serverTimestamp() });
    } else {
      await updateDoc(ref, fields);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function removeWorkspaceAlertRule(
  workspaceId: string,
  ruleId: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(ruleId);
  try {
    await deleteDoc(doc(db, 'workspaces', safeWs, 'alertRules', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `workspaces/${safeWs}/alertRules/${safeId}`);
  }
}

export async function fetchWorkspaceAlerts(
  workspaceId: string,
  _uid: string,
  _isWsAdmin: boolean,
): Promise<AlertEventRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/alerts`;
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const dimensionKey: AlertDimensionKey =
          data.dimensionKey === 'region' || data.dimensionKey === 'category'
            ? data.dimensionKey
            : 'none';
        const incidentType: AlertIncidentType =
          data.incidentType === 'sustained' ? 'sustained' : 'single';
        const deliveryStatus: AlertDeliveryStatus =
          data.deliveryStatus === 'sent' ||
          data.deliveryStatus === 'failed' ||
          data.deliveryStatus === 'pending'
            ? data.deliveryStatus
            : 'skipped';
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? ''),
          ruleId: String(data.ruleId ?? ''),
          ruleName: String(data.ruleName ?? ''),
          sourceId: typeof data.sourceId === 'string' && data.sourceId ? data.sourceId : undefined,
          sourceName: String(data.sourceName ?? ''),
          metric: String(data.metric ?? ''),
          actualValue: Number(data.actualValue ?? 0),
          thresholdValue: Number(data.thresholdValue ?? 0),
          severity: (data.severity as AlertEventRecord['severity']) || 'warning',
          originalSeverity: (data.originalSeverity as AlertEventRecord['severity']) || undefined,
          status: (data.status as AlertEventRecord['status']) || 'open',
          message: String(data.message ?? ''),
          dimensionKey,
          dimensionValue: typeof data.dimensionValue === 'string' ? data.dimensionValue : 'ALL',
          dedupeKey: typeof data.dedupeKey === 'string' ? data.dedupeKey : undefined,
          incidentType,
          occurrenceCount: typeof data.occurrenceCount === 'number' ? data.occurrenceCount : 1,
          firstTriggeredAt:
            typeof data.firstTriggeredAt === 'string' && data.firstTriggeredAt
              ? data.firstTriggeredAt
              : tsToIso(data.createdAt),
          lastTriggeredAt:
            typeof data.lastTriggeredAt === 'string' && data.lastTriggeredAt
              ? data.lastTriggeredAt
              : tsToIso(data.updatedAt),
          escalated: Boolean(data.escalated),
          handledBy: typeof data.handledBy === 'string' ? data.handledBy : undefined,
          handledByName: typeof data.handledByName === 'string' ? data.handledByName : undefined,
          handledAt: typeof data.handledAt === 'string' ? data.handledAt : undefined,
          resolvedAt: typeof data.resolvedAt === 'string' ? data.resolvedAt : undefined,
          autoResolved: Boolean(data.autoResolved),
          deliveryStatus,
          deliveryAttempts: typeof data.deliveryAttempts === 'number' ? data.deliveryAttempts : 0,
          lastDeliveryError:
            typeof data.lastDeliveryError === 'string' && data.lastDeliveryError
              ? data.lastDeliveryError
              : undefined,
          lastDeliveryAt: typeof data.lastDeliveryAt === 'string' ? data.lastDeliveryAt : undefined,
          aiDiagnosis:
            data.aiDiagnosis && typeof data.aiDiagnosis === 'object'
              ? normalizeAiDiagnosisResult(data.aiDiagnosis, {
                  sampleCount: Number((data.aiDiagnosis as Record<string, unknown>).sampleCount ?? 0),
                  generatedAt: String((data.aiDiagnosis as Record<string, unknown>).generatedAt ?? tsToIso(data.updatedAt)),
                  generatedBy: String((data.aiDiagnosis as Record<string, unknown>).generatedBy ?? 'system'),
                  generatedByName: String((data.aiDiagnosis as Record<string, unknown>).generatedByName ?? '成员'),
                }) ?? undefined
              : undefined,
          ruleMode:
            data.ruleMode === 'zscore' || data.ruleMode === 'threshold'
              ? data.ruleMode
              : undefined,
          triggerOperator:
            data.triggerOperator === 'gt' || data.triggerOperator === 'lt'
              ? data.triggerOperator
              : undefined,
          triggerBaselineMean:
            typeof data.triggerBaselineMean === 'number' && Number.isFinite(data.triggerBaselineMean)
              ? data.triggerBaselineMean
              : undefined,
          triggerBaselineStdDev:
            typeof data.triggerBaselineStdDev === 'number' && Number.isFinite(data.triggerBaselineStdDev)
              ? data.triggerBaselineStdDev
              : undefined,
          triggerSampleCount:
            typeof data.triggerSampleCount === 'number' && Number.isFinite(data.triggerSampleCount)
              ? data.triggerSampleCount
              : undefined,
          triggerZScore:
            typeof data.triggerZScore === 'number' && Number.isFinite(data.triggerZScore)
              ? data.triggerZScore
              : undefined,
          triggerCooldownSeconds:
            typeof data.triggerCooldownSeconds === 'number' && Number.isFinite(data.triggerCooldownSeconds)
              ? data.triggerCooldownSeconds
              : undefined,
          createdAt: tsToIso(data.createdAt),
          updatedAt: tsToIso(data.updatedAt),
        };
      })
      .sort((a, b) => ((a.lastTriggeredAt || a.createdAt) < (b.lastTriggeredAt || b.createdAt) ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createWorkspaceAlertEvent(
  workspaceId: string,
  event: AlertEventRecord,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(event.id);
  const payload: Record<string, unknown> = {
    ownerId: event.ownerId,
    ruleId: sanitizeId(event.ruleId),
    ruleName: event.ruleName.slice(0, 80),
    sourceName: event.sourceName.slice(0, 80),
    metric: event.metric.slice(0, 60),
    actualValue: Number(event.actualValue),
    thresholdValue: Number(event.thresholdValue),
    severity: event.severity,
    originalSeverity: event.originalSeverity || event.severity,
    status: 'open',
    message: event.message.slice(0, 300),
    dimensionKey: event.dimensionKey || 'none',
    dimensionValue: (event.dimensionValue || 'ALL').slice(0, 80),
    dedupeKey: (event.dedupeKey || `${sanitizeId(event.ruleId)}::none::ALL`).slice(0, 200),
    incidentType: event.incidentType || 'single',
    occurrenceCount: Math.max(1, Math.round(event.occurrenceCount ?? 1)),
    firstTriggeredAt: (event.firstTriggeredAt || event.createdAt).slice(0, 64),
    lastTriggeredAt: (event.lastTriggeredAt || event.createdAt).slice(0, 64),
    escalated: Boolean(event.escalated),
    autoResolved: Boolean(event.autoResolved),
    deliveryStatus: event.deliveryStatus || 'skipped',
    deliveryAttempts: Math.max(0, Math.round(event.deliveryAttempts ?? 0)),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (event.sourceId) payload.sourceId = sanitizeId(event.sourceId);
  if (event.ruleMode === 'zscore' || event.ruleMode === 'threshold') {
    payload.ruleMode = event.ruleMode;
  }
  if (event.triggerOperator === 'gt' || event.triggerOperator === 'lt') {
    payload.triggerOperator = event.triggerOperator;
  }
  if (typeof event.triggerBaselineMean === 'number' && Number.isFinite(event.triggerBaselineMean)) {
    payload.triggerBaselineMean = event.triggerBaselineMean;
  }
  if (typeof event.triggerBaselineStdDev === 'number' && Number.isFinite(event.triggerBaselineStdDev)) {
    payload.triggerBaselineStdDev = event.triggerBaselineStdDev;
  }
  if (typeof event.triggerSampleCount === 'number' && Number.isFinite(event.triggerSampleCount)) {
    payload.triggerSampleCount = Math.max(0, Math.round(event.triggerSampleCount));
  }
  if (typeof event.triggerZScore === 'number' && Number.isFinite(event.triggerZScore)) {
    payload.triggerZScore = event.triggerZScore;
  }
  if (typeof event.triggerCooldownSeconds === 'number' && Number.isFinite(event.triggerCooldownSeconds)) {
    payload.triggerCooldownSeconds = Math.max(0, Math.round(event.triggerCooldownSeconds));
  }
  try {
    await setDoc(doc(db, 'workspaces', safeWs, 'alerts', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `workspaces/${safeWs}/alerts/${safeId}`);
  }
}

export async function updateWorkspaceAlertEvent(
  workspaceId: string,
  alertId: string,
  patch: Partial<AlertEventRecord>,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(alertId);
  const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.status) allowed.status = patch.status;
  if (typeof patch.actualValue === 'number' && Number.isFinite(patch.actualValue)) {
    allowed.actualValue = patch.actualValue;
  }
  if (patch.severity) allowed.severity = patch.severity;
  if (patch.originalSeverity) allowed.originalSeverity = patch.originalSeverity;
  if (typeof patch.message === 'string' && patch.message.trim()) {
    allowed.message = patch.message.slice(0, 300);
  }
  if (patch.incidentType) allowed.incidentType = patch.incidentType;
  if (typeof patch.occurrenceCount === 'number' && Number.isFinite(patch.occurrenceCount)) {
    allowed.occurrenceCount = Math.max(1, Math.round(patch.occurrenceCount));
  }
  if (typeof patch.lastTriggeredAt === 'string') {
    allowed.lastTriggeredAt = patch.lastTriggeredAt.slice(0, 64);
  }
  if (typeof patch.escalated === 'boolean') allowed.escalated = patch.escalated;
  if (typeof patch.handledBy === 'string') allowed.handledBy = patch.handledBy.slice(0, 128);
  if (typeof patch.handledByName === 'string') allowed.handledByName = patch.handledByName.slice(0, 80);
  if (typeof patch.handledAt === 'string') allowed.handledAt = patch.handledAt.slice(0, 64);
  if (typeof patch.resolvedAt === 'string') allowed.resolvedAt = patch.resolvedAt.slice(0, 64);
  if (typeof patch.autoResolved === 'boolean') allowed.autoResolved = patch.autoResolved;
  if (patch.deliveryStatus) allowed.deliveryStatus = patch.deliveryStatus;
  if (typeof patch.deliveryAttempts === 'number' && Number.isFinite(patch.deliveryAttempts)) {
    allowed.deliveryAttempts = Math.max(0, Math.round(patch.deliveryAttempts));
  }
  if (typeof patch.lastDeliveryError === 'string') {
    allowed.lastDeliveryError = patch.lastDeliveryError.slice(0, 300);
  }
  if (typeof patch.lastDeliveryAt === 'string') {
    allowed.lastDeliveryAt = patch.lastDeliveryAt.slice(0, 64);
  }
  if (patch.aiDiagnosis) {
    const normalized = normalizeAiDiagnosisResult(patch.aiDiagnosis, {
      sampleCount: patch.aiDiagnosis.sampleCount,
      generatedAt: patch.aiDiagnosis.generatedAt,
      generatedBy: patch.aiDiagnosis.generatedBy,
      generatedByName: patch.aiDiagnosis.generatedByName,
    });
    if (normalized) {
      allowed.aiDiagnosis = normalized;
    }
  }
  if (patch.ruleMode === 'zscore' || patch.ruleMode === 'threshold') {
    allowed.ruleMode = patch.ruleMode;
  }
  if (patch.triggerOperator === 'gt' || patch.triggerOperator === 'lt') {
    allowed.triggerOperator = patch.triggerOperator;
  }
  if (typeof patch.triggerBaselineMean === 'number' && Number.isFinite(patch.triggerBaselineMean)) {
    allowed.triggerBaselineMean = patch.triggerBaselineMean;
  }
  if (typeof patch.triggerBaselineStdDev === 'number' && Number.isFinite(patch.triggerBaselineStdDev)) {
    allowed.triggerBaselineStdDev = patch.triggerBaselineStdDev;
  }
  if (typeof patch.triggerSampleCount === 'number' && Number.isFinite(patch.triggerSampleCount)) {
    allowed.triggerSampleCount = Math.max(0, Math.round(patch.triggerSampleCount));
  }
  if (typeof patch.triggerZScore === 'number' && Number.isFinite(patch.triggerZScore)) {
    allowed.triggerZScore = patch.triggerZScore;
  }
  if (typeof patch.triggerCooldownSeconds === 'number' && Number.isFinite(patch.triggerCooldownSeconds)) {
    allowed.triggerCooldownSeconds = Math.max(0, Math.round(patch.triggerCooldownSeconds));
  }
  try {
    await updateDoc(doc(db, 'workspaces', safeWs, 'alerts', safeId), allowed);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `workspaces/${safeWs}/alerts/${safeId}`);
  }
}

export async function updateWorkspaceAlertStatus(
  workspaceId: string,
  alertId: string,
  status: AlertEventRecord['status'],
  handler?: { uid: string; name: string },
): Promise<void> {
  const iso = new Date().toISOString();
  await updateWorkspaceAlertEvent(workspaceId, alertId, {
    status,
    handledBy: handler?.uid,
    handledByName: handler?.name,
    handledAt: iso,
    ...(status === 'resolved' ? { resolvedAt: iso, autoResolved: false } : {}),
  });
}

export async function fetchAlertDeliveries(
  workspaceId: string,
  alertId: string,
): Promise<AlertDeliveryLogRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const safeAlert = sanitizeId(alertId);
  const path = `workspaces/${safeWs}/alerts/${safeAlert}/deliveries`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(20)));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          deliveryId: String(data.deliveryId ?? d.id),
          alertId: String(data.alertId ?? safeAlert),
          attempt: Number(data.attempt ?? 1),
          status: (data.status === 'sent' ? 'sent' : 'failed') as 'sent' | 'failed',
          httpStatus: typeof data.httpStatus === 'number' ? data.httpStatus : undefined,
          durationMs: Number(data.durationMs ?? 0),
          targetHost: String(data.targetHost ?? ''),
          errorMessage:
            typeof data.errorMessage === 'string' && data.errorMessage
              ? data.errorMessage
              : undefined,
          mode: (data.mode as AlertDeliveryMode) || 'auto',
          triggeredBy: String(data.triggeredBy ?? ''),
          createdAt: tsToIso(data.createdAt),
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createAlertDeliveryLog(
  workspaceId: string,
  entry: AlertDeliveryLogRecord,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeAlert = sanitizeId(entry.alertId);
  const safeId = sanitizeId(entry.deliveryId);
  const path = `workspaces/${safeWs}/alerts/${safeAlert}/deliveries/${safeId}`;
  const payload: Record<string, unknown> = {
    deliveryId: safeId,
    alertId: safeAlert,
    attempt: clampInt(entry.attempt, 1, 1000),
    status: entry.status,
    durationMs: clampInt(entry.durationMs, 0, 120000),
    targetHost: (entry.targetHost || 'unknown').slice(0, 120),
    mode: entry.mode,
    triggeredBy: (entry.triggeredBy || 'system').slice(0, 128),
    createdAt: serverTimestamp(),
  };
  if (typeof entry.httpStatus === 'number' && Number.isFinite(entry.httpStatus)) {
    payload.httpStatus = clampInt(entry.httpStatus, 0, 599);
  }
  if (entry.errorMessage) {
    payload.errorMessage = entry.errorMessage.slice(0, 300);
  }
  try {
    await setDoc(doc(db, 'workspaces', safeWs, 'alerts', safeAlert, 'deliveries', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchWorkspaceAuditLogs(
  workspaceId: string,
  uid: string,
  isAnalystOrAbove: boolean,
): Promise<AuditLogRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/auditLogs`;
  try {
    const q = isAnalystOrAbove
      ? query(collection(db, path), limit(100))
      : query(collection(db, path), where('actorUid', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          logId: String(data.logId ?? d.id),
          action: (data.action as AuditAction) || 'auth.login',
          actorUid: String(data.actorUid ?? ''),
          actorEmail: String(data.actorEmail ?? ''),
          actorRole: String(data.actorRole ?? 'viewer'),
          targetType: String(data.targetType ?? ''),
          targetId: String(data.targetId ?? ''),
          targetLabel: String(data.targetLabel ?? ''),
          outcome: (data.outcome as AuditOutcome) || 'success',
          summary: String(data.summary ?? ''),
          createdAt: tsToIso(data.createdAt),
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createWorkspaceAuditLog(
  workspaceId: string,
  entry: AuditLogRecord,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(entry.logId);
  const path = `workspaces/${safeWs}/auditLogs/${safeId}`;
  try {
    await setDoc(doc(db, 'workspaces', safeWs, 'auditLogs', safeId), {
      logId: safeId,
      action: entry.action,
      actorUid: sanitizeId(entry.actorUid),
      actorEmail: entry.actorEmail.slice(0, 200),
      actorRole: entry.actorRole.slice(0, 32),
      targetType: entry.targetType.slice(0, 40),
      targetId: entry.targetId.slice(0, 128),
      targetLabel: entry.targetLabel.slice(0, 120),
      outcome: entry.outcome,
      summary: entry.summary.slice(0, 300),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchWorkspacePolicies(workspaceId: string): Promise<RolePolicyConfig[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/policies`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(10)));
    return snap.docs
      .filter((d) => d.id === 'analyst' || d.id === 'viewer')
      .map((d) => {
        const data = d.data();
        return {
          role: data.role === 'analyst' ? 'analyst' : 'viewer',
          ownerId: String(data.ownerId ?? ''),
          canExport: Boolean(data.canExport),
          canCreateDashboard: Boolean(data.canCreateDashboard),
          canManageSources: Boolean(data.canManageSources),
          canManageAlerts: Boolean(data.canManageAlerts),
          maskedFields: Array.isArray(data.maskedFields)
            ? (data.maskedFields as string[]).slice(0, 20)
            : [],
          updatedAt: tsToIso(data.updatedAt),
        };
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveWorkspaceRolePolicy(
  workspaceId: string,
  policy: RolePolicyConfig,
  adminUid: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/policies/${policy.role}`;
  const ref = doc(db, 'workspaces', safeWs, 'policies', policy.role);
  const baseFields = {
    canExport: policy.canExport,
    canCreateDashboard: policy.canCreateDashboard,
    canManageSources: policy.canManageSources,
    canManageAlerts: policy.canManageAlerts,
    maskedFields: policy.maskedFields.slice(0, 20),
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, { ...baseFields, ownerId: adminUid, role: policy.role });
    } else {
      await updateDoc(ref, baseFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// Ingestion Checkpoints, Quarantine Queue, Metric Rollups & Retention Cleanup
// ---------------------------------------------------------------------------

const SENSITIVE_METRIC_KEYS = new Set<string>([...ANALYST_ONLY_FIELDS, ...ADMIN_ONLY_FIELDS]);

export async function fetchWorkspaceCheckpoints(
  workspaceId: string,
): Promise<Record<string, IngestionCheckpointRecord>> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/checkpoints`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    const out: Record<string, IngestionCheckpointRecord> = {};
    snap.docs.forEach((d) => {
      const data = d.data();
      const sourceId = sanitizeId(String(data.sourceId ?? d.id));
      out[sourceId] = {
        sourceId,
        cursor: String(data.cursor ?? ''),
        lastSuccessAt: data.lastSuccessAt ? tsToIso(data.lastSuccessAt) : undefined,
        lastError: typeof data.lastError === 'string' && data.lastError ? data.lastError : undefined,
        consecutiveFailures: Number(data.consecutiveFailures ?? 0),
        nextRetryAt: data.nextRetryAt ? tsToIso(data.nextRetryAt) : undefined,
        acceptedCount: Number(data.acceptedCount ?? 0),
        dedupedCount: Number(data.dedupedCount ?? 0),
        quarantinedCount: Number(data.quarantinedCount ?? 0),
        updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : undefined,
      };
    });
    return out;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveWorkspaceCheckpoint(
  workspaceId: string,
  checkpoint: IngestionCheckpointRecord,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeSrc = sanitizeId(checkpoint.sourceId);
  const path = `workspaces/${safeWs}/checkpoints/${safeSrc}`;
  try {
    const payload: Record<string, unknown> = {
      sourceId: safeSrc,
      cursor: String(checkpoint.cursor ?? '').slice(0, 160),
      consecutiveFailures: Math.max(0, Math.round(checkpoint.consecutiveFailures)),
      acceptedCount: Math.max(0, Math.round(checkpoint.acceptedCount)),
      dedupedCount: Math.max(0, Math.round(checkpoint.dedupedCount)),
      quarantinedCount: Math.max(0, Math.round(checkpoint.quarantinedCount)),
      updatedAt: serverTimestamp(),
    };
    if (checkpoint.lastSuccessAt) {
      const ms = Date.parse(checkpoint.lastSuccessAt);
      if (!Number.isNaN(ms)) payload.lastSuccessAt = Timestamp.fromDate(new Date(ms));
    }
    if (checkpoint.nextRetryAt) {
      const ms = Date.parse(checkpoint.nextRetryAt);
      if (!Number.isNaN(ms)) payload.nextRetryAt = Timestamp.fromDate(new Date(ms));
    }
    if (checkpoint.lastError) {
      payload.lastError = checkpoint.lastError.slice(0, 300);
    }
    await setDoc(doc(db, 'workspaces', safeWs, 'checkpoints', safeSrc), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchWorkspaceQuarantine(
  workspaceId: string,
): Promise<QuarantineItemRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/quarantine`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(60)));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          itemId: String(data.itemId ?? d.id),
          sourceId: String(data.sourceId ?? ''),
          sourceName: String(data.sourceName ?? ''),
          reasonCode: (data.reasonCode as QuarantineReasonCode) || 'INVALID_SCHEMA',
          reasonMessage: String(data.reasonMessage ?? ''),
          rawPreview: String(data.rawPreview ?? ''),
          status: (data.status as QuarantineStatus) || 'pending',
          expiresAt: data.expiresAt ? tsToIso(data.expiresAt) : undefined,
          createdAt: tsToIso(data.createdAt),
          localOnly: false,
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createQuarantineItems(
  workspaceId: string,
  items: QuarantineItemRecord[],
): Promise<void> {
  if (items.length === 0) return;
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/quarantine`;
  const slice = items.slice(0, 20);
  try {
    const batch = writeBatch(db);
    slice.forEach((item) => {
      const safeId = sanitizeId(item.itemId);
      const expMs = item.expiresAt ? Date.parse(item.expiresAt) : NaN;
      const expiresAtTs = Number.isNaN(expMs)
        ? Timestamp.fromDate(new Date(Date.now() + 30 * 86_400_000))
        : Timestamp.fromDate(new Date(expMs));
      batch.set(doc(db, 'workspaces', safeWs, 'quarantine', safeId), {
        itemId: safeId,
        sourceId: sanitizeId(item.sourceId),
        sourceName: item.sourceName.slice(0, 80),
        reasonCode: item.reasonCode,
        reasonMessage: item.reasonMessage.slice(0, 300),
        rawPreview: redactSensitivePreview(item.rawPreview, 950),
        status: 'pending',
        expiresAt: expiresAtTs,
        createdAt: serverTimestamp(),
      });
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateQuarantineStatus(
  workspaceId: string,
  itemId: string,
  status: Exclude<QuarantineStatus, 'pending'>,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(itemId);
  const path = `workspaces/${safeWs}/quarantine/${safeId}`;
  try {
    await updateDoc(doc(db, 'workspaces', safeWs, 'quarantine', safeId), { status });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteQuarantineItem(
  workspaceId: string,
  itemId: string,
): Promise<void> {
  const safeWs = sanitizeId(workspaceId);
  const safeId = sanitizeId(itemId);
  try {
    await deleteDoc(doc(db, 'workspaces', safeWs, 'quarantine', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `workspaces/${safeWs}/quarantine/${safeId}`);
  }
}

export async function fetchWorkspaceRollups(
  workspaceId: string,
): Promise<MetricRollupRecord[]> {
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/rollups`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(60)));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          bucketId: String(data.bucketId ?? d.id),
          sourceId: String(data.sourceId ?? ''),
          granularity: (data.granularity === 'hour' ? 'hour' : 'minute') as 'minute' | 'hour',
          bucketKey: String(data.bucketKey ?? ''),
          metric: String(data.metric ?? ''),
          count: Number(data.count ?? 0),
          sum: Number(data.sum ?? 0),
          min: Number(data.min ?? 0),
          max: Number(data.max ?? 0),
          mean: Number(data.mean ?? 0),
          anomalyCount: Number(data.anomalyCount ?? 0),
          expiresAt: data.expiresAt ? tsToIso(data.expiresAt) : undefined,
          updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : undefined,
        };
      })
      .sort((a, b) => (a.bucketKey < b.bucketKey ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveWorkspaceRollups(
  workspaceId: string,
  rollups: MetricRollupRecord[],
): Promise<number> {
  const safeList = rollups
    .filter((r) => !SENSITIVE_METRIC_KEYS.has(r.metric))
    .slice(0, 25);
  if (safeList.length === 0) return 0;
  const safeWs = sanitizeId(workspaceId);
  const path = `workspaces/${safeWs}/rollups`;
  try {
    const batch = writeBatch(db);
    safeList.forEach((item) => {
      const safeId = sanitizeId(item.bucketId);
      const expMs = item.expiresAt ? Date.parse(item.expiresAt) : NaN;
      const expiresAtTs = Number.isNaN(expMs)
        ? Timestamp.fromDate(new Date(Date.now() + 90 * 86_400_000))
        : Timestamp.fromDate(new Date(expMs));
      batch.set(doc(db, 'workspaces', safeWs, 'rollups', safeId), {
        bucketId: safeId,
        sourceId: sanitizeId(item.sourceId),
        granularity: item.granularity,
        bucketKey: item.bucketKey.slice(0, 32),
        metric: item.metric.slice(0, 60),
        count: Math.max(0, Math.round(item.count)),
        sum: Number(item.sum),
        min: Number(item.min),
        max: Number(item.max),
        mean: Number(item.mean),
        anomalyCount: Math.max(0, Math.round(item.anomalyCount)),
        expiresAt: expiresAtTs,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
    return safeList.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function cleanupExpiredWorkspaceRecords(
  workspaceId: string,
  sourceIds: string[],
  canDeleteAdminTier: boolean,
): Promise<{ deletedCount: number }> {
  const safeWs = sanitizeId(workspaceId);
  const nowTs = Timestamp.now();
  const refsToDelete: ReturnType<typeof doc>[] = [];
  const MAX_DELETES = 25;

  const collectFromPath = async (colPath: string) => {
    if (refsToDelete.length >= MAX_DELETES) return;
    try {
      const snap = await getDocs(
        query(collection(db, colPath), where('expiresAt', '<=', nowTs), limit(MAX_DELETES - refsToDelete.length)),
      );
      snap.docs.forEach((d) => {
        if (refsToDelete.length < MAX_DELETES) refsToDelete.push(d.ref);
      });
    } catch {
      // Ignore collections lacking permission or index during cleanup sweep
    }
  };

  for (const srcId of sourceIds.slice(0, 10)) {
    const safeSrc = sanitizeId(srcId);
    await collectFromPath(`workspaces/${safeWs}/datasets/${safeSrc}/public`);
    await collectFromPath(`workspaces/${safeWs}/datasets/${safeSrc}/analyst`);
    if (canDeleteAdminTier) {
      await collectFromPath(`workspaces/${safeWs}/datasets/${safeSrc}/admin`);
    }
  }
  await collectFromPath(`workspaces/${safeWs}/quarantine`);
  await collectFromPath(`workspaces/${safeWs}/rollups`);

  if (refsToDelete.length === 0) return { deletedCount: 0 };

  const batch = writeBatch(db);
  refsToDelete.forEach((ref) => batch.delete(ref));
  await batch.commit();
  return { deletedCount: refsToDelete.length };
}
