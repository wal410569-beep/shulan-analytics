import { useEffect, useState } from 'react';
import { Check, Copy, Download, Globe, Laptop, MonitorDown, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface DesktopDownloadModalProps {
  open: boolean;
  onClose: () => void;
}

export function DesktopDownloadModal({ open, onClose }: DesktopDownloadModalProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const currentUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setCopiedUrl(false);
    }
  };

  const handleInstallPwa = async () => {
    const ok = await install();
    if (ok) {
      setInstallNotice('已成功添加到桌面，后续可从桌面或开始菜单直接启动。');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="desktop-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden dark:bg-slate-900 dark:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <MonitorDown className="w-5 h-5 text-slate-800 dark:text-slate-200" />
            <div>
              <h2 id="desktop-modal-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                获取客户端与构建套件
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                推荐直接安装为桌面应用（免打包）；下方下载包为源码构建套件，非成品安装包。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Option 1: PWA Direct Desktop Install */}
          <div className="border border-slate-200 rounded-xl p-4 space-y-2.5 dark:border-slate-800">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Laptop className="w-4 h-4 text-blue-600 mt-0.5 shrink-0 dark:text-blue-400" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    方式一：直接安装为桌面 / 手机应用（免打包推荐）
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed dark:text-slate-400">
                    在 Windows 上通过 Chrome / Edge 生成独立窗口与桌面快捷方式，自动同步线上最新版本并支持离线界面缓存。
                  </p>
                </div>
              </div>
            </div>

            {isInstalled ? (
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                当前已在独立客户端模式中运行。
              </p>
            ) : isInstallable ? (
              <button
                type="button"
                onClick={() => void handleInstallPwa()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                立即安装到桌面
              </button>
            ) : isIOS ? (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 leading-relaxed dark:text-slate-300 dark:bg-slate-800/60 dark:border-slate-800">
                iPhone / iPad 请点击 Safari 底部「分享」按钮，再选择「添加到主屏幕」。
              </p>
            ) : (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 leading-relaxed dark:text-slate-300 dark:bg-slate-800/60 dark:border-slate-800">
                当前浏览器未触发一键安装弹窗（预览框内会被限制）。点击「在浏览器中打开」访问独立链接后，在 Edge/Chrome 地址栏右侧点击「安装数澜分析」即可生成桌面应用。
              </p>
            )}

            {installNotice && (
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">{installNotice}</p>
            )}
          </div>

          {/* Option 2: Android APK Capacitor Kit Download */}
          <div className="border border-slate-200 rounded-xl p-4 space-y-2.5 dark:border-slate-800">
            <div className="flex items-start gap-2.5">
              <Smartphone className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0 dark:text-emerald-400" />
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  方式二：下载安卓构建套件（Capacitor 源码，需本地构建）
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed dark:text-slate-400">
                  当前云端环境未安装 JDK 与 Android SDK，无法直接输出二进制 APK。解压后运行{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-200">build-apk.bat</span>（Windows）或{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-200">./build-apk.sh</span>（macOS/Linux），也可直接推送{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-200">ci/build-android-apk.yml</span> 到 GitHub Actions 云端出包。
                </p>
                <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 space-y-1 leading-relaxed dark:text-slate-300 dark:bg-slate-800/60 dark:border-slate-800">
                  <div>
                    <span className="font-medium text-slate-800 dark:text-slate-200">产出文件：</span>
                    <span className="font-mono">ShuLanAnalytics-debug-1.0.0.apk</span>（默认调试直装版），附{' '}
                    <span className="font-mono">keystore.properties.example</span> 正式签名模板
                  </div>
                  <div>
                    <span className="font-medium text-slate-800 dark:text-slate-200">内含能力：</span>
                    在线实时同步、断网重连引导（<span className="font-mono">offline.html</span>）、国内镜像加速及{' '}
                    <span className="font-mono">INSTALL.md</span> 手机安装手册
                  </div>
                </div>
              </div>
            </div>
            <a
              href="/api/download/android-kit"
              download="ShuLanAnalytics-Android-Build-Kit.zip"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              下载安卓构建套件 (.zip，需本地构建)
            </a>
          </div>

          {/* Option 3: Real Electron Windows EXE Kit Download */}
          <div className="border border-slate-200 rounded-xl p-4 space-y-2.5 dark:border-slate-800">
            <div className="flex items-start gap-2.5">
              <MonitorDown className="w-4 h-4 text-slate-800 mt-0.5 shrink-0 dark:text-slate-200" />
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  方式三：下载桌面版构建套件（Electron 源码，需本地构建）
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed dark:text-slate-400">
                  解压后双击{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-200">build-exe.bat</span>（或运行{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-200">build-exe.ps1</span>），支持环境预检、自定义线上域名与国内镜像加速。
                </p>
                <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 space-y-1 leading-relaxed dark:text-slate-300 dark:bg-slate-800/60 dark:border-slate-800">
                  <div>
                    <span className="font-medium text-slate-800 dark:text-slate-200">产出文件：</span>
                    <span className="font-mono">ShuLanAnalytics-Setup-1.0.0-x64.exe</span>（安装版）与{' '}
                    <span className="font-mono">ShuLanAnalytics-Portable-1.0.0-x64.exe</span>（便携版）
                  </div>
                  <div>
                    <span className="font-medium text-slate-800 dark:text-slate-200">内含文档：</span>
                    <span className="font-mono">README.md</span>（打包指南）、
                    <span className="font-mono">INSTALL.md</span>（用户安装说明）及云端 CI 构建配置
                  </div>
                </div>
              </div>
            </div>
            <a
              href="/api/download/desktop-kit"
              download="ShuLanAnalytics-Desktop-Build-Kit.zip"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <Download className="w-3.5 h-3.5" />
              下载桌面版构建套件 (.zip，需本地构建)
            </a>
          </div>

          {/* Option 4: Direct Browser Access */}
          <div className="border border-slate-200 rounded-xl p-4 space-y-2 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              <Globe className="w-4 h-4 text-slate-600 dark:text-slate-300" />
              <span>方式四：网页直接访问</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={currentUrl}
                aria-label="应用直接访问地址"
                className="flex-1 h-8 px-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                className="h-8 px-3 inline-flex items-center gap-1 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800/70"
              >
                {copiedUrl ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    复制链接
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
