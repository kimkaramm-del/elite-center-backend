# Elite Center Expert Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden the Elite Center source across security, API, Flutter, admin UI, tests, and deployment while preserving existing user work and Arabic RTL behavior.

**Architecture:** Review source in risk-priority passes, change one root-cause surface at a time, and prove each change with focused RED->GREEN tests plus the existing full suites.

**Tech Stack:** Node.js 22, better-sqlite3, Firebase Admin/Auth/Messaging, Flutter/Dart 3, Material 3, static HTML/CSS/JavaScript, OXLint, Node test runner.

**Spec:** `/home/karam/.copilot/session-state/9df56182-4d6e-4b56-b83f-124ab9a69233/plan.md`

## Global Constraints

- Preserve Arabic-first localization and automatic RTL.
- Reuse `flutter_app/lib/theme.dart`, existing widgets, Material icons, spacing patterns, and existing screens.
- No new colors, fonts, icon sets, UI libraries, or CSS frameworks.
- Preserve CSP-compatible external scripts/styles in `admin-panel/`.
- No inline styles or inline scripts in the admin panel.
- No reset, checkout, reformat, rename, or overwrite of existing dirty work.
- Keep diffs minimal and add dependencies only when unavoidable.
- Verification includes `npm test`, `npm run lint`, `flutter analyze`, and `flutter test`.

## Review Focus

- Expired or forged student/admin sessions: return 401/403 and revoke consistently.
- Missing role/class authorization: deny unauthorized staff mutations.
- Offline, stale cache, timeout, 401/403, 429, and 503 responses: preserve a usable and honest Flutter state.
- RTL text scaling and compact screens: preserve labels, tap targets, overflow behavior, and keyboard reachability.
- Dialog/sheet close, reduced motion, and loading/disabled states: never trap focus or leave actions permanently disabled.

---

### Task 1: Clear the Verified Admin API Lint Gate

**Files:**
- Modify: `server/admin-api.js`
- Modify: `server/api.js`
- Test: existing `tests/*.test.js` plus `npx oxlint --deny-warnings`

**Interfaces:**
- Consumes: existing `createAdminApi({...})` options.
- Produces: no `saveStaffAccounts` constructor option and no unused `revokeStaffSessions` function.

- [ ] **Step 1: Verify RED**

Run: `npx oxlint --deny-warnings`
Expected: fail on exactly the two existing warnings in `server/admin-api.js`.

- [ ] **Step 2: Remove the unused constructor option**

Remove `saveStaffAccounts` from the destructuring in `createAdminApi`.

- [ ] **Step 3: Remove the unused call-site option**

Remove `saveStaffAccounts,` from `createAdminApi({...})` in `server/api.js`.

- [ ] **Step 4: Remove the unused staff-session helper**

Remove `revokeStaffSessions(accountId)` and its loop; do not change public behavior because no call uses it.

- [ ] **Step 5: Verify GREEN**

Run: `npx oxlint --deny-warnings`
Expected: exit 0 with no warnings.

- [ ] **Step 6: Run the Node suite**

Run: `npm test`
Expected: 28/28 tests pass.

### Task 2: Security and Authorization Source Audit

**Files:**
- Audit: `server/api.js`, `server/admin-api.js`, `server/firebase-auth.js`, `server/firebase-messaging.js`
- Audit: `flutter_app/lib/data/api_client.dart`, `flutter_app/lib/data/google_auth_service.dart`
- Audit: `admin-panel/app.js`, `admin-panel/index.html`
- Tests: `tests/auth-api.test.js`, `tests/firebase-auth.test.js`, `tests/admin-marks.test.js`

- [ ] **Step 1: Map every authenticated route to its owner and role check**
- [ ] **Step 2: Add a failing regression for each verified authorization or session gap**
- [ ] **Step 3: Implement the smallest server-side fix for each gap**
- [ ] **Step 4: Run the focused test file, then `npm test`**

### Task 3: API and SQLite Correctness Audit

**Files:**
- Audit: `server/*.js`, `server/catalog.json`, `server/community-data.json.bak`, `tests/*.test.js`
- Test: exact mutation or malformed-input regression for each verified defect
- [ ] **Step 1: Inspect mutation, transaction, serialization, cache, and invalid-input paths**
- [ ] **Step 2: Add focused failing tests for verified race or persistence defects**
- [ ] **Step 3: Implement minimal API/store fixes**
- [ ] **Step 4: Run `npm test` and `npm run lint`**

### Task 4: Flutter Authentication, Startup, and Cache Reliability

**Files:**
- Modify: only files under `flutter_app/lib/data` and `flutter_app/lib/main.dart` where evidence identifies a defect
- Test: `flutter_app/test/*.dart`
- [ ] **Step 1: Add failing tests for verified auth restore/cache/error edge cases**
- [ ] **Step 2: Implement minimal data-layer fixes**
- [ ] **Step 3: Run `cd flutter_app && flutter analyze && flutter test`**

### Task 5: Flutter UI, RTL, Accessibility, and Interaction Audit

**Files:**
- Audit: `flutter_app/lib/screens/*.dart`, `flutter_app/lib/widgets/*.dart`, `flutter_app/lib/theme.dart`
- Test: focused widget tests for each verified defect
- [ ] **Step 1: Audit startup, navigation, home, catalog, feed, notifications, account, student content, dialogs, and shared animations**
- [ ] **Step 2: Add failing widget tests for verified overflow, semantics, state, or interaction defects**
- [ ] **Step 3: Apply minimal existing-token UI fixes**
- [ ] **Step 4: Run Flutter analyze and tests`

### Task 6: Admin Panel Security, State, and Browser QA

**Files:**
- Audit/modify: `admin-panel/index.html`, `admin-panel/styles.css`, `admin-panel/app.js`, `admin-panel/build.mjs`
- Test: browser/API regressions for verified defects
- [ ] **Step 1: Audit every role/tab/button/form/dialog/loading/error state**
- [ ] **Step 2: Add or run failing browser/API regression coverage**
- [ ] **Step 3: Implement minimal CSP-compatible fixes**
- [ ] **Step 4: Rebuild `admin-panel/dist` and verify its diff**

### Task 7: Deployment, Validation, and Whole-Branch Verification

**Files:**
- Audit/modify: `render.yaml`, `.env.example`, `remote-config/config.json`, `scripts/*.mjs`, and relevant GitHub configuration
- [ ] **Step 1: Run Firebase, remote-config, Node, and Flutter validators**
- [ ] **Step 2: Fix verified configuration defects without exposing secrets**
- [ ] **Step 3: Run full Node and Flutter suites**
- [ ] **Step 4: Inspect the final diff and use a fresh whole-branch self-review**
