# Cloudflare Phases 4–6 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a local-only Cloudflare Worker/D1 implementation for the audited auth and Community Feed scope, with repeatable synthetic-data migration and no production cutover.

**Architecture:** Use a JavaScript ESM Worker on the standard Workers runtime, D1 repositories and ordered SQL migrations, and local R2 for profile-photo fixtures. Retain the current Node service as a narrowly scoped Firebase Admin/FCM bridge authenticated with HMAC; preserve Render and SQLite as production fallback. The Worker returns an explicit not-implemented response for routes outside this scope.

**Tech Stack:** Node.js 22, Cloudflare Workers/D1/R2 via Wrangler, existing `node:test` and `better-sqlite3`, Flutter `flutter_test`; no new Flutter dependencies.

**Spec:** `docs/superpowers/specs/2026-12-08-cloudflare-phases-4-6-design.md`

## Global Constraints

- Local and synthetic-data testing only; do not create or modify remote Cloudflare resources, Render production, source SQLite, or Firebase projects.
- Preserve existing API paths and JSON shapes for migrated routes.
- Keep Firebase ID-token revocation checking equivalent to `verifyIdToken(token, true)`.
- Student/teacher sessions remain 6 hours; admin/staff sessions remain 8 hours.
- Store only SHA-256 session-token hashes in D1.
- Keep profile photos private, limited to 1.5 MB, and validate MIME signatures.
- Never put student PII, tokens, service-account JSON, or secrets in source, logs, fixtures, or reports.
- Use prepared D1 statements, explicit UTC timestamps, role/owner checks, exact CORS origins, and cookie CSRF validation.
- Use only standard Workers APIs in Worker runtime code; keep Node-only APIs in existing Node tooling/bridge.
- Preserve the current production client defaults; unsupported Worker routes return explicit `501` and are never silently proxied.
- Do not stage or commit changes while the existing index contains unrelated staged work.

## Review Focus

- Invalid, expired, wrong-project, non-Google, unverified, revoked, or disabled Firebase identities: pin bridge verification and normalized response behavior in Task 3; live Firebase revocation remains a later staging gate.
- Invalid, stale, tampered, or replayed Worker-to-Node bridge requests: pin signature, timestamp, body digest, key ID, and nonce behavior in Task 3.
- Cross-account session, post, reaction, bookmark, report, and delete attempts: pin authorization and ownership in Tasks 3–4.
- Account switching with an older feed or mutation response still in flight: pin visible Feed state in Task 5.
- Repeated/partial imports and invalid or oversized profile photos: pin idempotence, failure safety, and digest/MIME/size checks in Task 2.

---

### Task 1: Creating the local Worker and D1 schema

**Files:**
- Create: `worker/wrangler.jsonc`
- Create: `worker/src/index.js`
- Create: `worker/src/security.js`
- Create: `worker/migrations/0001_auth_feed.sql`
- Modify: `package.json` and `package-lock.json` to add Wrangler as a development tool and local Worker scripts
- Test: `tests/worker-foundation.test.js`
- Test: `tests/worker-schema.test.js`

**Interfaces:**
- `worker/src/index.js` exports the standard Worker `fetch(request, env, ctx)` handler.
- `worker/src/security.js` exports the allowed-origin response helper and explicit not-implemented JSON response.
- D1 migration creates only these tables required by the phases 4–6 scope: `subscriptions`, `registration_requests`, `student_profiles`, `firebase_student_links`, `teacher_profiles`, `staff_accounts`, `student_sessions`, `admin_sessions`, `staff_sessions`, `student_photos`, `community_posts`, `community_comments`, `community_reactions`, `community_bookmarks`, `community_reports`, `announcements`, and `notifications`.
- `subscriptions` preserves the legacy `codeSalt`/`codeHash` values as `code_salt`/`code_hash`; `student_sessions` holds both student and teacher roles, while admin and staff sessions remain separate.

- [ ] **Step 1: Write failing tests** named `serves health with security headers`, `allows only configured origins`, `returns explicit 501 for unmigrated routes`, and `applies the core D1 migration repeatedly`.
- [ ] **Step 2: Run the targeted tests and migration command**; confirm the new Worker behavior or migration is missing, not that the harness itself is broken.
- [ ] **Step 3: Add the minimal Worker handler, local D1/R2 bindings, migration, and package scripts.** Keep production bindings and URLs absent.
- [ ] **Step 4: Run `node --test tests/worker-foundation.test.js tests/worker-schema.test.js` and apply the migration twice against a disposable local D1 database.** Expected: all tests pass, schema constraints/indexes exist, and a second apply is a no-op.

