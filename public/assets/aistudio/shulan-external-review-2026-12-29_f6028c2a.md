# 数澜分析（Shulan Analytics）第三轮外部审阅与验收评价

- 审阅人：小满（外部审阅视角，非开发方）
- 审阅时间：2026-12-29 01:38–01:46（GMT+8）/ 2026-12-28 17:38–17:46（UTC）
- 被测对象：`https://ais-pre-l4rqold66j7uy7ulz62ouk-572476214992.us-east1.run.app`
- 基线对照：`WorkBuddy/2026-12-26-22-50-02/docs/shulan-analytics-issue-list.md`（第二轮 ISS-001~006）

---

## 0. 评测依据与边界（先说清楚我能证明什么）

### 0.1 实际执行的验证动作

| 手段 | 具体动作 | 结果 |
|---|---|---|
| 原始 HTTP（curl） | 首页 + 8 个 `/api/*` + `robots.txt` | 全部 302，跳 `__cookie_check.html`，再跳 `aistudio.google.com/applet-auth-bridge` |
| 第三方匿名抓取（Jina） | `r.jina.ai/<预览地址>` | 失败，`Final URL: chrome-error://chromewebdata/`，标题落到 `aistudio.google.com` |
| 带渲染抓取 | 首页 | 成功，拿到真实仪表盘文本 |
| 完成鉴权桥后的 curl | 携带 `__SECURE-aistudio_auth_token` 重放 | 成功，可取原始 HTML / JS / CSS / API |
| 构建产物审计 | 下载 `assets/index-CQ6A5HQX.js`（1,734,988 B）与 CSS（43,104 B）并做字符串/逻辑分析 | 成功 |
| 接口门禁探测 | GET + 空体 POST 共 11 个端点 | 见 §2 |
| 下载物核验 | 下载两个 kit 并解包列出文件清单（未执行任何脚本） | 见 §3 P1-04 |
| 隐私面扫描 | 产物中邮箱、`AIza` 密钥、`sk-`/`ghp_`/私钥、内网地址、外链域名 | 见 §1.3 |

### 0.2 关键澄清：链接是可达的，但只对「会执行 JS 的客户端」可达

匿名访问链路为：`/` → 302 `__cookie_check.html`（JS 写测试 Cookie）→ 302 `aistudio.google.com/applet-auth-bridge?applet_id=851791be-8777-480c-9dc8-5f71a7f97038` → 回跳并下发 `__SECURE-aistudio_auth_token` → 200 应用。

**无需 Google 账号登录**即可完成整条链路（我全程未登录任何 Google 账户）。因此「站点公开可访问」成立；但**纯 HTTP 客户端、多数 AI 抓取工具、链接预览爬虫会在第一跳就判死**。这一条直接影响本轮「发给其他 AI 模型审阅」的可行性，详见 §3 P0-01。

### 0.3 未能验证的部分（一律标注，不臆断）

- **登录后全部功能**：多工作区隔离、成员门禁、角色策略矩阵、受控导出、数据源接入、告警闭环处置、审计日志 —— 需登录验证。
- **Firestore 安全规则「数据库层硬拦截」**：前端文案如此声明，外部只能看到 401 门禁，无法证明规则层真的拒绝越权读写 —— 需规则文件 + 登录态越权实测。
- **`npm run test` / `npm run bench` 的真实结果**：页面给出硬指标，但仓库不在本机 —— 需代码验证。
- **交互层**：图表 tooltip / 下钻 / 布局拖拽 / 大屏全屏 / 移动端断点 / 控制台报错 —— 需浏览器实测（本机浏览器未开远程调试通道，本轮未做）。
- **R-01~R-10 的定义**：`docs/external-ai-review-v3.md` 在本机不存在（当前工作区为空目录；数澜项目 `docs/` 下只有 12-26 的问题清单；按文件名全盘搜索无结果）。**因此本轮无法产出真正的 R 逐项核验表**，改以 §2 的替代对照表交付。

---

## 1. 总体评分与核心进步

### 1.1 评分

**总分 7.4 / 10（有条件评分）**

