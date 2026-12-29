import { useEffect, useState } from 'react';
import {
  Activity,
  BellRing,
  Building2,
  Database,
  LayoutDashboard,
  LogIn,
  LogOut,
  Plus,
  ServerCog,
  ShieldCheck,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import {
  ROLE_LABELS,
  WORKSPACE_ROLE_LABELS,
  type NavSection,
  type UserProfileRecord,
  type WorkspaceSummary,
} from '../types';

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  openAlertsCount: number;
  userProfile: UserProfileRecord | null;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: (name: string, description: string) => void;
  isAuthReady: boolean;
  isSigningIn: boolean;
  isSignedIn: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: '仪表盘', icon: LayoutDashboard },
  { id: 'explorer', label: '多维分析', icon: Activity },
  { id: 'sources', label: '数据源', icon: Database },
  { id: 'alerts', label: '异常预警', icon: BellRing },
  { id: 'ops', label: '运营监控', icon: ServerCog },
  { id: 'permissions', label: '权限管理', icon: ShieldCheck },
];

export function Sidebar({
  activeSection,
  onSelect,
  openAlertsCount,
  userProfile,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  isAuthReady,
  isSigningIn,
  isSignedIn,
  onSignIn,
  onSignOut,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [creatingWs, setCreatingWs] = useState(false);
  const [newWsName, setNewWsName] = useState('');

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0];

  const handleSubmitWs = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newWsName.trim();
    if (!trimmed) return;
    onCreateWorkspace(trimmed, '独立权限与多数据源隔离工作区');
    setNewWsName('');
    setCreatingWs(false);
  };

  const sidebarBody = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-60 select-none">
      {/* Brand header */}
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-100">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          数澜分析
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="关闭导航"
          className="lg:hidden min-w-[44px] min-h-[44px] -mr-2 inline-flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Workspace switcher */}
      <div className="px-3 py-3 border-b border-slate-100 space-y-2">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-medium text-slate-500 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 text-slate-400" />
            工作区
          </span>
          {isSignedIn && (
            <button
              type="button"
              onClick={() => setCreatingWs((prev) => !prev)}
              aria-label="新建工作区"
              title="新建工作区"
              className="p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <select
          aria-label="切换工作区"
          value={activeWorkspace?.id || ''}
          onChange={(e) => onSelectWorkspace(e.target.value)}
          className="w-full h-8 px-2.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-slate-400"
        >
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </select>

        {activeWorkspace && (
          <p className="px-1 text-[11px] text-slate-500 truncate">
            {WORKSPACE_ROLE_LABELS[activeWorkspace.role]}
            <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
            {activeWorkspace.isDefaultLocal ? '本地演示' : '独立隔离'}
          </p>
        )}

        {creatingWs && (
          <form onSubmit={handleSubmitWs} className="space-y-1.5 pt-1">
            <input
              type="text"
              required
              maxLength={40}
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              placeholder="输入新工作区名称"
              className="w-full h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-600"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                className="flex-1 h-7 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                创建
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingWs(false);
                  setNewWsName('');
                }}
                className="px-2 h-7 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                取消
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              className={clsx(
                'w-full flex items-center justify-between gap-3 px-3 min-h-[44px] lg:min-h-0 py-2.5 text-sm rounded-lg transition-colors cursor-pointer whitespace-nowrap',
                active
                  ? 'bg-slate-900 text-white font-medium'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80',
              )}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </span>
              {item.id === 'alerts' && openAlertsCount > 0 && (
                <span
                  className={clsx(
                    'font-mono text-xs tabular-nums',
                    active ? 'text-red-300' : 'text-red-600 font-semibold',
                  )}
                >
                  {openAlertsCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Account section */}
      <div className="p-3 border-t border-slate-100">
        {!isAuthReady ? (
          <div className="h-12 rounded-lg bg-slate-100 animate-pulse" />
        ) : isSignedIn && userProfile ? (
          <div className="px-2.5 py-2 rounded-lg bg-slate-50">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900 truncate">{userProfile.displayName}</p>
                <p className="text-xs text-slate-500 truncate">
                  {ROLE_LABELS[userProfile.role]} · {userProfile.department}
                </p>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                title="退出登录"
                aria-label="退出登录"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-md transition-colors cursor-pointer shrink-0"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-slate-500 px-1 leading-relaxed">
              当前为本地演示模式（默认观察者视角），登录后启用多工作区隔离与云端分级鉴权。
            </p>
            <button
              type="button"
              onClick={onSignIn}
              disabled={isSigningIn}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogIn className="w-4 h-4 shrink-0" />
              {isSigningIn ? '正在打开登录...' : '使用 Google 登录'}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  return (
    <>
      <aside className="hidden lg:block fixed inset-y-0 left-0 z-30 w-60">{sidebarBody}</aside>
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex"
          role="dialog"
          aria-modal="true"
          aria-label="导航菜单"
        >
          <div className="fixed inset-0 bg-slate-900/35" onClick={onCloseMobile} />
          <div className="relative z-10 h-full">{sidebarBody}</div>
        </div>
      )}
    </>
  );
}
