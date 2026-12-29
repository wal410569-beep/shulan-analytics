import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  CHART_TYPES,
  CHART_TYPE_META,
  type ChartType,
  type DataSourceConfig,
  type FieldDefinition,
  type WidgetConfig,
} from '../types';

interface WidgetModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (widget: WidgetConfig) => void;
  editingWidget: WidgetConfig | null;
  sources: DataSourceConfig[];
  fieldsBySource: Record<string, FieldDefinition[]>;
}

export function WidgetModal({
  open,
  onClose,
  onSave,
  editingWidget,
  sources,
  fieldsBySource,
}: WidgetModalProps) {
  const [title, setTitle] = useState('');
  const [chartType, setChartType] = useState<ChartType>('line');
  const [sourceId, setSourceId] = useState(sources[0]?.id || 'ecommerce');
  const [xField, setXField] = useState('label');
  const [yFields, setYFields] = useState<string[]>(['orders']);
  const [colSpan, setColSpan] = useState<1 | 2>(1);
  const [showAnomalyMarkers, setShowAnomalyMarkers] = useState(true);

  useEffect(() => {
    if (!open) return;
    if (editingWidget) {
      setTitle(editingWidget.title);
      setChartType(editingWidget.chartType);
      setSourceId(editingWidget.sourceId);
      setXField(editingWidget.xField);
      setYFields(editingWidget.yFields);
      setColSpan(editingWidget.colSpan);
      setShowAnomalyMarkers(Boolean(editingWidget.showAnomalyMarkers));
    } else {
      const firstSrc = sources[0]?.id || 'ecommerce';
      const numeric = (fieldsBySource[firstSrc] || []).filter((f) => f.isNumeric);
      setTitle('');
      setChartType('line');
      setSourceId(firstSrc);
      setXField('label');
      setYFields(numeric[0] ? [numeric[0].key] : []);
      setColSpan(1);
      setShowAnomalyMarkers(true);
    }
  }, [open, editingWidget, sources, fieldsBySource]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const sourceFields = (fieldsBySource[sourceId] || []).filter((f) => f.isNumeric);

  const handleSourceChange = (nextId: string) => {
    setSourceId(nextId);
    const nextNumeric = (fieldsBySource[nextId] || []).filter((f) => f.isNumeric);
    setYFields(nextNumeric[0] ? [nextNumeric[0].key] : []);
  };

  const toggleYField = (key: string) => {
    setYFields((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev;
        return prev.filter((k) => k !== key);
      }
      if (prev.length >= 4) return [...prev.slice(1), key];
      return [...prev, key];
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (yFields.length === 0) return;
    onSave({
      id: editingWidget?.id || `w_${Date.now()}`,
      title: title.trim() || `${CHART_TYPE_META[chartType].label}视图`,
      chartType,
      sourceId,
      xField,
      yFields,
      colSpan,
      showAnomalyMarkers,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="widget-modal-title"
    >
      <div className="fixed inset-0 bg-slate-900/40" onClick={onClose} />
      <form
        onSubmit={handleSubmit}
        className="relative z-10 w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden dark:bg-slate-900 dark:border-slate-800"
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between dark:border-slate-800/80">
          <h2 id="widget-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {editingWidget ? '编辑图表组件' : '添加图表组件'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 text-slate-400 hover:text-slate-900 rounded-md cursor-pointer dark:hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5 dark:text-slate-200">组件标题</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder="例如：核心交易额实时趋势"
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 dark:bg-slate-900 dark:border-slate-800"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5 dark:text-slate-200">数据源</label>
              <select
                value={sourceId}
                onChange={(e) => handleSourceChange(e.target.value)}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 dark:bg-slate-900 dark:border-slate-800"
              >
                {sources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5 dark:text-slate-200">维度轴 (X)</label>
              <select
                value={xField}
                onChange={(e) => setXField(e.target.value)}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 dark:bg-slate-900 dark:border-slate-800"
              >
                <option value="label">时间序列</option>
                <option value="region">业务区域</option>
                <option value="category">业务分类</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5 dark:text-slate-200">图表类型</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {CHART_TYPES.map((ct) => (
                <button
                  key={ct}
                  type="button"
                  onClick={() => setChartType(ct)}
                  className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                    chartType === ct
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-800 dark:hover:bg-slate-800/70'
                  }`}
                >
                  {CHART_TYPE_META[ct].label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5 dark:text-slate-200">
              指标字段（可多选，最多 4 项）
            </label>
            <div className="flex flex-wrap gap-2">
              {sourceFields.map((f) => {
                const selected = yFields.includes(f.key);
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => toggleYField(f.key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                      selected
                        ? 'bg-blue-50 text-blue-700 border-blue-300 dark:bg-blue-950/40 dark:text-blue-300'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5 dark:text-slate-200">卡片宽度</label>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg dark:bg-slate-800">
                {([1, 2] as const).map((span) => (
                  <button
                    key={span}
                    type="button"
                    onClick={() => setColSpan(span)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      colSpan === span ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {span === 1 ? '半宽 (1/2)' : '全宽 (2/2)'}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-5 dark:text-slate-200">
              <input
                type="checkbox"
                checked={showAnomalyMarkers}
                onChange={(e) => setShowAnomalyMarkers(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 dark:border-slate-700 dark:text-blue-400"
              />
              显示异常标记点
            </label>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-2.5 bg-slate-50 dark:border-slate-800/80 dark:bg-slate-800/60">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 cursor-pointer dark:text-slate-200 dark:hover:text-slate-100"
          >
            取消
          </button>
          <button
            type="submit"
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
          >
            {editingWidget ? '保存修改' : '添加到仪表盘'}
          </button>
        </div>
      </form>
    </div>
  );
}
