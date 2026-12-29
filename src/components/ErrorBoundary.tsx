import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    let readable = error.message || '界面渲染时发生未知异常';
    try {
      const parsed = JSON.parse(error.message) as { error?: string; operationType?: string; path?: string };
      if (parsed && parsed.error) {
        readable = `数据请求受限 (${parsed.operationType || 'read'} ${parsed.path || ''})：${parsed.error}`;
      }
    } catch {
      // keep raw message
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error): void {
    console.error('Captured ErrorBoundary error:', error);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 dark:bg-slate-800/60">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 text-center dark:bg-slate-900 dark:border-slate-800">
            <div className="mx-auto mb-4 w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-600 dark:bg-red-950/40 dark:text-red-400">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-semibold text-slate-900 mb-2 dark:text-slate-100">页面出现异常</h2>
            <p className="text-sm text-slate-600 mb-6 break-words dark:text-slate-300">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <RotateCcw className="w-4 h-4" />
              重新加载页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
