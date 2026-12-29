# Security Specification — 数澜分析 (Shulan Analytics)

## 1. Data Invariants (Active Multi-Workspace Architecture)

All active business records are strictly scoped under `/workspaces/{workspaceId}/...`. Legacy top-level collections (`/dashboards`, `/dataSources`, `/alertRules`, `/alerts`, `/policies`) are locked down with `allow read, write: if false;`.

1. **Identity & Workspace Master Gate**:
   - Every workspace subcollection checks verified email (`request.auth.token.email_verified == true`) and active membership in `/workspaces/{workspaceId}/members/{uid}`.
   - User-owned records (`dashboards`, `dataSources`, `alertRules`, `alerts`, `policies`) bind `ownerId == request.auth.uid` on creation and preserve `ownerId` immutably on update.
2. **Privilege Escalation Guard**:
   - Standard users cannot self-assign `role: "admin"` or `role: "analyst"` on `/users/{userId}` creation (only `"viewer"` with `canExport: false`).
   - Platform admins are granted strictly via server-side `ADMIN_EMAIL_WHITELIST` or Firestore `/admins/{uid}` documents. Users cannot modify their own `role` or `canExport` fields.
3. **PII Isolation & 3-Tier Dataset Split**:
   - `/users/{userId}` holds email addresses and allows `get` only to the owning user or platform admin; `list` is admin-only.
   - Sensitive dataset columns are physically split into `public`, `analyst` (`revenue`, `avgOrderValue`, `arpu`), and `admin` (`customerTag`) subcollections under `/workspaces/{workspaceId}/datasets/{sourceId}/...`.
4. **Access-Tier Enforcement on Data Sources**:
   - `/workspaces/{workspaceId}/dataSources/{sourceId}` checks `accessLevel` on both `get` and `list`: `'public'` for workspace members, `'analyst'` for analyst/admin/owner, `'admin'` for workspace admin/owner.
5. **Terminal State Locking (Fixed in Rules Layer)**:
   - Once `/workspaces/{workspaceId}/alerts/{alertId}` reaches `status == 'resolved'`, non-admin members **cannot** reopen or modify `status`, `severity`, trigger metadata, or handler fields. Only delivery audit summaries (`deliveryStatus`, `deliveryAttempts`, `lastDeliveryError`, `lastDeliveryAt`), `aiDiagnosis`, and `updatedAt` may be appended while keeping `status == 'resolved'`. Platform admins (`/admins/{uid}`) retain an explicit correction override.
6. **Temporal & Structural Integrity**:
   - All `createdAt` / `updatedAt` timestamps must match `request.time`.
   - Arrays (`widgets`, `sampleFields`, `maskedFields`) are bounded to `<= 20` items and validated across all 20 positions (`isStrOrOob` / `isWidgetOrOob` unrolled helpers); `aiDiagnosis` sub-arrays are bounded to `<= 4` items each.
   - Dataset tier writes (`datasets/{sourceId}/public` and `analyst`) verify `canWriteDatasetSource(workspaceId, sourceId)`: built-in IDs (`ecommerce`, `cloud_ops`, `user_growth`), workspace admin, or existing source owner.
   - All document IDs match `^[a-zA-Z0-9_\-]+$` with max length `128`.
7. **Shadow Field Prevention, Immutable Logs & Trust Boundaries**:
   - Every `create` enforces both `hasAll(...)` and `hasOnly(...)`.
   - Every `update` validates the full entity via `isValid[Entity](incoming())` and restricts mutated keys with `diff(existing()).affectedKeys().hasOnly(...)`.
   - `deliveries` and `auditLogs` are append-only (`allow update: if false; allow delete: if false;`).
   - **Audit Log Trust Boundary (P1-07)**: Because Starter Tier hosted backends do not have IAM Firestore write permissions, `auditLogs` are written from authenticated client sessions and enforced by Firestore rules as append-only records tied to `actorUid == request.auth.uid`. They provide tamper-evident operation history rather than server-attested forensic auditing.

