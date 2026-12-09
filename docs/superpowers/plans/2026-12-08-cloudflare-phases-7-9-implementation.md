# Cloudflare Phases 7–9 Verification Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete local acceptance for Community Feed, migration rollback, and isolated non-production client configuration without touching remote or production services.

**Architecture:** Extend the existing synthetic Worker/D1 and Flutter Feed tests for phase 7. Use disposable SQLite snapshots and an isolated Node API process to rehearse phase 8 rollback. For phase 9, add fail-closed environment checks and separate client build targets; local tests may point only to localhost, while remote acceptance remains blocked pending explicit staging approval and credentials.

**Tech Stack:** Node.js 22, existing `node:test`/`better-sqlite3`, Cloudflare Worker APIs, Flutter `flutter_test`, Android Gradle Kotlin DSL, and the existing CSP-safe admin build.

**Spec:** `docs/superpowers/specs/2026-12-08-cloudflare-phases-7-9-design.md`

## Global Constraints

- Use only synthetic data and disposable local state.
- Do not create or modify remote Cloudflare resources, Render production, source SQLite, production remote config, or Firebase projects.
- Preserve production Flutter and admin API defaults.
- Never connect a staging client to production API or Firebase.
- Never validate rollback by deleting or overwriting the only database copy.
- Keep secrets out of source, generated client assets, logs, and reports.
- Do not claim phase 9 remote acceptance without an explicitly approved staging endpoint and smoke test.
- Keep this dirty checkout unstaged and uncommitted; preserve unrelated user changes.

## Review Focus

- A re-login must recover the same account’s server-owned Feed state, without inheriting another account’s reactions or bookmarks; test in `tests/worker-community.test.js`.
- Sign-out and a late mutation response must not leave the prior student’s Feed visible; test in `flutter_app/test/student_screens_test.dart`.
- A restored SQLite backup must be integrity-checked and byte-verifiable without reading production data; test in `tests/d1-migration.test.js`.
- A staging configuration or cache that points to production must be rejected before the app makes an API request; test in `flutter_app/test/remote_config_service_test.dart`.
- The admin staging build must reject a production API origin and emit only public runtime configuration; test in `tests/admin-build-config.test.js`.

---

### Task 1: Verifying three-account Feed acceptance

**Files:**
- Modify: `tests/worker-community.test.js`
- Modify: `flutter_app/test/student_screens_test.dart`
- Modify only if a new failing case requires it: `worker/src/routes/community.js`, `flutter_app/lib/screens/student_screens.dart`

**Interfaces:**
- Consume existing Worker routes and `CommunityFeedSource`.
- Preserve global visible-post behavior, per-owner reaction/bookmark state, and the existing 20-item response contract.

- [x] **Step 1: Add failing Worker assertions** for A-owned reaction/bookmark state, B/C isolation, A logout/re-login, and persisted ownership after re-login.
- [x] **Step 2: Run `node --test tests/worker-community.test.js`** and confirm any failure is an acceptance gap, not fixture setup.
- [x] **Step 3: Add Flutter coverage** for A → signed out → B and delayed A responses; assert only B’s posts and state render.
- [x] **Step 4: Run `cd flutter_app && flutter test test/student_screens_test.dart`** and confirm the new cases pass; fix behavior only if a test reproduces a defect.

### Task 2: Verifying D1 comparison and local rollback

**Files:**
- Modify: `tests/d1-migration.test.js`
- Create: `tests/cloudflare-rollback.test.js`
- Use: `scripts/export-d1-source.mjs`, `scripts/compare-d1-source.mjs`, `worker/src/db/import.js`, and `server/api.js`

**Interfaces:**
- Use the synthetic export bundle as the sole source fixture.
- Start the fallback Node API with an explicit temporary `ELITE_DATA_DIR`; never use the default server data directory.

- [x] **Step 1: Add a full-entity import comparison** covering mapped row counts/IDs, relationships, and photo digests after repeated import.
- [x] **Step 2: Add a backup/restore test** that checks the backup hash, `PRAGMA integrity_check`, and restored synthetic row counts.
- [x] **Step 3: Add a local fallback smoke test** that starts Node on a loopback port using only synthetic fixtures, performs representative Feed reads/writes, and verifies persisted results.
- [x] **Step 4: Run `node --test tests/d1-migration.test.js tests/cloudflare-rollback.test.js`**; verify the comparison and rollback checks pass.
- [x] **Step 5: Implement only required local helpers or fixes**; retain the existing explicit client API-base switch as the rollback mechanism and do not add dual-write.
- [x] **Step 6: Re-run the targeted Node tests** and verify all temporary data is confined to test-owned directories.

### Task 3: Isolating Flutter and admin client targets

**Files:**
- Modify: `flutter_app/lib/data/remote_config_service.dart`
- Create: `flutter_app/test/remote_config_service_test.dart`
- Modify: `flutter_app/android/app/build.gradle.kts`
- Modify: `admin-panel/build.mjs`
- Create: `admin-panel/build-config.js`
- Create: `tests/admin-build-config.test.js`
- Modify: `worker/src/index.js`, `worker/wrangler.jsonc`, and `package.json` only for local config serving/build commands

**Interfaces:**
- Flutter compile-time `APP_ENV` defaults to `production`; `REMOTE_CONFIG_URL` is mandatory for staging and must not be a production origin.
- Remote config must match the compile-time environment; staging may use only a matching staging cache and must never fall back to production.
- Android keeps a production flavor with the existing application ID and adds a distinct staging application ID; staging must not package the production Firebase config.
- Admin runtime config remains an external `runtime-config.js`; its explicit staging API origin must be non-production and contain no private values.
- A local Worker `/config.json` may return synthetic/local configuration only; it must not include Firebase credentials.

- [x] **Step 1: Add failing Flutter config tests** for expected-environment matching, production-target rejection, environment-separated cache, and missing staging bootstrap URL.
- [x] **Step 2: Add failing admin build-config tests** for explicit staging origin validation and secret-free runtime output.
- [x] **Step 3: Implement environment validation and client build isolation** while leaving production defaults unchanged.
- [x] **Step 4: Add local Worker config output and verify exact local API origin, CORS, and empty Firebase settings.**
- [x] **Step 5: Run `node --test tests/admin-build-config.test.js tests/worker-foundation.test.js` and `cd flutter_app && flutter analyze && flutter test`; expected: all pass.**
- [x] **Step 6: Build the staging Flutter variant against an explicit localhost config URL and build the admin panel against a localhost API origin; verify the Android application ID differs from production and generated assets contain no private values.**
- [x] **Step 7: Record phase 9 as local-ready but remote-blocked** until a staging endpoint, origins, and Firebase staging project are explicitly approved.

## Final Verification

- Run `npm test` and `npm run lint`.
- Run `cd flutter_app && flutter analyze && flutter test`.
- Do not run remote Wrangler commands, deploy, stage, or commit.
