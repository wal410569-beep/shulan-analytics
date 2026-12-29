import type {
  AlertDimensionKey,
  AlertEventRecord,
  AlertRuleConfig,
  AlertSeverity,
  DataRecord,
} from '../types';
import { evaluateZScore, extractMetricValues, sanitizeId } from './stats';
import { clampInt } from './format.ts';

export interface AlertRuleStreakState {
  consecutiveBreaches: number;
  consecutiveNormals: number;
  lastNotifiedAtMs: number;
}

type AlertEvaluationOutcome =
  | { kind: 'none'; reason: string }
  | { kind: 'trigger_new'; event: AlertEventRecord; shouldNotify: boolean; dedupeKey: string }
  | { kind: 'merge_silent'; eventId: string; patch: Partial<AlertEventRecord>; dedupeKey: string }
  | {
      kind: 'merge_notify';
      eventId: string;
      patch: Partial<AlertEventRecord>;
      escalatedNow: boolean;
      newSeverity: AlertSeverity;
      dedupeKey: string;
    }
  | { kind: 'auto_resolve'; eventId: string; patch: Partial<AlertEventRecord>; dedupeKey: string };

function normalizeRuleDefaults(rule: AlertRuleConfig) {
  return {
    minSamples: clampInt(rule.minSamples ?? (rule.mode === 'zscore' ? 5 : 1), 1, 500),
    consecutiveRequired: clampInt(rule.consecutiveRequired ?? 2, 1, 20),
    cooldownSeconds: clampInt(rule.cooldownSeconds ?? 60, 0, 86400),
    dimensionKey: (rule.dimensionKey || 'none') as AlertDimensionKey,
    escalateAfterCount: clampInt(rule.escalateAfterCount ?? 3, 0, 100),
    autoResolve: rule.autoResolve ?? true,
    recoveryStreak: clampInt(rule.recoveryStreak ?? 2, 1, 20),
  };
}

function resolveDimensionValue(point: DataRecord, dimensionKey: AlertDimensionKey): string {
  if (dimensionKey === 'region') {
    const val = String(point.region ?? '').trim();
    return (val || '未知区域').slice(0, 80);
  }
  if (dimensionKey === 'category') {
    const val = String(point.category ?? '').trim();
    return (val || '未知品类').slice(0, 80);
  }
  return 'ALL';
}

export function buildAlertDedupeKey(
  ruleId: string,
  dimensionKey: AlertDimensionKey,
  dimensionValue: string,
): string {
  return `${sanitizeId(ruleId)}::${dimensionKey}::${dimensionValue || 'ALL'}`.slice(0, 200);
}

function escalateSeverity(current: AlertSeverity): AlertSeverity {
  if (current === 'info') return 'warning';
  if (current === 'warning') return 'critical';
  return 'critical';
}