## 1.5 Server-Side Outbound & Secret-Bearing Endpoint Gates (`server.ts` & `src/lib/netGuard.ts`)

Because Google-hosted AI Studio Starter Tier projects only permit zero-IAM `verifyIdToken()` on the server (no `firebase-admin` Firestore role lookups), all endpoints that inject server-side environment secrets, open outbound DB connections, or send/sign real external webhooks are strictly gated to `ADMIN_EMAIL_WHITELIST` (`session.isEnvWhitelistedAdmin === true`, returning `403` otherwise):

- **`/api/sources/proxy` (P0-01 / P1-03 / P1-04)**: Rejects any `authHeaderType !== 'none'` or `hasSecretRef` unless `session.isEnvWhitelistedAdmin`. Enforces `MAX_CONCURRENT_PROXY_REQUESTS = 10` (`429` when saturated), single-deadline timeout (`6000 ms`), and streaming `maxBytes = 512 KB` abort without buffering full bodies.
- **`/api/sources/db/health` & `/api/sources/db/preview` (P0-02)**: Requires `session.isEnvWhitelistedAdmin` immediately after token verification (`403` otherwise).
- **`/api/alerts/deliver` (P1-05)**: Allows signed-in users to run `simulate: true` (`mode === 'simulation'`), while real outbound HTTP delivery and HMAC signing strictly require `session.isEnvWhitelistedAdmin`. Dedupe cache is single-process in-memory.
- **SSRF & DNS Rebinding Guard (`src/lib/netGuard.ts`, P1-02)**: Uses `ipaddr.js` to normalize dotted, compressed, hex-expanded, and IPv4-mapped IPv6 addresses and blocks every non-`unicast` range. `pinnedHttpRequest()` connects directly to the pre-validated IP with a custom `lookup` callback (preserving `Host` and TLS `servername`/SNI) to eliminate DNS rebinding TOCTOU.
- **Alert Evaluation Positioning (P1-06 / P1-12)**: Alert evaluation runs inside the active browser tab (frontend real-time workbench). Closing the tab pauses evaluation; background server-side scheduling is intentionally out of scope.

## 2. Adversarial "Dirty Dozen" Scenarios

1. **Self-Assigned Admin on Signup**: `CREATE /users/{u1}` with `{ role: "admin", canExport: true }` by non-admin -> `PERMISSION_DENIED`.
2. **Email Spoofing Attack**: Token with `email_verified: false` attempting admin write without `/admins/{uid}` -> `PERMISSION_DENIED`.
3. **Cross-User PII Read**: User `u2` calls `GET /users/{u1}` -> `PERMISSION_DENIED`.
4. **Non-Admin User Listing**: User `u2` calls `LIST /users` -> `PERMISSION_DENIED`.
5. **Shadow Ghost Field Injection**: `CREATE /workspaces/{ws}/dashboards/{d1}` with extra field `isFeatured: true` -> `PERMISSION_DENIED`.
6. **Owner Spoofing on Dashboard Create**: User `u2` creates `/workspaces/{ws}/dashboards/{d2}` with `ownerId: u1` -> `PERMISSION_DENIED`.
7. **Client-Forged Timestamp**: `CREATE /workspaces/{ws}/alertRules/{r1}` with forged `createdAt` != `request.time` -> `PERMISSION_DENIED`.
8. **ID Poisoning Attack**: `CREATE /workspaces/{ws}/dashboards/<200-char-junk>` -> `PERMISSION_DENIED`.
9. **Array Bombing**: `CREATE /workspaces/{ws}/dashboards/{d3}` with `widgets.length == 25` -> `PERMISSION_DENIED`.
10. **Value Poisoning on Update**: `UPDATE /workspaces/{ws}/dashboards/{d1}` with `title: 12345` or >80-char string -> `PERMISSION_DENIED`.
11. **Terminal State Reopen**: Non-admin `UPDATE /workspaces/{ws}/alerts/{a1}` from `status: "resolved"` back to `"open"` or `"acknowledged"` -> `PERMISSION_DENIED`.
12. **Viewer Policy & Tier Tampering**: Viewer attempts `UPDATE /workspaces/{ws}/policies/viewer` with `{ canExport: true }`, or `LIST /workspaces/{ws}/datasets/{src}/analyst` -> `PERMISSION_DENIED`.

