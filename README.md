# 数澜分析 · Shulan Analytics

[![CI](https://github.com/wal410569-beep/shulan-analytics/actions/workflows/ci.yml/badge.svg)](https://github.com/wal410569-beep/shulan-analytics/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-slate.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178C6.svg)](https://www.typescriptlang.org/)

企业级统计分析、实时监控与异常预警闭环平台 / Enterprise statistical analytics, real-time monitoring, and alert lifecycle platform built with React 19, Vite, Tailwind CSS v4, Express, Recharts, and Firebase.

---

## 核心能力 | Key Features

| 模块 / Module | 说明 / Description |
| --- | --- |
| **实时运营总览 (Dashboard)** | 可拖拽/调整列宽的多图表看板、统一推流周期控制、全屏大屏模式；推流开启时关闭路径补间动画以消除顶点滞后，标签页切至后台自动休眠。 |
| **多维探索分析 (Explorer)** | 支持折线/面积/柱状/散点/雷达/K-Means++ 聚类；多指标量级差 >10 倍自动启用左右双 Y 轴；OLS 线性回归自动区分「天」与「采样步」口径并标注真实采集间隔与 95% t 分布区间。 |
| **异常预警闭环 (Alerts)** | 防除零 Z-Score 与静态阈值双模式、连续防抖、去重合并、持续升级与自动恢复；诊断抽屉同步展示「触发时刻快照（μ/σ/n/冷却）vs 当前滚动窗口」并提供直接「知晓 / 标记已解决」入口（终态锁定不可重开）。 |
| **数据源治理 (Data Sources)** | 内置流式样本与 CSV 导入；**后端 Express 真实实现** PostgreSQL / MySQL 只读事务沙箱健康检查与 SQL 预览（凭据与 CA 证书仅通过服务端环境变量引用，不落库不暴露给浏览器）；支持 REST / Webhook HMAC-SHA256 校验与隔离区。 |
| **工作区与权限治理 (RBAC)** | 基于 Firebase Auth + Firestore Security Rules 的多工作区隔离、角色权限矩阵、字段脱敏与统一导出门禁（`canExport` 同步控制 CSV / JSON / Markdown / PNG）。未登录时默认以**本地演示 · 观察者视角**运行，演示演练按钮统一收纳至「演示工具」菜单。 |
| **跨端交付 (Desktop & Android)** | 附带 Electron 桌面打包配置与 Android APK 构建工具包（见 `.github/workflows/`）。 |

---

## 架构概览 | Architecture

```text
Browser (React 19 + Vite + Recharts + Tailwind v4)
   │
   ├── Local Demo Mode (default viewer role, zero cloud writes)
   │      └── Streaming wave/jitter engine + tab-hidden auto-pause
   │
   ├── Express Server (`server.ts`, port 3000)
   │      ├── POST /api/sources/db/health    (PG/MySQL read-only check)
   │      ├── POST /api/sources/db/preview   (SQL allowlist + read-only tx)
   │      ├── POST /api/ingest/*             (Webhook HMAC / REST proxy)
   │      └── Server-side ADMIN_EMAIL_WHITELIST verification
   │
   └── Firebase Auth + Firestore (`firestore.rules`)
          ├── Multi-workspace isolation
          ├── `/admins/{uid}` platform admin registry (no hardcoded email)
          └── Immutable terminal alert status + field-level guards
```

---

## 本地启动 | Quick Start

1. **安装依赖 / Install**
   ```bash
   npm install
   ```
2. **配置环境变量 / Configure `.env`**
   复制 `.env.example` 为 `.env`（**不要提交真实密钥**）：
   - `GEMINI_API_KEY`：服务端 AI 根因诊断（可选）
   - `ADMIN_EMAIL_WHITELIST`：逗号分隔的已验证管理员邮箱列表（仅服务端生效）
   - `DB_SECRET_<KEY>` / `DB_CA_<KEY>`：外部 PostgreSQL / MySQL 只读连接密码与可选 CA 证书
   - `INGEST_SECRET_<KEY>` / `WEBHOOK_SECRET_<KEY>`：外部数据源令牌与 Webhook 签名密钥
   - 如需接入自有 Firebase 项目，请更新 `firebase-applet-config.json` 并部署 `firestore.rules`。
3. **启动开发服务 / Run Dev Server**
   ```bash
   npm run dev
   ```
   服务监听 `http://localhost:3000`。
4. **验证与构建 / Verify & Build**
   ```bash
   npm run lint               # TypeScript 类型检查
   npx eslint firestore.rules # Firestore 安全规则静态检查
   npm test                   # 统计口径、告警引擎、回归预测与规则契约单测
   npm run bench              # 性能基准测试
   npm run build              # 生产构建
   npm run desktop:check      # Electron 脚本语法检查
   ```

---

## 安全、权限与边界说明 | Security & Boundaries

仓库**不包含**任何硬编码个人管理员邮箱或私钥。部署到自有环境后，可通过以下两种方式之一授予平台管理员权限：

1. 在服务端环境变量中设置 `ADMIN_EMAIL_WHITELIST="owner@your-domain.com"`（已验证 Google 邮箱登录后由服务端令牌校验生效）。
2. 在 Firestore 控制台创建 `/admins/{uid}` 文档，使 `firestore.rules` 中的 `isAdmin()` 校验通过。

- **密钥接口门禁**：REST 代理密钥注入（`/api/sources/proxy`）、外部 PostgreSQL / MySQL 只读健康检查与预览（`/api/sources/db/*`）以及真实外部 Webhook 投递/HMAC 签名（`/api/alerts/deliver`）均**仅限服务端 `ADMIN_EMAIL_WHITELIST` 管理员调用**，其余请求返回 `403`。
- **SSRF 防护与资源限制**：外部请求统一经 `src/lib/netGuard.ts` 通过 `ipaddr.js` 校验非单播网段（含各类 IPv4-mapped IPv6），使用固定解析 IP 的 `pinnedHttpRequest` 消除 DNS 重绑定 TOCTOU，并施加单总超时、并发上限（10）与 512 KB 流式字节截断。
- **产品定位边界**：
  - 异常预警评估定位为**前端实时工作台**，关闭浏览器标签页后停止评估；Webhook 去重缓存仅在单进程内存中生效。
  - 登录态服务端导出单次最多包含 `200` 条记录（前端弹窗已给出显著提示）。
  - 审计日志（`auditLogs`）为客户端追加写入的不可修改操作留痕，不等同于服务端强可信取证审计。
- **合规建议**：详细规则契约、Starter Tier IAM 约束与 12 项对抗测试场景见 [security_spec.md](./security_spec.md)。在大规模公网使用前，建议轮换共享环境变量密钥并在本地 Firestore Emulator 中执行越权回归测试。

---

## 演进路线图 | Roadmap

- **已完成**：
  - 高频采样步预测口径修复、探索器 `>10x` 自动双 Y 轴、实时推流关闭重绘动画与后台休眠、告警触发快照与抽屉闭环处置、未登录默认观察者与演练菜单收纳、移除硬编码个人邮箱、双语 README / MIT / CI。
  - 移动端 KPI 副文案换行防截断、跨天时间戳统一 `MM-DD HH:mm:ss` 与本地 `UTC±X` 时区标注、告警列表关键词搜索与分页、弱拟合 `R² < 0.3` 警示条、轻量键盘可访问性聚焦环与弹窗 `Esc` 关闭。
  - 告警「已解决」终态数据库规则锁定、数据集三分表按时间戳倒序截取最新记录、全屏与弹窗 `Esc` 层级隔离、总览核心指标行缓存、长驻看板温和更新提示（`registerType: 'prompt'`）、CI 集成规则静态检查与工作流环境变量安全传参。
  - **三批代码安全与缺陷治理**：`ADMIN_EMAIL_WHITELIST` 密钥接口隔离、`netGuard.ts`（`ipaddr.js` + DNS 固定连接 + 流式截断 + 并发限流）、Firestore 全位置数组校验与数据源归属校验、RFC-4180 CSV 解析（引号换行/保留空值/解析真实时间戳）、K-Means++ 跳过缺失行、新维度告警拒绝全局回退、`bench.ts` 区分 `PASS`/`SKIP`。
- **后续可选**：深色模式主题切换、Firestore 本地模拟器自动化越权测试套件。

---

## 许可协议 | License

基于 [MIT License](./LICENSE) 开源。