### Task 2: Building the synthetic export/import and photo verification path

**Files:**
- Create: `scripts/export-d1-source.mjs`
- Create: `scripts/import-d1-source.mjs`
- Create: `scripts/compare-d1-source.mjs`
- Create: `worker/src/db/import.js`
- Create: `tests/d1-migration.test.js`
- Create: `tests/fixtures/d1-source/` with synthetic-only SQLite and photo fixtures

**Interfaces:**
- Exporter accepts explicit `--input` and `--output` paths, opens SQLite read-only, writes deterministic entity files plus a versioned manifest, and never prints row contents.
- Importer accepts a validated manifest and applies prepared D1 batches in dependency order using stable source IDs; a second import does not duplicate records.
- Comparator reports counts, missing/extra IDs, relationship failures, and photo digest mismatches only.
- Local photo import uses deterministic hashed object keys and R2 metadata; it rejects files over `1_500_000` bytes and unsupported or mismatched PNG/JPEG/WebP signatures.

- [ ] **Step 1: Write failing tests** named `exports only deterministic synthetic entities`, `does not include row contents in output`, `imports the same manifest without duplicates`, `reports broken relationships without PII`, and `rejects invalid or oversized photos`.
- [ ] **Step 2: Run `node --test tests/d1-migration.test.js` and confirm each expected assertion fails for the missing behavior.**
- [ ] **Step 3: Implement read-only export, ordered D1 import, comparison output, and local R2 fixture handling.** Do not point scripts at the repository's existing SQLite file by default.
- [ ] **Step 4: Run `node --test tests/d1-migration.test.js`; verify a failed/partial import can be discarded or retried without modifying its SQLite fixture.**

### Task 3: Adding D1 sessions and the Firebase compatibility bridge

**Files:**
- Create: `worker/src/auth/sessions.js`
- Create: `worker/src/routes/auth.js`
- Create: `worker/src/services/firebase-bridge.js`
- Create: `server/worker-bridge.js`
- Modify: `server/api.js` to dispatch only the signed internal bridge endpoints
- Modify: `server/sqlite-store.js` to atomically record and expire bridge nonces
- Test: `tests/worker-auth.test.js`
- Test: `tests/worker-bridge.test.js`

**Interfaces:**
- Worker session functions: `createSession(env, { principalId, role, token, lifetimeSeconds })`, `findSession(env, token)`, and `revokeSession(env, token)`. Persist SHA-256 token hashes and principal/role/created/expiry/revocation/last-used timestamps.
- Bridge signing uses HMAC-SHA256 over method, normalized path, timestamp, unique nonce, and body digest with a key ID. The Node bridge checks timestamp freshness, constant-time signature equality, and atomically rejects nonce reuse.
- Bridge operations expose only normalized Firebase identity verification, existing FCM send, and legacy `scrypt` access-code hash/verify operations; none accepts an arbitrary URL or logs tokens, raw codes, or student payloads.
- Auth routes preserve `/api/auth/google/student`, `/api/auth/google/teacher`, `/api/verify-code`, `/api/session`, `/api/logout`, `/api/requests`, `/api/my-requests`, `/api/requests/:id`, `/api/admin/login`, `/api/admin/session`, `/api/admin/logout`, `/api/staff/login`, and `/api/staff/logout`.
- The auth scope includes only the admin mutations required for registration approval (`POST /api/admin/requests`) and teacher activation (`PATCH /api/admin/teachers/:uid`); it does not migrate unrelated admin dashboard APIs.
- Profile routes preserve `GET/PUT /api/profile`, including existing data URL JSON fields, while photo bytes are stored in R2 and served only to the authenticated owner.

