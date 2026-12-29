# 数澜分析 — 技术与架构规范文档（V2）

> 本文档面向产品、研发、安全、测试与运维协作，完整覆盖核心设计、数据接入与生命周期、安全隔离、统计与异常检测规范、非功能与运维保障、测试验收标准以及五阶段分阶段交付路线图。

---

## 目录

1. 文档背景与系统概览
2. 核心交互与界面架构
3. 关键产品与技术权衡
4. 系统总览与数据分层
5. **数据接入与数据生命周期管理**（V2 新增）
6. **安全体系与权限隔离**（V2 新增）
7. **统计计算与异常检测规范**（V2 新增）
8. **非功能需求与运维保障**（V2 新增）
9. **测试计划与验收标准**（V2 新增）
10. **分阶段交付路线图（五阶段）**（V2 重排）

---

## 1–4. 概览摘要

- **定位**：面向业务分析与运营团队的多工作区实时统计分析与异常预警平台，零外部大模型依赖。
- **技术栈**：React 19 + Vite 8 + Tailwind CSS v4 + Recharts 3 + Express（`server.ts`）+ Firebase Authentication + Firestore（Enterprise 免费版）。
- **核心模块**：核心仪表盘（多图表主题与全屏演示）、多维分析探索器、数据源接入与质量治理、异常预警与原因定位中心、工作区权限管理中心、运营监控与审计中心。
- **核心数据路径**：所有云端业务集合均严格收敛于 `/workspaces/{workspaceId}/...` 多工作区隔离命名空间下，热样本按敏感度物理拆分为 `public` / `analyst` / `admin` 三层子集合，仅保留公开统计聚合桶（`rollups`）与受控样本。

---

## 5. 数据接入与数据生命周期管理

### 5.1 支持的数据格式与接入方式

| 接入方式 | 典型场景 | 输入格式 | 传输与解析路径 |
| --- | --- | --- | --- |
| 实时演示流 | 看板实时演练与验证 | 结构化 JSON 时序点 | 前端定时生成（默认 5s 间隔，支持暂停/调频） |
| 文件导入 | 历史回溯、离线报表 | UTF-8 CSV / JSON 数组 | 浏览器本地解析与字段类型推断，支持模板示例 |
| REST API | 定时拉取业务网关指标 | JSON / CSV | 经服务端 `POST /api/sources/proxy` 反 SSRF 代理拉取，支持游标增量与环境变量密钥注入 |
| Webhook 推送 | 订单/监控事件实时推送 | JSON + HMAC-SHA256 签名 | 经服务端 `POST /api/ingest/webhook/:sourceId` 验签、防重放与幂等去重；内置 `/api/ingest/webhook-test` 安全演练入口 |

### 5.2 字段映射与统一数据模型

接入记录在进入统计引擎和持久化层前，统一映射至规范化的 `DataRecord` 结构：

- **基础维度字段**：`id`（安全标识符）、`timestamp`（ISO-8601 字符串）、`label`（展示时间标签）、`region`（区域）、`category`（品类/模块）。
- **业务指标字段**：按数据源字段定义（`FieldDefinition`）动态识别数值型指标与单位，例如电商场景的 `gmv`、`orders`、`conversionRate`、`refundRate`、`revenue`、`avgOrderValue`、`arpu`。
- **治理与分级元数据**：`isAnomaly`（异常标记）、`anomalyMetric`（触发指标）、`idempotencyKey`（幂等键）、`expiresAt`（保留过期时间）。
- **字段类型自动推断**：导入 CSV/JSON 时自动校验数值列与文本列，拒绝将空白单元格或非法字符串隐式转为 `0`。

### 5.3 数据校验与隔离队列（Quarantine）

所有外部输入均执行前置校验；不合规记录**绝不直接写入业务数据集**，而是先对高敏业务字段与凭据键名做 `[REDACTED]` 占位脱敏后，携带原因码与截断预览（≤ 950 字符）进入隔离队列：

