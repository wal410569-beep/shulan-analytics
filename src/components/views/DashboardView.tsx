import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Edit3,
  Lock,
  Maximize,
  Maximize2,
  Minimize,
  Minimize2,
  Pause,
  Play,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  CHART_TYPE_META,
  type ChartThemeId,
  type DashboardConfig,
  type DataRecord,
  type DataSourceConfig,
  type FieldDefinition,
  type WidgetConfig,
} from '../../types';
import { computeSummary, extractMetricValues, formatNumber } from '../../lib/stats';
import { formatDateTime } from '../../lib/format';
import { ChartRenderer } from '../ChartRenderer';
import { ChartThemePicker } from '../ChartThemePicker';
import { DemoToolsMenu } from '../DemoToolsMenu';

interface DashboardViewProps {
  dashboards: DashboardConfig[];
  activeDashboardId: string;
  onSelectDashboard: (id: string) => void;
  onCreateDashboard: (title: string, visibility: 'private' | 'team') => void;
  onDeleteDashboard: (id: string) => void;
  onUpdateWidgets: (dashboardId: string, widgets: WidgetConfig[]) => void;
  onOpenAddWidget: () => void;
  onEditWidget: (widget: WidgetConfig) => void;
  canEditDashboard: boolean;
  isSignedIn?: boolean;
  sources: DataSourceConfig[];
  restrictedSourceIds?: string[];
  dataBySource: Record<string, DataRecord[]>;
  fieldsBySource: Record<string, FieldDefinition[]>;
  maskedFields: string[];
  isStreaming: boolean;
  onToggleStream: () => void;
  streamIntervalMs: number;
  onChangeInterval: (ms: number) => void;
  onInjectAnomaly: () => void;
  openAlertsCount: number;
  chartTheme: ChartThemeId;
  onChangeChartTheme: (theme: ChartThemeId) => void;
  firstChartContainerRef: (el: HTMLElement | null) => void;
}

