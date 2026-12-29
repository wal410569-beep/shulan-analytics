import { useEffect, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Info, X } from 'lucide-react';
import {
  SEVERITY_LABELS,
  STATUS_LABELS,
  type AlertEventRecord,
  type AlertStatus,
} from '../types';
import { formatExactNumber } from '../lib/stats';
import { formatMonthDayTime, getLocalTimezoneLabel } from '../lib/format';

interface AlertDrawerProps {
  open: boolean;
  onClose: () => void;
  alerts: AlertEventRecord[];
  onUpdateStatus: (alertId: string, status: AlertStatus) => void;
  onAcknowledgeAll: () => void;
  onGoToRules: () => void;
  onInspectAlert?: (alertId: string) => void;
}

export function AlertDrawer({
  open,
  onClose,
  alerts,
  onUpdateStatus,
  onAcknowledgeAll,
  onGoToRules,
  onInspectAlert,
}: AlertDrawerProps) {
  const [filter, setFilter] = useState<'all' | AlertStatus>('all');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const filtered = filter === 'all' ? alerts : alerts.filter((a) => a.status === filter);
  const openCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="alert-drawer-title"
    >
      <div className="fixed inset-0 bg-slate-900/35" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 dark:border-slate-800">
          <div>
            <h2 id="alert-drawer-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              异常预警通知中心
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums dark:text-slate-400">
              待处理 {openCount} 条 · 共记录 {alerts.length} 条 · {getLocalTimezoneLabel()}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭通知中心"
            className="p-1.5 text-slate-400 hover:text-slate-900 rounded-md cursor-pointer dark:hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filter tabs */}
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-2 dark:border-slate-800/80">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg dark:bg-slate-800">
            {([
              { id: 'all', label: '全部' },
              { id: 'open', label: '待处理' },
              { id: 'acknowledged', label: '已知晓' },
              { id: 'resolved', label: '已解决' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  filter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {openCount > 0 && (
            <button
              type="button"
              onClick={onAcknowledgeAll}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer whitespace-nowrap dark:text-blue-400"
            >
              全部已知晓
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
          {filtered.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center px-6">
              <CheckCircle2 className="w-7 h-7 text-emerald-600 mb-2" />
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">当前无异常预警</p>
              <p className="text-xs text-slate-500 mt-1 dark:text-slate-400">所有监控指标均处于正常统计区间内。</p>
            </div>
          ) : (
            filtered.map((item) => {
              const sevColor =
                item.severity === 'critical'
                  ? 'text-red-700 dark:text-red-300'
                  : item.severity === 'warning'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-blue-700 dark:text-blue-300';
              const SevIcon = item.severity === 'info' ? Info : AlertTriangle;
              const occ = item.occurrenceCount ?? 1;

              return (
                <div key={item.id} className="px-5 py-4 hover:bg-slate-50/70 transition-colors dark:hover:bg-slate-800/70">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-1.5 text-xs font-medium flex-wrap">
                      <SevIcon className={`w-3.5 h-3.5 ${sevColor}`} />
                      <span className={sevColor}>{SEVERITY_LABELS[item.severity]}</span>
                      {item.escalated && <span className="text-red-600 dark:text-red-400">· 已升级</span>}
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {item.autoResolved ? '自动恢复' : STATUS_LABELS[item.status]}
                      </span>
                      {occ > 1 && (
                        <span className="font-mono tabular-nums text-amber-700 dark:text-amber-400">
                          · 持续 ×{occ}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
                      {formatMonthDayTime(item.lastTriggeredAt || item.createdAt)}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-900 mt-1.5 dark:text-slate-100">
                    {item.ruleName}
                    {item.dimensionValue && item.dimensionValue !== 'ALL' && (
                      <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                        [{item.dimensionValue}]
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed dark:text-slate-300">{item.message}</p>
                  <div className="text-xs text-slate-500 mt-2 font-mono tabular-nums dark:text-slate-400">
                    {item.sourceName} · 实测 {formatExactNumber(item.actualValue)} / 阈值{' '}
                    {formatExactNumber(item.thresholdValue)}
                  </div>

                  <div className="mt-3 flex items-center gap-3 flex-wrap">
                    {onInspectAlert && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onInspectAlert(item.id);
                        }}
                        className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer dark:text-blue-400"
                      >
                        原因定位
                      </button>
                    )}
                    {item.status !== 'resolved' && (
                      <>
                        {item.status === 'open' && (
                          <button
                            type="button"
                            onClick={() => onUpdateStatus(item.id, 'acknowledged')}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer dark:text-slate-200 dark:hover:text-slate-100"
                          >
                            <Check className="w-3.5 h-3.5" />
                            标记已知晓
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onUpdateStatus(item.id, 'resolved')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer dark:text-emerald-400"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          标记已解决
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-800/60">
          <button
            type="button"
            onClick={() => {
              onClose();
              onGoToRules();
            }}
            className="w-full py-2 text-sm font-medium text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer dark:text-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800"
          >
            管理预警规则与原因定位
          </button>
        </div>
      </div>
    </div>
  );
}
