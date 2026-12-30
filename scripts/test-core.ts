import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeLinearRegressionForecast,
  computePercentileR7,
  computeSummary,
  evaluateZScore,
  parseCsvOrJson,
  reconcileTimeSeries,
  runKMeansClustering,
} from '../src/lib/stats';
import { isIpBlocked } from '../src/lib/netGuard';
import {
  parseWorkspaceRoleFromFirestoreDoc,
  ProxyConcurrencyLimiter,
  resolveEffectiveServerTier,
  resolveStableDeliveryId,
} from '../src/lib/serverGuards';
import {
  computeBackoffMs,
  computePublicRollups,
  redactSensitivePreview,
  validateAndDedupeRecords,
} from '../src/lib/ingestion';
import {
  buildAlertDedupeKey,
  evaluateAlertRuleOnPoint,
  type AlertRuleStreakState,
} from '../src/lib/alertEngine';
import { computeRootCauseAttribution } from '../src/lib/attribution';
import { neutralizeCsvCell } from '../src/lib/exportUtils';
import {
  sanitizeDbErrorMessage,
  validateDbConnectionInput,
  validateReadOnlySql,
  wrapSqlWithRowLimit,
} from '../src/lib/dbConnector';
import {
  buildDiagnosisRequestPayload,
  formatDiagnosisMarkdown,
  normalizeAiDiagnosisResult,
  sanitizeAiDiagnosisPayload,
} from '../src/lib/aiDiagnosis';
import type { AlertEventRecord, AlertRuleConfig, DataRecord, FieldDefinition } from '../src/types';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log('\n[1/6] 统计引擎测试 (stats.ts)');
test('computeSummary 忽略空值/NaN/Infinity 并默认使用样本标准差 (n-1)', () => {
  const s = computeSummary([10, null, undefined, '', Number.NaN, Number.POSITIVE_INFINITY, 20, 30]);
  assert.equal(s.validCount, 3);
  assert.equal(s.ignoredCount, 5);
  assert.equal(s.mean, 20);
  assert.equal(s.stdDevMode, 'sample');
  assert.ok(Math.abs(s.stdDev - 10) < 1e-9);
});

test('computeSummary 支持总体标准差 (n) 切换与 R-7 分位数', () => {
  const sPop = computeSummary([10, 20, 30], { stdDevMode: 'population' });
  assert.ok(Math.abs(sPop.stdDev - Math.sqrt(200 / 3)) < 1e-9);
  assert.equal(computePercentileR7([10, 20, 30, 40], 0.5), 25);
  assert.ok(Math.abs(computePercentileR7([10, 20, 30, 40], 0.95) - 38.5) < 1e-9);
});

test('computeSummary IQR 离群剔除选项生效', () => {
  const s = computeSummary([10, 11, 10, 12, 11, 10, 11, 1000], { excludeOutliers: true });
  assert.equal(s.excludedOutlierCount, 1);
  assert.ok(s.mean < 20);
});

test('evaluateZScore 保护最小样本量与 σ=0 阶跃突变', () => {
  const low = evaluateZScore(100, [10, 20], { minSamples: 5 });
  assert.equal(low.status, 'insufficient_samples');
  assert.equal(low.isAnomaly, false);

  const zeroConst = evaluateZScore(100, [100, 100, 100, 100, 100], { minSamples: 5 });
  assert.equal(zeroConst.status, 'zero_stddev');
  assert.equal(zeroConst.zScore, 0);
  assert.equal(zeroConst.isStepChange, false);

  const zeroStep = evaluateZScore(150, [100, 100, 100, 100, 100], { minSamples: 5 });
  assert.equal(zeroStep.status, 'zero_stddev');
  assert.equal(zeroStep.zScore, null);
  assert.equal(zeroStep.isStepChange, true);
  assert.equal(zeroStep.isAnomaly, true);
});

test('reconcileTimeSeries 支持去重、乱序重排与迟到数据标记', () => {
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  const rows: DataRecord[] = [
    { id: 'r2', timestamp: new Date(t0 + 60_000).toISOString(), label: '10:01', region: '华东', category: '数码', value: 20 },
    { id: 'r1', timestamp: new Date(t0).toISOString(), label: '10:00', region: '华东', category: '数码', value: 10 },
    { id: 'r1', timestamp: new Date(t0).toISOString(), label: '10:00', region: '华东', category: '数码', value: 10 },
  ];
  const res = reconcileTimeSeries(rows, { windowMode: 'all' });
  assert.equal(res.duplicateCount, 1);
  assert.equal(res.outOfOrderCount, 2);
  assert.equal(res.records.length, 2);
  assert.equal(res.records[0].id, 'r1');
});