| 原因码 | 判定条件 | 处置动作 |
| --- | --- | --- |
| `INVALID_SCHEMA` | 非对象结构或核心字段缺失 | 阻断入库，写入隔离队列 |
| `MISSING_TIMESTAMP` | 缺少可解析的 `timestamp` 时间戳 | 阻断入库，写入隔离队列 |
| `INVALID_NUMBER` | 数值字段包含 `NaN` 或 `Infinity` | 阻断入库，写入隔离队列 |
| `OUT_OF_RANGE` | 百分比字段（如 `conversionRate`、`refundRate`、`errorRate`、`cpuPct`、`memoryPct`、`retentionRate`、`churnRate`）不在 `[0, 100]`，或非 `delta` 指标出现负数 | 阻断入库，写入隔离队列 |
| `SIGNATURE_INVALID` | Webhook HMAC-SHA256 签名校验失败 | 拦截并返回未授权状态，记录隔离事件 |
| `REPLAY_EXPIRED` | Webhook 时间戳偏离服务端当前时间超过 `±300s` | 拦截防重放，记录隔离事件 |
| `DUPLICATE_EVENT` | 命中幂等键或内容指纹重复 | 幂等丢弃，累计去重计数并记录隔离事件 |

管理员与分析师可在「数据源」页面对隔离记录执行**人工修正重放**、**忽略关闭**或**批量清理**（删除仅限管理员）。

### 5.4 去重、断点恢复与指数退避

- **幂等去重**：优先使用记录自带的 `idempotencyKey` 生成去重键；无幂等键时基于数据源 ID 与归一化指标键值计算确定性 FNV-1a 内容指纹。服务端 Webhook 额外维护带 TTL 的内存去重缓存防止重复投递。
- **拉取断点游标（Checkpoint）**：每个数据源维护独立检查点记录（`cursor`、`lastSuccessAt`、`consecutiveFailures`、`nextRetryAt`、`acceptedCount`、`dedupedCount`、`quarantinedCount`）。REST 拉取携带上次游标并保存响应返回的新游标，支持中断后继续增量同步。
- **指数退避重试**：外部拉取连续失败时，按固定阶梯退避等待下次自动重试：`5s → 15s → 45s → 135s → 300s`（上限 5 分钟），防止持续压垮上游接口。

### 5.5 存储分层与持久化策略

| 数据类别 | 存储位置 | 保留与规模策略 | 备注 |
| --- | --- | --- | --- |
| 用户资料、工作区与成员 | Firestore 根集合及 `/workspaces/{wsId}/members` | 长期保留 | 严格隔离 PII 与权限信息 |
| 仪表盘、数据源、预警规则 | `/workspaces/{wsId}/dashboards`、`dataSources`、`alertRules` | 长期保留 | 禁止存放明文外部密钥 |
| 热样本业务记录 | `/workspaces/{wsId}/datasets/{sourceId}/{public,analyst,admin}` | 按数据源配置 `7 / 30 / 90` 天 | 同步写入物理分级文档 |
| 隔离队列 | `/workspaces/{wsId}/quarantine` | 最长 30 天 | 列表读取强制限制条数 |
| 高频公开统计聚合桶 | `/workspaces/{wsId}/rollups` | 90 天滚动保留 | 预先剔除全部敏感字段 |
| 告警事件与投递审计 | `/workspaces/{wsId}/alerts` 及其 `deliveries` 子集合 | 建议 180 天滚动保留 | 投递子集合仅追加不可改删 |
| 操作审计日志 | `/workspaces/{wsId}/auditLogs` | 建议 365 天滚动保留 | 仅追加不可改删，查询 `limit(100)` |
| 历史冷归档 | 导出为 NDJSON / JSON 文件（预留对象存储层） | 按业务合规要求离线归档 | 不长期堆叠全量原始明细于 Firestore |

### 5.6 清理与恢复机制

- **过期清理**：管理员可在「数据源」或「运营监控」页面执行过期扫描清理，自动剔除超出 `expiresAt` 的热样本、隔离记录和聚合桶，并记录 `lifecycle.cleanup` 审计日志。
- **配置快照恢复**：支持一键导出不含任何外部密钥的工作区 JSON 配置快照（仪表盘、数据源元信息、预警规则、角色策略及保留策略），用于快速灾备核对与迁移。
- **离线只读恢复**：断网或数据库不可用时，前端自动回退至按工作区隔离、已脱敏的本地只读缓存，恢复后支持一键手动重试同步。

---

## 6. 安全体系与权限隔离

### 6.1 多工作区隔离边界

- 所有业务资源均挂在 `/workspaces/{workspaceId}/...` 下，Firestore 安全规则逐请求验证调用者是否为该工作区的有效成员（`isWorkspaceMember`）及对应角色等级。早期遗留的顶层集合（`/dashboards`、`/dataSources`、`/alertRules`、`/alerts`、`/policies`）已显式封禁（`allow read, write: if false;`）。
- 前端切换工作区时立即清空上一工作区的内存状态与列表数据；退出登录时立即清空本地 `shulan_ro_cache_*` 只读缓存，防止跨账号或跨租户数据残留。

