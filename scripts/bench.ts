import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  computeSummary,
  parseCsvOrJson,
  reconcileTimeSeries,
  runKMeansClustering,
} from '../src/lib/stats';
import { computeRootCauseAttribution } from '../src/lib/attribution';
import { evaluateAlertRuleOnPoint, type AlertRuleStreakState } from '../src/lib/alertEngine';
import { generateInitialSeries } from '../src/lib/datasets';
import type { AlertEventRecord, AlertRuleConfig, DataRecord, FieldDefinition } from '../src/types';

function makeLargeDataset(count: number): DataRecord[] {
  const base = generateInitialSeries('ecommerce', 50);
  const out: DataRecord[] = [];
  const startMs = Date.now() - count * 10_000;
  for (let i = 0; i < count; i += 1) {
    const template = base[i % base.length];
    out.push({
      ...template,
      id: `bench_${i}`,
      timestamp: new Date(startMs + i * 10_000).toISOString(),
      orders: 320 + (i % 13) * 18 - (i > count - 200 ? 110 : 0),
      revenue: 79000 + (i % 13) * 4450 - (i > count - 200 ? 27000 : 0),
      refundRate: i > count - 200 ? 8.4 : 2.1 + (i % 5) * 0.2,
    });
  }
  return out;
}

const fields: FieldDefinition[] = [
  { key: 'orders', label: '订单量', unit: '单', isNumeric: true, color: '#2563EB' },
  { key: 'revenue', label: '交易额', unit: '元', isNumeric: true, isSensitive: true, color: '#0F172A' },
  { key: 'conversionRate', label: '转化率', unit: '%', isNumeric: true, color: '#059669' },
  { key: 'refundRate', label: '退款率', unit: '%', isNumeric: true, color: '#DC2626' },
];

