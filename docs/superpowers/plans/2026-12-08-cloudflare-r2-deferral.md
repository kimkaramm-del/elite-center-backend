# Cloudflare R2 Deferral Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the Cloudflare Worker’s runtime dependency on R2 while preserving the existing Node/Render profile-photo behavior.

**Architecture:** Defer `/api/profile` in the Worker and return the existing explicit `501` fallback for that route. Remove the R2 binding and make local D1 imports reject photo-bearing bundles before writing records; keep the source SQLite database and photo files unchanged.

**Tech Stack:** Node.js ESM, Cloudflare Workers, Wrangler, D1, `node:test`, `better-sqlite3`.

**Spec:** Approved R2-deferred Worker design from this session; it supersedes the R2 photo-storage decision in the earlier Cloudflare target design.

## Global Constraints

- Do not deploy, create or modify remote Cloudflare resources, or apply remote migrations.
- Do not change the existing Node/Render `/api/profile` implementation or its photo storage.
- Do not delete or rewrite the source SQLite database, profile-photo files, or existing `.wrangler` state.
- Do not silently omit profile photos from a D1 import; reject unsupported photo-bearing bundles explicitly before database writes.
- Keep the existing D1 `student_photos` schema intact; do not edit an already-applied migration.
- Use only synthetic data in tests.
- Preserve the current unstaged and staged worktree changes; do not stage or commit files.

## Review Focus

- `GET /api/profile` without an R2 binding must return the explicit `501` fallback, not a runtime error; cover with a Worker route test.
- `PUT /api/profile` must not mutate D1 when Worker profile support is deferred; cover with a Worker route test.
- A D1 import bundle containing photo bytes must fail before any entity batch executes; cover with an importer test.
- A bundle with no photos must still import repeatably without an R2 binding; cover with the existing synthetic migration tests.
- The Wrangler config must contain no R2 binding; verify by parsing the config in a focused test or the dry-run validation.

---

### Task 1: Deferring the Worker profile routes

**Files:**
- Modify: `worker/src/routes/auth.js`
- Modify: `tests/worker-auth.test.js`
- Test: `worker/src/index.js` via `tests/worker-auth.test.js`

**Interfaces:**
- `handleAuthRoute(request, env, dependencies)` continues to handle the existing auth/session routes and returns `null` for `/api/profile`.
- The Worker entry point continues to return `{ error: 'Route not implemented.' }` with status `501` for unsupported profile requests.
- The Node/Render profile endpoints remain unchanged.

- [ ] **Step 1: Add Worker entry-point tests** for `GET /api/profile` and `PUT /api/profile` without any `PROFILE_PHOTOS` binding; assert both return `501` and do not write profile/photo rows.
- [ ] **Step 2: Run `node --test tests/worker-auth.test.js`** and confirm the new tests fail because Worker auth currently handles `/api/profile`.
- [ ] **Step 3: Remove Worker profile/photo route dispatch and its R2-dependent helpers** from `worker/src/routes/auth.js`; remove `/api/profile` from `isAuthPath` so the existing Worker fallback handles it.
- [ ] **Step 4: Remove Worker photo-route tests** that assert R2 upload, read, replacement, or deletion behavior; retain auth, session, CSRF, and registration coverage.
- [ ] **Step 5: Run `node --test tests/worker-auth.test.js tests/auth-api.test.js`**; expect Worker profile requests to return `501` and the existing Node profile/auth behavior to remain passing.

### Task 2: Making D1 imports explicitly R2-free

**Files:**
- Modify: `worker/wrangler.jsonc`
- Modify: `worker/src/index.js`
- Modify: `worker/src/db/import.js`
- Modify: `tests/d1-migration.test.js`
- Modify: `tests/cloudflare-rollback.test.js`

**Interfaces:**
- `importD1Bundle(database, bundle)` accepts only bundles with an empty `photos` array and imports the existing D1 entities without a storage binding.
- A non-empty `photos` array raises `ImportValidationError` before D1 batches execute.
- The local `/__local/import` endpoint returns an explicit client error for photo-bearing bundles and does not decode or write their photo payloads.
- `worker/wrangler.jsonc` contains no `r2_buckets` binding.

- [ ] **Step 1: Add failing importer tests** proving that a photo-bearing bundle is rejected before the first D1 batch, while an empty-photo bundle imports and remains idempotent.
- [ ] **Step 2: Run `node --test tests/d1-migration.test.js tests/cloudflare-rollback.test.js`** and verify the expected R2 dependency fails those assertions.
- [ ] **Step 3: Remove the `PROFILE_PHOTOS` binding** from `worker/wrangler.jsonc` and remove the binding argument from `importD1Bundle` call sites.
- [ ] **Step 4: Change `importD1Bundle`** to reject non-empty photo lists before executing entity batches; keep `student_photos` metadata schema unchanged and require its imported entity list to be empty.
- [ ] **Step 5: Change `/__local/import`** to reject non-empty photo lists explicitly before base64 decoding, and return a clear error without touching D1.
- [ ] **Step 6: Update migration/rollback tests** to use synthetic bundles with no photos for successful D1 import and to assert rejected photo imports leave D1 unchanged.
- [ ] **Step 7: Run `node --test tests/d1-migration.test.js tests/cloudflare-rollback.test.js tests/worker-auth.test.js`**; expect all focused tests to pass without an R2 mock binding.

### Task 3: Verifying the R2-free Worker configuration

**Files:**
- Test: `tests/worker-foundation.test.js` or `tests/worker-schema.test.js`
- Validate: `worker/wrangler.jsonc`

**Interfaces:**
- Wrangler retains its local D1 binding and existing environment variables.
- The Worker bundle contains no R2 binding or runtime requirement.

- [ ] **Step 1: Add a focused config assertion** that the Wrangler configuration has the `DB` D1 binding and no `r2_buckets` property.
- [ ] **Step 2: Run the focused Node tests** for Worker config, auth, importer, and rollback.
- [ ] **Step 3: Run `npx wrangler deploy --dry-run --config worker/wrangler.jsonc`**; expected: Worker bundle succeeds without publishing or accessing remote resources.
- [ ] **Step 4: Run `npm test` and `npm run lint`**; expected: all Node tests pass and lint reports no errors.
- [ ] **Step 5: Inspect `git diff --check` and the final scoped diff**; confirm no Render, Firebase, source database, photo files, remote config, or unrelated worktree changes were modified.

## Follow-up Work (Not Part of This Plan)

1. Apply `0002_catalog_news.sql` to local D1 and implement the catalog/news Worker routes.
2. Add D1-backed Worker login rate limits while preserving current Node limits: 10 verification-code attempts, 20 Google-login attempts, and 8 admin/staff login attempts per 15-minute window.
3. Validate local Flutter/admin integration, then request explicit approval before any remote staging setup.