### 6.2 RBAC 角色矩阵

| 能力维度 | 管理员 (`owner` / `admin`) | 分析师 (`analyst`) | 访客 (`viewer`) |
| --- | --- | --- | --- |
| 工作区成员与角色策略管理 | 允许 | 禁止 | 禁止 |
| 公开层数据与聚合桶查看 | 允许 | 允许 | 允许 |
| 分析师层敏感指标（`revenue`、`avgOrderValue`、`arpu`） | 允许 | 允许 | **拒绝（物理隔离+脱敏）** |
| 管理员层高敏字段（`customerTag`） | 允许 | **拒绝（物理隔离+脱敏）** | **拒绝（物理隔离+脱敏）** |
| 创建/修改仪表盘与数据源 | 允许 | 按工作区策略授权 | 默认禁止 |
| 管理预警规则、处置告警与手动重试投递 | 允许 | 允许 | 只读 |
| 执行隔离记录物理删除与过期数据清理 | 允许 | 禁止 | 禁止 |
| 数据导出（受控接口） | 允许 | 按工作区策略授权 | 默认禁止（除非单独授权） |
| 运营监控审计日志查看 | 全量 | 全量 | 仅本人相关记录 |

- **角色预览保护**：前端「角色预览」仅允许**向下**降级预览（如管理员预览访客视角），严禁低权限用户向上越权预览。
- **防提权保护**：普通用户创建档案时仅允许默认最低角色，禁止自授 `admin`/`analyst` 或篡改自己的 `canExport`；初始平台管理员通过服务端受控白名单环境变量 `ADMIN_EMAIL_WHITELIST` 校验。

### 6.3 服务端鉴权与出站安全

Express 服务端路由均采用免 IAM 的标准 Firebase ID Token 核验与最小暴露原则：

| 接口 | 鉴权要求 | 安全控制 |
| --- | --- | --- |
| `GET /api/health` | 公开 | 仅返回最小存活状态、运行时长与时间戳，不暴露配置或堆栈 |
| `GET /api/ops/metrics` | 强制 ID Token | 仅返回内存环形窗口聚类的延迟/失败率与进程资源占用 |
| `GET /api/auth/session` | 强制 ID Token | 返回验证后的身份会话、环境变量白名单状态与最大数据层级 |
| `POST /api/data/filter` | 强制 ID Token | 按授权层级在服务端剥离未授权敏感字段 |
| `POST /api/data/export` | 强制 ID Token | 服务端强制分层脱敏 + 加固 CSV 公式注入转义 |
| `POST /api/sources/proxy` | 强制 ID Token | 反 SSRF（阻止内网、回环、链路本地与元数据地址）、禁止跳转、仅注入受限前缀环境变量密钥 |
| `POST /api/ingest/webhook/:sourceId` | HMAC-SHA256 签名 | `±300s` 时间戳防重放、幂等去重、隔离非法载荷 |
| `POST /api/ingest/webhook-test` | 强制 ID Token | 演练验签、防重放、去重与异常隔离链路 |
| `POST /api/alerts/deliver` | 强制 ID Token | 反 SSRF、禁止重定向、受限前缀密钥签名、最多 3 次指数退避重试 |

### 6.4 字段分级脱敏与输出安全

- **三层物理拆分**：热样本写入时按字段等级拆分为 `public`、`analyst`、`admin` 三份文档；客户端读取、聚合桶生成（`computePublicRollups`）及原因定位拆解（`computeRootCauseAttribution`）均严格剔除未授权敏感字段。
- **CSV 公式注入防护**：客户端（`src/lib/exportUtils.ts`）与服务端（`server.ts`）统一执行强化正则检查：对含前置空白、控制字符、BOM 或全角/半角公式触发字符（`=`、`+`、`-`、`@`、`|`、`\t`、`\r`、`\n`、`＝`、`＋`、`－`、`＠`、`｜`）的单元格前置单引号 `'`，并按 RFC 4180 转义双引号与换行。

### 6.5 密钥保护机制