async function main() {
  console.log('\n=== 数澜分析轻量性能基准测试 ===\n');

  // Benchmark 1: 5,000 records summary + reconcile + root-cause attribution
  const records5k = makeLargeDataset(5000);
  const t1Start = performance.now();
  const reconciled = reconcileTimeSeries(records5k, { windowMode: 'all' });
  const summary = computeSummary(reconciled.records.map((r) => r.revenue));
  const attribution = computeRootCauseAttribution({
    records: reconciled.records,
    fields,
    maskedFields: [],
    targetMetric: 'revenue',
  });
  const t1Ms = performance.now() - t1Start;
  console.log(
    `[1] PASS 5,000 条样本整理+统计+归因: ${t1Ms.toFixed(1)} ms (SLA <= 250 ms) | 均值=${summary.mean.toFixed(0)} 区域Top1=${attribution.regionBreakdown[0]?.dimensionValue || '-'}`,
  );
  assert.ok(t1Ms <= 250, `5k stats/attribution exceeded SLA: ${t1Ms.toFixed(1)}ms`);

  // Benchmark 2: 20 rules x 1,000 points alert state machine evaluation
  const rules20: AlertRuleConfig[] = Array.from({ length: 20 }, (_, i) => ({
    id: `bench_rule_${i}`,
    ownerId: 'bench',
    name: `基准规则_${i}`,
    sourceId: 'ecommerce',
    metric: i % 2 === 0 ? 'refundRate' : 'orders',
    mode: 'threshold',
    operator: i % 2 === 0 ? 'gt' : 'lt',
    threshold: i % 2 === 0 ? 5.5 : 240,
    severity: i % 3 === 0 ? 'info' : 'warning',
    enabled: true,
    notifyWebhook: false,
    minSamples: 5,
    consecutiveRequired: 2,
    cooldownSeconds: 60,
    dimensionKey: i % 2 === 0 ? 'region' : 'category',
    escalateAfterCount: 3,
    autoResolve: true,
    recoveryStreak: 2,
  }));
  const records1k = records5k.slice(-1000);
  const streakMap = new Map<string, AlertRuleStreakState>();
  const activeAlerts: AlertEventRecord[] = [];
  const t2Start = performance.now();
  let transitions = 0;
  for (let i = 0; i < records1k.length; i += 1) {
    const pt = records1k[i];
    const nowMs = Date.parse(pt.timestamp);
    for (let r = 0; r < rules20.length; r += 1) {
      const outcome = evaluateAlertRuleOnPoint({
        rule: rules20[r],
        sourceName: '电商',
        point: pt,
        history: [],
        activeAlerts,
        streakMap,
        nowMs,
        ownerId: 'bench',
        localOnly: true,
        ignoreMinSamples: true,
      });
      if (outcome.kind !== 'none') transitions += 1;
    }
  }
  const t2Ms = performance.now() - t2Start;
  console.log(
    `[2] PASS 20 规则 × 1,000 点预警评估: ${t2Ms.toFixed(1)} ms (SLA <= 150 ms) | 状态迁移=${transitions}`,
  );
  assert.ok(t2Ms <= 150, `Alert evaluation exceeded SLA: ${t2Ms.toFixed(1)}ms`);

  // Benchmark 3: RFC-4180 CSV parsing with quoted newlines & escaped quotes (1,000 rows)
  const csvRows = ['timestamp,region,category,orders,revenue,note'];
  for (let i = 0; i < 1000; i += 1) {
    csvRows.push(
      `2026-12-01T${String(Math.floor(i / 60) % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z,华东,数码3C,${200 + (i % 50)},${50000 + i * 10},"备注 ""批次${i}""\n第二行"`,
    );
  }
  const csvText = csvRows.join('\n');
  const t3Start = performance.now();
  const parsedCsv = parseCsvOrJson(csvText);
  const t3Ms = performance.now() - t3Start;
  assert.equal(parsedCsv.records.length, 200, 'CSV benchmark must respect the 200-row import cap');
  console.log(
    `[3] PASS 1,000 行 RFC-4180 CSV 解析(含引号换行, 截断至200条): ${t3Ms.toFixed(1)} ms (SLA <= 200 ms) | 时间模式=${parsedCsv.timestampMode}`,
  );
  assert.ok(t3Ms <= 200, `CSV parse exceeded SLA: ${t3Ms.toFixed(1)}ms`);

  // Benchmark 4: K-Means++ clustering on 400 rows x 3 features (k=4)
  const clusterRows = records5k.slice(-400);
  const t4Start = performance.now();
  const km = runKMeansClustering(clusterRows, ['orders', 'revenue', 'refundRate'], fields, 4);
  const t4Ms = performance.now() - t4Start;
  assert.equal(km.k, 4, 'K-Means benchmark must return 4 clusters');
  console.log(
    `[4] PASS 400 条 × 3 特征 K-Means++ 聚类 (k=4): ${t4Ms.toFixed(1)} ms (SLA <= 250 ms) | 轮廓系数=${km.silhouetteScore.toFixed(3)}`,
  );
  assert.ok(t4Ms <= 250, `K-Means clustering exceeded SLA: ${t4Ms.toFixed(1)}ms`);

  // Benchmark 5: Optional HTTP concurrency probe against localhost:3000/api/health
  let httpStatus: 'PASS' | 'SKIP' = 'SKIP';
  const targetUrl = process.env.BENCH_URL || 'http://127.0.0.1:3000/api/health';
  try {
    const probe = await fetch(targetUrl, { signal: AbortSignal.timeout(1000) });
    if (probe.ok) {
      const latencies: number[] = [];
      let errors = 0;
      const concurrency = 20;
      const runBatch = async () => {
        const s = performance.now();
        try {
          const r = await fetch(targetUrl, { signal: AbortSignal.timeout(2000) });
          if (!r.ok) errors += 1;
        } catch {
          errors += 1;
        }
        latencies.push(performance.now() - s);
      };
      await Promise.all(Array.from({ length: concurrency }, () => runBatch()));
      latencies.sort((a, b) => a - b);
      const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
      console.log(
        `[5] PASS 并发健康探针 (${concurrency} 并发): P95=${p95.toFixed(1)} ms (SLA <= 250 ms) | 错误=${errors}`,
      );
      assert.equal(errors, 0, 'Health probe returned errors');
      assert.ok(p95 <= 250, `Health probe P95 exceeded SLA: ${p95.toFixed(1)}ms`);
      httpStatus = 'PASS';
    } else {
      console.log(`[5] SKIP 并发健康探针: 目标返回 HTTP ${probe.status}，未计入在线 SLA 通过项。`);
    }
  } catch {
    console.log('[5] SKIP 并发健康探针: 本地服务未在当前进程响应，跳过在线探测（不计为通过）。');
  }

  if (httpStatus === 'PASS') {
    console.log('\n基准测试完成：4 项计算基准 + 1 项在线探针全部 PASS。\n');
  } else {
    console.log('\n基准测试完成：4 项计算基准 PASS，1 项在线探针 SKIP（请启动服务后复跑以获取完整在线 SLA）。\n');
  }
}

void main();