console.log('\n[2/6] 权限与安全规则契约测试 (blueprint & firestore.rules)');
test('firestore.rules 包含不可变审计日志、送达记录与升级预警校验', () => {
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rulesText, /function isValidAlertDelivery\(/);
  assert.match(rulesText, /function isValidAuditLog\(/);
  assert.match(rulesText, /match \/deliveries\/\{deliveryId\}/);
  assert.match(rulesText, /match \/auditLogs\/\{logId\}/);
  assert.match(rulesText, /allow update: if false;/);
  assert.match(rulesText, /allow delete: if false;/);
  assert.match(rulesText, /webhookSecretRef/);
  assert.match(rulesText, /match \/dashboards\/\{dashboardId\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/dataSources\/\{sourceId\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/alertRules\/\{ruleId\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/alerts\/\{alertId\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/policies\/\{policyId\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /existing\(\)\.status != 'resolved'/);
  assert.match(rulesText, /existing\(\)\.status == 'resolved'\s*&& incoming\(\)\.status == 'resolved'/);
});

test('firebase-blueprint.json 与规则实体字段保持同步', () => {
  const bp = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8')) as {
    entities: Record<string, { properties: Record<string, unknown> }>;
  };
  assert.ok(bp.entities.AlertRule.properties.consecutiveRequired);
  assert.ok(bp.entities.AlertRule.properties.cooldownSeconds);
  assert.ok(bp.entities.AlertRule.properties.webhookSecretRef);
  assert.ok(bp.entities.AlertEvent.properties.dedupeKey);
  assert.ok(bp.entities.AlertEvent.properties.deliveryStatus);
  assert.ok(bp.entities.AlertDelivery);
  assert.ok(bp.entities.AuditLog);
});

console.log('\n[3/6] 数据接入校验与隔离队列测试 (ingestion.ts)');
test('validateAndDedupeRecords 拦截非法时间/越界/重复数据', () => {
  const seen = new Set<string>();
  const nowIso = new Date().toISOString();
  const res = validateAndDedupeRecords(
    'src_test',
    '测试源',
    [
      { id: 'ok1', timestamp: nowIso, label: 't1', region: '华东', category: '数码', value: 120, conversionRate: 5.5 },
      { id: 'ok1', timestamp: nowIso, label: 't1', region: '华东', category: '数码', value: 120, conversionRate: 5.5 },
      { id: 'bad_ts', timestamp: 'invalid-date', label: 't2', region: '华北', category: '数码', value: 10 },
      { id: 'bad_pct', timestamp: nowIso, label: 't3', region: '华南', category: '数码', value: 10, conversionRate: 150 },
      { id: 'bad_num', timestamp: nowIso, label: 't4', region: '西南', category: '数码', value: Number.NaN },
    ],
    seen,
    30,
    true,
  );
  assert.equal(res.accepted.length, 1);
  assert.equal(res.dedupedCount, 1);
  assert.equal(res.quarantined.length, 3);
});

test('computeBackoffMs 呈指数退避且设上限，computePublicRollups 剔除敏感字段', () => {
  assert.equal(computeBackoffMs(1), 5000);
  assert.equal(computeBackoffMs(2), 15000);
  assert.equal(computeBackoffMs(10), 300000);

  const fields: FieldDefinition[] = [
    { key: 'orders', label: '订单量', unit: '单', isNumeric: true, color: '#2563EB' },
    { key: 'revenue', label: '净收入', unit: '元', isNumeric: true, color: '#059669' },
  ];
  const rollups = computePublicRollups(
    'ecommerce',
    [{ id: '1', timestamp: new Date().toISOString(), label: '10:00', region: '华东', category: '数码', orders: 120, revenue: 880 }],
    fields,
    'hour',
    90,
  );
  assert.ok(rollups.length > 0);
  assert.ok(rollups.every((r) => r.metric !== 'revenue'));
});

test('redactSensitivePreview 脱敏隔离载荷中的敏感业务字段与凭据并覆盖服务端', () => {
  const maskedObj = redactSensitivePreview({
    region: '华东',
    orders: 120,
    revenue: 980,
    customerTag: 'VIP_高净值',
    nested: { apiKey: 'sk-123456', avgOrderValue: 350, ok: true },
  });
  assert.ok(!maskedObj.includes('980'));
  assert.ok(!maskedObj.includes('VIP_高净值'));
  assert.ok(!maskedObj.includes('sk-123456'));
  assert.ok(!maskedObj.includes('350'));
  assert.ok(maskedObj.includes('[REDACTED]'));
  assert.ok(maskedObj.includes('华东'));

  const maskedBroken = redactSensitivePreview('{"revenue": 888, "token": "secret_val", broken');
  assert.ok(!maskedBroken.includes('888'));
  assert.ok(!maskedBroken.includes('secret_val'));
  assert.ok(maskedBroken.includes('[REDACTED]'));

  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverText, /function redactSensitiveRawPreview/);
});

console.log('\n[4/6] 预警状态机测试 (alertEngine.ts)');
test('连续触发、规则+维度合并、冷却静默、自动升级与自动恢复全链路', () => {
  const rule: AlertRuleConfig = {
    id: 'r_test',
    ownerId: 'u1',
    name: '退款率预警',
    sourceId: 'ecommerce',
    metric: 'refundRate',
    mode: 'threshold',
    operator: 'gt',
    threshold: 5,
    severity: 'warning',
    enabled: true,
    notifyWebhook: true,
    minSamples: 1,
    consecutiveRequired: 2,
    cooldownSeconds: 60,
    dimensionKey: 'region',
    escalateAfterCount: 3,
    autoResolve: true,
    recoveryStreak: 2,
  };
  const streak = new Map<string, AlertRuleStreakState>();
  const makePt = (region: string, val: number, tsMs: number): DataRecord => ({
    id: `p_${tsMs}`,
    timestamp: new Date(tsMs).toISOString(),
    label: '10:00',
    region,
    category: '数码',
    refundRate: val,
  });

  const t0 = 1_700_000_000_000;
  let active: AlertEventRecord[] = [];

  // 1st breach -> awaits consecutive breach (consecutiveRequired=2)
  const o1 = evaluateAlertRuleOnPoint({
    rule, sourceName: '电商', point: makePt('华东', 8, t0), history: [], activeAlerts: active,
    streakMap: streak, nowMs: t0, ownerId: 'u1', localOnly: true,
  });
  assert.equal(o1.kind, 'none');

  // 2nd breach -> trigger_new
  const o2 = evaluateAlertRuleOnPoint({
    rule, sourceName: '电商', point: makePt('华东', 9, t0 + 10_000), history: [], activeAlerts: active,
    streakMap: streak, nowMs: t0 + 10_000, ownerId: 'u1', localOnly: true,
  });
  assert.equal(o2.kind, 'trigger_new');
  if (o2.kind === 'trigger_new') {
    assert.equal(o2.event.ruleMode, 'threshold');
    assert.equal(o2.event.triggerOperator, 'gt');
    assert.equal(o2.event.triggerBaselineMean, undefined);
    assert.equal(o2.event.triggerCooldownSeconds, 60);
    assert.equal(o2.dedupeKey, buildAlertDedupeKey('r_test', 'region', '华东'));
    active = [o2.event];
  }

  // With non-empty history, trigger snapshot captures exact baseline mean & sample stdDev
  const snapStreak = new Map();
  const snapRes = evaluateAlertRuleOnPoint({
    rule: { ...rule, id: 'r_snap', consecutiveRequired: 1 },
    sourceName: '电商',
    point: makePt('华东', 12, t0 + 5_000),
    history: [makePt('华东', 2, t0 - 30_000), makePt('华东', 4, t0 - 20_000), makePt('华东', 3, t0 - 10_000)],
    activeAlerts: [],
    streakMap: snapStreak,
    nowMs: t0 + 5_000,
    ownerId: 'u1',
    localOnly: true,
  });
  assert.equal(snapRes.kind, 'trigger_new');
  if (snapRes.kind === 'trigger_new') {
    assert.equal(snapRes.event.triggerBaselineMean, 3);
    assert.equal(snapRes.event.triggerBaselineStdDev, 1);
    assert.equal(snapRes.event.triggerSampleCount, 3);
    assert.equal(snapRes.event.triggerZScore, 9);
  }

  // 3rd breach inside cooldown -> merge_silent (occurrenceCount=2)
  const o3 = evaluateAlertRuleOnPoint({
    rule, sourceName: '电商', point: makePt('华东', 10, t0 + 20_000), history: [], activeAlerts: active,
    streakMap: streak, nowMs: t0 + 20_000, ownerId: 'u1', localOnly: true,
  });
  assert.equal(o3.kind, 'merge_silent');
  if (o3.kind === 'merge_silent') {
    active = active.map((a) => (a.id === o3.eventId ? { ...a, ...o3.patch } : a));
    assert.equal(active[0].occurrenceCount, 2);
    assert.equal(active[0].incidentType, 'sustained');
  }

  // 4th breach hits escalateAfterCount=3 -> merge_notify + escalate warning -> critical
  const o4 = evaluateAlertRuleOnPoint({
    rule, sourceName: '电商', point: makePt('华东', 12, t0 + 30_000), history: [], activeAlerts: active,
    streakMap: streak, nowMs: t0 + 30_000, ownerId: 'u1', localOnly: true,
  });
  assert.equal(o4.kind, 'merge_notify');
  if (o4.kind === 'merge_notify') {
    assert.equal(o4.escalatedNow, true);
    assert.equal(o4.newSeverity, 'critical');
    active = active.map((a) => (a.id === o4.eventId ? { ...a, ...o4.patch } : a));
  }

  // Two consecutive normal points -> auto_resolve
  const n1 = evaluateAlertRuleOnPoint({
    rule, sourceName: '电商', point: makePt('华东', 2, t0 + 40_000), history: [], activeAlerts: active,
    streakMap: streak, nowMs: t0 + 40_000, ownerId: 'u1', localOnly: true,
  });
  assert.equal(n1.kind, 'none');

  const n2 = evaluateAlertRuleOnPoint({
    rule, sourceName: '电商', point: makePt('华东', 2, t0 + 50_000), history: [], activeAlerts: active,
    streakMap: streak, nowMs: t0 + 50_000, ownerId: 'u1', localOnly: true,
  });
  assert.equal(n2.kind, 'auto_resolve');
});

console.log('\n[5/6] 异常原因定位拆解测试 (attribution.ts)');
test('computeRootCauseAttribution 正确拆解区域/品类/联动指标并隔离敏感字段', () => {
  const fields: FieldDefinition[] = [
    { key: 'revenue', label: '交易额', unit: '¥', isNumeric: true, color: '#2563EB' },
    { key: 'refundRate', label: '退款率', unit: '%', isNumeric: true, color: '#DC2626' },
    { key: 'grossMargin', label: '毛利率', unit: '%', isNumeric: true, color: '#059669' },
  ];
  const records: DataRecord[] = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `b_${i}`,
      timestamp: new Date(1_700_000_000_000 + i * 60_000).toISOString(),
      label: `b${i}`,
      region: i % 2 === 0 ? '华东' : '华北',
      category: i % 2 === 0 ? '数码3C' : '服饰',
      revenue: 1000,
      refundRate: 2.0,
      grossMargin: 35,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `a_${i}`,
      timestamp: new Date(1_700_001_000_000 + i * 60_000).toISOString(),
      label: `a${i}`,
      region: i < 3 ? '华东' : '华北',
      category: i < 3 ? '数码3C' : '服饰',
      revenue: i < 3 ? 400 : 950,
      refundRate: 11.5,
      grossMargin: 12,
    })),
  ];
  const res = computeRootCauseAttribution({
    records,
    fields,
    maskedFields: ['grossMargin'],
    targetMetric: 'revenue',
  });
  assert.equal(res.zeroTotalDelta, false);
  assert.ok(res.totalDelta < 0);
  assert.equal(res.regionBreakdown[0].dimensionValue, '华东');
  assert.equal(res.categoryBreakdown[0].dimensionValue, '数码3C');
  assert.ok(res.correlatedMetrics.every((m) => m.key !== 'grossMargin'));
  assert.ok(res.isolatedSensitiveFields.includes('毛利率'));
});

