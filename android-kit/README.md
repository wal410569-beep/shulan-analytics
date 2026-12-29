# 数澜分析 Android APK 打包工程（Capacitor 在线壳）

本目录基于 **Capacitor 7** 将线上版「数澜分析」封装为原生 Android 安装包（`.apk`）。默认以**在线壳模式**运行：App 启动后直连线上部署地址实时同步业务数据、预警规则与 AI 根因诊断，断网时自动呈现品牌离线重连页（`www/offline.html`）。

---

## 目录结构

```text
android-kit/
├── app-config.json                 # 线上地址、App ID、名称与版本号配置
├── capacitor.config.json           # Capacitor 运行时配置（由 prepare-android.mjs 自动同步）
├── package.json                    # @capacitor/core / cli / android 依赖定义
├── icon.png                        # 512x512 应用图标，同步写入 mipmap-* 资源
├── www/
│   ├── index.html                  # 本地过渡壳页面（网络就绪前展示加载状态）
│   └── offline.html                # 断网 / 站点不可达时的兜底重连页面
├── scripts/
│   └── prepare-android.mjs         # 同步配置、注入版本号与条件 Release 签名、替换图标
├── build-apk.bat                   # Windows 一键双击打包入口
├── build-apk.ps1                   # Windows PowerShell 打包脚本（含环境预检与镜像选项）
├── build-apk.sh                    # macOS / Linux 一键打包脚本
├── gradle-china-mirror.init.gradle # 国内 Maven / Gradle 加速镜像脚本
├── keystore.properties.example     # 正式签名配置模板（请复制为 keystore.properties 后填写）
├── README.md                       # 本开发构建说明
└── INSTALL.md                      # 面向终端用户的手机安装与排错手册
```

---

## 方式一：本地一键打包（推荐有本地环境）

### 1. 前置环境

- **Node.js 20+**（推荐 20 LTS 或 22 LTS）
- **JDK 17 或 JDK 21**（需配置 `JAVA_HOME` 且 `java -version` 可用）
- **Android SDK**（安装 Android Studio 或独立 Android Command-line Tools，配置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`，并接受 SDK 协议）

### 2. Windows 一键打包

1. 解压本工具包至纯英文路径（例如 `D:\shulan-android-kit`）。
2. 双击运行 `build-apk.bat`，脚本将自动完成环境预检、安装依赖、生成 `android/` 原生工程并执行 Gradle 编译。
3. 如在国内网络环境下遇到 Gradle 下载缓慢，按提示输入 `Y` 开启国内阿里云镜像，或直接运行 PowerShell：

```powershell
# 默认输出调试版 APK + 开启国内镜像加速
.\build-apk.ps1 -ChinaMirror

# 指定自定义线上域名或内网部署地址
.\build-apk.ps1 -Url "https://analytics.yourcompany.com" -ChinaMirror

# 输出正式签名 Release APK（需先配置 keystore.properties）
.\build-apk.ps1 -Release -ChinaMirror
```

### 3. macOS / Linux 一键打包

```bash
chmod +x ./build-apk.sh

# 默认输出调试版 APK
./build-apk.sh

# 开启国内镜像并指定自定义线上地址
./build-apk.sh --china-mirror --url "https://analytics.yourcompany.com"

# 输出 Release 版（若已配置 keystore.properties 则自动签名）
./build-apk.sh --release
```

### 4. 打包产物路径

编译完成后，APK 文件会自动复制至 `android-kit/dist/`：

- 调试版：`dist/ShuLanAnalytics-debug-1.0.0.apk`
- 正式签名版：`dist/ShuLanAnalytics-release-1.0.0.apk`（需存在 `keystore.properties`）
- 未签名 Release（未配置签名文件时）：`dist/ShuLanAnalytics-release-unsigned-1.0.0.apk`

---

## 方式二：GitHub Actions 云端零环境编译

若本机未安装 JDK 或 Android SDK，可直接利用随包附带的云端工作流（仓库内位于 `.github/workflows/build-android-apk.yml`，ZIP 包内位于 `ci/build-android-apk.yml`）：

1. 将项目推送到 GitHub 仓库。
2. 若从 ZIP 包单独迁移，请将 `ci/build-android-apk.yml` 复制到仓库 `.github/workflows/build-android-apk.yml`。
3. 打开仓库 **Actions -> Build Android APK -> Run workflow**：
   - **app_url**（可选）：覆盖打包目标地址，留空则沿用 `app-config.json`。
   - **build_type**：选择 `debug`（默认）或 `debug_and_release`（同时产出正式版）。
4. 等待数分钟构建完成，在工作流页面的 **Artifacts** 下载 `ShuLanAnalytics-Android-APK` 压缩包，内含 `.apk` 与 `INSTALL.md`。

---

## 配置正式签名证书（Release APK）

`Debug` 版 APK 可直接分发测试安装；如需上架应用商店或长期覆盖升级，建议配置正式签名证书：

1. 使用 JDK 自带的 `keytool` 生成签名密钥（务必妥善备份 `.jks` 文件与口令，**切勿提交到 Git**）：

```bash
keytool -genkey -v -keystore release.keystore -alias shulan-release -keyalg RSA -keysize 2048 -validity 10000
```

2. 复制 `keystore.properties.example` 为 `keystore.properties` 并填写真实路径与密码：

```properties
storeFile=release.keystore
storePassword=REPLACE_WITH_YOUR_STORE_PASSWORD
keyAlias=shulan-release
keyPassword=REPLACE_WITH_YOUR_KEY_PASSWORD
```

3. 本地执行 `./build-apk.sh --release`（或 `.\build-apk.ps1 -Release`），`prepare-android.mjs` 会自动检测 `keystore.properties` 并注入 Gradle 签名配置。
4. 如需在 **GitHub Actions** 中云端签名，请在仓库 **Settings -> Secrets and variables -> Actions** 添加以下 4 个 Secret（缺一则跳过 Release 签名并保留 Debug APK）：
   - `ANDROID_KEYSTORE_BASE64`：`base64 -w 0 release.keystore`（macOS 用 `base64 -i release.keystore | tr -d '\n'`）
   - `ANDROID_STORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`
   - `ANDROID_KEY_PASSWORD`

---

## Google 登录与 Firebase 授权域名注意事项

1. 本工程已将 `app-config.json` 域名、`*.run.app`、`accounts.google.com`、`*.firebaseapp.com`、`*.googleapis.com` 列入 `capacitor.config.json` 的 `server.allowNavigation`，确保应用内完成页面跳转与接口请求。
2. 如自定义部署域名，请同步前往 **Firebase Console -> Authentication -> Settings -> Authorized domains** 添加该自定义域名，确保 Google 账号与邮箱登录验证通过。
3. 部分国产 Android ROM 的系统 WebView 对第三方 Google OAuth 弹窗策略较严格；若在 WebView 内遇到登录弹窗被拦截，可先在系统浏览器登录或使用项目邮箱密码账号登录，或在后续版本中集成 `@capacitor-community/firebase-authentication` 原生登录插件。
