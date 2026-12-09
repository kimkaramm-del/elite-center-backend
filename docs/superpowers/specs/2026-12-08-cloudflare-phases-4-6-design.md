# Elite Centre Cloudflare Phases 4–6 Design

## Intent

Implement the next three stages from the project workflow as one coordinated migration:

1. D1 database design and non-production migration
2. Authentication/session migration while preserving Google Sign-In
3. Community Feed migration and a reproducible three-account visibility test

The stages share data ownership, session identity, and route behavior, so they should be planned together but executed in dependency order. This design does not authorize production deployment or cutover.

## Why

The current Node API and app are working on Render and SQLite. The user wants Cloudflare as the target while preserving the Flutter app, admin dashboard, student data, Google login, push notifications, and community functionality. Data must not be discarded or replaced until verified.

## Goals

- Add a native local Cloudflare Worker backend with route compatibility for the selected API paths.
- Replace `app_data` JSON documents with a verified relational D1 schema.
- Import sanitized test fixtures repeatably and prove record and relationship equality.
- Move application sessions to D1 without changing session lifetimes or bearer/cookie semantics.
- Preserve existing Firebase Google Sign-In and token revocation checks.
- Preserve Firebase Cloud Messaging while its send path is migrated or bridged.
- Preserve all Community Feed responses and ownership/moderation behavior.
- Reproduce account switching with three distinct students and fix only a confirmed cause.
- Keep Render and the original SQLite database available as the rollback source.

## Non-goals

- No production cutover or Cloudflare production resource creation.
- No deletion of the Render service, SQLite source, Firebase projects, or Firebase packages.
- No change to account registration rules, student identity, teacher approval, or Flutter UI design.
- No Google OAuth provider replacement.
- No fabricated Community Feed fix if the three-account test does not reproduce the reported defect.
- No migration of unrelated admin and student API areas beyond the dependencies required by these stages.

## Anti-goals

- Do not weaken Firebase ID-token revocation checking.
- Do not store raw session tokens, passwords, private keys, or service-account JSON in D1 or source.
- Do not use real student records in tests, fixtures, logs, or reports.
- Do not serve production traffic from a partially migrated pair of databases.
- Do not claim a migration or rollback was verified without executing it against a disposable non-production dataset.
- Do not create paid Cloudflare resources or exceed free allowances.

## Approaches

### Recommended: one integrated, incremental migration

Build the Worker locally, then D1 schema/export/import and repository tests, then D1-backed sessions and compatible Firebase authentication, then Feed routes and three-account tests. Keep Render and SQLite unchanged as production fallback. Use a tightly scoped Render compatibility bridge for Firebase Admin operations until Worker-native equivalents prove the same behavior.

This is recommended because database, identity, and feed ownership depend on one another, while an incremental test gate avoids a high-risk all-at-once rewrite.

### Alternative: rewrite and cut over all three stages at once

Replace the Node backend, schema, login, and feed in one deployment. This shortens the transition but combines the highest-risk data and authentication changes and makes rollback difficult. It does not fit the repository’s JSON document store or unknown production data.

### Alternative: migrate only D1 and the Feed, leave authentication unchanged

This reduces initial work but leaves sessions and account identity split across Node/Worker boundaries and does not complete the requested authentication stage. It can be a temporary emergency fallback only, not the selected plan.

## Current facts

- The backend is a Node.js HTTP server with `better-sqlite3`, not Express.
- The database’s only SQL table is `app_data(key, value, updated_at)`; values are JSON documents.
- Student and teacher Google login calls `verifyIdToken(idToken, true)`, which includes Firebase token revocation checking.
- Student sessions last 6 hours; admin and staff sessions last 8 hours. Existing session stores include process memory and JSON/SQLite persistence.
- Firebase Admin is also used to send FCM notifications.
- Profile photos are files stored under `student-photos/`, referenced by profile JSON, and limited to 1.5 MB. They require R2/object migration.
- Community posts are globally visible to authenticated students when `hiddenAt == null`; likes and bookmarks are per owner.
- Existing tests do not cover three distinct student accounts or a live account switch in the Feed.
- `FeedScreen` is preserved in an `IndexedStack`. Its `didUpdateWidget` only handles signed-out-to-signed-in and signed-in-to-signed-out transitions; a request already in flight can also complete after an account transition. These are candidate stale-state causes, not confirmed root causes.
- The production D1 account, source data counts, Cloudflare domains, and live OAuth configuration are unknown.

## Constraints