test('computeRootCauseAttribution 在总变化为 0 时不产生 NaN/Infinity', () => {
  const fields: FieldDefinition[] = [
    { key: 'revenue', label: '交易额', unit: '¥', isNumeric: true, color: '#2563EB' },
  ];
  const records: DataRecord[] = Array.from({ length: 10 }, (_, i) => ({
    id: `z_${i}`,
    timestamp: new Date(1_700_000_000_000 + i * 60_000).toISOString(),
    label: `z${i}`,
    region: '华东',
    category: '数码',
    revenue: 500,
  }));
  const res = computeRootCauseAttribution({
    records,
    fields,
    maskedFields: [],
    targetMetric: 'revenue',
  });
  assert.equal(res.zeroTotalDelta, true);
  assert.equal(res.regionBreakdown[0].contributionPct, null);
  assert.ok(Number.isFinite(res.totalDelta));
});

console.log('\n[6/6] CSV 公式注入防护测试 (exportUtils.ts & server.ts)');
test('neutralizeCsvCell 拦截常规、前置空白、控制字符及全角公式触发符', () => {
  assert.equal(neutralizeCsvCell('=SUM(A1:A10)'), "'=SUM(A1:A10)");
  assert.equal(neutralizeCsvCell('+1+1'), "'+1+1");
  assert.equal(neutralizeCsvCell('-2+3'), "'-2+3");
  assert.equal(neutralizeCsvCell('@cmd'), "'@cmd");
  assert.equal(neutralizeCsvCell('  =1+1'), "'  =1+1");
  assert.equal(neutralizeCsvCell('\t=1+1'), "'\t=1+1");
  assert.equal(neutralizeCsvCell('\r=1+1'), "\"'\r=1+1\"");
  assert.equal(neutralizeCsvCell('＝1+1'), "'＝1+1");
  assert.equal(neutralizeCsvCell('＋SUM(1,2)'), "\"'＋SUM(1,2)\"");
  assert.equal(neutralizeCsvCell('安全文本'), '安全文本');
  assert.equal(neutralizeCsvCell('含"引号,值'), '"含""引号,值"');

  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  const sharedText = fs.readFileSync(path.resolve('src/lib/sharedPrimitives.ts'), 'utf8');
  assert.match(sharedText, /CSV_FORMULA_TRIGGER_RE/);
  assert.match(serverText, /from '\.\/src\/lib\/sharedPrimitives\.ts'/);
  assert.match(serverText, /neutralizeCsvCell/);
});

console.log('\n[7/7] 线性回归与趋势预测测试 (stats.ts)');
test('computeLinearRegressionForecast 精确拟合线性序列并生成 7 天预测', () => {
  const baseMs = Date.parse('2026-12-01T00:00:00Z');
  const rows: DataRecord[] = Array.from({ length: 10 }, (_, i) => ({
    id: `lr_${i}`,
    timestamp: new Date(baseMs + i * 86_400_000).toISOString(),
    label: `D${i + 1}`,
    region: '华东',
    category: '数码',
    orders: 100 + i * 10,
  }));
  const res = computeLinearRegressionForecast(rows, 'orders', { horizon: 7 });
  assert.equal(res.status, 'ok');
  assert.equal(res.xUnit, 'day');
  assert.ok(Math.abs(res.slope - 10) < 1e-6);
  assert.ok(Math.abs(res.intercept - 100) < 1e-6);
  assert.ok(Math.abs(res.rSquared - 1) < 1e-6);
  assert.equal(res.trendDirection, 'up');
  assert.equal(res.forecast.length, 7);
  assert.equal(res.forecast[0].predicted, 200);
  assert.equal(res.forecast[6].predicted, 260);
  assert.equal(res.predictedTotal, 200 + 210 + 220 + 230 + 240 + 250 + 260);
});

