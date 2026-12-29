import { useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  ChevronDown,
  Database,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  AUDIT_ACTION_LABELS,
  type AlertEventRecord,
  type AuditAction,
  type AuditLogRecord,
  type IngestionCheckpointRecord,
  type OpsMetricsSnapshot,
  type QuarantineItemRecord,
} from '../../types';
import { formatMonthDayTime, getLocalTimezoneLabel } from '../../lib/format';

interface OpsCenterViewProps {
  workspaceName: string;
  isSignedIn: boolean;
  isAdmin: boolean;
  opsMetrics: OpsMetricsSnapshot | null;
  opsLoading: boolean;
  opsError: string | null;
  onRefreshOpsMetrics: () => void;
  auditLogs: AuditLogRecord[];
  alerts: AlertEventRecord[];
  checkpointsBySource: Record<string, IngestionCheckpointRecord>;
  quarantineItems: QuarantineItemRecord[];
  onExportBackup: () => void;
  onCleanupExpired: () => void;
  cleaningUp: boolean;
}

const LIFECYCLE_POLICY_ROWS = [
  {
    layer: '热样本业务记录（public / analyst / admin）',
    retention: '7 / 30 / 90 天（按数据源配置）',
    archive: 'NDJSON 冷归档导出（数据源页）',
    deletion: '管理员一键清理过期文档',
  },
  {
    layer: '隔离队列（quarantine）',
    retention: '最长 30 天',
    archive: '修正重放后可丢弃',
    deletion: '过期清理或人工删除',
  },
  {
    layer: '公开统计聚合桶（rollups）',
    retention: '90 天滚动保留',
    archive: 'JSON/Markdown 报告快照',
    deletion: '到期自动标记并支持批量清理',
  },
  {
    layer: '告警投递审计（alerts/*/deliveries）',
    retention: '每事件保留最近 20 条查询窗口',
    archive: '随配置快照核查',
    deletion: '规则禁止修改或删除（不可篡改）',
  },
  {
    layer: '工作区操作审计（auditLogs）',
    retention: '建议 180 天滚动保留（查询限 100 条）',
    archive: '定期导出归档审计记录',
    deletion: '规则禁止任何角色修改或删除',
  },
  {
    layer: '仪表盘、规则、数据源与权限策略',
    retention: '随工作区长期保存',
    archive: '支持一键 JSON 配置快照备份',
    deletion: '仅管理员可显式删除配置',
  },
];

const PERF_SLA_TARGETS = [
  { metric: '单数据集统计与原因定位耗时', scale: '5,000 条记录', target: '≤ 150 ms', command: 'npm run bench' },
  { metric: '批量告警评估吞吐', scale: '20 条规则 × 1,000 点', target: '≤ 80 ms', command: 'npm run bench' },
  { metric: '并发健康与过滤接口响应', scale: '20 并发请求', target: '失败率 0% · P95 ≤ 250 ms', command: 'npm run bench' },
  { metric: '实时流默认刷新频率', scale: '单浏览器标签页', target: '2–5 秒平滑推送', command: '仪表盘控制条' },
];