- 外部 API 令牌、Webhook 验签密钥与告警外发签名密钥**绝不存储在浏览器、`localStorage` 或 Firestore 文档中**。
- 数据库与表单仅保存符合 `^[A-Z0-9_]{0,40}$` 规则的短引用名（`secretRef` / `webhookSecretRef`），服务端仅从受限前缀环境变量白名单解析：`INGEST_SECRET_*`、`WEBHOOK_SECRET_*`、`ALERT_WEBHOOK_*`。

### 6.6 不可篡改审计日志

- 覆盖 12 类关键动作：`auth.login`、`auth.logout`、`permission.update`、`source.create`、`source.update`、`source.delete`、`data.export`、`alert.rule_change`、`alert.handle`、`alert.deliver_retry`、`lifecycle.cleanup`、`lifecycle.backup`。
- Firestore 安全规则强制约束 `auditLogs` 与 `alerts/{alertId}/deliveries` 为**仅追加集合**（`allow update: if false; allow delete: if false;`），并校验字段白名单、长度上限与 `request.time`。日志摘要禁止记录任何密钥或明文凭据。

---

## 7. 统计计算与异常检测规范

### 7.1 核心指标与数学定义

| 指标/处理项 | 精确口径与边界规则 |
| --- | --- |
| 有效值过滤 | 严格过滤 `null`、`undefined`、空字符串、布尔值、`NaN`、`Infinity`；仅保留有限数值并单独统计 `ignoredCount` |
| 均值（Mean） | 有效数值算术平均；支持可选启用 Tukey IQR（`[Q1 - 1.5·IQR, Q3 + 1.5·IQR]`）离群值剔除（至少 4 条有效样本且 `IQR > 1e-9`） |
| 标准差（StdDev） | 默认使用**样本标准差（n - 1，Bessel 校正）**，支持在界面切换为总体标准差（n） |
| 中位数与 P95 | 统一采用 **R-7 线性插值法**（与 NumPy / Pandas / R 默认及 Excel `PERCENTILE.INC` 一致） |
| Z-Score | $Z = \frac{x - \mu}{\sigma}$，默认最小有效历史样本数 `minSamples = 5`，阈值默认 `2.2σ` |
| 零标准差保护（$\sigma = 0$） | 禁止除零。历史样本恒定（$\sigma \le 10^{-9}$）时：若当前值与均值一致，返回 `status: 'zero_stddev'`、`zScore: 0`、`isStepChange: false`；若发生偏离，返回 `zScore: null`、`isStepChange: true`、`isAnomaly: true` 并标记为阶跃突变 |
| 最小样本保护 | `computeSummary` 最小 2 条标记充分；`evaluateZScore` 默认最小 5 条，不足时返回 `insufficient_samples` 并抑制误报 |

### 7.2 滚动统计窗口与乱序/迟到数据治理

- **支持窗口模式**：全部样本（`all`）、近 12/24/40 条记录（`last12`/`last24`/`last40`）、近 5/15/60 分钟（`minutes5`/`minutes15`/`minutes60`）。
- **时序对齐函数（`reconcileTimeSeries`）**：在统计计算前依次执行：
  1. 剔除无法解析的时间戳并累计 `invalidTimestampCount`；
  2. 基于 `idempotencyKey` 或 `(tsMs, region, category, label)` 去重（保留最新到达）并累计 `duplicateCount`；
  3. 识别时间戳早于已见最大时间戳的乱序到达（`outOfOrderCount`）并按时间升序重排；
  4. 对比水位线（`watermarkMs`）识别迟到数据（`lateCount`）并触发窗口重算。

### 7.3 告警判定、去重合并与事件状态机

- **规则护栏配置**：
  - `minSamples`（1–500，默认 5）：有效样本不足不触发；
  - `consecutiveRequired`（1–20，默认 2）：连续越界达标才开新事件，过滤瞬时毛刺；
  - `dimensionKey`（`none` / `region` / `category`）：按 `ruleId::dimensionKey::dimensionValue` 独立建键去重与冷却；
  - `cooldownSeconds`（0–86400，默认 60）：冷却期内重复异常静默合并，仅递增 `occurrenceCount` 与刷新 `lastTriggeredAt`；
  - `escalateAfterCount`（0–100，默认 3）：持续异常达到次数后将 `incidentType` 标记为 `sustained`，并将严重级别自动升一级（`info → warning → critical`）并派发通知；
  - `autoResolve`（默认开启）与 `recoveryStreak`（1–20，默认 2）：回归正常区间连续达标后自动解除告警，标记 `autoResolved: true` 并记录处理者「自动恢复检测」。