export function DashboardView({
  dashboards,
  activeDashboardId,
  onSelectDashboard,
  onCreateDashboard,
  onDeleteDashboard,
  onUpdateWidgets,
  onOpenAddWidget,
  onEditWidget,
  canEditDashboard,
  isSignedIn = false,
  sources,
  restrictedSourceIds = [],
  dataBySource,
  fieldsBySource,
  maskedFields,
  isStreaming,
  onToggleStream,
  streamIntervalMs,
  onChangeInterval,
  onInjectAnomaly,
  openAlertsCount,
  chartTheme,
  onChangeChartTheme,
  firstChartContainerRef,
}: DashboardViewProps) {
  const [editMode, setEditMode] = useState(false);
  const [showNewForm, setShowNewForm] = useState(false);
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newVisibility, setNewVisibility] = useState<'private' | 'team'>('team');
  const [regionFilter, setRegionFilter] = useState<string>('全部');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nowText, setNowText] = useState(() => formatDateTime(new Date()));
  const hadNativeFullscreenRef = useRef(false);

  const enterFullscreen = () => {
    setEditMode(false);
    setShowNewForm(false);
    setIsFullscreen(true);
    try {
      const el = document.documentElement;
      if (el.requestFullscreen && !document.fullscreenElement) {
        void el.requestFullscreen().catch(() => {});
      }
    } catch {
      // Fallback to viewport-level presentation mode inside sandboxed iframes
    }
  };

  const exitFullscreen = () => {
    setIsFullscreen(false);
    hadNativeFullscreenRef.current = false;
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Ignore fullscreen exit errors
    }
  };

  useEffect(() => {
    if (!isFullscreen) return;
    setNowText(formatDateTime(new Date()));
    const clockTimer = window.setInterval(() => {
      setNowText(formatDateTime(new Date()));
    }, 1000);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return;
      exitFullscreen();
    };
    const onFullscreenChange = () => {
      if (document.fullscreenElement) {
        hadNativeFullscreenRef.current = true;
      } else if (hadNativeFullscreenRef.current) {
        hadNativeFullscreenRef.current = false;
        setIsFullscreen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      window.clearInterval(clockTimer);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, [isFullscreen]);

  const activeDashboard = useMemo(
    () => dashboards.find((d) => d.id === activeDashboardId) || dashboards[0],
    [dashboards, activeDashboardId],
  );

  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);

  const filterRows = (sourceId: string) => {
    const raw = dataBySource[sourceId] || [];
    if (regionFilter === '全部') return raw;
    return raw.filter((r) => r.region === regionFilter);
  };

  // Primary KPI strip calculated from real ecommerce stream data
  const ecommerceRows = useMemo(() => {
    const raw = dataBySource.ecommerce || [];
    if (regionFilter === '全部') return raw;
    return raw.filter((r) => r.region === regionFilter);
  }, [dataBySource, regionFilter]);
  const ordersStats = useMemo(
    () => computeSummary(extractMetricValues(ecommerceRows, 'orders')),
    [ecommerceRows],
  );
  const revenueStats = useMemo(
    () => computeSummary(extractMetricValues(ecommerceRows, 'revenue')),
    [ecommerceRows],
  );
  const convStats = useMemo(
    () => computeSummary(extractMetricValues(ecommerceRows, 'conversionRate')),
    [ecommerceRows],
  );
  const restrictedSourceSet = useMemo(() => new Set(restrictedSourceIds), [restrictedSourceIds]);

  const totalAnomalies = useMemo(
    () =>
      sources
        .flatMap((src) => dataBySource[src.id] || [])
        .filter((r) => r.isAnomaly).length,
    [sources, dataBySource],
  );

  // Brief subtle highlight flash on KPI strip when a new real-time data point arrives
  const latestEcomId = ecommerceRows.length > 0 ? ecommerceRows[ecommerceRows.length - 1].id : '';
  const prevEcomIdRef = useRef(latestEcomId);
  const [kpiFlashKey, setKpiFlashKey] = useState(0);
  useEffect(() => {
    if (isStreaming && latestEcomId && latestEcomId !== prevEcomIdRef.current) {
      setKpiFlashKey((k) => k + 1);
    }
    prevEcomIdRef.current = latestEcomId;
  }, [isStreaming, latestEcomId]);

  const moveWidget = (index: number, delta: number) => {
    if (!activeDashboard) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= activeDashboard.widgets.length) return;
    const copy = [...activeDashboard.widgets];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    onUpdateWidgets(activeDashboard.id, copy);
  };

  const toggleSpan = (widgetId: string) => {
    if (!activeDashboard) return;
    const copy = activeDashboard.widgets.map((w) =>
      w.id === widgetId ? { ...w, colSpan: (w.colSpan === 2 ? 1 : 2) as 1 | 2 } : w,
    );
    onUpdateWidgets(activeDashboard.id, copy);
  };

  const deleteWidget = (widgetId: string) => {
    if (!activeDashboard) return;
    const copy = activeDashboard.widgets.filter((w) => w.id !== widgetId);
    onUpdateWidgets(activeDashboard.id, copy);
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    onCreateDashboard(trimmed, newVisibility);
    setNewTitle('');
    setShowNewForm(false);
    setEditMode(true);
  };

  const revenueMasked = maskedFields.includes('revenue');

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-40 bg-slate-50 overflow-y-auto px-4 sm:px-6 py-4 sm:py-6 dark:bg-slate-800/60'
          : 'space-y-4 sm:space-y-6'
      }
    >
      <div className={isFullscreen ? 'max-w-[1680px] mx-auto space-y-4 sm:space-y-6' : 'space-y-4 sm:space-y-6'}>
        {isFullscreen ? (
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-4 dark:bg-slate-900 dark:border-slate-800">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-3">
                <h2 className="font-display text-xl font-bold text-slate-900 truncate dark:text-slate-100">
                  {activeDashboard?.title || '大屏数据看板'}
                </h2>
                <span className="font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap dark:text-slate-400">
                  {nowText}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 truncate dark:text-slate-400">
                {activeDashboard?.description || '实时业务运行监控大屏'} · 区域：{regionFilter} · 按 Esc 退出全屏
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {dashboards.length > 1 && (
                <select
                  aria-label="切换展示仪表盘"
                  value={activeDashboard?.id || ''}
                  onChange={(e) => onSelectDashboard(e.target.value)}
                  className="h-9 px-3 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                >
                  {dashboards.map((dash) => (
                    <option key={dash.id} value={dash.id}>
                      {dash.title}
                    </option>
                  ))}
                </select>
              )}

              <ChartThemePicker value={chartTheme} onChange={onChangeChartTheme} />

              <select
                aria-label="筛选业务区域"
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value)}
                className="h-9 px-3 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
              >
                <option value="全部">全部区域</option>
                <option value="华东">华东</option>
                <option value="华北">华北</option>
                <option value="华南">华南</option>
                <option value="西南">西南</option>
              </select>

              <button
                type="button"
                onClick={onToggleStream}
                className={`inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isStreaming
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-800 dark:hover:bg-slate-800/70'
                }`}
              >
                {isStreaming ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" aria-hidden="true" />
                    <Pause className="w-3.5 h-3.5" />
                    <span>实时推流中</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>已暂停</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={exitFullscreen}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                <Minimize className="w-3.5 h-3.5" />
                <span>退出全屏</span>
              </button>
            </div>
          </div>
        ) : (
          /* Toolbar: dashboard selector + collapsible mobile filters */
          <div className="space-y-2.5">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 xl:gap-3">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-1 p-1 bg-slate-200/60 rounded-lg overflow-x-auto max-w-full min-w-0 dark:bg-slate-700/60">
                  {dashboards.map((dash) => (
                    <button
                      key={dash.id}
                      type="button"
                      onClick={() => onSelectDashboard(dash.id)}
                      className={`px-3 py-1.5 min-h-[36px] md:min-h-0 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        activeDashboard?.id === dash.id
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                      }`}
                    >
                      {dash.title}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {canEditDashboard && (
                    <button
                      type="button"
                      onClick={() => setShowNewForm((prev) => !prev)}
                      className="hidden md:inline-flex items-center gap-1 px-2.5 h-9 text-xs font-medium text-slate-700 hover:text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:hover:text-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新建仪表盘
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setMobileControlsOpen((prev) => !prev)}
                    aria-expanded={mobileControlsOpen}
                    aria-controls="dashboard-mobile-controls"
                    className="md:hidden inline-flex items-center gap-1.5 min-h-[44px] px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />
                    <span>筛选与控制</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${
                        mobileControlsOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Mobile status summary line when collapsed */}
              {!mobileControlsOpen && (
                <div className="md:hidden flex items-center justify-between text-[11px] text-slate-500 px-1 dark:text-slate-400">
                  <span className="truncate">
                    区域：{regionFilter} · {isStreaming ? `实时推流 (${streamIntervalMs / 1000}s)` : '已暂停推流'}
                  </span>
                  {editMode && <span className="text-slate-800 font-medium shrink-0 dark:text-slate-200">布局编辑中</span>}
                </div>
              )}

              <div
                id="dashboard-mobile-controls"
                className={`${
                  mobileControlsOpen
                    ? 'flex bg-white border border-slate-200 rounded-xl p-3 dark:bg-slate-900 dark:border-slate-800'
                    : 'hidden'
                } md:flex md:bg-transparent md:border-0 md:p-0 flex-wrap items-center gap-2`}
              >
                {canEditDashboard && (
                  <button
                    type="button"
                    onClick={() => setShowNewForm((prev) => !prev)}
                    className="md:hidden inline-flex items-center gap-1.5 min-h-[44px] px-3 text-xs font-medium text-slate-700 hover:text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:hover:text-slate-100 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    新建仪表盘
                  </button>
                )}

                <ChartThemePicker value={chartTheme} onChange={onChangeChartTheme} />

                <select
                  aria-label="筛选业务区域"
                  value={regionFilter}
                  onChange={(e) => setRegionFilter(e.target.value)}
                  className="h-11 md:h-9 px-3 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-slate-400 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                >
                  <option value="全部">全部区域</option>
                  <option value="华东">华东</option>
                  <option value="华北">华北</option>
                  <option value="华南">华南</option>
                  <option value="西南">西南</option>
                </select>

                <select
                  aria-label="推流频率"
                  value={streamIntervalMs}
                  onChange={(e) => onChangeInterval(Number(e.target.value))}
                  className="h-11 md:h-9 px-2.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-slate-400 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-200"
                >
                  <option value={2500}>每 2.5 秒</option>
                  <option value={5000}>每 5 秒</option>
                  <option value={10000}>每 10 秒</option>
                </select>

                <button
                  type="button"
                  onClick={onToggleStream}
                  className={`inline-flex items-center gap-1.5 h-11 md:h-9 px-3 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    isStreaming
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-800 dark:hover:bg-slate-800/70'
                  }`}
                >
                  {isStreaming ? (
                    <>
                      <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" aria-hidden="true" />
                      <Pause className="w-3.5 h-3.5" />
                      <span>实时推流中</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>已暂停推流</span>
                    </>
                  )}
                </button>

                <DemoToolsMenu
                  align="right"
                  actions={[
                    {
                      id: 'inject_anomaly',
                      label: '注入测试异常',
                      description: '在实时演示流中写入一条极端离群样本以触发告警链路。',
                      icon: Zap,
                      tone: 'amber',
                      confirmLabel: '确认注入测试异常',
                      onSelect: onInjectAnomaly,
                    },
                  ]}
                />

                {canEditDashboard && (
                  <button
                    type="button"
                    onClick={() => setEditMode((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 h-11 md:h-9 px-3 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      editMode
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-800 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>{editMode ? '完成编辑' : '编辑布局'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={enterFullscreen}
                  className="inline-flex items-center gap-1.5 h-11 md:h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
                >
                  <Maximize className="w-3.5 h-3.5" />
                  <span>全屏展示</span>
                </button>
              </div>
            </div>
          </div>
        )}

      {/* Inline create dashboard bar */}
      {showNewForm && (
        <form
          onSubmit={handleCreate}
          className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3 dark:bg-slate-900 dark:border-slate-800"
        >
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-medium text-slate-600 mb-1 dark:text-slate-300">新仪表盘名称</label>
            <input
              type="text"
              required
              maxLength={80}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="例如：华东大区转化专题"
              className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600 dark:bg-slate-900 dark:border-slate-800"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1 dark:text-slate-300">可见范围</label>
            <select
              value={newVisibility}
              onChange={(e) => setNewVisibility(e.target.value as 'private' | 'team')}
              className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
            >
              <option value="team">团队可见</option>
              <option value="private">仅自己可见</option>
            </select>
          </div>
          <button
            type="submit"
            className="h-9 px-4 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer whitespace-nowrap dark:bg-blue-600 dark:hover:bg-blue-500"
          >
            创建
          </button>
          <button
            type="button"
            onClick={() => setShowNewForm(false)}
            className="h-9 px-3 text-sm text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap dark:text-slate-300 dark:hover:text-slate-100"
          >
            取消
          </button>
        </form>
      )}

      {/* KPI Summary Cards — independent cards so hover lift & soft shadows never clip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="dashboard-card-interactive bg-white border border-slate-200 rounded-xl dark:bg-slate-900 dark:border-slate-800">
          <div
            key={`kpi-orders-${kpiFlashKey}`}
            className={`p-3.5 sm:p-5 rounded-xl h-full ${kpiFlashKey > 0 ? 'chart-kpi-flash' : ''}`}
          >
            <div className="text-xs text-slate-500 dark:text-slate-400">最新订单量（单）</div>
            <div className="mt-1.5 sm:mt-2 font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums transition-colors duration-200 dark:text-slate-100">
              {formatNumber(ordersStats.latest, 0)}
            </div>
            <div className="mt-1 sm:mt-1.5 text-[11px] sm:text-xs font-mono tabular-nums text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug dark:text-slate-400">
              <span className={`whitespace-nowrap ${ordersStats.deltaPct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                {ordersStats.deltaPct >= 0 ? '+' : ''}
                {ordersStats.deltaPct.toFixed(1)}%
              </span>
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">均值 {formatNumber(ordersStats.mean, 0)}</span>
            </div>
          </div>
        </div>

        <div className="dashboard-card-interactive bg-white border border-slate-200 rounded-xl dark:bg-slate-900 dark:border-slate-800">
          <div
            key={`kpi-rev-${kpiFlashKey}`}
            className={`p-3.5 sm:p-5 rounded-xl h-full ${kpiFlashKey > 0 ? 'chart-kpi-flash' : ''}`}
          >
            <div className="text-xs text-slate-500 flex flex-wrap items-baseline gap-x-1 dark:text-slate-400">
              <span>实时交易额（元）</span>
              {revenueMasked && <span className="text-[11px] text-slate-400">已脱敏</span>}
            </div>
            <div className="mt-1.5 sm:mt-2 font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums transition-colors duration-200 dark:text-slate-100">
              {revenueMasked ? '******' : `¥${formatNumber(revenueStats.latest, 0)}`}
            </div>
            {revenueMasked ? (
              <div className="mt-1 sm:mt-1.5 text-[11px] sm:text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug dark:text-slate-400">
                <span className="whitespace-nowrap">财务敏感字段</span>
                <span className="hidden sm:inline text-slate-300" aria-hidden="true">·</span>
                <span className="whitespace-nowrap">需分析师及以上查看</span>
              </div>
            ) : (
              <div className="mt-1 sm:mt-1.5 text-[11px] sm:text-xs font-mono tabular-nums text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug dark:text-slate-400">
                <span className="whitespace-nowrap">P95 ¥{formatNumber(revenueStats.p95, 0)}</span>
                <span className="hidden sm:inline text-slate-300" aria-hidden="true">·</span>
                <span className="whitespace-nowrap">标准差 {formatNumber(revenueStats.stdDev, 0)}</span>
              </div>
            )}
          </div>
        </div>

        <div className="dashboard-card-interactive bg-white border border-slate-200 rounded-xl dark:bg-slate-900 dark:border-slate-800">
          <div
            key={`kpi-conv-${kpiFlashKey}`}
            className={`p-3.5 sm:p-5 rounded-xl h-full ${kpiFlashKey > 0 ? 'chart-kpi-flash' : ''}`}
          >
            <div className="text-xs text-slate-500 dark:text-slate-400">平均转化率（%）</div>
            <div className="mt-1.5 sm:mt-2 font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums transition-colors duration-200 dark:text-slate-100">
              {convStats.mean.toFixed(2)}%
            </div>
            <div className="mt-1 sm:mt-1.5 text-[11px] sm:text-xs font-mono tabular-nums text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug dark:text-slate-400">
              <span className="whitespace-nowrap">中位数 {convStats.median.toFixed(2)}%</span>
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">最新 {convStats.latest.toFixed(2)}%</span>
            </div>
          </div>
        </div>

        <div className="dashboard-card-interactive bg-white border border-slate-200 rounded-xl p-3.5 sm:p-5 dark:bg-slate-900 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">当前窗口异常（点）</div>
          <div className="mt-1.5 sm:mt-2 font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums flex flex-wrap items-baseline gap-x-2 gap-y-0.5 dark:text-slate-100">
            <span>{totalAnomalies}</span>
            {openAlertsCount > 0 && (
              <span className="text-xs font-sans font-medium text-red-600 whitespace-nowrap dark:text-red-400">
                {openAlertsCount} 条待处理
              </span>
            )}
          </div>
          <div className="mt-1 sm:mt-1.5 text-[11px] sm:text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug dark:text-slate-400">
            <span className="whitespace-nowrap">{isSignedIn ? '滚动窗口统计' : '本地演示流'}</span>
            <span className="hidden sm:inline text-slate-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{sources.length} 个可见数据源</span>
          </div>
        </div>
      </div>

      {/* Edit mode action bar */}
      {editMode && activeDashboard && (
        <div className="bg-slate-900 text-white rounded-xl px-5 py-3 flex flex-wrap items-center justify-between gap-3 dark:bg-blue-600">
          <p className="text-xs sm:text-sm">
            正在编辑「{activeDashboard.title}」布局 · 可调整顺序、宽度或增删图表组件。
          </p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onOpenAddWidget}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              添加图表
            </button>
            {dashboards.length > 1 && !activeDashboard.isDefaultLocal && (
              <button
                type="button"
                onClick={() => {
                  onDeleteDashboard(activeDashboard.id);
                  setEditMode(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-200 hover:text-white hover:bg-red-600/80 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除仪表盘
              </button>
            )}
          </div>
        </div>
      )}

      {/* Widget Grid */}
      {activeDashboard && activeDashboard.widgets.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center dark:bg-slate-900 dark:border-slate-800">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">当前仪表盘暂无图表组件</p>
          <p className="text-xs text-slate-500 mt-1.5 mb-5 dark:text-slate-400">
            添加折线图、柱状图、环形图、雷达图或散点图来定制你的分析视图。
          </p>
          {canEditDashboard && (
            <button
              type="button"
              onClick={onOpenAddWidget}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <Plus className="w-4 h-4" />
              添加首个图表
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {activeDashboard?.widgets.map((widget, idx) => {
            const source = sourceMap.get(widget.sourceId);
            const isRestrictedSource = !source && restrictedSourceSet.has(widget.sourceId);
            const isMissingSource = !source && !isRestrictedSource;
            const rows = source ? filterRows(widget.sourceId) : [];
            const fields = source ? fieldsBySource[widget.sourceId] || [] : [];
            const isFull = widget.colSpan === 2;

            const isLiveTimeSeries = Boolean(source) && isStreaming && widget.xField === 'label';

            return (
              <section
                key={widget.id}
                ref={idx === 0 ? firstChartContainerRef : undefined}
                className={`group chart-card-enter dashboard-card-interactive bg-white border border-slate-200 rounded-xl p-5 flex flex-col  dark:bg-slate-900 dark:border-slate-800${
                  isFull ? 'lg:col-span-2' : 'lg:col-span-1'
                }`}
              >
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-slate-900 truncate flex items-center gap-2 dark:text-slate-100">
                      {isLiveTimeSeries && (
                        <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                        </span>
                      )}
                      <span className="truncate">{widget.title}</span>
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5 truncate dark:text-slate-400">
                      {source ? (
                        <>
                          {source.name}
                          {source.type === 'stream' && !isSignedIn ? '（本地演示）' : ''} ·{' '}
                          {CHART_TYPE_META[widget.chartType].label} ·{' '}
                          <span className="font-mono tabular-nums">{rows.length}</span> 点
                        </>
                      ) : isRestrictedSource ? (
                        '受限数据源 · 需分析师及以上角色查看'
                      ) : (
                        '数据源已失效或未接入'
                      )}
                    </p>
                  </div>

                  {(editMode || canEditDashboard) && (
                    <div
                      className={`flex items-center gap-1 shrink-0 ${
                        editMode
                          ? ''
                          : 'opacity-100 sm:opacity-0 sm:translate-x-1 sm:group-hover:opacity-100 sm:group-hover:translate-x-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-x-0 transition-[opacity,transform] duration-200 motion-reduce:transition-none motion-reduce:translate-x-0'
                      }`}
                    >
                      {editMode && (
                        <>
                          <button
                            type="button"
                            onClick={() => moveWidget(idx, -1)}
                            disabled={idx === 0}
                            title="前移"
                            aria-label="前移组件"
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-30 cursor-pointer transition-colors dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveWidget(idx, 1)}
                            disabled={idx === activeDashboard.widgets.length - 1}
                            title="后移"
                            aria-label="后移组件"
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-30 cursor-pointer transition-colors dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleSpan(widget.id)}
                        title={isFull ? '设为半宽' : '设为全宽'}
                        aria-label={isFull ? '设为半宽' : '设为全宽'}
                        className={`p-1.5 hover:text-slate-900 hover:bg-slate-100 cursor-pointer transition-colors  dark:hover:text-slate-100 dark:hover:bg-slate-800${
                          editMode ? 'text-slate-500 rounded dark:text-slate-400' : 'text-slate-400 rounded-md'
                        }`}
                      >
                        {isFull ? (
                          <Minimize2 className="w-3.5 h-3.5" />
                        ) : (
                          <Maximize2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditWidget(widget)}
                        title="编辑组件"
                        aria-label="编辑组件"
                        className={`p-1.5 hover:text-slate-900 hover:bg-slate-100 cursor-pointer transition-colors  dark:hover:text-slate-100 dark:hover:bg-slate-800${
                          editMode ? 'text-slate-500 rounded dark:text-slate-400' : 'text-slate-400 rounded-md'
                        }`}
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                      </button>
                      {editMode && (
                        <button
                          type="button"
                          onClick={() => deleteWidget(widget.id)}
                          title="移除组件"
                          aria-label="移除组件"
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer transition-colors dark:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {isRestrictedSource || isMissingSource ? (
                  <div
                    className="flex flex-col items-center justify-center text-center px-6 bg-slate-50/70 rounded-lg border border-dashed border-slate-200 dark:bg-slate-800/70 dark:border-slate-800"
                    style={{ height: isFullscreen ? (isFull ? 360 : 320) : isFull ? 310 : 270 }}
                  >
                    <Lock className="w-5 h-5 text-slate-400 mb-2" aria-hidden="true" />
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {isRestrictedSource ? '当前视角无权查看该数据源' : '关联数据源已失效'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-sm leading-relaxed dark:text-slate-400">
                      {isRestrictedSource
                        ? '该监控视图涉及分析师及以上权限数据，可在权限管理中切换至「分析师」演示视角或登录后解锁查看。'
                        : '原数据源可能已被删除或尚未配置，请编辑此组件重新绑定有效数据源。'}
                    </p>
                  </div>
                ) : (
                  <ChartRenderer
                    chartType={widget.chartType}
                    data={rows}
                    fields={fields}
                    xField={widget.xField}
                    yFields={widget.yFields}
                    maskedFields={maskedFields}
                    showAnomalyMarkers={widget.showAnomalyMarkers}
                    chartTheme={chartTheme}
                    height={isFullscreen ? (isFull ? 360 : 320) : isFull ? 310 : 270}
                    isLive={isLiveTimeSeries}
                    enableAnimations={!isLiveTimeSeries}
                  />
                )}
              </section>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
}