- Use the Cloudflare Workers standard runtime; do not assume Node filesystem or native modules.
- Keep API paths and JSON shapes stable for Flutter and the admin panel.
- Use ordered D1 SQL migrations, prepared statements, verified relationships, and consistent UTC timestamps.
- Preserve the source database until the migration and restore process pass.
- Use only synthetic/sanitized test data.
- Restrict CORS, validate JSON and request sizes, enforce role/owner checks, and keep secrets in managed secrets.
- Preserve render/production configuration and require explicit approval for deployment or cutover.
- The implementation may use JavaScript ESM and native Worker APIs to align with the existing Node ESM project; avoid Hono unless route growth demonstrates a clear benefit.

## Target architecture for these stages

```text
Flutter app / Admin dashboard (local; remote staging only after approval)
                  |
                  v
       Cloudflare Worker API (local)
          |                 |
          v                 v
     local D1          R2 photo bucket
          |
          +-- D1-backed sessions and Feed data

Firebase Auth/FCM -- signed, narrow compatibility bridge --> existing Node/Render service
                                                               (temporary, no production cutover)
```

The Worker returns an explicit not-implemented response for routes outside this stage; it must not silently proxy writes to Render while reading from D1. The production Flutter and admin clients continue using Render until all required API areas have been migrated and separately approved.

## Phase 4: D1 data and migration

### Schema ownership

Design D1 tables from actual keys and consumers, not a generic entity list. At minimum, cover the records required by the migrated auth and Feed paths:

- subscriptions and registration requests
- student profiles and photo metadata
- Firebase UID-to-subscription links
- teacher profiles
- student/teacher, admin, and staff sessions
- community posts and comments
- reactions, bookmarks, and reports
- announcements/notifications required by Feed and login behavior

Keep stable IDs where they already exist. Add foreign keys only where a relationship is verified. Use unique constraints for one reaction/bookmark per owner and the existing duplicate-report rule. Do not migrate unrelated catalog or reward behavior into Worker routes without its own tests.

### Source export and staging import

- Create a read-only exporter for SQLite that writes a versioned export manifest and deterministic entity files.
- The exporter must not print row contents, email addresses, access codes, session values, photo bytes, or secrets.
- Use synthetic fixture data for local and CI tests.
- Import in dependency order using prepared statements and D1 batches.
- Use a stable source key/idempotency key so rerunning an import does not duplicate records.
- Produce a comparison report containing counts, missing/extra IDs, relationship failures, and photo digest mismatches only; never raw PII.
- Test export/import repeatability and restore from an untouched SQLite backup.
- Do not import the current local SQLite file as if it were the production dataset.

### Photos

- Export only fixture photos for automated tests.
- Import photos to a local/staging R2 bucket using deterministic hashed keys.
- Verify SHA-256 digest, MIME signature, maximum 1.5 MB, and metadata references.
- Keep photo reads private behind the Worker’s existing profile authorization.
- Verify replacement/deletion behavior so an orphaned R2 object cannot reveal a removed profile photo.

## Phase 5: Authentication and authorization

### Session model

Use separate D1 tables for student/teacher, admin, and staff sessions. Store SHA-256 hashes of opaque random session tokens, never the raw token. Preserve existing lifetimes:

- Student and teacher: 6 hours
- Admin and staff: 8 hours

Record principal ID, role, created/expiry/revocation timestamps, and last-used timestamp. Logout revokes only the current principal’s session. Account deactivation and teacher revocation invalidate matching sessions. Keep bearer-token behavior for Flutter and secure `HttpOnly` cookies for browser clients, with exact origin and CSRF checks for mutations.

### Google identity verification

The current server calls Firebase Admin `verifyIdToken(token, true)`. Firebase documents that raw JWT signature verification does not check revocation; revocation requires a backend status check. Cloudflare Workers has Web Crypto, but the Firebase Admin SDK is not assumed to run in the standard Worker runtime.

Therefore:

- Initially use a narrow, HTTPS-only compatibility bridge on the existing Node service for Google ID-token verification, FCM sends, and the existing access-code scrypt operations.
- The bridge exposes only the minimum operations, authenticates Worker-to-Node requests with a rotated secret, applies timestamp/body-size validation, and never logs tokens or student data.
- The current API stores access-code hashes made with Node `scrypt`. Preserve that format through bridge-only hash/verify operations; do not move raw codes into D1 or replace the hash algorithm without a separately verified migration.
- Google token verification must keep the existing checks: Firebase project audience/issuer, RS256 signature/key ID, expiration/issued-at/authentication-time, verified email, Google provider, and revoked/disabled-account rejection.
- The Worker must receive only normalized identity fields necessary for the existing login/linking business rules.
- The bridge is temporary. Do not remove it or claim authentication fully Cloudflare-native until an alternative passes revoked-token, disabled-user, invalid-signature, wrong-project, unverified-email, and provider checks.
- Keep FCM on the bridge until the Cloudflare path has verified delivery; D1/R2 do not replace push delivery.

Preserve the existing endpoints and registration behavior:

- `/api/auth/google/student`
- `/api/auth/google/teacher`
- `/api/verify-code`
- `/api/session`
- `/api/logout`
- student registration/linking and teacher-approval flows