```text
[正常] ──(连续越界 ≥ consecutiveRequired)──▶ [open · single]
   ▲                                            │
   │                                (冷却期内再次越界：静默合并 ×N)
   │                                (跨冷却期再次越界：sustained 持续异常)
   │                                (次数 ≥ escalateAfterCount：升级 severity)
   │                                            ▼
   └───(autoResolve && 连续正常 ≥ recoveryStreak)── [acknowledged] ──(人工处置)──▶ [resolved (终态锁定)]
```

### 7.4 确定性异常原因定位

- 将按时间排序的记录切分为「基准窗」与「异常窗」，分别对 `region` 和 `category` 计算基线均值、异常均值、变动量、变动率及贡献占比（总变化量趋近于 `0` 时自动置 `contributionPct: null` 并回退按绝对变化排序，杜绝除零）。
- 同步计算可见关联指标的偏离方向与 Z-Score，输出 2–4 条有真实数值支撑的中文诊断句。
- 严格遵循当前角色 `maskedFields` 隔离边界，被屏蔽敏感指标不参与归因计算并在面板显式说明。

---

## 8. 非功能需求与运维保障

### 8.1 性能目标基线（SLA）

| 维度 | 目标基线 | 当前实测基线（参考） |
| --- | --- | --- |
| 5,000 条样本整理 + 统计 + 归因 | `≤ 250 ms` | **37.6 ms** |
| 20 条规则 × 1,000 点预警状态机评估 | `≤ 150 ms` | **78.3 ms** |
| 本地健康探针 20 并发 | 错误率 `0%`，`P95 ≤ 250 ms` | **P95 25.9 ms，0 错误** |
| 实时流默认刷新间隔 | `2–5 s` 可调 | 默认 `5 s` |

### 8.2 可用性与容错降级机制

- 顶部 `SystemHealthBanner` 统一识别并展示 4 类异常状态：`offline`（网络断开）、`firestore_unavailable`（云端暂不可用）、`quota_exceeded`（配额受限）、`data_format`（数据格式已隔离）。
- 降级期间自动使用已按角色脱敏的本地只读缓存（不盲目重放离线写队列，避免角色撤销引发越权与冲突），提供「立即重试同步」按钮并显示上次成功同步时间。

### 8.3 系统监控（零配额损耗设计）

- Express 服务端采用**内存有界环形窗口**（最近 500 条请求延迟样本，排除 `/api/health`）实时统计：请求总数、错误数、错误率百分比、平均/P95 延迟、分路由明细、防重放去重缓存条数、进程 RSS/堆内存占用及运行时长。
- 「运营监控」中心采用**按需主动刷新**（不开启高频数据库轮询），保护 Firestore 免费版每日读写额度。

### 8.4 备份恢复与成本控制

- **配额保护**：全部 Firestore 列表查询强制设置 `limit(...)`（如告警 `limit(50)`、投递 `limit(20)`、审计 `limit(100)`）；聚合指标优先内存计算或低频桶落库；热样本同步受控批次写入。
- **备份与恢复**：定期通过「运营监控 → 导出工作区配置快照备份」留存不含密钥的 JSON 配置文件；业务数据冷归档使用 NDJSON 导出。
- **部署清单**：构建使用 `npm run build`；运行时要求 `PORT=3000`；服务端敏感变量通过托管环境 Secrets 面板注入（参考 `.env.example`）。

### 8.5 错误处理规范

- 所有外部网络请求、Webhook 回调、数据库读写与文件解析均有明确超时与结构化错误捕获。
- 面向用户的错误提示统一使用简洁中文说明原因与下一步建议，**绝不向前端暴露堆栈、内部密钥状态或敏感连接参数**。

---

## 9. 测试计划与验收标准

### 9.1 自动化测试套件（`npm run test`）

| 测试分组 | 核心覆盖点 | 当前状态 |
| --- | --- | --- |
| 统计引擎测试 | 空值/NaN/Infinity 过滤、样本/总体标准差、R-7 分位数、IQR 剔除、`minSamples`、`σ=0` 阶跃突变、乱序与重复对齐 | 已通过 |
| 权限与安全规则契约测试 | `firebase-blueprint.json` 与 `firestore.rules` 同步、不可篡改审计与投递子集合、`webhookSecretRef` 校验约束 | 已通过 |
| 数据接入与隔离队列测试 | 非法时间戳/NaN/越界值拦截、幂等去重、指数退避上限、公开聚合桶剔除敏感字段（如 `revenue`） | 已通过 |
| 预警状态机测试 | 连续触发抑制、规则+维度建键合并、冷却静默累计、跨阈值升级 `sustained` 与 `warning→critical`、连续正常自动恢复 | 已通过 |
| 异常原因定位测试 | 区域/品类贡献排行、零总变化防除零降级、关联指标偏离与敏感字段隔离说明 | 已通过 |
| CSV 公式注入安全测试 | `=SUM(...)`、`+1+1`、`-2+3`、`@cmd`、前置空白、`\t`/`\r`、全角触发符 `＝`/`＋`、引号与逗号转义，并校验服务端同步包含防护逻辑 | 已通过 |

