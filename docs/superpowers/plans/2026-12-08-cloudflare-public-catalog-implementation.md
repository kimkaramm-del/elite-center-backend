# Cloudflare Public Catalog and News Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the public catalog and news routes in the Worker with repeatable D1 import and the existing response behavior.

**Architecture:** Add normalized D1 tables for grades, subjects, settings, news items, and student-owned news reactions. Extend the explicit-source export/import/compare flow, then add a focused Worker route module that uses existing session and CSRF protections.

**Tech Stack:** Node.js 22, `node:test`, `better-sqlite3` test adapter, Cloudflare Workers APIs, D1 SQL.

**Spec:** `docs/superpowers/specs/2026-12-08-cloudflare-public-catalog-design.md`

## Global Constraints

- Do not create or modify remote Cloudflare resources, Render production, source SQLite, production remote config, or Firebase projects.
- Use only synthetic fixtures for tests and migration checks.
- Keep the Node service and its existing routes unchanged as the rollback target.
- Preserve `GET /api/catalog` without `digitalCourses`.
- Preserve public `GET /api/news` and student-only `POST /api/news/:id/reaction`.
- Use prepared D1 statements, enforce ownership and active-subscription checks, and keep emails out of D1 reaction records.
- Do not change Flutter/admin API targets or add dependencies.
- Keep existing worktree changes intact; do not stage or commit unrelated files.

## Review Focus

- Catalog grades with optional schedules or extra fields must round-trip without changing the public response; test export/import and the catalog route.
- A session for a different student must not inherit another student's news reaction; test `GET /api/news` for two principals.
- A revoked, expired, or inactive student's session must not toggle a reaction; test each rejection at the route boundary.
- A news identifier containing SQL syntax must not read or mutate other rows; test malformed identifiers and use parameterized statements.
- Empty news, optional news summary/description, and anonymous reads must keep the existing response shape; test the public route with sparse synthetic content.

---

### Task 1: Migrating catalog and news source data

**Files:**
- Create: `worker/migrations/0002_catalog_news.sql`
- Modify: `scripts/d1-source-format.mjs`
- Modify: `scripts/export-d1-source.mjs`
- Modify: `worker/src/db/import.js`
- Modify: `tests/d1-migration.test.js`
- Modify: `tests/worker-schema.test.js`

**Interfaces:**
- Exported entities: `catalog_grades`, `catalog_subjects`, `catalog_settings`, `news_items`, and `news_reactions`.
- The export bundle format version is `2`; version-1 bundles remain rejected because their entity set is incomplete.
- `catalog_grades` preserves grade identity, display fields, order, schedule JSON, and other grade fields not represented as columns.
- `catalog_subjects` is keyed by `(grade_id, id)` and preserves teacher lists and subject order.
- Import entity keys support numeric identifiers and composite key tuples so the D1 mapping matches those primary keys.
- `catalog_settings` contains the settings JSON and any unmodeled catalog-root fields; `news_items` contains one complete source item JSON per ID and source order.
- `news_reactions` references both `news_items` and `subscriptions`; each student may react once per item.

- [ ] **Step 1: Add failing exporter and import assertions** using an in-memory synthetic source with two grades, nested subjects, optional schedule/extra fields, sparse news fields, and reactions for two subscriptions. Assert stable entity counts/IDs, exact JSON round-trip, and no email column in `news_reactions`.
- [ ] **Step 2: Run `node --test tests/d1-migration.test.js tests/worker-schema.test.js`** and confirm the new cases fail because the entities and schema are not implemented.
- [ ] **Step 3: Add migration `0002_catalog_news.sql`** with the five tables, primary/foreign keys, unique `(news_id, subscription_id)` reaction ownership, and ordering indexes.
- [ ] **Step 4: Extend deterministic export and import mappings** to read only `catalog` and `newsReactions`, bump the bundle version to `2`, map each reaction email to exactly one source subscription regardless of active status, fail on unresolved or ambiguous owners, validate grade/news relationships, and import repeatably.
- [ ] **Step 5: Apply both ordered migrations in migration/schema tests and run `node --test tests/d1-migration.test.js tests/worker-schema.test.js`**; expected: synthetic rows round-trip exactly, repeated import adds no duplicates, and `PRAGMA foreign_key_check` is empty.

