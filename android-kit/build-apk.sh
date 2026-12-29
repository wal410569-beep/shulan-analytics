#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_URL="${SHULAN_APP_URL:-}"
BUILD_RELEASE="0"
USE_CHINA_MIRROR="0"
SKIP_INSTALL="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url)
      APP_URL="${2:-}"
      shift 2
      ;;
    --release)
      BUILD_RELEASE="1"
      shift
      ;;
    --china-mirror)
      USE_CHINA_MIRROR="1"
      shift
      ;;
    --skip-install)
      SKIP_INSTALL="1"
      shift
      ;;
    *)
      echo "[错误] 未知参数: $1"
      echo "用法: ./build-apk.sh [--url https://...] [--release] [--china-mirror] [--skip-install]"
      exit 1
      ;;
  esac
done

echo "========================================================"
echo "   数澜分析 Android APK 一键打包脚本 (Capacitor 在线壳)"
echo "========================================================"

echo ""
echo "==> [1/5] 正在执行环境预检..."
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 20+。"
  exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if (( NODE_MAJOR < 20 )); then
  echo "[错误] 当前 Node.js 版本过低 ($(node -v))，Capacitor 7 需要 Node.js 20+。"
  exit 1
fi
echo "  - Node.js: $(node -v) (通过)"

if ! command -v java >/dev/null 2>&1; then
  echo "[错误] 未检测到 JDK，请安装 JDK 17 或 JDK 21 并配置 JAVA_HOME。"
  exit 1
fi
echo "  - Java: $(java -version 2>&1 | head -n 1)"

SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$SDK_DIR" || ! -d "$SDK_DIR" ]]; then
  echo "[错误] 未检测到 ANDROID_HOME / ANDROID_SDK_ROOT，请安装 Android SDK Command-line Tools 或 Android Studio。"
  exit 1
fi
export ANDROID_HOME="$SDK_DIR"
export ANDROID_SDK_ROOT="$SDK_DIR"
echo "  - Android SDK: $SDK_DIR (通过)"

if [[ "$BUILD_RELEASE" == "1" && ! -f "$SCRIPT_DIR/keystore.properties" ]]; then
  echo "[错误] 已指定 --release，但未找到 keystore.properties。"
  echo "请先复制 keystore.properties.example 为 keystore.properties 并填入签名配置。"
  exit 1
fi

echo ""
echo "==> [2/5] 同步在线壳配置..."
if [[ -n "$APP_URL" ]]; then
  node scripts/prepare-android.mjs sync-config --url "$APP_URL"
else
  node scripts/prepare-android.mjs sync-config
fi

echo ""
echo "==> [3/5] 准备 Capacitor 依赖与 Android 原生工程..."
NPM_ARGS=(install)
if [[ "$USE_CHINA_MIRROR" == "1" ]]; then
  echo "  - 已启用国内镜像加速 (npmmirror + 阿里云 Gradle 镜像)"
  NPM_ARGS+=(--registry=https://registry.npmmirror.com)
fi
if [[ "$SKIP_INSTALL" != "1" ]]; then
  npm "${NPM_ARGS[@]}"
fi

if [[ ! -d "$SCRIPT_DIR/android" ]]; then
  npx cap add android
fi
npx cap sync android
node scripts/prepare-android.mjs patch-native

echo ""
echo "==> [4/5] 正在使用 Gradle 编译 APK..."
cd "$SCRIPT_DIR/android"
chmod +x gradlew
GRADLE_FLAGS=(--no-daemon)
if [[ "$USE_CHINA_MIRROR" == "1" ]]; then
  GRADLE_FLAGS+=(--init-script "$SCRIPT_DIR/gradle-china-mirror.init.gradle")
fi

./gradlew assembleDebug "${GRADLE_FLAGS[@]}"
if [[ "$BUILD_RELEASE" == "1" ]]; then
  ./gradlew assembleRelease "${GRADLE_FLAGS[@]}"
fi

echo ""
echo "==> [5/5] 归档 APK 与安装说明文档..."
cd "$SCRIPT_DIR"
mkdir -p "$SCRIPT_DIR/dist"
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('app-config.json','utf8')).version || '1.0.0'")

DEBUG_APK="$SCRIPT_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
if [[ ! -f "$DEBUG_APK" ]]; then
  echo "[错误] 未找到生成的 Debug APK: $DEBUG_APK"
  exit 1
fi
cp -f "$DEBUG_APK" "$SCRIPT_DIR/dist/ShuLanAnalytics-debug-${VERSION}.apk"

if [[ "$BUILD_RELEASE" == "1" ]]; then
  RELEASE_APK="$SCRIPT_DIR/android/app/build/outputs/apk/release/app-release.apk"
  if [[ -f "$RELEASE_APK" ]]; then
    cp -f "$RELEASE_APK" "$SCRIPT_DIR/dist/ShuLanAnalytics-release-${VERSION}.apk"
  fi
fi

if [[ -f "$SCRIPT_DIR/INSTALL.md" ]]; then
  cp -f "$SCRIPT_DIR/INSTALL.md" "$SCRIPT_DIR/dist/INSTALL.md"
fi

echo ""
echo "打包完成！输出产物位于 $SCRIPT_DIR/dist/："
ls -lh "$SCRIPT_DIR/dist"