| 维度 | 分数 | 依据 |
|---|---|---|
| 数据可信与口径透明 | 8.5 | 演示态明标、指标语义修正、统计口径可展开 |
| 权限与安全边界 | 8.0 | 11 个端点的后端门禁已实证；规则层硬拦截未验证 |
| 统计与分析深度 | 8.5 | 线性回归 + 聚类 + 水位线去重 + 贝塞尔修正 + 弱拟合警示 |
| 工程治理 | 7.5 | health / robots / API 404 已修；安全头与静态 404 待补 |
| 对外可审阅性 | 5.0 | 抓取器不可达、预览域名不稳、下载物名实不符 |
| 验收可追溯 | 4.0 | v3 审阅包缺失、R 编号无定义、test/bench 无法复核 |

若登录后功能与自动化测试确如页面文案所述，总分可上探 **8.5**；若规则层硬拦截被证伪，则应回落至 **6.0 以下**（因为整个权限叙事都押在它上面）。

### 1.2 相对 12-26 基线的核心进步（这是本轮最值得肯定的部分）

1. **从「疑似造假」变成「如实标注的演示态」**。KPI 第四张卡由「累计检测异常（次）」改为「**当前窗口异常（点）**」，副标题在代码里是二态：`l ? '滚动窗口统计' : '本地演示流'`。累计型指标回退这个硬伤，被**语义修正**而不是被掩盖，做法正确。
2. **健康检查真的活了**。三次采样：`uptimeSeconds` 293 → 332 → 502，`timestamp` 17:40:54 → 17:41:32 → 17:44:22，与真实 UTC 秒级对齐；响应头 `cache-control: no-store, max-age=0`、`x-content-type-options: nosniff`。ISS-003 彻底闭环。
3. **后端 API 面从「全是 404」变成「有真实门禁的服务端」**。`/api/auth/session`、`/api/ops/metrics` 返回 401 且文案具体；四个敏感能力端点在 POST 下分别返回「请先登录后再执行数据库连接健康检查 / 智能根因诊断 / 受控导出 / 服务端代理拉取外部数据源」。这说明鉴权在服务端，不是改 DOM 能绕的前端文本。
4. **「未知数据源」消失**。产物中该字符串出现 **0 次**，取而代之的是「受限数据源 · 需分析师及以上角色查看」「数据源已失效或未接入」「当前视角无权查看该数据源」等明确状态态。
5. **脱敏从「不一致」升级为「有分级口径」**。代码里明确三层密级：全员公开运营层（订单量、转化率、QPS、P99、DAU…）／经营财务敏感层（分析师及以上）／客户隐私机密层（管理员与所有者）。所以「交易额打码、订单量明文」不再是 bug，而是**有意的分级设计**——但前提是规则层真的强制（未验证）。
6. **统计深度远超一般演示项目**。可见：线性回归（斜率、拟合优度、残差标准误、预测区间、弱拟合警示）、K-means 分群（量纲标准化、收敛迭代、轮廓系数、质心画像）、时间序列水位线排序 + 幂等键去重 + 乱序/迟到重算、样本/总体标准差可切换（贝塞尔无偏修正）、空值/NaN/Infinity 严格忽略、最小样本保护、严禁除零。
7. **数据接入的安全设计是认真的**。数据库直连只登记**环境变量引用名**而非明文密码、强制 SSL `verify-full`/`verify-ca`、会话只读事务沙箱、单条只读 SQL 白名单（拦分号拼接、`FOR UPDATE`、高风险函数、注释与美元引号）；Webhook 有签名校验 + 防重放窗口 + 幂等去重 + 隔离队列。
8. **工程治理补齐**：真实 `robots.txt`（`text/plain`，`Disallow: /api/`）、`/api/*` 统一 JSON 404 不再落 SPA、Workbox SW 的 `NavigationRoute` 明确 `denylist: [/^\/api\//]`、PWA manifest 完整。

### 1.3 脱敏声明的独立核验（线上产物层面，好消息）

对 1.73 MB 生产 bundle 全量扫描：