test('computeLinearRegressionForecast 处理噪声区间、高频步进、样本不足与非负截断', () => {
  const t0 = Date.parse('2026-12-10T10:00:00Z');
  const noisyRows: DataRecord[] = [102, 118, 115, 134, 129, 148, 142, 165].map((val, i) => ({
    id: `n_${i}`,
    timestamp: new Date(t0 + i * 3000).toISOString(),
    label: `t${i}`,
    region: '华北',
    category: '美妆',
    orders: val,
  }));
  const noisy = computeLinearRegressionForecast(noisyRows, 'orders', { horizon: 7 });
  assert.equal(noisy.status, 'ok');
  assert.equal(noisy.xUnit, 'step');
  assert.equal(noisy.stepIntervalMs, 3000);
  assert.equal(noisy.forecast[0].label, '+1步 (+3s)');
  assert.equal(noisy.forecast[6].label, '+7步 (+21s)');
  assert.match(noisy.statusNote, /采样步/);
  assert.doesNotMatch(noisy.statusNote, /未来 7 天/);
  assert.ok(noisy.rSquared > 0.8 && noisy.rSquared < 1);
  assert.ok(noisy.forecast[0].lower <= noisy.forecast[0].predicted);
  assert.ok(noisy.forecast[0].upper >= noisy.forecast[0].predicted);
  const w0 = noisy.forecast[0].upper - noisy.forecast[0].lower;
  const w6 = noisy.forecast[6].upper - noisy.forecast[6].lower;
  assert.ok(w6 > w0);

  const sparse = computeLinearRegressionForecast(noisyRows.slice(0, 3), 'orders', { minSamples: 5 });
  assert.equal(sparse.status, 'insufficient_samples');
  assert.equal(sparse.forecast.length, 0);

  const fallingRows: DataRecord[] = [50, 40, 30, 20, 10].map((val, i) => ({
    id: `f_${i}`,
    timestamp: new Date(t0 + i * 86_400_000).toISOString(),
    label: `d${i}`,
    region: '华南',
    category: '家居',
    orders: val,
  }));
  const clamped = computeLinearRegressionForecast(fallingRows, 'orders', {
    horizon: 7,
    clampNonNegative: true,
  });
  assert.equal(clamped.status, 'ok');
  assert.equal(clamped.trendDirection, 'down');
  assert.ok(clamped.forecast.every((fp) => fp.predicted >= 0 && fp.lower >= 0));
});

console.log('\n[8/8] Electron 打包配置与安装包文档契约测试');
test('Electron 双产物命名独立且全部脚本与说明文档均已纳入下载工具包', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('electron/package.json'), 'utf8')) as {
    build: {
      files: string[];
      nsis: { artifactName: string };
      portable: { artifactName: string };
    };
  };
  assert.notEqual(pkg.build.nsis.artifactName, pkg.build.portable.artifactName);
  assert.match(pkg.build.nsis.artifactName, /Setup-/);
  assert.match(pkg.build.portable.artifactName, /Portable-/);
  assert.ok(pkg.build.files.includes('app-config.json'));

  const cfg = JSON.parse(fs.readFileSync(path.resolve('electron/app-config.json'), 'utf8')) as {
    appUrl: string;
  };
  assert.match(cfg.appUrl, /^https?:\/\//);

  for (const rel of [
    'electron/build-exe.bat',
    'electron/build-exe.ps1',
    'electron/README.md',
    'electron/INSTALL.md',
    '.github/workflows/build-windows-exe.yml',
  ]) {
    assert.ok(fs.existsSync(path.resolve(rel)), `缺少文件: ${rel}`);
  }

  const ps1 = fs.readFileSync(path.resolve('electron/build-exe.ps1'), 'utf8');
  assert.match(ps1, /UseChinaMirror/);
  assert.match(ps1, /npmmirror/);
  assert.match(ps1, /INSTALL\.md/);

  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverText, /electron\/app-config\.json/);
  assert.match(serverText, /electron\/build-exe\.ps1/);
  assert.match(serverText, /electron\/INSTALL\.md/);
  assert.match(serverText, /build-windows-exe\.yml/);
});

console.log('\n[9/9] PostgreSQL / MySQL 直连沙箱与安全规则契约测试');
test('validateReadOnlySql 放行单条 SELECT/WITH 并忽略字符串字面量内的关键词', () => {
  const ok1 = validateReadOnlySql("SELECT id, 'DROP TABLE demo' AS note FROM orders LIMIT 10;", 'postgres');
  assert.equal(ok1.ok, true);
  if (ok1.ok) assert.ok(!ok1.sql.endsWith(';'));

  const ok2 = validateReadOnlySql(
    'WITH daily AS (SELECT dt, SUM(amount) AS total FROM sales GROUP BY dt) SELECT * FROM daily',
    'mysql',
  );
  assert.equal(ok2.ok, true);
});

test('validateReadOnlySql 拦截多语句、写入/DDL/DCL、加锁、文件导出与休眠攻击', () => {
  const blockedSamples: Array<[string, 'postgres' | 'mysql']> = [
    ['SELECT 1; DROP TABLE users', 'postgres'],
    ['DELETE FROM orders WHERE id = 1', 'postgres'],
    ['UPDATE users SET role = 1', 'mysql'],
    ['INSERT INTO logs VALUES (1)', 'postgres'],
    ['SELECT * FROM orders FOR UPDATE', 'postgres'],
    ['SELECT * INTO temp_tbl FROM orders', 'postgres'],
    ["SELECT * INTO OUTFILE '/tmp/x' FROM orders", 'mysql'],
    ['SELECT pg_sleep(10)', 'postgres'],
    ['SELECT SLEEP(5)', 'mysql'],
    ['SELECT /*!50000 1 */', 'mysql'],
    ['SELECT $$hello$$', 'postgres'],
    ['SELECT /* unclosed comment', 'postgres'],
  ];
  for (const [sql, dialect] of blockedSamples) {
    const res = validateReadOnlySql(sql, dialect);
    assert.equal(res.ok, false, `应当拦截: ${sql}`);
  }
});