function parseFiniteMetricValue(point: DataRecord, metric: string): number | null {
  const raw = point[metric];
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function evaluateAlertRuleOnPoint(params: {
  rule: AlertRuleConfig;
  sourceName: string;
  point: DataRecord;
  history: DataRecord[];
  activeAlerts: AlertEventRecord[];
  streakMap: Map<string, AlertRuleStreakState>;
  nowMs: number;
  ownerId: string;
  localOnly: boolean;
  ignoreMinSamples?: boolean;
}): AlertEvaluationOutcome {
  const { rule, sourceName, point, history, activeAlerts, streakMap, nowMs, ownerId, localOnly } = params;
  if (!rule.enabled) return { kind: 'none', reason: 'rule_disabled' };

  const actual = parseFiniteMetricValue(point, rule.metric);
  if (actual === null) return { kind: 'none', reason: 'invalid_metric_value' };

  const cfg = normalizeRuleDefaults(rule);
  const dimensionValue = resolveDimensionValue(point, cfg.dimensionKey);
  const dedupeKey = buildAlertDedupeKey(rule.id, cfg.dimensionKey, dimensionValue);

  const histScoped =
    cfg.dimensionKey === 'none'
      ? history
      : history.filter((r) => resolveDimensionValue(r, cfg.dimensionKey) === dimensionValue);
  // P1-11: Do not borrow global baseline for a brand-new dimension with no history.
  const histVals = extractMetricValues(histScoped, rule.metric);
  const totalSamples = histVals.length + 1;

  if (!params.ignoreMinSamples && totalSamples < cfg.minSamples) {
    return { kind: 'none', reason: 'insufficient_samples' };
  }

  let breached = false;
  let msg = '';
  let triggerBaselineMean: number | undefined;
  let triggerBaselineStdDev: number | undefined;
  let triggerSampleCount: number | undefined;
  let triggerZScore: number | undefined;
  const dimPrefix =
    cfg.dimensionKey === 'none'
      ? sourceName
      : `${sourceName} [${dimensionValue}]`;

  if (rule.mode === 'zscore') {
    const evalRes = evaluateZScore(actual, histVals, {
      zThreshold: rule.threshold,
      stdDevMode: 'sample',
      minSamples: Math.max(2, cfg.minSamples),
    });
    if (evalRes.mean !== null && Number.isFinite(evalRes.mean)) {
      triggerBaselineMean = Number(evalRes.mean.toFixed(4));
    }
    if (evalRes.stdDev !== null && Number.isFinite(evalRes.stdDev)) {
      triggerBaselineStdDev = Number(evalRes.stdDev.toFixed(4));
    }
    triggerSampleCount = evalRes.sampleCount;
    if (evalRes.zScore !== null && Number.isFinite(evalRes.zScore)) {
      triggerZScore = Number(evalRes.zScore.toFixed(4));
    }
    if (evalRes.isStepChange) {
      breached = true;
      msg = `${dimPrefix} 的 ${rule.metric}：${evalRes.reason}`;
    } else if (evalRes.status === 'ok' && evalRes.isAnomaly && evalRes.zScore !== null) {
      breached = true;
      msg = `${dimPrefix} 的 ${rule.metric} 当前值 ${actual} 偏离均值达 ${evalRes.zScore.toFixed(2)}σ（阈值 ${rule.threshold}σ，样本标准差 n-1）。`;
    } else if (evalRes.status === 'insufficient_samples' && !params.ignoreMinSamples) {
      return { kind: 'none', reason: 'insufficient_samples' };
    }
  } else {
    if (histVals.length > 0) {
      const evalStats = evaluateZScore(actual, histVals, {
        zThreshold: Number.POSITIVE_INFINITY,
        stdDevMode: 'sample',
        minSamples: 2,
      });
      if (evalStats.mean !== null && Number.isFinite(evalStats.mean)) {
        triggerBaselineMean = Number(evalStats.mean.toFixed(4));
      }
      if (evalStats.stdDev !== null && Number.isFinite(evalStats.stdDev)) {
        triggerBaselineStdDev = Number(evalStats.stdDev.toFixed(4));
      }
      triggerSampleCount = evalStats.sampleCount;
      if (evalStats.zScore !== null && Number.isFinite(evalStats.zScore)) {
        triggerZScore = Number(evalStats.zScore.toFixed(4));
      }
    }
    if (
      (rule.operator === 'gt' && actual > rule.threshold) ||
      (rule.operator === 'lt' && actual < rule.threshold)
    ) {
      breached = true;
      msg = `${dimPrefix} 的 ${rule.metric} 当前值 ${actual} ${rule.operator === 'gt' ? '超过' : '低于'}设定阈值 ${rule.threshold}。`;
    }
  }

  const prevStreak = streakMap.get(dedupeKey) || {
    consecutiveBreaches: 0,
    consecutiveNormals: 0,
    lastNotifiedAtMs: 0,
  };
  const iso = new Date(nowMs).toISOString();
  const activeExisting = activeAlerts.find(
    (a) =>
      a.status !== 'resolved' &&
      (a.dedupeKey ? a.dedupeKey === dedupeKey : a.ruleId === rule.id),
  );

  if (breached) {
    const nextStreak: AlertRuleStreakState = {
      ...prevStreak,
      consecutiveBreaches: prevStreak.consecutiveBreaches + 1,
      consecutiveNormals: 0,
    };
    streakMap.set(dedupeKey, nextStreak);

    // Wait until consecutive breach threshold is satisfied (unless already active and merging)
    if (!activeExisting && nextStreak.consecutiveBreaches < cfg.consecutiveRequired) {
      return { kind: 'none', reason: 'awaiting_consecutive_breach' };
    }

    if (activeExisting) {
      const nextCount = (activeExisting.occurrenceCount ?? 1) + 1;
      const elapsedSec = (nowMs - prevStreak.lastNotifiedAtMs) / 1000;
      const withinCooldown = prevStreak.lastNotifiedAtMs > 0 && elapsedSec < cfg.cooldownSeconds;

      const currentSev = activeExisting.severity;
      const canEscalate =
        cfg.escalateAfterCount > 0 &&
        nextCount >= cfg.escalateAfterCount &&
        !activeExisting.escalated &&
        currentSev !== 'critical';
      const nextSev = canEscalate ? escalateSeverity(currentSev) : currentSev;

      if (withinCooldown && !canEscalate) {
        return {
          kind: 'merge_silent',
          eventId: activeExisting.id,
          dedupeKey,
          patch: {
            actualValue: actual,
            occurrenceCount: nextCount,
            lastTriggeredAt: iso,
            incidentType: 'sustained',
            updatedAt: iso,
          },
        };
      }

      nextStreak.lastNotifiedAtMs = nowMs;
      streakMap.set(dedupeKey, nextStreak);

      const mergedMsg = canEscalate
        ? `[已升级至${nextSev === 'critical' ? '严重' : '警告'} · 连续×${nextCount}] ${msg}`
        : `[持续异常 ×${nextCount}] ${msg}`;

      return {
        kind: 'merge_notify',
        eventId: activeExisting.id,
        dedupeKey,
        escalatedNow: canEscalate,
        newSeverity: nextSev,
        patch: {
          actualValue: actual,
          severity: nextSev,
          originalSeverity: activeExisting.originalSeverity || activeExisting.severity,
          escalated: Boolean(activeExisting.escalated || canEscalate),
          incidentType: 'sustained',
          occurrenceCount: nextCount,
          lastTriggeredAt: iso,
          message: mergedMsg.slice(0, 300),
          ruleMode: rule.mode,
          triggerOperator: rule.operator,
          ...(triggerBaselineMean !== undefined ? { triggerBaselineMean } : {}),
          ...(triggerBaselineStdDev !== undefined ? { triggerBaselineStdDev } : {}),
          ...(triggerSampleCount !== undefined ? { triggerSampleCount } : {}),
          ...(triggerZScore !== undefined ? { triggerZScore } : {}),
          triggerCooldownSeconds: cfg.cooldownSeconds,
          updatedAt: iso,
        },
      };
    }

    nextStreak.lastNotifiedAtMs = nowMs;
    streakMap.set(dedupeKey, nextStreak);

    const newEvent: AlertEventRecord = {
      id: sanitizeId(`al_${nowMs}_${Math.floor(Math.random() * 10000)}`),
      ownerId,
      ruleId: sanitizeId(rule.id),
      ruleName: rule.name.slice(0, 80),
      sourceId: sanitizeId(rule.sourceId),
      sourceName: sourceName.slice(0, 80),
      metric: rule.metric.slice(0, 60),
      actualValue: actual,
      thresholdValue: rule.threshold,
      severity: rule.severity,
      originalSeverity: rule.severity,
      status: 'open',
      message: msg.slice(0, 300),
      dimensionKey: cfg.dimensionKey,
      dimensionValue,
      dedupeKey,
      incidentType: 'single',
      occurrenceCount: 1,
      firstTriggeredAt: iso,
      lastTriggeredAt: iso,
      escalated: false,
      autoResolved: false,
      deliveryStatus: rule.notifyWebhook ? 'pending' : 'skipped',
      deliveryAttempts: 0,
      ruleMode: rule.mode,
      triggerOperator: rule.operator,
      ...(triggerBaselineMean !== undefined ? { triggerBaselineMean } : {}),
      ...(triggerBaselineStdDev !== undefined ? { triggerBaselineStdDev } : {}),
      ...(triggerSampleCount !== undefined ? { triggerSampleCount } : {}),
      ...(triggerZScore !== undefined ? { triggerZScore } : {}),
      triggerCooldownSeconds: cfg.cooldownSeconds,
      createdAt: iso,
      updatedAt: iso,
      localOnly,
    };

    return {
      kind: 'trigger_new',
      event: newEvent,
      shouldNotify: rule.notifyWebhook,
      dedupeKey,
    };
  }

  // Metric is back in normal range
  const nextNormals = prevStreak.consecutiveNormals + 1;
  streakMap.set(dedupeKey, {
    ...prevStreak,
    consecutiveBreaches: 0,
    consecutiveNormals: nextNormals,
  });

  if (activeExisting && cfg.autoResolve && nextNormals >= cfg.recoveryStreak) {
    return {
      kind: 'auto_resolve',
      eventId: activeExisting.id,
      dedupeKey,
      patch: {
        status: 'resolved',
        autoResolved: true,
        resolvedAt: iso,
        handledBy: 'system',
        handledByName: '自动恢复检测',
        handledAt: iso,
        message: `${activeExisting.message.slice(0, 240)}（已连续 ${nextNormals} 次恢复正常并自动解除）`.slice(0, 300),
        updatedAt: iso,
      },
    };
  }

  return { kind: 'none', reason: 'normal_range' };
}