## Phase 6: Community Feed

Preserve the current contract and behavior:

- `GET /api/community/posts`: global visible posts, query and cursor pagination, 20-item page, `hiddenAt == null`
- `GET /api/community/mine`: only the current owner’s visible posts
- `POST /api/community/posts`: create authenticated post
- post reaction/comment/bookmark/report routes
- owner-only deletion
- admin report resolution and hide moderation
- saved posts and per-owner `isLiked` / `isSaved`
- author response strips email and internal Firebase identifiers

### Three-account reproduction and test

Use three synthetic students with different subscriptions:

1. Account A creates a post.
2. B and C can see the visible post, but do not inherit A’s `isLiked`, `isSaved`, or ownership state.
3. B reacts, bookmarks, comments, and reports; verify each state is attributed only to B.
4. C cannot delete A’s post.
5. Admin hide removes the post from feed, mine, and saved endpoints.
6. Switch the persistent Feed widget A → signed out → B and A → B where applicable; stale posts from A never render as B.
7. Delay A’s feed response until after logout/account switch; the old response must not overwrite B’s state.
8. Re-login as A and verify A’s own state is restored from the server.

Use the tests to distinguish API ownership errors from client state/caching races. Fix only a demonstrated failure and add a focused regression test.

## Security and cost controls

- Parameterize every D1 query.
- Validate body size, JSON shape, route IDs, photo signatures, and XLSX size/rows if the selected routes depend on it.
- Enforce session role and resource ownership in every mutation.
- Do not use wildcard CORS or expose raw tokens, email, service-account data, or photo object keys in public responses.
- Use a fixed compatibility-bridge URL; never derive an outbound URL from request input.
- Store bridge credentials and Firebase secrets outside source and Wrangler config.
- Use current Cloudflare free-plan allowances only in local development unless remote staging is explicitly approved. Do not create a paid resource.
- Measure D1 rows read/written and R2 storage/operations in staging before any deployment decision.

## Rollback and cutover boundary

No cutover occurs in these stages. Render remains the production system. Before any later cutover:

1. Obtain explicit deployment approval.
2. Announce and enforce a read-only maintenance window.
3. Back up SQLite and verify checksum plus SQLite integrity.
4. Export final data and photos; import and compare D1/R2.
5. Run auth, feed, photo, and notification smoke tests.
6. Keep writes disabled through a defined stabilization window.
7. Keep Render and the source database intact until rollback is proven and separately approved.

## Verification gates

- Existing 29 Node tests remain green.
- D1 schema applies repeatedly to a clean local database.
- Export/import is idempotent and produces equal counts and relationships on synthetic fixtures.
- Session tests prove token hashing, role isolation, expiration, logout/revocation, and cookie/CSRF behavior.
- Firebase bridge tests prove current `verifyIdToken(..., true)` checks are preserved.
- Three-account API and Flutter tests prove shared feed visibility and per-owner state isolation.
- Profile photo migration verifies hashes and authorization.
- The Worker bundle contains no Node-only dependency that is unsupported in its configured runtime.
- No production database, Render service, Firebase project, or Cloudflare account was modified.

## Decisions and later prerequisites

- Start with local Worker, D1, and R2 development using synthetic data. Do not create or modify remote Cloudflare resources, configure real staging origins, or use live Firebase credentials as part of this design.
- Derive normalized D1 tables and indexes from the audited stored keys and the auth, Feed, and photo route consumers. The implementation plan must record the mapping and verify each relationship before adding a constraint.
- Authenticate Worker-to-bridge calls with HMAC-SHA256 over the HTTP method, normalized path, timestamp, unique nonce, and body digest. Include a key ID; allow a controlled overlap between current and replacement keys during rotation, then revoke the old key. Reject invalid signatures, stale timestamps, and reused nonces. Keep keys in managed secrets. Nonce replay state must be atomic and shared by bridge instances; if the existing deployment cannot provide that, the bridge must remain single-instance or deployment must wait for a separately approved alternative.
- Remote staging is a separate, later gate. Before configuring it, obtain the Cloudflare account/environment, exact allowed Flutter/admin/OAuth origins, and Firebase project plus staging credentials. Keep credentials out of source and config files. Live Firebase revocation and FCM delivery checks require that staging setup; local tests must use synthetic identities and must not claim to prove live service behavior.

## Official compatibility references

- Firebase ID-token verification: https://firebase.google.com/docs/auth/admin/verify-id-tokens
- Firebase token revocation semantics: https://firebase.google.com/docs/auth/admin/manage-sessions
- Cloudflare Workers Web Crypto: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- Cloudflare D1 binding API: https://developers.cloudflare.com/d1/worker-api/
- Cloudflare R2 Worker binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/r2/
