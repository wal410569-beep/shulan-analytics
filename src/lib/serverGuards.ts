export type GuardDataTier = 'public' | 'analyst' | 'admin';
export type GuardWorkspaceRole = 'viewer' | 'analyst' | 'admin';

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,120}$/;
const SAFE_DELIVERY_ID_PATTERN = /^[a-zA-Z0-9_-]{4,80}$/;

export function isValidFirestoreDocSegment(raw: unknown): raw is string {
  return typeof raw === 'string' && SAFE_ID_PATTERN.test(raw);
}

export function parseWorkspaceRoleFromFirestoreDoc(payload: unknown): GuardWorkspaceRole | null {
  if (!payload || typeof payload !== 'object') return null;
  const fields = (payload as { fields?: Record<string, { stringValue?: unknown }> }).fields;
  const rawRole = fields?.role?.stringValue;
  if (rawRole === 'admin' || rawRole === 'analyst' || rawRole === 'viewer') {
    return rawRole;
  }
  return null;
}

export function resolveEffectiveServerTier(
  isEnvWhitelistedAdmin: boolean,
  workspaceRole: GuardWorkspaceRole | null,
): GuardDataTier {
  if (isEnvWhitelistedAdmin) return 'admin';
  if (workspaceRole === 'admin') return 'admin';
  if (workspaceRole === 'analyst') return 'analyst';
  return 'public';
}

export function resolveStableDeliveryId(
  rawDeliveryId: unknown,
  fallbackFactory: () => string,
): string {
  if (typeof rawDeliveryId === 'string') {
    const trimmed = rawDeliveryId.trim();
    if (SAFE_DELIVERY_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return fallbackFactory();
}

export interface ProxyConcurrencyLimits {
  globalMax: number;
  perUserMax: number;
  perWorkspaceMax: number;
}

export class ProxyConcurrencyLimiter {
  private readonly globalMax: number;
  private readonly perUserMax: number;
  private readonly perWorkspaceMax: number;
  private globalActive = 0;
  private readonly byUser = new Map<string, number>();
  private readonly byWorkspace = new Map<string, number>();

  constructor(limits: ProxyConcurrencyLimits) {
    this.globalMax = Math.max(1, limits.globalMax);
    this.perUserMax = Math.max(1, limits.perUserMax);
    this.perWorkspaceMax = Math.max(1, limits.perWorkspaceMax);
  }

  acquire(uid: string, workspaceId?: string): { ok: true; release: () => void } | { ok: false; scope: 'user' | 'workspace' | 'global'; message: string } {
    const userKey = uid.slice(0, 128);
    const wsKey = workspaceId && isValidFirestoreDocSegment(workspaceId) ? workspaceId : '';

    const userCount = this.byUser.get(userKey) ?? 0;
    if (userCount >= this.perUserMax) {
      return {
        ok: false,
        scope: 'user',
        message: '您当前的外部代理并发请求已达上限，请等待已有请求完成后重试',
      };
    }

    if (wsKey) {
      const wsCount = this.byWorkspace.get(wsKey) ?? 0;
      if (wsCount >= this.perWorkspaceMax) {
        return {
          ok: false,
          scope: 'workspace',
          message: '当前工作区的外部代理并发请求已达上限，请稍后重试',
        };
      }
    }

    if (this.globalActive >= this.globalMax) {
      return {
        ok: false,
        scope: 'global',
        message: '服务整体代理并发已达上限，请稍后重试',
      };
    }

    this.globalActive += 1;
    this.byUser.set(userKey, userCount + 1);
    if (wsKey) {
      this.byWorkspace.set(wsKey, (this.byWorkspace.get(wsKey) ?? 0) + 1);
    }

    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.globalActive = Math.max(0, this.globalActive - 1);

        const nextUser = (this.byUser.get(userKey) ?? 1) - 1;
        if (nextUser <= 0) this.byUser.delete(userKey);
        else this.byUser.set(userKey, nextUser);

        if (wsKey) {
          const nextWs = (this.byWorkspace.get(wsKey) ?? 1) - 1;
          if (nextWs <= 0) this.byWorkspace.delete(wsKey);
          else this.byWorkspace.set(wsKey, nextWs);
        }
      },
    };
  }

  getSnapshot(): { globalActive: number; trackedUsers: number; trackedWorkspaces: number } {
    return {
      globalActive: this.globalActive,
      trackedUsers: this.byUser.size,
      trackedWorkspaces: this.byWorkspace.size,
    };
  }
}