- 邮箱样式字符串 **仅 1 个**：`member@company.com`（成员邀请表单占位符），**无个人邮箱**；
- `sk-` / `ghp_` / `-----BEGIN PRIVATE KEY-----`：**0 命中**；
- `127.0.0.1` / `192.168.x` / `10.x.x.x` / `localhost:端口`：**0 命中**（唯一的 `http://localhost` 位于 Firebase Auth 库内部常量，非开发地址）；
- 外链域名仅：react.dev、redux.js.org、redux-toolkit.js.org、w3.org、google 服务域、`example.com` / `api.example.com`（表单占位）；
- 存在 1 个 `AIzaSy…SNKQ` 形式的 **Firebase Web API Key**——这是 Firebase Web 应用的设计内公开值，**不算密钥泄露**，但它意味着安全边界 100% 押在 Firestore 规则 + Auth 上（见 §3 P2-05）。

**结论：「零个人邮箱、零密钥、零私有开发地址」在线上产物层面成立。** 文档层面因 v3 文件缺失，未能核验。

---

## 2. 验收核验表

### 2.1 关于 R-01~R-10

**无法逐项核验：条目定义缺失。** `docs/external-ai-review-v3.md` 未在本机任何位置找到，R-01~R-10 的标题、判定口径与证据要求均不可知。凭空猜测定义再打勾，等于伪造验收结论，我不做。

下面给出**替代对照表**：以 12-26 基线 6 条 + 本轮新增 4 个可观测验收面，共 10 项，全部附实测证据。等你把 v3 的 R 定义补上，我按定义逐项重映射。

### 2.2 替代对照表（10 项，均有实证）

| 编号 | 验收项 | 判定 | 实测证据 |
|---|---|---|---|
| ISS-001 | 数据真实性 / 演示态标注 | **部分通过** | KPI 副标题二态 `滚动窗口统计 / 本地演示流`；默认仍为本地合成流；真实后端能力存在但需登录接入。残留：图表副标题仍写「电商交易实时流」无演示徽标 |
| ISS-002 | 累计型指标单调性 | **通过（语义修正）** | 指标改为「当前窗口异常（点）」；生成器为确定性基线 + `Math.sin(n*.45)` 季节项 + 有界噪声 + 概率离群（`Math.random()<.04`），非纯随机 |
| ISS-003 | 健康检查真实性 | **通过** | 293/332/502 三次递增，timestamp 与 UTC 对齐，`cache-control: no-store` |
| ISS-004 | 后端鉴权与脱敏一致性 | **部分通过** | `/api/auth/session` 401「缺少有效的登录令牌」；`/api/ops/metrics` 401；4 个敏感 POST 端点均 401。三层密级口径明确。**数据库层硬拦截需登录验证** |
| ISS-005 | 数据源元数据完整性 | **通过** | 产物中「未知数据源」0 次；改为受限/失效/无权三类明确态 |
| ISS-006 | robots 与路由兜底 | **通过（有残留）** | `robots.txt` 200 `text/plain`，内容 `User-agent: * / Allow: / / Disallow: /api/`；`/api/nope` 返回 JSON 404。残留：缺失静态资源仍 200 返回 SPA 壳 |
| NEW-01 | 敏感能力端点方法级门禁 | **通过** | `db/health`、`alerts/diagnose`、`data/export`、`sources/proxy` GET 404、空体 POST 401，错误文案各不相同 |
| NEW-02 | 匿名可达性（自动抓取器） | **不通过** | curl 全站 302；Jina `chrome-error`；仅带渲染通道可取内容 |
| NEW-03 | 下载物名实相符 | **不通过** | `ShuLanAnalytics-Windows-EXE-Kit.zip`（48,081 B）内为 Electron 构建套件，无 `.exe`；`Android-APK-Kit.zip`（58,531 B）内为 Capacitor 构建套件，无 `.apk` |
| NEW-04 | 产物隐私与密钥面 | **通过** | 见 §1.3 |

### 2.3 端点探测原始记录

