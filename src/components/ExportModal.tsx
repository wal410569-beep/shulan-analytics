import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Lock,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  DATA_TIER_LABELS,
  type DataRecord,
  type DataSourceConfig,
  type DataTier,
  type FieldDefinition,
} from '../types';
import {
  exportAsCsv,
  exportAsJson,
  exportAsMarkdown,
  exportChartAsPng,
} from '../lib/exportUtils';
import { exportViaServer } from '../lib/securityApi';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  user: User | null;
  sources: DataSourceConfig[];
  selectedSourceId: string;
  onChangeSource: (id: string) => void;
  records: DataRecord[];
  fields: FieldDefinition[];
  maskedFields: string[];
  canExport: boolean;
  roleLabel: string;
  requestedTier: DataTier;
  workspaceId?: string;
  chartContainerRef: HTMLElement | null;
  onExported?: (format: 'csv' | 'json' | 'md' | 'png', sourceName: string, detail?: string) => void;
}

export function ExportModal({
  open,
  onClose,
  user,
  sources,
  selectedSourceId,
  onChangeSource,
  records,
  fields,
  maskedFields,
  canExport,
  roleLabel,
  requestedTier,
  workspaceId,
  chartContainerRef,
  onExported,
}: ExportModalProps) {
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [useLocalFullExport, setUseLocalFullExport] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const activeSource = sources.find((s) => s.id === selectedSourceId);
  const sourceName = activeSource?.name || '统计数据集';

  const handleExport = async (type: 'csv' | 'json' | 'md' | 'png') => {
    if (!canExport || exporting) return;
    setErrorMsg('');

    if (type === 'png') {
      const ok = exportChartAsPng(chartContainerRef, sourceName);
      if (ok) onExported?.('png', sourceName, '图表高清快照导出');
      setFeedback(
        ok
          ? '正在渲染高清 PNG 图表快照并下载。'
          : '当前页面未找到可导出的图表，请先切换到仪表盘或多维分析视图。',
      );
      return;
    }

    const shouldUseServer = Boolean(user) && !(useLocalFullExport && records.length > 200);
    if (shouldUseServer && user) {
      setExporting(true);
      try {
        const res = await exportViaServer(user, {
          format: type,
          sourceName,
          records,
          fields,
          maskedFields,
          requestedTier,
          workspaceId,
        });
        const tierLabel =
          DATA_TIER_LABELS[res.tierApplied as DataTier] || res.tierApplied;
        const dropText =
          res.droppedFields.length > 0
            ? `，服务端已剔除受限字段：${res.droppedFields.join('、')}`
            : '';
        setFeedback(`已通过服务端校验导出（${tierLabel}）${dropText}。`);
        onExported?.(type, sourceName, `服务端分级导出 (${tierLabel})`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '服务端导出失败，请稍后重试。');
      } finally {
        setExporting(false);
      }
      return;
    }

    const modeTag = user && useLocalFullExport ? `本地全量（共 ${records.length} 条）` : '本地演示';
    if (type === 'csv') {
      exportAsCsv(records, fields, maskedFields, sourceName);
      setFeedback(`已导出${modeTag} UTF-8 CSV 文件（已启用公式安全转义与字段脱敏）。`);
      onExported?.('csv', sourceName, `${modeTag} CSV（含公式转义）`);
    } else if (type === 'json') {
      exportAsJson(records, fields, maskedFields, sourceName);
      setFeedback(`已导出${modeTag}结构化 JSON 文件（已应用字段脱敏）。`);
      onExported?.('json', sourceName, `${modeTag} JSON`);
    } else {
      exportAsMarkdown(records, fields, maskedFields, sourceName);
      setFeedback(`已生成并下载${modeTag} Markdown 分析报告。`);
      onExported?.('md', sourceName, `${modeTag} Markdown 报告`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="fixed inset-0 bg-slate-900/40 dark:bg-black/60" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 id="export-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              受控数据导出
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              当前样本 {records.length} 条 · 字段 {fields.length} 个 · {user ? (useLocalFullExport && records.length > 200 ? '本地全量导出' : '服务端令牌过滤') : '本地演示'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导出窗口"
            className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!canExport ? (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-lg p-4 flex items-start gap-3">
              <Lock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-medium text-amber-900 dark:text-amber-200">当前角色（{roleLabel}）暂未开放导出权限</p>
                <p className="text-amber-800/90 dark:text-amber-300/90 mt-1 text-xs leading-relaxed">
                  依据数据安全策略，请联系工作区管理员在「权限管理」中为该角色或个人开启导出授权后重试。
                </p>
              </div>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  选择导出数据源
                </label>
                <select
                  value={selectedSourceId}
                  onChange={(e) => {
                    onChangeSource(e.target.value);
                    setFeedback('');
                    setErrorMsg('');
                  }}
                  className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  {sources.map((src) => (
                    <option key={src.id} value={src.id}>
                      {src.name}
                    </option>
                  ))}
                </select>
              </div>

              {user && records.length > 200 && (
                <div
                  role="status"
                  className="space-y-2 text-xs text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-lg px-3 py-2.5 tabular-nums"
                >
                  <p className="leading-relaxed">
                    当前共 {records.length} 条记录，受服务端单次容量限制，服务端校验导出默认保留最近 200 条。
                  </p>
                  <label className="inline-flex items-center gap-2 font-medium text-amber-950 dark:text-amber-100 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useLocalFullExport}
                      onChange={(e) => {
                        setUseLocalFullExport(e.target.checked);
                        setFeedback('');
                      }}
                      className="rounded border-amber-400 text-blue-600"
                    />
                    <span>改用本地全量导出（浏览器端导出全部 {records.length} 条，保留公式转义与当前脱敏）</span>
                  </label>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('csv')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 dark:border-slate-700 rounded-lg hover:border-slate-900 dark:hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <FileSpreadsheet className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">CSV 表格</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {user && useLocalFullExport && records.length > 200 ? `本地全量 ${records.length} 条 · 公式转义` : '服务端脱敏过滤与公式转义'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('json')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 dark:border-slate-700 rounded-lg hover:border-slate-900 dark:hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <FileJson className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">JSON 数据集</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {user && useLocalFullExport && records.length > 200 ? `本地全量 ${records.length} 条 · 脱敏保护` : '含统计摘要与剔除字段记录'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('md')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 dark:border-slate-700 rounded-lg hover:border-slate-900 dark:hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <FileText className="w-5 h-5 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">分析报告 (.md)</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">均值、标准差、P95 汇总表</div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('png')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 dark:border-slate-700 rounded-lg hover:border-slate-900 dark:hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <ImageIcon className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">图表快照 (.png)</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">导出当前视图首张高清图表</div>
                  </div>
                </button>
              </div>

              {user && !useLocalFullExport && (
                <p className="text-xs text-slate-500 dark:text-slate-400 flex items-start gap-1.5 leading-relaxed">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    已登录导出会经服务端校验 Firebase ID Token；当前托管环境下仅服务端白名单管理员会保留高敏感字段，其余账号导出时自动降级为公开字段。
                  </span>
                </p>
              )}

              {errorMsg && (
                <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/70 rounded-lg px-3 py-2">
                  {errorMsg}
                </div>
              )}

              {feedback && (
                <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 rounded-lg px-3 py-2">
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>{feedback}</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
