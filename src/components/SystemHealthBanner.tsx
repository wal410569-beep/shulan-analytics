import { AlertTriangle, RefreshCw, WifiOff } from 'lucide-react';
import type { SystemHealthBannerState } from '../types';
import { formatClockTime } from '../lib/format';

interface SystemHealthBannerProps {
  health: SystemHealthBannerState;
  retrying: boolean;
  onRetry: () => void;
}

export function SystemHealthBanner({
  health,
  retrying,
  onRetry,
}: SystemHealthBannerProps) {
  if (health.mode === 'online' || health.reason === 'none') return null;

  const isSevere = health.reason === 'quota_exceeded';
  const Icon = health.reason === 'offline' ? WifiOff : AlertTriangle;
  const colorClasses = isSevere
    ? 'bg-red-50 border-red-200 text-red-900 dark:bg-red-950/40 dark:border-red-800/60'
    : 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200';

  const badgeText =
    health.reason === 'offline'
      ? '离线只读缓存'
      : health.reason === 'quota_exceeded'
        ? '配额受限 · 只读降级'
        : health.reason === 'data_format'
          ? '数据格式已隔离'
          : '云端暂不可用 · 只读缓存';

  return (
    <div
      role="alert"
      className={`border-b px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs ${colorClasses}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0" />
        <span className="font-semibold whitespace-nowrap shrink-0">{badgeText}</span>
        <span className="truncate opacity-90">{health.message}</span>
        {health.lastSyncedAt && (
          <span className="hidden md:inline font-mono tabular-nums opacity-75 whitespace-nowrap shrink-0">
            · 上次同步 {formatClockTime(health.lastSyncedAt)}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="inline-flex items-center gap-1.5 h-7 px-3 font-medium bg-white border border-slate-300 text-slate-900 rounded-md hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800/70"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
        {retrying ? '正在重连...' : '立即重试同步'}
      </button>
    </div>
  );
}