test('wrapSqlWithRowLimit、validateDbConnectionInput 与 sanitizeDbErrorMessage 符合安全边界', () => {
  assert.match(wrapSqlWithRowLimit('SELECT 1 AS ok', 50), /LIMIT 51$/);
  assert.match(wrapSqlWithRowLimit('SELECT 1 AS ok', 9999), /LIMIT 501$/);

  const valid = validateDbConnectionInput({
    dialect: 'postgres',
    dbHost: 'db.example.com',
    dbPort: 5432,
    dbName: 'analytics',
    dbUser: 'analytics_ro',
    secretRef: 'ANALYTICS_RO',
    dbCaRef: 'CORP_CA',
    dbTimeoutMs: 6000,
    dbMaxRows: 120,
    dbQueryTemplate: 'SELECT 1 AS ok',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.value.dbSslMode, 'verify-full');

  assert.equal(
    validateDbConnectionInput({
      dialect: 'mysql',
      dbHost: 'db.example.com',
      dbPort: 3306,
      dbName: 'analytics',
      dbUser: 'ro',
      secretRef: 'RO_PASS',
      dbSslMode: 'disable',
    }).ok,
    false,
  );
  assert.equal(
    validateDbConnectionInput({
      dialect: 'postgres',
      dbHost: 'db.example.com',
      dbPort: 5432,
      dbName: 'analytics',
      dbUser: 'ro',
      secretRef: 'bad-secret!',
    }).ok,
    false,
  );

  const sanitized = sanitizeDbErrorMessage(
    'postgres://admin:SuperSecret99@db.example.com/analytics failed -----BEGIN CERTIFICATE-----ABC-----END CERTIFICATE-----',
    ['SuperSecret99'],
  );
  assert.ok(!sanitized.includes('SuperSecret99'));
  assert.ok(!sanitized.includes('BEGIN CERTIFICATE'));
});

test('firestore.rules / blueprint / server.ts / .env.example 保持外部库直连契约同步', () => {
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rulesText, /'postgres', 'mysql'/);
  assert.match(rulesText, /dbSslMode in \['verify-full', 'verify-ca'\]/);
  assert.match(rulesText, /dbCaRef/);
  assert.match(rulesText, /lastHealthStatus/);

  const bp = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8')) as {
    entities: { DataSource: { properties: Record<string, unknown> } };
  };
  assert.ok(bp.entities.DataSource.properties.dbHost);
  assert.ok(bp.entities.DataSource.properties.dbSslMode);
  assert.ok(bp.entities.DataSource.properties.dbCaRef);
  assert.ok(bp.entities.DataSource.properties.lastHealthStatus);

  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverText, /\/api\/sources\/db\/health/);
  assert.match(serverText, /\/api\/sources\/db\/preview/);
  assert.match(serverText, /rejectUnauthorized:\s*true/);
  assert.match(serverText, /multipleStatements:\s*false/);
  assert.match(serverText, /DB_SECRET_/);
  assert.match(serverText, /DB_CA_/);

  const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
  assert.match(envExample, /DB_SECRET_EXAMPLE=/);
  assert.match(envExample, /DB_CA_EXAMPLE=/);
});