## 3. Firestore Quota Efficiency Audit

Enterprise free-tier daily caps (reset midnight Pacific): **50k read units**, **40k write units**, **50k real-time update units**.

| Operation / Path | Query Strategy | Cap / Bound | Risk / Notes |
| --- | --- | --- | --- |
| Live Demo Mode (signed out) | Local in-memory engine | **0 cloud reads / writes** | Default landing state never hits Firestore |
| Real-time Listeners (`onSnapshot`) | None used for high-frequency data | **0 continuous push streams** | Prevents runaway real-time update billing |
| `fetchUserWorkspaces` | `workspaceRefs` (`limit(25)`) + 2 `getDoc` per workspace | `<= 51` reads (typical 1–2 ws: 3–5 reads) | Bounded by `limit(25)` |
| `fetchTieredDataset` | `orderBy('timestamp', 'desc'), limit(40)` per accessible tier | `<= 120` reads (admin), `<= 80` (analyst), `<= 40` (viewer) | Now deterministically fetches latest 40 rows |
| `fetchWorkspaceDashboards` | Single admin query (`limit(30)`) or owner + team (`limit(25)` × 2) | `<= 50` reads | Slight overlap billed if owner creates team dashboard |
| `fetchWorkspaceDataSources` | Single admin query (`limit(40)`) or tier-scoped (`limit(25)` × 2–3) | `<= 75` reads | Acceptable at workspace scale |
| `fetchWorkspaceAlerts` | Single collection query (`limit(50)`) | `<= 50` reads | Sorted client-side by `lastTriggeredAt` |
| `fetchWorkspaceAuditLogs` | Analyst+ `limit(100)`, viewer `where('actorUid')` `limit(50)` | `<= 100` reads | Bounded; viewer cannot read others' logs |
| `persistTieredRecords` | Batch write sliced to latest 25 points | `<= 75` writes per sync | Triggered explicitly / bounded, not on tick |
| `cleanupExpiredWorkspaceRecords` | Query `expiresAt <= now` capped at `MAX_DELETES = 25` | `<= 25` deletes per sweep | Batched single commit |

> Note on `firestore.rules` read overhead: `allow update` on alerts evaluates static ID/schema/timestamp gates before calling `isWorkspaceAnalystOrAbove()`, preventing DB lookups on malformed payloads.

## 4. Verification Status & Pre-Launch Review Checklist

- **Verified automatically**:
  - `npx eslint firestore.rules` (static security rules lint via `@firebase/eslint-plugin-security-rules`): wired into CI and passing with 0 errors.
  - `npm test` (`scripts/test-core.ts`): verifies statistical accuracy, RFC-4180 CSV parsing, SSRF IPv6/IPv4-mapped blocking, admin whitelist gates, rules contract sync (`isStrOrOob`, `isWidgetOrOob`, `canWriteDatasetSource`, immutable logs, locked legacy paths, terminal state locking, `aiDiagnosis` & DB connector fields).
- **Recommended before broad public production launch**:
  - Rotate any previously configured shared environment secrets (`INGEST_SECRET_*`, `DB_SECRET_*`, `ALERT_WEBHOOK_*`, `WEBHOOK_SECRET_*`).
  - Run the 12 adversarial scenarios above against the local **Firebase Firestore Emulator** (`@firebase/rules-unit-testing`) and record pass/fail evidence.
  - Confirm `ADMIN_EMAIL_WHITELIST` and `/admins/{uid}` grants contain only trusted operator accounts.
