import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FlaskConical, type LucideIcon } from 'lucide-react';

export interface DemoToolAction {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  tone?: 'amber' | 'red' | 'emerald';
  confirmLabel?: string;
  onSelect: () => void;
}

interface DemoToolsMenuProps {
  actions: DemoToolAction[];
  buttonLabel?: string;
  align?: 'left' | 'right';
}

export function DemoToolsMenu({
  actions,
  buttonLabel = '演示工具',
  align = 'right',
}: DemoToolsMenuProps) {
  const [open, setOpen] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setPendingId(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPendingId(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const iconToneClass = (tone: DemoToolAction['tone']) => {
    if (tone === 'red') return 'text-red-600';
    if (tone === 'emerald') return 'text-emerald-600';
    return 'text-amber-600';
  };

  const handleActionClick = (action: DemoToolAction) => {
    if (action.confirmLabel && pendingId !== action.id) {
      setPendingId(action.id);
      return;
    }
    setOpen(false);
    setPendingId(null);
    action.onSelect();
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setOpen((prev) => !prev);
          setPendingId(null);
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex items-center gap-1.5 h-11 md:h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
      >
        <FlaskConical className="w-3.5 h-3.5 text-slate-500 shrink-0 dark:text-slate-400" />
        <span>{buttonLabel}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute ${
            align === 'left' ? 'left-0' : 'right-0'
          } top-full mt-1.5 z-40 w-72 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-lg p-1.5 dark:bg-slate-900 dark:border-slate-800`}
        >
          <div className="px-2.5 py-1.5 border-b border-slate-100 mb-1 dark:border-slate-800/80">
            <p className="text-[11px] font-medium text-slate-800 dark:text-slate-200">演示与演练操作</p>
            <p className="text-[11px] text-slate-500 mt-0.5 dark:text-slate-400">
              仅用于验证告警与波动链路，不影响真实生产数据。
            </p>
          </div>
          <div className="space-y-0.5">
            {actions.map((action) => {
              const Icon = action.icon;
              const confirming = Boolean(action.confirmLabel && pendingId === action.id);
              return (
                <button
                  key={action.id}
                  type="button"
                  role="menuitem"
                  onClick={() => handleActionClick(action)}
                  className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer flex items-start gap-2.5 ${
                    confirming ? 'bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconToneClass(action.tone)}`} />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {confirming ? action.confirmLabel : action.label}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 leading-snug dark:text-slate-400">
                      {confirming ? '再次点击确认执行本次演练。' : action.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
