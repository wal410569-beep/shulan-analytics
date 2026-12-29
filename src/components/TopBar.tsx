import { useState } from 'react';
import { Bell, Download, Menu, MonitorDown } from 'lucide-react';
import type { NavSection } from '../types';
import { DesktopDownloadModal } from './DesktopDownloadModal';

const SECTION_TITLES: Record<NavSection, string> = {
  dashboard: '自定义仪表盘',
  explorer: '多维图表分析',
  sources: '多数据源接入',
  alerts: '异常预警通知',
  ops: '运营监控与审计',
  permissions: '数据权限管理',
};

interface TopBarProps {
  activeSection: NavSection;
  openAlertsCount: number;
  canExport: boolean;
  onOpenMobileMenu: () => void;
  onOpenAlerts: () => void;
  onOpenExport: () => void;
}

export function TopBar({
  activeSection,
  openAlertsCount,
  canExport,
  onOpenMobileMenu,
  onOpenAlerts,
  onOpenExport,
}: TopBarProps) {
  const [desktopModalOpen, setDesktopModalOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-20 h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="打开菜单"
            className="lg:hidden min-w-[44px] min-h-[44px] -ml-1.5 inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-500 dark:text-slate-400 hidden sm:inline whitespace-nowrap shrink-0">数澜分析</span>
            <span className="text-slate-300 dark:text-slate-600 hidden sm:inline" aria-hidden="true">/</span>
            <h1 className="font-semibold text-slate-900 dark:text-slate-100 truncate whitespace-nowrap text-sm sm:text-base">
              {SECTION_TITLES[activeSection]}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setDesktopModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:h-9 sm:px-3 text-sm font-medium text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            aria-label="下载客户端或安装应用"
          >
            <MonitorDown className="w-4 h-4" />
            <span className="hidden sm:inline">客户端</span>
          </button>

          <button
            type="button"
            onClick={onOpenAlerts}
            className="relative inline-flex items-center justify-center gap-1.5 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:h-9 sm:px-3 text-sm font-medium text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            aria-label="打开异常预警通知"
          >
            <Bell className="w-4 h-4" />
            <span className="hidden sm:inline">预警通知</span>
            {openAlertsCount > 0 && (
              <>
                <span className="hidden sm:inline font-mono text-xs tabular-nums text-red-600 dark:text-red-400 font-semibold">
                  ({openAlertsCount})
                </span>
                <span className="sm:hidden absolute top-2 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white font-mono text-[10px] leading-4 text-center tabular-nums font-semibold">
                  {openAlertsCount > 9 ? '9+' : openAlertsCount}
                </span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenExport}
            className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] sm:min-h-0 sm:h-9 px-3 sm:px-3.5 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              canExport
                ? 'bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-500'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Download className="w-4 h-4" />
            <span className="sm:hidden">导出</span>
            <span className="hidden sm:inline">实时导出</span>
          </button>
        </div>
      </header>

      <DesktopDownloadModal open={desktopModalOpen} onClose={() => setDesktopModalOpen(false)} />
    </>
  );
}