### 9.2 轻量性能基准测试（`npm run bench`）

- 校验 5,000 条样本整理/统计/归因耗时、20 规则 × 1,000 点预警评估吞吐量及 20 并发健康探针 P95 延迟与零错误率。

### 9.3 上线前验收检查清单（Go-Live Checklist）

1. **静态与规则检查**：`npx eslint firestore.rules` 零错误并成功部署规则；`npm run lint` 与 `npx tsc --noEmit --noUnusedLocals --noUnusedParameters` 零错误。
2. **构建与回归测试**：`npm run build`、`npm run test`（14/14 通过）、`npm run bench`（全项达标）。
3. **接口冒烟与鉴权验证**：
   - `GET /` → `200`
   - `GET /api/health` → `200`
   - `GET /api/ops/metrics`（未带令牌）→ `401`
   - `POST /api/alerts/deliver`（未带令牌）→ `401`
   - `POST /api/data/export`（未带令牌）→ `401`
4. **端到端交互核对**：
   - 演练「持续异常升级」与「自动恢复」状态变化；
   - 查看原因定位面板的区域/品类排行与敏感字段隔离提示；
   - 验证投递失败记录与重试按钮写入审计日志；
   - 在「运营监控」查看实时延迟、筛选审计日志、导出不含密钥的配置备份；
   - 断网下确认出现离线只读横幅且恢复后可手动重试同步。
5. **共享前安全复核**：面向更广泛团队开放前，结合实际成员角色与外发 Webhook 域名策略再次复核 `firestore.rules` 与环境变量白名单配置。

---

## 10. 分阶段交付路线图（五阶段）

为降低大型数据平台一次并行开发带来的风险，V2 规范将交付顺序统一划分为五个递进阶段；下表同时标注当前版本的落地状态：

| 阶段 | 阶段名称 | 核心交付范围 | 出口验收标准 | 当前状态 |
| --- | --- | --- | --- | --- |
| **第一阶段** | 核心分析工作台 | 免登录基础演示数据、CSV/JSON 导入、严谨统计引擎（空值/样本标准差/R-7/Z-Score 保护）、核心图表、多主题切换与仪表盘编辑 | 离线可完整演示导入→统计→可视化→全屏展示流程，统计边界单测通过 | 已完成 |
| **第二阶段** | 账号与安全体系 | Google 登录、多工作区隔离、RBAC 角色矩阵、服务端 ID Token 鉴权、三层物理分级脱敏、向下角色预览、安全规则防提权 | 越权读写与敏感字段泄露均被拒绝，规则通过静态检查并部署 | 已完成 |
| **第三阶段** | 真实数据接入 | REST API 反 SSRF 代理、Webhook HMAC 验签与防重放、环境变量密钥引用、断点游标与指数退避、隔离队列与重放、热样本与聚合桶分层存储、过期清理 | 异常载荷不污染统计指标，重复事件幂等拦截，密钥零前端暴露 | 已完成 |
| **第四阶段** | 预警与通知闭环 | 阈值与 Z-Score 双模规则、最小样本与连续触发护栏、按「规则+维度」合并、独立冷却与自动升级、可选自动恢复、服务端安全通知代理与送达审计、确定性原因定位面板 | 演练可完整呈现触发→合并→升级→投递重试→原因定位→自动恢复全链路 | 已完成 |
| **第五阶段** | 生产级完善 | 增强型 CSV 公式注入防护、隔离载荷脱敏与旧顶层集合封禁、不可篡改操作审计日志、应用内「运营监控」延迟/错误率看板、离线只读缓存降级横幅、配置备份恢复、自动化测试与轻量压测脚本、部署验证 | 测试套件 14/14 通过、基准 SLA 达标、未鉴权敏感接口返回 401、文档与规则同步 | 已完成 |
