param(
  [string]$AppUrl = $env:SHULAN_APP_URL,
  [switch]$UseChinaMirror,
  [switch]$NsisOnly,
  [switch]$PortableOnly,
  [switch]$SkipInstall,
  [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

function Write-Step {
  param([string]$Message)
  Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Fail-Build {
  param([string]$Message)
  Write-Host "`n[错误] $Message" -ForegroundColor Red
  exit 1
}

Write-Host '========================================================' -ForegroundColor DarkCyan
Write-Host '   数澜分析 Windows .exe 一键打包脚本 (NSIS + Portable)' -ForegroundColor White
Write-Host '========================================================' -ForegroundColor DarkCyan

# 1. 环境预检
Write-Step '[1/4] 正在执行构建环境预检...'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Fail-Build '未检测到 Node.js，请先安装 Node.js 18+ (https://nodejs.org/) 后重试。'
}

$nodeVersionRaw = (& node -p "process.versions.node").Trim()
$nodeMajor = [int]($nodeVersionRaw.Split('.')[0])
if ($nodeMajor -lt 18) {
  Fail-Build "当前 Node.js 版本过低 (v$nodeVersionRaw)，Electron 打包需要 Node.js 18+。"
}
Write-Host "  - Node.js: v$nodeVersionRaw (通过)" -ForegroundColor Green

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  Fail-Build '未检测到 npm，请确认 Node.js 安装完整。'
}
$npmVersion = (& npm --version).Trim()
Write-Host "  - npm: v$npmVersion (通过)" -ForegroundColor Green

$requiredFiles = @('package.json', 'main.cjs', 'preload.cjs', 'icon.png')
foreach ($file in $requiredFiles) {
  if (-not (Test-Path (Join-Path $ScriptDir $file))) {
    Fail-Build "缺少必要打包文件: $file，请重新解压完整工具包。"
  }
}
Write-Host '  - 核心文件检查: 全部就绪 (通过)' -ForegroundColor Green

if ($NsisOnly -and $PortableOnly) {
  Fail-Build '不能同时指定 -NsisOnly 和 -PortableOnly，请二选一或留空以同时生成两类产物。'
}

# 2. 更新外置在线地址配置
$configPath = Join-Path $ScriptDir 'app-config.json'
$appConfig = @{
  appUrl  = 'https://ais-pre-l4rqold66j7uy7ulz62ouk-572476214992.us-east1.run.app'
  appName = '数澜分析'
  version = '1.0.0'
}
if (Test-Path $configPath) {
  try {
    $parsed = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($parsed.appUrl) { $appConfig.appUrl = [string]$parsed.appUrl }
    if ($parsed.appName) { $appConfig.appName = [string]$parsed.appName }
    if ($parsed.version) { $appConfig.version = [string]$parsed.version }
  } catch {
    Write-Host '  - [提示] 原有 app-config.json 解析失败，将使用默认模板覆盖。' -ForegroundColor Yellow
  }
}

if (-not [string]::IsNullOrWhiteSpace($AppUrl)) {
  $trimmedUrl = $AppUrl.Trim().TrimEnd('/')
  $uri = $null
  $isValid = [System.Uri]::TryCreate($trimmedUrl, [System.UriKind]::Absolute, [ref]$uri) -and
             ($uri.Scheme -eq 'https' -or $uri.Scheme -eq 'http')
  if (-not $isValid) {
    Fail-Build "线上访问地址格式无效: $AppUrl（必须以 https:// 或 http:// 开头）。"
  }
  $appConfig.appUrl = $trimmedUrl
  $appConfig | ConvertTo-Json -Depth 4 | Set-Content -Path $configPath -Encoding UTF8
  Write-Host "  - 已写入自定义线上地址: $trimmedUrl" -ForegroundColor Green
} else {
  Write-Host "  - 使用默认线上地址: $($appConfig.appUrl)" -ForegroundColor Gray
}

# 3. 安装依赖（可选国内镜像加速）
Write-Step '[2/4] 正在准备 Electron 与 electron-builder 依赖...'

$npmArgs = @('install')
if ($UseChinaMirror) {
  Write-Host '  - 已启用国内镜像加速 (npmmirror)' -ForegroundColor Yellow
  $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
  $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
  $npmArgs += '--registry=https://registry.npmmirror.com'
}

if (-not $SkipInstall) {
  & npm @npmArgs
  if ($LASTEXITCODE -ne 0) {
    Fail-Build '依赖安装失败，请检查网络连接或尝试启用国内镜像加速 (-UseChinaMirror)。'
  }
} else {
  Write-Host '  - 已跳过 npm install (-SkipInstall)' -ForegroundColor Gray
}

# 4. 执行构建
$buildScript = 'dist:win'
$buildDesc = 'NSIS 安装向导版 + 便携免安装版'
if ($NsisOnly) {
  $buildScript = 'dist:nsis'
  $buildDesc = '仅 NSIS 安装向导版'
} elseif ($PortableOnly) {
  $buildScript = 'dist:portable'
  $buildDesc = '仅便携免安装版'
}

Write-Step "[3/4] 正在打包 Windows .exe ($buildDesc)..."
& npm run $buildScript
if ($LASTEXITCODE -ne 0) {
  Fail-Build 'Windows .exe 打包失败，请查看上方日志并确认未被杀毒软件拦截缓存目录。'
}

# 5. 归档安装包说明文档并输出产物清单
Write-Step '[4/4] 打包完成，正在汇总输出产物...'
$distDir = Join-Path $ScriptDir 'dist'
$installDoc = Join-Path $ScriptDir 'INSTALL.md'
if ((Test-Path $installDoc) -and (Test-Path $distDir)) {
  Copy-Item -Path $installDoc -Destination (Join-Path $distDir 'INSTALL.md') -Force
}

$exeFiles = Get-ChildItem -Path $distDir -Filter '*.exe' -File -ErrorAction SilentlyContinue | Sort-Object Name
if (-not $exeFiles -or $exeFiles.Count -eq 0) {
  Fail-Build '未在 dist 目录中找到生成的 .exe 文件。'
}

Write-Host "`n已生成以下 Windows 可执行文件：" -ForegroundColor Green
foreach ($f in $exeFiles) {
  $sizeMb = [Math]::Round($f.Length / 1MB, 2)
  Write-Host "  * $($f.Name)  ($sizeMb MB)" -ForegroundColor White
}
if (Test-Path (Join-Path $distDir 'INSTALL.md')) {
  Write-Host '  * INSTALL.md  (终端用户安装与使用说明)' -ForegroundColor White
}

Write-Host "`n提示：将上述 .exe 与 INSTALL.md 一并发送给业务用户即可。" -ForegroundColor Gray

if (-not $NoOpen) {
  Start-Process explorer.exe $distDir
}
