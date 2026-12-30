'use strict';

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const FALLBACK_APP_URL =
  'https://ais-pre-l4rqold66j7uy7ulz62ouk-572476214992.us-east1.run.app';

function validateHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function resolveAppConfig() {
  let fileConfig = {};
  const configPath = path.join(__dirname, 'app-config.json');
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        fileConfig = parsed;
      }
    }
  } catch {
    fileConfig = {};
  }

  const appUrl =
    validateHttpUrl(process.env.SHULAN_APP_URL) ||
    validateHttpUrl(fileConfig.appUrl) ||
    FALLBACK_APP_URL;

  const appName =
    typeof fileConfig.appName === 'string' && fileConfig.appName.trim()
      ? fileConfig.appName.trim()
      : '数澜分析';

  const version =
    typeof fileConfig.version === 'string' && fileConfig.version.trim()
      ? fileConfig.version.trim()
      : app.getVersion() || '1.0.0';

  return { appUrl, appName, version };
}

const APP_CONFIG = resolveAppConfig();
const DEFAULT_APP_URL = APP_CONFIG.appUrl;

const APP_ORIGIN = (() => {
  try {
    return new URL(DEFAULT_APP_URL).origin;
  } catch {
    return '';
  }
})();

const TRUSTED_AUTH_HOST_RE =
  /(^|\.)(google\.com|googleusercontent\.com|firebaseapp\.com|web\.app|gstatic\.com)$/i;

function isTrustedAuthUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (APP_ORIGIN && parsed.origin === APP_ORIGIN) return true;
    return TRUSTED_AUTH_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildOfflineHtml(targetUrl, errorDescription) {
  const safeHref = validateHttpUrl(targetUrl) || FALLBACK_APP_URL;
  const safeUrlText = escapeHtml(safeHref);
  const safeErr = escapeHtml(errorDescription || '网络暂时不可用，请检查网络连接或代理设置。');
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(APP_CONFIG.appName)} — 无法连接</title>
<style>
  body { margin: 0; font-family: "Microsoft YaHei", system-ui, sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; height: 100vh; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px; max-width: 440px; text-align: center; box-shadow: 0 4px 16px rgba(15,23,42,.06); }
  h1 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0 0 18px; font-size: 13px; color: #475569; line-height: 1.6; }
  .code { font-family: ui-monospace, monospace; font-size: 12px; color: #64748b; background: #f1f5f9; padding: 8px 12px; border-radius: 8px; margin-bottom: 20px; word-break: break-all; }
  button { background: #0f172a; color: #fff; border: none; border-radius: 8px; padding: 10px 20px; font-size: 13px; cursor: pointer; }
  button:hover { background: #1e293b; }
</style>
</head>
<body>
  <div class="card">
    <h1>暂时无法连接到${escapeHtml(APP_CONFIG.appName)}</h1>
    <p>${safeErr}</p>
    <div class="code">${safeUrlText}</div>
    <button id="retry-btn" type="button" data-url="${safeUrlText}">重新连接</button>
  </div>
  <script>
    (function () {
      var btn = document.getElementById('retry-btn');
      if (btn) {
        btn.addEventListener('click', function () {
          var target = btn.getAttribute('data-url');
          if (target && (target.startsWith('https://') || target.startsWith('http://'))) {
            window.location.href = target;
          }
        });
      }
    })();
  </script>
</body>
</html>`)}`;
}

let mainWindow = null;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: `${APP_CONFIG.appName} — 统计数据分析与可视化平台`,
    backgroundColor: '#f8fafc',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrustedAuthUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      mainWindow.loadURL(buildOfflineHtml(validatedURL || DEFAULT_APP_URL, errorDescription));
    },
  );

  mainWindow.loadURL(DEFAULT_APP_URL);

  const menu = Menu.buildFromTemplate([
    {
      label: '应用',
      submenu: [
        {
          label: '返回首页',
          click: () => mainWindow && mainWindow.loadURL(DEFAULT_APP_URL),
        },
        {
          label: '刷新页面',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow && mainWindow.reload(),
        },
        {
          label: '在浏览器中打开',
          click: () => shell.openExternal(DEFAULT_APP_URL),
        },
        { type: 'separator' },
        {
          label: '退出',
          accelerator: 'Alt+F4',
          click: () => app.quit(),
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: `关于${APP_CONFIG.appName}`,
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: `关于${APP_CONFIG.appName}`,
              message: `${APP_CONFIG.appName} 桌面端 v${APP_CONFIG.version}`,
              detail: `当前连接地址：${DEFAULT_APP_URL}\n支持在线实时分析、线性回归预测、异常预警与安全导出。`,
            });
          },
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
