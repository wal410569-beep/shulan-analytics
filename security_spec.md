# Security Specification — 数澜分析 (Shulan Analytics)

## 1. Data Invariants
1. **Identity Integrity**: Every user-owned document (`dashboards`, `dataSources`, `alertRules`, `alerts`, `policies`) must bind `ownerId == request.auth.uid` on creation and preserve `ownerId` immutably on update.
2. **Privilege Escalation Guard**: Standard users cannot self-assign `role: "admin"` or `role: "analyst"` on `/users/{userId}` creation (only `"viewer"` with `canExport: false`). Platform admins are granted strictly via server-side `ADMIN_EMAIL_WHITELIST` or Firestore `/admins/{uid}` documents. Users cannot modify their own `role` or `canExport` fields.
3. **PII Isolation**: `/users/{userId}` holds email addresses and can only be read (`get`) by the owning user or an admin. Collection `list` on `/users` is restricted to admins only.
4. **Access-Tier Enforcement on Data Sources**: `/dataSources` `get` and `list` verify `accessLevel`: `'public'` is readable by verified signed-in users; `'analyst'` requires analyst/admin or owner; `'admin'` requires admin or owner.
5. **Terminal State Locking**: Once an `/alerts/{alertId}` event reaches `status == 'resolved'`, non-admin users cannot reopen or mutate it.
6. **Temporal & Structural Integrity**: All `createdAt` and `updatedAt` timestamps must equal `request.time`. All arrays (`widgets`, `sampleFields`, `maskedFields`) are bounded to `<= 20` items. All document IDs match `^[a-zA-Z0-9_\-]+$` with max length `128`.
7. **Shadow Field Prevention**: Every `create` enforces both `hasAll(...)` and `hasOnly(...)`. Every `update` validates the full entity via `isValid[Entity](incoming())` and restricts mutated keys using `affectedKeys().hasOnly(...)`.

## 2. Adversarial "Dirty Dozen" Test Payloads
1. **Self-Assigned Admin on Signup**: `POST /users/u1` with `{ role: "admin", canExport: true }` by non-admin -> `PERMISSION_DENIED`.
2. **Email Spoofing Attack**: `request.auth.token = { email: "admin@example.com", email_verified: false }` trying admin update without `/admins/{uid}` -> `PERMISSION_DENIED`.
3. **Cross-User PII Read**: User `u2` calls `get /users/u1` -> `PERMISSION_DENIED`.
4. **Non-Admin User Listing**: User `u2` calls `list /users` -> `PERMISSION_DENIED`.
5. **Shadow Ghost Field Injection**: `POST /dashboards/d1` including extra field `isFeatured: true` -> `PERMISSION_DENIED`.
6. **Owner Spoofing on Dashboard Create**: User `u2` creates `/dashboards/d2` with `ownerId: "u1"` -> `PERMISSION_DENIED`.
7. **Client-Forged Timestamp**: `POST /alertRules/r1` with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` -> `PERMISSION_DENIED`.
8. **ID Poisoning Attack**: `POST /dashboards/<200-char-junk>` -> `PERMISSION_DENIED`.
9. **Array Bombing**: `POST /dashboards/d3` with `widgets` array of length 25 -> `PERMISSION_DENIED`.
10. **Value Poisoning on Update**: Update `/dashboards/d1` with `title: 12345` or 500-char string -> `PERMISSION_DENIED`.
11. **Terminal State Reopen**: Non-admin updates `/alerts/a1` from `status: "resolved"` back to `"open"` -> `PERMISSION_DENIED`.
12. **Viewer Policy Tampering**: Non-admin attempts `update /policies/viewer` with `{ canExport: true }` -> `PERMISSION_DENIED`.