- [ ] **Step 1: Write failing tests** named `stores only hashed session tokens`, `isolates session roles and expiry`, `revokes only the supplied session`, `rejects invalid and replayed bridge signatures`, `preserves Firebase revocation checks`, `preserves legacy scrypt access-code checks`, `blocks inactive teachers`, and `approves registration only through an admin session`.
- [ ] **Step 2: Run `node --test tests/worker-auth.test.js tests/worker-bridge.test.js` and confirm the expected missing behavior.**
- [ ] **Step 3: Implement D1 session operations, signed bridge verification, durable nonce rejection, legacy scrypt bridge calls, and the scoped auth/approval routes with injected bridge dependencies for tests.**
- [ ] **Step 4: Write failing tests** named `requires CSRF for cookie mutations`, `sets secure admin session cookies`, `rejects profile photo access by another owner`, and `replaces or deletes the matching R2 object`.
- [ ] **Step 5: Implement the authenticated `GET/PUT /api/profile` data/photo behavior using D1 and R2 without changing response field names.**
- [ ] **Step 6: Run the targeted tests and `node --test tests/firebase-auth.test.js tests/auth-api.test.js`; expected: existing Node auth contracts remain green and bridge tests make no live Firebase call.**

### Task 4: Migrating Community Feed routes and ownership checks

**Files:**
- Create: `worker/src/db/community.js`
- Create: `worker/src/routes/community.js`
- Modify: `worker/src/index.js`
- Test: `tests/worker-community.test.js`

**Interfaces:**
- Repository operations cover visible feed pagination, current-owner posts, post creation/deletion, reactions, comments, bookmarks, reports, saved posts, and admin moderation.
- Admin moderation preserves `POST /api/admin/reports/:id` with `hide`/`resolve` and `POST /api/admin/posts/:id` hide behavior.
- Route responses retain current JSON field names, 20-item page size, global visible-post behavior (`hiddenAt == null`), and author privacy filtering.
- Mutations require the expected session role and resource ownership; D1 uniqueness constraints enforce one reaction/bookmark per owner and the existing duplicate-report rule.

- [ ] **Step 1: Write a failing synthetic three-account test** named `isolates feed ownership and moderation across three students`; assert shared visibility, owner-only deletion, per-owner reactions/bookmarks, duplicate-report rejection, admin hide/resolve filtering, and no email/Firebase UID in author output.
- [ ] **Step 2: Run `node --test tests/worker-community.test.js` and confirm it fails on the unimplemented Worker routes.**
- [ ] **Step 3: Implement the D1 repository and route handlers with prepared statements and stable response projections.**
- [ ] **Step 4: Run the three-account test and `node --test tests/auth-api.test.js`; expected: both migrated behavior and current Render API tests pass.**

### Task 5: Preventing stale Feed state across account changes

**Files:**
- Create: `flutter_app/lib/data/community_feed_source.dart`
- Modify: `flutter_app/lib/screens/student_screens.dart`
- Test: `flutter_app/test/student_screens_test.dart`

**Interfaces:**
- `CommunityFeedSource` exposes `Future<JsonMap> posts({int cursor = 0})`, `Future<JsonMap> mine()`, `Future<JsonMap> react(String id)`, and `Future<JsonMap> bookmark(String id)`.
- `FeedScreen` accepts an optional source for tests and otherwise delegates to the existing `EliteApi`.
- Feed state is reset when the stable student subscription identity changes or the student signs out. Loads and post mutations capture a generation so responses started for an earlier identity cannot update the current screen.

- [ ] **Step 1: Write widget tests** named `reloads when switching directly between students` and `ignores an earlier student's delayed feed response`; use a controllable fake source and assert that only the active student's posts render.
- [ ] **Step 2: Run `cd flutter_app && flutter test test/student_screens_test.dart` and confirm the direct-switch and stale-response assertions fail.**
- [ ] **Step 3: Add the small source seam and generation/identity guards without changing visible Feed design or API behavior.**
- [ ] **Step 4: Run `cd flutter_app && flutter test test/student_screens_test.dart` and `cd .. && npm test`; expected: focused regressions and existing suites pass.**

## Execution Notes

- Tasks 1–5 are ordered: D1 schema precedes import, auth, and Feed; auth precedes Feed ownership checks; Feed behavior precedes the Flutter account-switch test.
- Use the current dirty checkout only for additive, scoped edits; do not overwrite or stage unrelated existing changes. Do not commit until the user supplies a clean isolated workspace or asks for a commit.
- Never run the exporter against `server/elite-center.sqlite`; use the synthetic fixture path only.
- Stop before any remote `wrangler` command, production config change, real Firebase credential use, or cutover.
- The final verification for this batch is `npm test`, `npm run lint`, `cd flutter_app && flutter test`; remote Firebase revocation and Cloudflare staging remain unverified gates.
