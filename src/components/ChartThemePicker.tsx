import { CHART_THEME_LIST, type ChartThemeId } from '../types';

interface ChartThemePickerProps {
  value: ChartThemeId;
  onChange: (theme: ChartThemeId) => void;
}

export function ChartThemePicker({ value, onChange }: ChartThemePickerProps) {
  return (
    <div
      role="group"
      aria-label="图表配色方案"
      className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg min-h-[40px] md:min-h-0 md:h-9 shrink-0 dark:bg-slate-800"
    >
      {CHART_THEME_LIST.map((theme) => {
        const active = value === theme.id;
        return (
          <button
            key={theme.id}
            type="button"
            onClick={() => onChange(theme.id)}
            aria-pressed={active}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 md:py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              active
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
            }`}
          >
            <span
              className="inline-block w-2.5 h-2.5 rounded-xs shrink-0"
              style={{ backgroundColor: theme.colors[0] }}
              aria-hidden="true"
            />
            <span>{theme.label}</span>
          </button>
        );
      })}
    </div>
  );
}
