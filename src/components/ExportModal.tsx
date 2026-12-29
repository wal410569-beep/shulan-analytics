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
  chartContainerRef,
  onExported,
}: ExportModalProps) {
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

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

    if (user) {
      setExporting(true);
      try {
        const res = await exportViaServer(user, {
          format: type,
          sourceName,
          records,
          fields,
          maskedFields,
          requestedTier,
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

    if (type === 'csv') {
      exportAsCsv(records, fields, maskedFields, sourceName);
      setFeedback('已导出本地演示 UTF-8 CSV 文件（已启用公式安全转义）。');
      onExported?.('csv', sourceName, '本地演示 CSV（含公式转义）');
    } else if (type === 'json') {
      exportAsJson(records, fields, maskedFields, sourceName);
      setFeedback('已导出本地演示结构化 JSON 文件。');
      onExported?.('json', sourceName, '本地演示 JSON');
    } else {
      exportAsMarkdown(records, fields, maskedFields, sourceName);
      setFeedback('已生成并下载本地演示 Markdown 分析报告。');
      onExported?.('md', sourceName, '本地演示 Markdown 报告');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="fixed inset-0 bg-slate-900/40" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 id="export-modal-title" className="text-base font-semibold text-slate-900">
              受控数据导出
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              当前样本 {records.length} 条 · 字段 {fields.length} 个 · {user ? '服务端令牌过滤' : '本地演示'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导出窗口"
            className="p-1.5 text-slate-400 hover:text-slate-900 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!canExport ? (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 flex items-start gap-3">
              <Lock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-medium text-amber-900">当前角色（{roleLabel}）暂未开放导出权限</p>
                <p className="text-amber-800/90 mt-1 text-xs leading-relaxed">
                  依据数据安全策略，请联系工作区管理员在「权限管理」中为该角色或个人开启导出授权后重试。
                </p>
              </div>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  选择导出数据源
                </label>
                <select
                  value={selectedSourceId}
                  onChange={(e) => {
                    onChangeSource(e.target.value);
                    setFeedback('');
                    setErrorMsg('');
                  }}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  {sources.map((src) => (
                    <option key={src.id} value={src.id}>
                      {src.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('csv')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 rounded-lg hover:border-slate-900 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900">CSV 表格</div>
                    <div className="text-xs text-slate-500 mt-0.5">服务端脱敏过滤与公式转义</div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('json')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 rounded-lg hover:border-slate-900 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <FileJson className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900">JSON 数据集</div>
                    <div className="text-xs text-slate-500 mt-0.5">含统计摘要与剔除字段记录</div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('md')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 rounded-lg hover:border-slate-900 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <FileText className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900">分析报告 (.md)</div>
                    <div className="text-xs text-slate-500 mt-0.5">均值、标准差、P95 汇总表</div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExport('png')}
                  className="flex items-start gap-3 p-3.5 text-left border border-slate-200 rounded-lg hover:border-slate-900 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <ImageIcon className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-medium text-slate-900">图表快照 (.png)</div>
                    <div className="text-xs text-slate-500 mt-0.5">导出当前视图首张高清图表</div>
                  </div>
                </button>
              </div>

              {user && (
                <p className="text-xs text-slate-500 flex items-start gap-1.5 leading-relaxed">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
                  <span>
                    已登录导出请求会先经服务端校验 Firebase ID Token，并按授权等级剔除未授权敏感列后下发。
                  </span>
                </p>
              )}

              {errorMsg && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {errorMsg}
                </div>
              )}

              {feedback && (
                <div className="flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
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