console.log('\n[10/10] AI 辅助根因诊断测试 (aiDiagnosis.ts)');
test('buildDiagnosisRequestPayload 严格剔除 maskedFields 与敏感字段并限制曲线点数', () => {
  const sampleFields: FieldDefinition[] = [
    { key: 'refundRate', label: '退款率', unit: '%', isNumeric: true, color: '#dc2626' },
    { key: 'orders', label: '订单数', isNumeric: true, color: '#2563eb' },
    { key: 'revenue', label: '营收', unit: '元', isSensitive: true, isNumeric: true, color: '#059669' },
  ];
  const sampleRecords: DataRecord[] = Array.from({ length: 50 }, (_, idx) => ({
    id: `r_${idx}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, idx)).toISOString(),
    label: `T${idx}`,
    region: idx >= 45 ? '华东' : '华北',
    category: idx >= 45 ? '服饰' : '数码',
    refundRate: idx >= 45 ? 12 + idx % 3 : 3.2,
    orders: 100 + idx,
    revenue: 9000 + idx * 10,
    isAnomaly: idx >= 47,
    anomalyMetric: 'refundRate',
  }));
  const attr = computeRootCauseAttribution({
    records: sampleRecords,
    fields: sampleFields,
    maskedFields: ['revenue'],
    targetMetric: 'refundRate',
  });
  const alert: AlertEventRecord = {
    id: 'al_test_1',
    ownerId: 'u1',
    ruleId: 'rule_1',
    ruleName: '退款率突增',
    sourceId: 'ecommerce',
    sourceName: '电商交易流',
    metric: 'refundRate',
    actualValue: 13.5,
    thresholdValue: 6,
    severity: 'critical',
    status: 'open',
    message: '退款率超阈值',
    createdAt: sampleRecords[49].timestamp,
    updatedAt: sampleRecords[49].timestamp,
  };
  const payload = buildDiagnosisRequestPayload({
    alert,
    attribution: attr,
    records: sampleRecords,
    fields: sampleFields,
    maskedFields: ['revenue'],
  });
  assert.ok(payload.seriesPoints.length <= 40);
  assert.ok(!payload.correlatedMetrics.some((m) => m.key === 'revenue'));
  assert.equal(payload.isolatedFieldCount, 1);

  const blockedCheck = sanitizeAiDiagnosisPayload({
    ...payload,
    metricKey: 'customerTag',
  });
  assert.equal(blockedCheck.ok, false);
});

test('normalizeAiDiagnosisResult 截断超长文本并生成可导出 Markdown 报告', () => {
  const longText = 'A'.repeat(500);
  const normalized = normalizeAiDiagnosisResult(
    {
      summary: longText,
      volatilityInsight: '异常窗内呈现阶跃抬升形态。',
      confidence: 'INVALID_LEVEL',
      confidenceReason: '样本充足且维度集中。',
      keyDimensions: [
        { dimensionType: 'region', dimensionValue: '华东', direction: 'up', impactSummary: '贡献最高' },
        { dimensionType: 'category', dimensionValue: '服饰', direction: 'up', impactSummary: '退货集中' },
        { dimensionType: 'region', dimensionValue: '华北', direction: 'flat', impactSummary: '基本稳定' },
        { dimensionType: 'region', dimensionValue: '华南', direction: 'down', impactSummary: '略降' },
        { dimensionType: 'region', dimensionValue: '西南', direction: 'up', impactSummary: '应被截断' },
      ],
      correlatedDrivers: [
        { metricKey: 'orders', metricLabel: '订单数', direction: 'down', hypothesis: '下单回落伴随退货上升' },
      ],
      actionItems: [
        { priority: 'high', title: '核查华东服饰履约批次', detail: '排查近两小时物流与售后工单。' },
      ],
    },
    {
      sampleCount: 36,
      generatedAt: '2026-12-19T06:00:00.000Z',
      generatedBy: 'uid_test',
      generatedByName: '测试分析师',
    },
  );
  assert.ok(normalized);
  assert.equal(normalized.summary.length, 360);
  assert.equal(normalized.confidence, 'medium');
  assert.equal(normalized.keyDimensions.length, 4);

  const md = formatDiagnosisMarkdown({
    alert: {
      id: 'al_1',
      ownerId: 'u1',
      ruleId: 'r1',
      ruleName: '退款率突增',
      sourceName: '电商交易流',
      metric: 'refundRate',
      actualValue: 13.5,
      thresholdValue: 6,
      severity: 'critical',
      status: 'open',
      message: '退款率超阈值',
      createdAt: '2026-12-19T06:00:00.000Z',
      updatedAt: '2026-12-19T06:00:00.000Z',
    },
    attribution: null,
    diagnosis: normalized,
  });
  assert.match(md, /# 异常根因诊断报告：退款率突增/);
  assert.match(md, /核心结论/);
  assert.match(md, /排查与处置建议/);
});

test('firestore.rules / blueprint / server.ts 保持 aiDiagnosis 契约同步', () => {
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rulesText, /function isValidAiDiagnosis/);
  assert.match(rulesText, /'aiDiagnosis'/);

  const bp = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8')) as {
    entities: { AlertEvent: { properties: Record<string, unknown> } };
  };
  assert.ok(bp.entities.AlertEvent.properties.aiDiagnosis);

  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverText, /\/api\/alerts\/diagnose/);
  assert.match(serverText, /ai\.interactions\.create/);
  assert.match(serverText, /gemini-helium/);
  assert.match(serverText, /store:\s*false/);
  assert.match(serverText, /User-Agent': 'aistudio-build'/);
  assert.match(serverText, /\.\/src\/lib\/aiDiagnosis\.ts/);
});

console.log('\n[11/11] Android APK 打包工程契约测试 (android-kit)');
test('android-kit 完整工程文件、配置一致性与零硬编码签名模板验证', () => {
  const requiredFiles = [
    'android-kit/package.json',
    'android-kit/app-config.json',
    'android-kit/capacitor.config.json',
    'android-kit/icon.png',
    'android-kit/build-apk.sh',
    'android-kit/build-apk.ps1',
    'android-kit/build-apk.bat',
    'android-kit/gradle-china-mirror.init.gradle',
    'android-kit/keystore.properties.example',
    'android-kit/README.md',
    'android-kit/INSTALL.md',
    'android-kit/scripts/prepare-android.mjs',
    'android-kit/www/index.html',
    'android-kit/www/offline.html',
    '.github/workflows/build-android-apk.yml',
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.resolve(rel)), `缺少文件: ${rel}`);
  }

  const appCfg = JSON.parse(fs.readFileSync(path.resolve('android-kit/app-config.json'), 'utf8')) as {
    appId: string;
    appName: string;
    appUrl: string;
    version: string;
    versionCode: number;
  };
  const capCfg = JSON.parse(fs.readFileSync(path.resolve('android-kit/capacitor.config.json'), 'utf8')) as {
    appId: string;
    appName: string;
    webDir: string;
    server?: { url?: string; errorPath?: string; allowNavigation?: string[] };
  };
  const pkgCfg = JSON.parse(fs.readFileSync(path.resolve('android-kit/package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  assert.equal(appCfg.appId, 'com.shulan.analytics');
  assert.equal(capCfg.appId, appCfg.appId);
  assert.equal(capCfg.webDir, 'www');
  assert.match(appCfg.appUrl, /^https:\/\//);
  assert.equal(capCfg.server?.url, appCfg.appUrl);
  assert.equal(capCfg.server?.errorPath, 'offline.html');
  assert.ok(pkgCfg.dependencies?.['@capacitor/core']);
  assert.ok(pkgCfg.dependencies?.['@capacitor/android']);
  assert.ok(pkgCfg.devDependencies?.['@capacitor/cli']);

  const ksExample = fs.readFileSync(path.resolve('android-kit/keystore.properties.example'), 'utf8');
  assert.match(ksExample, /storePassword=REPLACE_WITH_YOUR_STORE_PASSWORD/);
  assert.match(ksExample, /keyPassword=REPLACE_WITH_YOUR_KEY_PASSWORD/);

  const ciText = fs.readFileSync(path.resolve('.github/workflows/build-android-apk.yml'), 'utf8');
  assert.match(ciText, /ANDROID_KEYSTORE_BASE64/);
  assert.match(ciText, /if:\s*always\(\)/);
  assert.match(ciText, /ShuLanAnalytics-debug-/);
});

test('server.ts /api/download/android-kit 与 DesktopDownloadModal 保持契约同步', () => {
  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverText, /\/api\/download\/android-kit/);
  assert.match(serverText, /ShuLanAnalytics-Android-Build-Kit\.zip/);
  assert.match(serverText, /android-kit\/scripts\/prepare-android\.mjs/);
  assert.match(serverText, /ci\/build-android-apk\.yml/);

  const modalText = fs.readFileSync(path.resolve('src/components/DesktopDownloadModal.tsx'), 'utf8');
  assert.match(modalText, /\/api\/download\/android-kit/);
  assert.match(modalText, /ShuLanAnalytics-Android-Build-Kit\.zip/);
});

console.log('\n[12/12] 安全加固与数据正确性回归测试 (P0/P1/P2)');
test('netGuard.isIpBlocked 拦截全部非单播及各类 IPv4-mapped IPv6 地址，放行公网地址', () => {
  const blocked = [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:0001',
    '0:0:0:0:0:ffff:a9fe:a9fe',
    'not-an-ip',
  ];
  for (const ip of blocked) {
    assert.equal(isIpBlocked(ip), true, `应当拦截受限 IP: ${ip}`);
  }

  const allowed = ['93.184.216.34', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946'];
  for (const ip of allowed) {
    assert.equal(isIpBlocked(ip), false, `应当放行公网 IP: ${ip}`);
  }
});

test('server.ts 保持管理员白名单 403 门禁与 pinnedHttpRequest 调用', () => {
  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverText, /from '\.\/src\/lib\/netGuard\.ts'/);
  assert.match(serverText, /ProxyConcurrencyLimiter/);
  assert.match(serverText, /perUserMax/);
  assert.match(serverText, /pinnedHttpRequest/);
  assert.match(serverText, /session\.isEnvWhitelistedAdmin/);
  assert.match(serverText, /authHeaderType !== 'none'/);
  assert.match(serverText, /\/api\/sources\/db\/health/);
  assert.match(serverText, /\/api\/sources\/db\/preview/);
  assert.match(serverText, /\/api\/alerts\/deliver/);
});

test('firestore.rules 全 20 位数组校验与数据源归属校验契约生效', () => {
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rulesText, /function isStrOrOob\(/);
  assert.match(rulesText, /function isWidgetOrOob\(/);
  assert.match(rulesText, /function canWriteDatasetSource\(/);
  assert.match(rulesText, /'ecommerce', 'cloud_ops', 'user_growth'/);
});

test('parseCsvOrJson 正确处理 BOM、中文表头、双引号转义、引号内换行、缺失数值与真实时间戳', () => {
  const csv = [
    '\uFEFF时间,区域,品类,订单量,备注',
    '2026-12-01T08:30:00Z,华东,数码,"120","包含""转义""\n和第二行"',
    '2026-12-01T08:45:00Z,华东,数码,150,正常数值',
    '2026-12-01T09:00:00Z,华北,服饰,not-a-number,正常备注',
    '2026-12-01T09:30:00Z,华南,美妆,,空值记录',
  ].join('\n');

  const res = parseCsvOrJson(csv);
  assert.equal(res.records.length, 4);
  assert.equal(res.timestampMode, 'parsed');
  assert.equal(res.records[0].timestamp, '2026-12-01T08:30:00.000Z');
  assert.equal(res.records[0]['订单量'], 120);
  assert.equal(res.records[0]['备注'], '包含"转义"\n和第二行');
  assert.equal(res.records[1]['订单量'], 150);
  assert.equal(res.records[2]['订单量'], undefined);
  assert.equal(res.records[3]['订单量'], undefined);
  assert.equal(res.invalidNumericCount, 1);
  assert.equal(res.missingNumericCount, 1);
  assert.ok((res.warnings?.length ?? 0) > 0);
});

test('evaluateAlertRuleOnPoint 新维度无历史样本时返回 insufficient_samples 而非回退全局历史', () => {
  const rule: AlertRuleConfig = {
    id: 'r_dim',
    ownerId: 'u1',
    name: 'Z-Score 分维度预警',
    sourceId: 'ecommerce',
    metric: 'orders',
    mode: 'zscore',
    operator: 'gt',
    threshold: 2.5,
    severity: 'warning',
    enabled: true,
    notifyWebhook: false,
    minSamples: 3,
    consecutiveRequired: 1,
    cooldownSeconds: 60,
    dimensionKey: 'region',
  };
  const t0 = 1_700_000_000_000;
  const globalHistory: DataRecord[] = [100, 102, 98, 101, 99].map((v, i) => ({
    id: `h_${i}`,
    timestamp: new Date(t0 + i * 10_000).toISOString(),
    label: `h${i}`,
    region: '华东',
    category: '数码',
    orders: v,
  }));
  const newDimPoint: DataRecord = {
    id: 'p_new',
    timestamp: new Date(t0 + 60_000).toISOString(),
    label: 'p_new',
    region: '西北',
    category: '数码',
    orders: 500,
  };
  const outcome = evaluateAlertRuleOnPoint({
    rule,
    sourceName: '电商',
    point: newDimPoint,
    history: globalHistory,
    activeAlerts: [],
    streakMap: new Map(),
    nowMs: t0 + 60_000,
    ownerId: 'u1',
    localOnly: true,
  });
  assert.equal(outcome.kind, 'none');
  if (outcome.kind === 'none') {
    assert.equal(outcome.reason, 'insufficient_samples');
  }
});

test('runKMeansClustering 排除缺失/非有限值样本并统计 skippedIncompleteCount', () => {
  const fields: FieldDefinition[] = [
    { key: 'orders', label: '订单量', isNumeric: true, color: '#2563EB' },
    { key: 'revenue', label: '营收', isNumeric: true, color: '#059669' },
  ];
  const rows: DataRecord[] = [
    { id: 'c1', timestamp: '2026-12-01T00:00:00Z', label: '1', region: '华东', category: 'A', orders: 10, revenue: 100 },
    { id: 'c2', timestamp: '2026-12-01T00:01:00Z', label: '2', region: '华东', category: 'A', orders: 12, revenue: 110 },
    { id: 'c3', timestamp: '2026-12-01T00:02:00Z', label: '3', region: '华北', category: 'B', orders: 90, revenue: 900 },
    { id: 'c4', timestamp: '2026-12-01T00:03:00Z', label: '4', region: '华北', category: 'B', orders: 95, revenue: 920 },
    { id: 'c_bad', timestamp: '2026-12-01T00:04:00Z', label: '5', region: '华南', category: 'C', orders: 50 },
  ];
  const res = runKMeansClustering(rows, ['orders', 'revenue'], fields, 2);
  assert.equal(res.skippedIncompleteCount, 1);
  assert.equal(res.assignments.c_bad, undefined);
  assert.equal(res.clusters.reduce((acc, c) => acc + c.count, 0), 4);
});

console.log('\n[13/13] 体验优化与双主题契约测试');
test('parseCsvOrJson 支持字段类型手动覆盖 (number / text)', () => {
  const csv = [
    'timestamp,batch_code,score',
    '2026-12-01T08:00:00Z,001,92',
    '2026-12-01T08:01:00Z,002,88',
    '2026-12-01T08:02:00Z,003,not_num',
  ].join('\n');

  const auto = parseCsvOrJson(csv);
  assert.equal(auto.fields.find((f) => f.key === 'batch_code')?.isNumeric, true);

  const overridden = parseCsvOrJson(csv, {
    fieldTypeOverrides: { batch_code: 'text', score: 'number' },
  });
  assert.equal(overridden.fields.find((f) => f.key === 'batch_code')?.isNumeric, false);
  assert.equal(overridden.fields.find((f) => f.key === 'score')?.isNumeric, true);
  assert.equal(overridden.records[0].batch_code, '1');
  assert.equal(overridden.records[2].score, undefined);
  assert.equal(overridden.invalidNumericCount, 1);
});

test('Tailwind v4 双主题配置与本地全量导出/白名单提示契约完整', () => {
  const cssText = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
  assert.match(cssText, /@custom-variant dark \(/);
  assert.doesNotMatch(cssText, /!important/);

  const htmlText = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.match(htmlText, /shulan_theme_mode/);

  const exportText = fs.readFileSync(path.resolve('src/components/ExportModal.tsx'), 'utf8');
  assert.match(exportText, /useLocalFullExport/);
  assert.match(exportText, /本地全量导出/);

  const sourcesText = fs.readFileSync(path.resolve('src/components/views/DataSourcesView.tsx'), 'utf8');
  assert.match(sourcesText, /导入前预览/);
  assert.match(sourcesText, /ADMIN_EMAIL_WHITELIST/);

  const alertsText = fs.readFileSync(path.resolve('src/components/views/AlertsView.tsx'), 'utf8');
  assert.match(alertsText, /ADMIN_EMAIL_WHITELIST/);
});

console.log('\n[14/14] 复核报告缺陷修复回归测试 (D-01/02/06/07/08/09/10)');
test('parseCsvOrJson 拦截未闭合引号并返回带行号错误 (D-08)', () => {
  const broken = 'timestamp,note\n2026-12-01T00:00:00Z,"unterminated';
  const res = parseCsvOrJson(broken);
  assert.equal(res.records.length, 0);
  assert.ok(res.error && res.error.includes('第 2 行') && res.error.includes('未闭合'));
});

test('parseCsvOrJson 自动重命名重复表头并告警避免丢列 (D-09)', () => {
  const dup = 'a,a,b\n1,2,3\n4,5,6';
  const res = parseCsvOrJson(dup);
  assert.equal(res.error, undefined);
  assert.equal(res.records[0]['a'], 1);
  assert.equal(res.records[0]['a_2'], 2);
  assert.equal(res.records[0]['b'], 3);
  assert.ok(res.warnings?.some((w) => w.includes('重复表头')));
});

test('parseCsvOrJson 保护 timestamp/id/isAnomaly 规范字段不被输入覆盖 (D-06)', () => {
  const csv = 'id,timestamp,isAnomaly,orders\nevil_id,bad-time,true,120';
  const csvRes = parseCsvOrJson(csv);
  assert.equal(csvRes.records[0].id, 'imp_1');
  assert.equal(csvRes.timestampMode, 'synthetic');
  assert.equal(Number.isNaN(Date.parse(csvRes.records[0].timestamp)), false);
  assert.equal(csvRes.records[0].isAnomaly, undefined);
  assert.equal(csvRes.records[0].raw_id, 'evil_id');
  assert.equal(csvRes.records[0].raw_timestamp, 'bad-time');
  assert.ok(csvRes.warnings?.some((w) => w.includes('raw_timestamp')));

  const json = JSON.stringify([
    { id: 'spoofed', timestamp: 'not-a-date', isAnomaly: true, orders: 42 },
  ]);
  const jsonRes = parseCsvOrJson(json);
  assert.equal(jsonRes.records[0].id, 'imp_1');
  assert.equal(jsonRes.timestampMode, 'synthetic');
  assert.equal(jsonRes.records[0].isAnomaly, undefined);
  assert.equal(jsonRes.records[0].raw_id, 'spoofed');
  assert.equal(jsonRes.records[0].orders, 42);
});

test('resolveStableDeliveryId 复用合法标识并拒绝非法值 (D-07)', () => {
  assert.equal(
    resolveStableDeliveryId('dlv_al123_retry', () => 'fallback_1'),
    'dlv_al123_retry',
  );
  assert.equal(
    resolveStableDeliveryId('bad id with spaces!', () => 'fallback_2'),
    'fallback_2',
  );
  assert.equal(resolveStableDeliveryId(undefined, () => 'fallback_3'), 'fallback_3');
});

test('ProxyConcurrencyLimiter 按用户与工作区隔离并发且释放后无残留 (D-10)', () => {
  const limiter = new ProxyConcurrencyLimiter({
    globalMax: 4,
    perUserMax: 2,
    perWorkspaceMax: 2,
  });
  const u1a = limiter.acquire('u1', 'wsA');
  const u1b = limiter.acquire('u1', 'wsA');
  assert.equal(u1a.ok, true);
  assert.equal(u1b.ok, true);

  const u1c = limiter.acquire('u1', 'wsA');
  assert.equal(u1c.ok, false);
  if (!u1c.ok) assert.equal(u1c.scope, 'user');

  // Another user in another workspace is NOT blocked by u1
  const u2a = limiter.acquire('u2', 'wsB');
  assert.equal(u2a.ok, true);

  // Another user in wsA IS limited by workspace cap
  const u3wsA = limiter.acquire('u3', 'wsA');
  assert.equal(u3wsA.ok, false);
  if (!u3wsA.ok) assert.equal(u3wsA.scope, 'workspace');

  if (u1a.ok) u1a.release();
  if (u1b.ok) u1b.release();
  if (u2a.ok) u2a.release();
  const snap = limiter.getSnapshot();
  assert.equal(snap.globalActive, 0);
  assert.equal(snap.trackedUsers, 0);
  assert.equal(snap.trackedWorkspaces, 0);
});

test('工作区角色文档解析与服务端 tier 映射默认安全回落 (D-02)', () => {
  assert.equal(
    parseWorkspaceRoleFromFirestoreDoc({ fields: { role: { stringValue: 'analyst' } } }),
    'analyst',
  );
  assert.equal(
    parseWorkspaceRoleFromFirestoreDoc({ fields: { role: { stringValue: 'owner' } } }),
    null,
  );
  assert.equal(resolveEffectiveServerTier(true, null), 'admin');
  assert.equal(resolveEffectiveServerTier(false, 'admin'), 'admin');
  assert.equal(resolveEffectiveServerTier(false, 'analyst'), 'analyst');
  assert.equal(resolveEffectiveServerTier(false, 'viewer'), 'public');
  assert.equal(resolveEffectiveServerTier(false, null), 'public');
});

test('package-lock.json 与 package.json 保持同步 (D-01)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    name: string;
    version: string;
    engines?: { node?: string };
    dependencies: Record<string, string>;
  };
  const lock = JSON.parse(fs.readFileSync(path.resolve('package-lock.json'), 'utf8')) as {
    name: string;
    version: string;
    packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
  };
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages['']?.dependencies?.['ipaddr.js'], pkg.dependencies['ipaddr.js']);
  assert.ok(lock.packages['node_modules/ipaddr.js']?.version?.startsWith('2.'));
  assert.ok(pkg.engines?.node);
});

test('前后端复用 sharedPrimitives 且组件无粘连动态 Tailwind 类名', () => {
  const serverText = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  const statsText = fs.readFileSync(path.resolve('src/lib/stats.ts'), 'utf8');
  const exportText = fs.readFileSync(path.resolve('src/lib/exportUtils.ts'), 'utf8');
  assert.match(serverText, /from '\.\/src\/lib\/sharedPrimitives\.ts'/);
  assert.match(statsText, /from '\.\/sharedPrimitives\.ts'/);
  assert.match(exportText, /from '\.\/sharedPrimitives\.ts'/);
  assert.doesNotMatch(serverText, /function neutralizeCsvCell\(/);
  assert.doesNotMatch(serverText, /function computePercentileR7\(/);

  const scanDir = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...scanDir(full));
      else if (entry.name.endsWith('.tsx')) out.push(full);
    }
    return out;
  };
  const fusedHits: string[] = [];
  for (const file of scanDir(path.resolve('src'))) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/className=\{`[^`]*[^ $]\$\{/.test(line)) {
        fusedHits.push(`${path.relative(process.cwd(), file)}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(fusedHits, []);
});

test('Electron 离线重试页无引号冲突且打包图标为合法 512x512 PNG', () => {
  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  const m = mainSrc.match(/function buildOfflineHtml[\s\S]*?\n\}/);
  assert.ok(m, '未找到 buildOfflineHtml 函数');
  const fn = new Function(
    'escapeHtml',
    'validateHttpUrl',
    'APP_CONFIG',
    'FALLBACK_APP_URL',
    `${m[0]}\nreturn buildOfflineHtml;`,
  ) as (
    esc: (s: unknown) => string,
    val: (u: unknown) => string | null,
    cfg: { appName: string },
    fb: string,
  ) => (t: string, e: string) => string;

  const dataUrl = fn(
    (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'),
    (u) => (/^https?:\/\//i.test(String(u)) ? String(u) : null),
    { appName: '数澜分析' },
    'https://example.com',
  )('https://example.com/app', 'ERR_INTERNET_DISCONNECTED');
  const html = decodeURIComponent(dataUrl.replace(/^data:text\/html;charset=utf-8,/, ''));
  assert.doesNotMatch(html, /onclick=/);
  assert.match(html, /data-url="https:\/\/example\.com\/app"/);
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, '离线页缺少脚本监听');
  assert.doesNotThrow(() => new Function(scriptMatch[1]));

  for (const iconPath of ['public/pwa-512x512.png', 'electron/icon.png', 'android-kit/icon.png']) {
    const buf = fs.readFileSync(path.resolve(iconPath));
    assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(buf.readUInt32BE(16) >= 512 && buf.readUInt32BE(20) >= 512);
  }
});

console.log(`\n测试汇总: 通过 ${passed} 项，失败 ${failed} 项\n`);
if (failed > 0) {
  process.exit(1);
}
