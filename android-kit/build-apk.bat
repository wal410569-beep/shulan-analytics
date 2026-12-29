@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

cd /d "%~dp0"

echo ========================================================
echo   数澜分析 Android APK 一键打包入口 (Capacitor 在线壳)
echo ========================================================
echo.
echo [说明] 默认将生成可直接安装的调试版 APK；如需正式签名，请先配置 keystore.properties。
echo.

set "EXTRA_ARGS="
choice /C YN /N /T 8 /D N /M "是否启用国内镜像加速 (npmmirror + 阿里云 Gradle 源)？[Y/N，8秒默认N]: "
if "%ERRORLEVEL%"=="1" (
  set "EXTRA_ARGS=-UseChinaMirror"
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-apk.ps1" %EXTRA_ARGS% %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
  echo [失败] 打包过程出现错误 (退出码 %EXIT_CODE%)，请查看上方提示。
) else (
  echo [完成] APK 与安装说明已输出到 dist\ 目录。
)

pause
exit /b %EXIT_CODE%