```
GET  /api/health              200 {"status":"ok","uptimeSeconds":502,"timestamp":"2026-12-28T17:44:22.835Z"}
GET  /api/auth/session        401 {"error":"缺少有效的登录令牌"}
GET  /api/ops/metrics         401 {"error":"请先登录后再查看系统运行监控指标"}
GET  /api/kpi|sources|metrics|dashboard|me   404 {"error":"API endpoint not found"}
POST /api/sources/db/health   401 {"error":"请先登录后再执行数据库连接健康检查"}
POST /api/alerts/diagnose     401 {"error":"请先登录后再发起智能根因诊断"}
POST /api/data/export         401 {"error":"请先登录后再执行受控导出"}
POST /api/sources/proxy       401 {"error":"请先登录后再通过服务端代理拉取外部数据源"}
GET  /api/nope                404 application/json
GET  /robots.txt              200 text/plain
GET  /assets/index-*.js.map   200 text/html 2129B（SPA 壳，非 sourcemap）
GET  /api/download/*-kit      200 application/zip（匿名可下载）
```

> 说明：`/api/kpi`、`/api/sources` 等仍 404 **不是缺陷**——真实端点是 `/api/auth/session`、`/api/ops/metrics`、`/api/data/export`、`/api/sources/proxy`、`/api/sources/db/*`、`/api/alerts/*`、`/api/ingest/webhook/*`。上一轮清单按猜测路径探测，结论需按此更正。

---

## 3. 新发现问题与优化建议

### P0（阻塞对外审阅，必须先处理）

**P0-01 预览链接对自动抓取器不可达**
- 现象：无 JS 的客户端在第一跳即 302 到 Google 鉴权桥；Jina 直接 `chrome-error`。
- 影响：把链接发给其他 AI 模型 / 客户 / 社交平台，大概率得到「站点打不开」的结论，本轮外部审阅会大面积失真。
- 建议：① 在审阅包与 README 顶部明写「需浏览器打开，命令行抓取会 302，属平台鉴权流程」；② 更彻底的做法是另部署一份**不带平台鉴权桥的只读演示**（静态托管即可）专供外部审阅；③ 附 3–5 张关键页面截图作为抓取失败时的兜底证据。

**P0-02 验收材料未落盘**
- 现象：`docs/external-ai-review-v3.md` 不存在，R-01~R-10 无定义。
- 影响：外部审阅者只能自由发挥，验收结论不可比、不可复现。
- 建议：把 v3 真正写入仓库并随链接一起发出，每条 R 至少包含「判定口径 + 证据形式 + 通过阈值」。

### P1（影响对外可信度）

**P1-03 预览域名不是稳定对外入口**
- `ais-pre-…run.app` 是 AI Studio applet 预览环境（`applet_id=851791be-…`），随平台回收/变更，且 CSP `frame-ancestors` 只放行 Google 系域名。开源 README 挂这个链接不可靠。
- 建议：绑定自有域名或迁到常规托管，预览链接降级为「临时体验」。

**P1-04 下载包名实不符**
- Windows kit 实际内容：`package.json / main.cjs / preload.cjs / app-config.json / build-exe.bat / build-exe.ps1 / README.md / INSTALL.md / icon.png / icon.svg / ci/build-windows-exe.yml`（11 个文件，46,961 B 解压后）。
- Android kit 实际内容：`capacitor.config.json / build-apk.sh|ps1|bat / gradle-china-mirror.init.gradle / keystore.properties.example / scripts/prepare-android.mjs / www/index.html / www/offline.html / ci/build-android-apk.yml` 等 15 个文件。
- 两者都是**构建套件**，不含成品安装包。用户按文件名预期「双击即装」必然落空。
- 建议：改名为「桌面版构建套件 / 安卓构建套件」，下载按钮旁一行说明「需本地 Node/Android SDK 构建，非成品安装包」。（包内确认无任何密钥，这点做得对。）

**P1-05 「实时」措辞与实现边界**
- 产物中 `WebSocket` 0 次、`EventSource` 0 次；实时来自本地定时推流（`setInterval`）与 Firestore `onSnapshot`（1 处）。默认演示态下「电商交易实时流」是数据源名称而非真实数据流。
- 建议：图表副标题统一加「演示」徽标，与 KPI 的「本地演示流」保持一致口径。