### Task 2: Serving catalog and news from the Worker

**Files:**
- Create: `worker/src/db/catalog.js`
- Create: `worker/src/routes/catalog.js`
- Create: `worker/src/auth/request.js`
- Modify: `worker/src/routes/community.js`
- Modify: `worker/src/index.js`
- Create: `tests/worker-catalog.test.js`
- Modify: `tests/worker-community.test.js`

**Interfaces:**
- `handleCatalogRoute(request, env)` returns a `Response` for the catalog/news paths it owns and `null` for unrelated paths.
- `getRequestToken(request, cookieNames)` returns the bearer token or the first matching cookie value.
- `cookieCsrfIsValid(request, env)` preserves the existing Community Feed cookie mutation policy.
- `readCatalog(db)` reconstructs the complete public catalog root from D1 rows in source order, omitting only `digitalCourses`.
- `listNews(db, subscriptionId?)` returns complete news items with `reactionCount` and `isLiked`.
- `toggleNewsReaction(db, { newsId, subscriptionId, now })` atomically toggles one student's reaction.
- Reuse `findSession` from `worker/src/auth/sessions.js`; require `session.role === 'student'` and an active `subscriptions` row before toggling a reaction.

- [ ] **Step 1: Add failing Worker tests** for catalog output without `digitalCourses`, public empty/sparse news, authenticated per-student `isLiked`, reaction count, toggle-on/off, unknown news, malformed IDs, inactive subscription, and cookie mutation without valid CSRF.
- [ ] **Step 2: Run `node --test tests/worker-catalog.test.js`** and confirm the catalog/news paths currently return 501.
- [ ] **Step 3: Extract the existing bearer/cookie and CSRF helpers** from `worker/src/routes/community.js` into `worker/src/auth/request.js`, then update Community to use them without changing its authorization behavior; assert the existing cookie-CSRF test still passes.
- [ ] **Step 4: Implement prepared-statement D1 read and toggle functions** in `worker/src/db/catalog.js`; validate the route ID against the existing `^[\w-]{1,100}$` contract before queries.
- [ ] **Step 5: Implement `handleCatalogRoute`** with existing Arabic error messages/status behavior and wire it into `worker/src/index.js` before the `501` fallback.
- [ ] **Step 6: Run `node --test tests/worker-catalog.test.js tests/worker-auth.test.js tests/worker-community.test.js`**; expected: all route, session, and CSRF cases pass.

### Task 3: Verifying the module integration

**Files:**
- Modify only if required by Task 1 or 2: `tests/d1-migration.test.js`, `tests/worker-catalog.test.js`, `worker/src/db/import.js`, `worker/src/routes/catalog.js`

**Interfaces:**
- Use synthetic export bundles and in-memory D1 only; do not connect to Cloudflare.
- Keep all current auth and Community Feed route contracts unchanged.

- [ ] **Step 1: Add an end-to-end synthetic assertion** that exports source catalog/news/reactions, imports twice into migrated in-memory D1, then serves catalog/news and toggles a reaction through the Worker.
- [ ] **Step 2: Run `node --test tests/d1-migration.test.js tests/worker-schema.test.js tests/worker-catalog.test.js tests/worker-auth.test.js tests/worker-community.test.js`**; expected: all pass and D1 relationship checks remain empty.
- [ ] **Step 3: Run `npm test` and `npm run lint`**; expected: full existing Node suite and lint pass.
- [ ] **Step 4: Run `git diff --check`** and verify no remote commands, production files, or unrelated worktree changes were modified.
