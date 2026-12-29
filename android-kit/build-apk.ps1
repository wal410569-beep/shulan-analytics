param(
  [string]$AppUrl = $env:SHULAN_APP_URL,
  [switch]$Release,
  [switch]$UseChinaMirror,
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
Write-Host '   数澜分析 Android APK 一键打包脚本 (Capacitor 在线壳)' -ForegroundColor White
Write-Host '========================================================' -ForegroundColor DarkCyan

Write-Step '[1/5] 正在执行构建环境预检...'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Fail-Build '未检测到 Node.js，请先安装 Node.js 20+ (https://nodejs.org/)。'
}
$nodeVersionRaw = (& node -p "process.versions.node").Trim()
$nodeMajor = [int]($nodeVersionRaw.Split('.')[0])
if ($nodeMajor -lt 20) {
  Fail-Build "当前 Node.js 版本过低 (v$nodeVersionRaw)，Capacitor 7 需要 Node.js 20+。"
}
Write-Host "  - Node.js: v$nodeVersionRaw (通过)" -ForegroundColor Green

$javaCmd = Get-Command java -ErrorAction SilentlyContinue
if (-not $javaCmd) {
  Fail-Build '未检测到 JDK (java)，请安装 JDK 17 或 JDK 21 并设置 JAVA_HOME。'
}
Write-Host '  - Java: 已就绪 (通过)' -ForegroundColor Green

$sdkDir = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { '' }
if ([string]::IsNullOrWhiteSpace($sdkDir) -or -not (Test-Path $sdkDir)) {
  Fail-Build '未检测到 ANDROID_HOME / ANDROID_SDK_ROOT，请安装 Android Studio 或 Android Command-line Tools 后配置环境变量。'
}
$env:ANDROID_HOME = $sdkDir
$env:ANDROID_SDK_ROOT = $sdkDir
Write-Host "  - Android SDK: $sdkDir (通过)" -ForegroundColor Green

if ($Release -and -not (Test-Path (Join-Path $ScriptDir 'keystore.properties'))) {
  Fail-Build '已指定 -Release，但缺少 keystore.properties。请先复制 keystore.properties.example 为 keystore.properties 并填入签名参数。'
}

Write-Step '[2/5] 同步在线壳配置...'
if (-not [string]::IsNullOrWhiteSpace($AppUrl)) {
  & node scripts/prepare-android.mjs sync-config --url $AppUrl
} else {
  & node scripts/prepare-android.mjs sync-config
}
if ($LASTEXITCODE -ne 0) { Fail-Build '配置校验或同步失败。' }

Write-Step '[3/5] 准备 Capacitor 依赖与 Android 原生工程...'
$npmArgs = @('install')
if ($UseChinaMirror) {
  Write-Host '  - 已启用国内镜像加速 (npmmirror + 阿里云 Gradle 镜像)' -ForegroundColor Yellow
  $npmArgs += '--registry=https://registry.npmmirror.com'
}
if (-not $SkipInstall) {
  & npm @npmArgs
  if ($LASTEXITCODE -ne 0) { Fail-Build 'npm 依赖安装失败，可加 -UseChinaMirror 重试。' }
}

if (-not (Test-Path (Join-Path $ScriptDir 'android'))) {
  & npx cap add android
  if ($LASTEXITCODE -ne 0) { Fail-Build '生成 Capacitor Android 原生工程失败。' }
}
& npx cap sync android
if ($LASTEXITCODE -ne 0) { Fail-Build '同步 Capacitor Web 壳资源失败。' }

& node scripts/prepare-android.mjs patch-native
if ($LASTEXITCODE -ne 0) { Fail-Build '注入版本号与签名配置失败。' }

Write-Step '[4/5] 正在运行 Gradle 构建 APK...'
$androidDir = Join-Path $ScriptDir 'android'
Push-Location $androidDir
try {
  $gradleArgs = @('assembleDebug', '--no-daemon')
  if ($UseChinaMirror) {
    $gradleArgs += @('--init-script', (Join-Path $ScriptDir 'gradle-china-mirror.init.gradle'))
  }
  & .\gradlew.bat @gradleArgs
  if ($LASTEXITCODE -ne 0) { Fail-Build 'Debug APK 编译失败，请检查 JDK 版本与 Android SDK 组件。' }

  if ($Release) {
    $relArgs = @('assembleRelease', '--no-daemon')
    if ($UseChinaMirror) {
      $relArgs += @('--init-script', (Join-Path $ScriptDir 'gradle-china-mirror.init.gradle'))
    }
    & .\gradlew.bat @relArgs
    if ($LASTEXITCODE -ne 0) { Fail-Build 'Release APK 编译失败，请核查 keystore.properties 配置。' }
  }
} finally {
  Pop-Location
}

Write-Step '[5/5] 归档 APK 与安装说明文档...'
$distDir = Join-Path $ScriptDir 'dist'
New-Item -ItemType Directory -Force -Path $distDir | Out-Null
$version = (& node -p "JSON.parse(require('fs').readFileSync('app-config.json','utf8')).version || '1.0.0'").Trim()

$debugApk = Join-Path $ScriptDir 'android\app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $debugApk)) { Fail-Build '未在 build/outputs/apk/debug 找到 app-debug.apk。' }
Copy-Item -Path $debugApk -Destination (Join-Path $distDir "ShuLanAnalytics-debug-$version.apk") -Force

if ($Release) {
  $relApk = Join-Path $ScriptDir 'android\app\build\outputs\apk\release\app-release.apk'
  if (Test-Path $relApk) {
    Copy-Item -Path $relApk -Destination (Join-Path $distDir "ShuLanAnalytics-release-$version.apk") -Force
  }
}

$installDoc = Join-Path $ScriptDir 'INSTALL.md'
if (Test-Path $installDoc) {
  Copy-Item -Path $installDoc -Destination (Join-Path $distDir 'INSTALL.md') -Force
}

Write-Host "`n打包成功！APK 产物已归档至 $distDir：" -ForegroundColor Green
Get-ChildItem -Path $distDir -File | ForEach-Object {
  $sizeMb = [Math]::Round($_.Length / 1MB, 2)
  Write-Host "  * $($_.Name)  ($sizeMb MB)" -ForegroundColor White
}

if (-not $NoOpen) {
  Start-Process explorer.exe $distDir
}
