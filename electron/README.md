# 数澜分析 — Electron 打包与构建说明（管理员 / 开发者）

本目录提供将「数澜分析」封装为 Windows 桌面客户端（在线壳模式，数据与权限和网页端实时同步）的全部配置、一键打包脚本与说明文档。默认同时产出两份互不冲突的可执行文件：

- **`ShuLanAnalytics-Setup-1.0.0-x64.exe`**：NSIS 安装向导版（支持自选安装目录、自动创建桌面与开始菜单快捷方式、卸载保留用户数据）。
- **`ShuLanAnalytics-Portable-1.0.0-x64.exe`**：便携免安装版（单个 `.exe`，双击即用，适合 U 盘或内网临时分发）。

## 一、环境要求

- Windows 10 / 11（64 位）
- **Node.js 18+**（自带 npm，下载：[nodejs.org](https://nodejs.org/)）
- 稳定网络（国内环境建议开启脚本内置的 `npmmirror` 镜像加速）
- 可用磁盘空间 ≥ 1.5 GB（用于缓存 Electron 运行时与生成产物）

## 二、工具包内容清单

- `package.json`：Electron 与 `electron-builder` 双产物打包配置
- `main.cjs` / `preload.cjs`：主进程（沙箱隔离、受信任 OAuth 登录弹窗、断网重试页）与安全预加载脚本
- `app-config.json`：外置线上地址配置（无需改源码即可切换域名）
- `build-exe.bat`：Windows 双击交互式一键打包入口
- `build-exe.ps1`：PowerShell 参数化打包脚本（含环境预检、地址校验、国内镜像加速、产物清单汇总）
- `icon.png` / `icon.svg`：应用图标素材
- `README.md`：本打包说明文档
- `INSTALL.md`：随 `.exe` 一并分发给业务终端用户的安装包使用说明

## 三、方式一：Windows 本地双击一键打包（推荐）

1. 解压工具包到**纯英文路径**（例如 `D:\shulan-desktop\`，避免路径含特殊字符导致 NSIS 报错）。
2. 双击运行 **`build-exe.bat`**。
3. 按提示操作：
   - **线上访问地址**：直接回车使用默认共享地址；如需指向你部署后的正式域名，输入完整的 `https://...` 地址即可。
   - **国内镜像加速**：默认回车 `Y`，自动切换 npm、Electron 与 `electron-builder` 至 `npmmirror` 镜像源，大幅减少下载超时。
4. 等待自动完成预检、依赖安装与双产物构建后，系统会自动打开 `dist\` 目录，其中包含两份 `.exe` 与一份随包拷贝的 `INSTALL.md`。

## 四、方式二：PowerShell 命令行参数化打包

适用于自动化脚本或重复构建场景：

```powershell
# 默认：开启国内镜像，同时输出安装版 + 便携版
.\build-exe.ps1 -UseChinaMirror

# 指定自定义线上域名，并仅输出 NSIS 安装向导版
.\build-exe.ps1 -AppUrl "https://你的正式域名" -UseChinaMirror -NsisOnly

# 仅输出便携版且跳过自动打开资源管理器
.\build-exe.ps1 -PortableOnly -NoOpen

# 依赖已安装过，仅重新打包
.\build-exe.ps1 -SkipInstall
```

## 五、方式三：GitHub Actions 云端自动构建

如果本地是 macOS / Linux 或不想安装本地打包环境，可将仓库同步到 GitHub：

1. 在仓库 **Actions** 页面选择 **Build Windows EXE**。
2. 点击 **Run workflow**（可按需填入自定义 `app_url`）。
3. 构建完成后在 **Artifacts** 中下载压缩包，内含两份 `.exe` 与 `INSTALL.md`。

## 六、常见打包报错排查

1. **Electron 二进制下载超时**：运行 `build-exe.bat` 时保持开启国内镜像加速（`Y`），或手动设置环境变量 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。
2. **winCodeSign / 杀毒软件误报拦截**：将工具包目录加入 Windows Defender 排除列表，并以普通目录（非系统盘 `Program Files`）重试。
3. **Node.js 版本过低提示**：前往 [nodejs.org](https://nodejs.org/) 升级至 LTS 18/20/22 后重新打开命令行运行。
4. **Google 登录无法弹出或报错**：修改为自定义域名打包后，请务必在 Firebase 控制台的 **Authentication → 设置 → 已授权网域** 中添加对应域名。
5. **需要去除 SmartScreen “未知发布者”提示**：正式对外大规模分发时，可在 Windows 环境变量中配置企业代码签名证书（`CSC_LINK` 与 `CSC_KEY_PASSWORD`）后重新打包。

## 七、与浏览器直连共存

`.exe` 桌面端采用在线壳模式，与浏览器访问共享同一套线上数据与权限策略；用户既可双击 `.exe` 使用，也可随时打开线上 URL（或在 Edge/Chrome 中使用 PWA「安装应用」功能）直接访问。
