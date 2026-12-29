@echo off
chcp 65001 >nul
setlocal EnableExtensions

echo ========================================================
echo   数澜分析 Windows .exe 一键打包工具
echo ========================================================
echo.

where powershell >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 PowerShell，请检查 Windows 系统环境。
  pause
  exit /b 1
)

set "INPUT_URL="
set /p "INPUT_URL=请输入线上访问地址（直接回车沿用默认地址）: "
if not "%INPUT_URL%"=="" (
  set "SHULAN_APP_URL=%INPUT_URL%"
)

set "USE_MIRROR="
set /p "USE_MIRROR=是否启用国内镜像加速 npm/Electron 下载？[Y/n] (默认 Y): "
if /i "%USE_MIRROR%"=="N" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-exe.ps1"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-exe.ps1" -UseChinaMirror
)

if errorlevel 1 (
  echo.
  echo [失败] 打包未完成，请根据上方提示排查后重试。
  pause
  exit /b 1
)

echo.
pause