**P1-06 性能与测试承诺不可复核**
- 页面硬承诺：5,000 条记录统计 ≤150 ms；20 规则 × 1,000 点告警评估 ≤80 ms；20 并发失败率 0%、P95 ≤250 ms；入口 `npm run test · npm run bench`。
- 建议：开源时同步公开 test/bench 脚本、CI 徽章与最近一次报告输出，否则这些数字在外部眼里等同营销话术。

### P2（工程细节）

- **P2-01 安全响应头不全**：仅 `x-content-type-options: nosniff` + `referrer-policy`；CSP 只有平台注入的 `frame-ancestors`，无 `script-src`/`object-src`/`base-uri`；未见 `Strict-Transport-Security`、`Permissions-Policy`。
- **P2-02 缺失静态资源返回 200**：`/assets/index-*.js.map` 返回 SPA 壳（200 text/html）。应对 `/assets/*` 未命中返回 404，避免 CDN/监控误判。
- **P2-03 SW 激进接管**：`skipWaiting()` + `clientsClaim()` 会在用户正看大屏时热切版本，长跑场景可能混版。建议改为「发现新版本 → 提示刷新」。
- **P2-04 首页缓存语义**：`cache-control: public, max-age=0` 可用，但建议显式 `no-cache` 并保留 SW precache revision 兜底。
- **P2-05 Firebase Web apiKey 必然公开**：属设计内，但开源 README 必须写明「安全边界在 Firestore 规则与 Auth」，并公开规则文件 + 规则单测（含越权读写用例）。这是整个权限叙事能否被外部采信的关键。
- **P2-06 匿名可下载安装套件**：若为有意分发则无需改，但建议在文档注明分发策略与包内无密钥的事实。

---

## 4. 是否具备公开开源 / 对外展示条件

### 4.1 判定

| 场景 | 结论 | 理由 |
|---|---|---|
| **公开开源（GitHub 发布）** | **接近具备，差三样** | 代码质量与架构叙事已达标；缺：稳定公开入口、可复核的 test/bench 与 Firestore 规则、名实相符的下载物 |
| **对外展示 / 发给外部 AI 或客户评审** | **当前不具备** | P0-01 抓取器不可达 + P0-02 审阅包缺失，两条叠加会让外部结论严重失真 |
| **生产上线** | **尚不具备** | 默认演示态、规则层硬拦截未验证、无稳定域名与安全头基线 |

### 4.2 下一步最值得做的 3 件小事（按性价比排序）

1. **把 v3 审阅包真正落盘，并给一个「无需 JS 就能打开」的入口。**
   最省事的做法：静态托管一份只读演示页专供外部审阅；同时在 README 与审阅包顶部写清「预览链接需浏览器打开，curl 会 302」，并附关键截图。这一步直接决定外部审阅结论是否可信。

2. **下载区改名 + 一行说明（约 10 分钟）。**
   「Windows-EXE-Kit / Android-APK-Kit」→「桌面版构建套件 / 安卓构建套件」，旁边注明需本地构建。消除当前最大的用户预期落差。

3. **把性能承诺变成可复核证据。**
   公开 `npm run test` / `npm run bench` 的实际输出（CI 徽章或 `reports/`），并附上 Firestore 规则文件与越权用例。顺手补 `/assets/*` 404 与基础安全头（HSTS、`script-src` CSP），成本很低但专业度提升明显。

---

## 附：本轮审阅的诚实边界

- 我**没有**登录、**没有**执行下载包内任何脚本、**没有**尝试越权攻击或 SSRF 探测；POST 探测一律空体，仅用于区分「方法不支持」与「未实现」。
- 所有「通过」判定仅覆盖**匿名 HTTP 层 + 生产构建产物**；凡涉及登录后行为、数据库规则强制、交互与移动端、自动化测试真实结果，一律标注为需代码或登录验证。
- 过程中我有两次自我更正：① 最初据 curl 302 判「链接不可公开访问」，经带渲染通道验证后更正为「可达但需 JS」；② 最初以为桌面 kit 下载损坏，实为我的首次请求拿到了 302 重定向体，带 Cookie 重取后 zip 完整。两处均已在正文按更正后结论书写。