export function OpsCenterView({
  workspaceName,
  isSignedIn,
  isAdmin,
  opsMetrics,
  opsLoading,
  opsError,
  onRefreshOpsMetrics,
  auditLogs,
  alerts,
  checkpointsBySource,
  quarantineItems,
  onExportBackup,
  onCleanupExpired,
  cleaningUp,
}: OpsCenterViewProps) {
  const [actionFilter, setActionFilter] = useState<'all' | AuditAction>('all');
  const [searchText, setSearchText] = useState('');
  const [showTechBaseline, setShowTechBaseline] = useState(false);

  const deliveryStats = useMemo(() => {
    const dispatched = alerts.filter(
      (a) => a.deliveryStatus === 'sent' || a.deliveryStatus === 'failed',
    );
    const sent = dispatched.filter((a) => a.deliveryStatus === 'sent').length;
    const failed = dispatched.filter((a) => a.deliveryStatus === 'failed').length;
    const rate = dispatched.length > 0 ? Math.round((sent / dispatched.length) * 100) : null;
    return { total: dispatched.length, sent, failed, rate };
  }, [alerts]);

  const dataLagInfo = useMemo(() => {
    const stamps = Object.values(checkpointsBySource)
      .map((cp) => (cp.lastSuccessAt ? Date.parse(cp.lastSuccessAt) : NaN))
      .filter((t) => !Number.isNaN(t));
    if (stamps.length === 0) return { label: '暂无外部拉取记录', lagSeconds: null as number | null };
    const newest = Math.max(...stamps);
    const lagSec = Math.max(0, Math.round((Date.now() - newest) / 1000));
    const text =
      lagSec < 60
        ? `${lagSec} 秒前`
        : lagSec < 3600
          ? `${Math.floor(lagSec / 60)} 分钟前`
          : `${Math.floor(lagSec / 3600)} 小时前`;
    return { label: `最近成功同步 ${text}`, lagSeconds: lagSec };
  }, [checkpointsBySource]);

  const filteredLogs = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (actionFilter !== 'all' && log.action !== actionFilter) return false;
      if (!kw) return true;
      return (
        log.actorEmail.toLowerCase().includes(kw) ||
        log.targetLabel.toLowerCase().includes(kw) ||
        log.summary.toLowerCase().includes(kw)
      );
    });
  }, [auditLogs, actionFilter, searchText]);

  const pendingQuarantine = quarantineItems.filter((q) => q.status === 'pending').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">业务运行监控、操作审计与数据生命周期</h2>
          <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
            工作区「{workspaceName}」· {isSignedIn ? '已接入云端服务健康监控与不可篡改操作审计' : '当前处于本地演示模式，展示实时推流统计与预设规则运行态'}。
          </p>
        </div>

        <button
          type="button"
          onClick={onRefreshOpsMetrics}
          disabled={opsLoading || !isSignedIn}
          className="inline-flex items-center gap-1.5 h-10 sm:h-9 px-3.5 text-xs font-medium text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${opsLoading ? 'animate-spin' : ''}`} />
          刷新监控指标
        </button>
      </div>

      {/* Health KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
          <div className="text-xs text-slate-500 flex items-center gap-1.5 dark:text-slate-400">
            <Activity className="w-3.5 h-3.5 text-slate-400" />
            服务端接口失败率
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {opsMetrics ? `${opsMetrics.errorRatePct}%` : isSignedIn ? '待采集' : '演示运行'}
          </div>
          <p className="text-xs text-slate-500 mt-1 tabular-nums dark:text-slate-400">
            {opsMetrics
              ? `共 ${opsMetrics.totalRequests} 次请求 · 异常 ${opsMetrics.errorRequests} 次`
              : isSignedIn
                ? opsError || '点击「刷新监控指标」采集实时接口健康度'
                : '本地分析引擎运行正常 · 登录后读取云端遥测'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">接口平均 / P95 延迟</div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {opsMetrics
              ? `${opsMetrics.avgLatencyMs} / ${opsMetrics.p95LatencyMs} ms`
              : isSignedIn
                ? '待采集'
                : '即时响应'}
          </div>
          <p className="text-xs text-slate-500 mt-1 tabular-nums dark:text-slate-400">
            {opsMetrics
              ? `样本窗口 ${opsMetrics.sampleWindowSize} 条`
              : isSignedIn
                ? '近 500 次接口响应延迟窗口（刷新后更新）'
                : '浏览器本地统计引擎直接运算，零网络排队'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">告警处置与外发投递率</div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {deliveryStats.rate !== null ? `${deliveryStats.rate}%` : `${alerts.length} 条记录`}
          </div>
          <p className="text-xs text-slate-500 mt-1 tabular-nums dark:text-slate-400">
            {deliveryStats.total > 0
              ? `已送达 ${deliveryStats.sent} · 失败 ${deliveryStats.failed} · 隔离待处置 ${pendingQuarantine}`
              : `当前预警事件 ${alerts.length} 条 · 隔离待处置 ${pendingQuarantine} 条`}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 dark:bg-slate-900 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">进程负载与数据同步点</div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {opsMetrics
              ? `${opsMetrics.memoryHeapUsedMb} MB`
              : `${Object.keys(checkpointsBySource).length} 个同步点`}
          </div>
          <p className="text-xs text-slate-500 mt-1 tabular-nums dark:text-slate-400">
            {opsMetrics ? `RSS ${opsMetrics.memoryRssMb} MB · 去重缓存 ${opsMetrics.dedupeCacheSize}` : dataLagInfo.label}
          </p>
        </div>
      </div>

      {/* API Route breakdown */}
      {opsMetrics && opsMetrics.routes.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
          <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-3 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">接口分组请求与延迟明细</h3>
            <span className="text-xs text-slate-500 font-mono tabular-nums dark:text-slate-400">
              运行时长 {Math.floor(opsMetrics.uptimeSeconds / 60)}m {opsMetrics.uptimeSeconds % 60}s
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2.5 px-5">接口路径</th>
                  <th className="py-2.5 px-4 text-right">调用次数</th>
                  <th className="py-2.5 px-4 text-right">异常次数</th>
                  <th className="py-2.5 px-5 text-right">平均延迟</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {opsMetrics.routes.map((r) => (
                  <tr key={r.route} className="h-10 hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                    <td className="px-5 font-mono text-slate-800 dark:text-slate-200">{r.route}</td>
                    <td className="px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">{r.count}</td>
                    <td
                      className={`px-4 text-right font-mono tabular-nums ${
                        r.errorCount > 0 ? 'text-red-600 font-medium dark:text-red-400' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {r.errorCount}
                    </td>
                    <td className="px-5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                      {r.avgLatencyMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Audit Log Panel */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 dark:text-slate-100">
              <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              工作区操作审计日志
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
              安全规则强制禁止任何角色修改或删除审计记录 · 仅展示最近 100 条关键操作（脱敏摘要，绝无明文密钥）。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="按操作类型筛选审计日志"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value as 'all' | AuditAction)}
              className="h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
            >
              <option value="all">全部动作</option>
              {Object.entries(AUDIT_ACTION_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.25" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="筛选邮箱 / 对象 / 摘要"
                className="h-8 pl-8 pr-3 text-xs bg-white border border-slate-200 rounded-lg w-48 focus:outline-none focus:border-slate-400 dark:bg-slate-900 dark:border-slate-800"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 px-5 whitespace-nowrap">
                  时间 <span className="font-normal text-slate-400">({getLocalTimezoneLabel()})</span>
                </th>
                <th className="py-2.5 px-4 whitespace-nowrap">操作类型</th>
                <th className="py-2.5 px-4 whitespace-nowrap">操作人</th>
                <th className="py-2.5 px-4 whitespace-nowrap">目标对象</th>
                <th className="py-2.5 px-4 whitespace-nowrap">结果</th>
                <th className="py-2.5 px-5">脱敏摘要</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-6 text-center text-slate-500 dark:text-slate-400">
                    <p className="font-medium text-slate-700 dark:text-slate-200">
                      {isSignedIn ? '暂无符合筛选条件的操作审计记录' : '登录工作区后自动启用不可篡改操作审计'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1 dark:text-slate-400">
                      每当成员执行登录、权限变更、数据源接入、受控导出、异常处置或配置备份时，系统均会在此留存脱敏审计流水。
                    </p>
                  </td>
                </tr>
              ) : (
                filteredLogs.slice(0, 60).map((log) => (
                  <tr key={log.logId} className="hover:bg-slate-50/70 h-11 dark:hover:bg-slate-800/70">
                    <td className="px-5 font-mono tabular-nums text-slate-500 whitespace-nowrap dark:text-slate-400">
                      {formatMonthDayTime(log.createdAt)}
                    </td>
                    <td className="px-4 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                      {AUDIT_ACTION_LABELS[log.action] || log.action}
                    </td>
                    <td className="px-4 text-slate-700 whitespace-nowrap dark:text-slate-200">
                      {log.actorEmail || log.actorUid}
                      <span className="text-slate-400 ml-1">({log.actorRole})</span>
                    </td>
                    <td className="px-4 text-slate-700 whitespace-nowrap max-w-[180px] truncate dark:text-slate-200">
                      {log.targetLabel || log.targetId}
                    </td>
                    <td className="px-4 whitespace-nowrap">
                      <span
                        className={
                          log.outcome === 'success'
                            ? 'text-emerald-700 font-medium dark:text-emerald-400'
                            : log.outcome === 'denied'
                              ? 'text-amber-700 font-medium dark:text-amber-400'
                              : 'text-red-600 font-medium dark:text-red-400'
                        }
                      >
                        {log.outcome === 'success' ? '成功' : log.outcome === 'denied' ? '已拦截' : '失败'}
                      </span>
                    </td>
                    <td className="px-5 text-slate-600 max-w-sm truncate dark:text-slate-300">{log.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Data Lifecycle & Backup */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 dark:text-slate-100">
              <Database className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              数据生命周期与备份策略
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
              明确各层保留期限、归档路径、删除规则与工作区配置快照备份。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExportBackup}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap dark:text-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
            >
              <Download className="w-3.5 h-3.5" />
              备份配置快照 (JSON)
            </button>
            {isAdmin && (
              <button
                type="button"
                disabled={cleaningUp}
                onClick={onCleanupExpired}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-60 cursor-pointer whitespace-nowrap dark:text-red-300 dark:bg-red-950/40 dark:border-red-800/60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {cleaningUp ? '清理中...' : '清理过期数据'}
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 px-5">数据层级</th>
                <th className="py-2.5 px-4 whitespace-nowrap">保存期限</th>
                <th className="py-2.5 px-4">归档 / 备份</th>
                <th className="py-2.5 px-5">删除策略</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {LIFECYCLE_POLICY_ROWS.map((row) => (
                <tr key={row.layer} className="h-10 hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                  <td className="px-5 font-medium text-slate-900 dark:text-slate-100">{row.layer}</td>
                  <td className="px-4 text-slate-700 whitespace-nowrap tabular-nums dark:text-slate-200">{row.retention}</td>
                  <td className="px-4 text-slate-600 dark:text-slate-300">{row.archive}</td>
                  <td className="px-5 text-slate-600 dark:text-slate-300">{row.deletion}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Business SLA & Collapsible Engineering Baseline */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 dark:text-slate-100">
              <Terminal className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              系统性能保障与运行基线
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
              实时统计分析引擎（5,000 条样本 ≤ 150ms）、预警规则评估与并发查询均通过自动化回归保障。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowTechBaseline((prev) => !prev)}
            aria-expanded={showTechBaseline}
            className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-800/60 dark:border-slate-800 dark:hover:bg-slate-800"
          >
            <span>{showTechBaseline ? '收起工程性能基线' : '查看工程性能基线与验证详情（高级）'}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-500 transition-transform duration-200 dark:text-slate-400 ${
                showTechBaseline ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>

        {showTechBaseline && (
          <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-800">
            <div className="px-5 py-2.5 bg-slate-50/60 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-300">
              <span>覆盖统计边界、RBAC 规则契约、数据校验隔离、预警状态机、AI 根因诊断与 CSV 公式注入防护。</span>
              <span className="font-mono text-emerald-700 font-medium dark:text-emerald-400">校验入口：npm run test · npm run bench</span>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2.5 px-5">性能维度</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">基线规模</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">响应目标</th>
                  <th className="py-2.5 px-5 whitespace-nowrap">验证入口</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {PERF_SLA_TARGETS.map((item) => (
                  <tr key={item.metric} className="h-10 hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                    <td className="px-5 font-medium text-slate-900 flex items-center gap-2 h-10 dark:text-slate-100">
                      <Archive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      {item.metric}
                    </td>
                    <td className="px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap dark:text-slate-200">{item.scale}</td>
                    <td className="px-4 font-mono tabular-nums text-slate-800 font-medium whitespace-nowrap dark:text-slate-200">
                      {item.target}
                    </td>
                    <td className="px-5 font-mono text-slate-600 whitespace-nowrap dark:text-slate-300">{item.command}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="px-5 py-2.5 bg-slate-50/50 border-t border-slate-200 text-xs text-slate-500 dark:bg-slate-900/50 dark:border-slate-800 dark:text-slate-400">
              部署边界说明：托管免费项目下，审计日志采用「仅追加、不可改删」规则，Webhook 幂等去重运行于单进程内存；如需服务端独占防伪审计与跨实例共享幂等，请升级为自有标准 Firebase/GCP 项目并配置服务端 IAM 权限。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
