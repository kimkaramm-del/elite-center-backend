# Elite Centre Cloudflare Target Architecture Design

## Intent

Move the Elite Centre backend and authoritative application data from Render-hosted Node.js and SQLite to Cloudflare while preserving the Flutter app, Arabic admin dashboard, API behavior, student sessions, Google Sign-In, Firebase Cloud Messaging, and existing business rules.

This design covers Phase B only. It does not deploy resources, modify production data, remove Firebase, or change application behavior.

## Goals

- Use Cloudflare Workers for the public API and API modules.
- Use Cloudflare D1 as the relational source of truth.
- Preserve existing routes during migration where practical.
- Keep the Render service and source SQLite database as fallback until cutover is verified.
- Keep hosting free if the measured usage remains within Cloudflare free allowances.
- Preserve Google Sign-In and FCM until replacements are proved.
- Make migration repeatable, testable, and reversible.
- Add clear authorization, CORS, secret, upload, rate-limit, and rollback controls.

## Non-goals

- No complete rewrite in one deployment.
- No production cutover.
- No paid Cloudflare resource.
- No removal of Firebase packages before auth and push replacements are verified.
- No UI redesign.
- No R2 use unless a real stored-file use case is established.

## Anti-goals

- It must not claim unlimited free usage or 100 percent uptime.
- It must not expose service-account JSON or OAuth secrets.
- It must not replace the source database before record, relationship, and account verification.
- It must not rely on process-memory state as durable Worker state.
- It must not assume `better-sqlite3` or Render disk behavior works inside Workers.

## Constraints

- Flutter Android remains the primary student client.
- The static admin dashboard remains CSP-compatible and external-script-based.
- Existing `/api/*` routes remain compatible unless a migration task proves a versioned route is necessary.
- Worker code must use the standard Workers runtime.
- D1 is used for normalized application data.
- UTC ISO timestamps are stored consistently.
- No real student data is used in public or unsafe tests.
- Cloudflare secrets and bindings are used for production credentials.
- Production cutover requires explicit approval.

## Approaches

### Recommended: native Workers with D1

Implement the API in TypeScript with Hono when it provides clear routing and middleware benefit. Split routes by existing product areas, with repositories for D1 access and services for auth and notifications.

This is recommended because the current code uses `better-sqlite3`, filesystem paths, process-memory sessions, and `setInterval`; all are poor assumptions for a standard Worker runtime. Native Workers make incompatible dependencies explicit and allow each API area to migrate independently.

### Alternative: Workers with `nodejs_compat`

Run the Node-style server behind `nodejs_compat` where possible. This is not selected because `better-sqlite3` native behavior and persistent Render disk semantics do not provide a dependable migration path, and process-memory state remains unsafe across isolates.

### Alternative: keep the Node backend on Render

Preserve the current backend and optimize only hosting or performance. This is not selected because it does not meet the Cloudflare migration goal, but it remains the fallback until a verified staging deployment exists.

## Builder-review decisions

- Student profile photos are existing application objects, not merely display assets. The migration must include R2 for them.
- XLSX imports must not be assumed to work solely because ExcelJS works on Node. Native-Worker compatibility is a gated implementation requirement.
- Sessions use separate D1 tables for student/teacher and admin/staff principals. No principal class shares a session row.
- Cutover uses a documented read-only freeze, not dual-write or best-effort synchronization.

## Target architecture

```text
Flutter Android + Admin Dashboard
                 |
                 v
        Cloudflare Workers API
                 |
       +---------+---------+
       |                   |
       v                   v
Cloudflare D1       Firebase / FCM
(authoritative)     (Google verify + push)
       |
       v
Cloudflare R2 for student photos
```

Render and source SQLite remain as fallback services during migration. Admin static assets may move to Cloudflare Pages only after staging verification; the dashboard's build may continue on Render during the incremental migration.

## Worker layout

Use focused modules only when implementing Phase C and later:

- `worker/src/index.ts`: request dispatch and middleware
- `worker/src/routes/`: public, student, teacher, staff, and admin routes
- `worker/src/auth/`: session and bearer verification
- `worker/src/db/`: D1 repository modules
- `worker/src/validators/`: JSON and route input validation
- `worker/src/services/`: Firebase/Google, notification, and export services
- `worker/src/storage/`: R2 photo adapter
- `worker/src/config.ts`: bindings and environment validation
- `migrations/`: ordered D1 SQL migrations

Hono is not a hard requirement. If it adds no benefit for an increment, use Workers `fetch` routing directly.

## Data design

D1 is the source of truth after cutover. Replace the one `app_data` JSON document table with normalized tables only for entities that the audited application actually uses.

Initial entity set:

- grades and subjects
- subscriptions
- registration requests
- student profiles
- sessions
- attendance
- marks and mark import batches
- community posts, comments, reactions, bookmarks, and reports
- announcements and notifications
- news and news reactions
- teacher profiles
- staff accounts and staff sessions
- rewards
- Firebase UID links and notification devices
- catalog settings
- student profile photo metadata and R2 object keys

The exact schema is not finalized in this design. Phase C must verify live and test data and produce ordered migrations.

Required database properties:

- UUID or existing stable identifier primary keys
- Foreign keys for verified relationships
- Unique constraints for account identifiers, subscription links, and one-person reaction/bookmark pairs
- Explicit indexes for post visibility, subscription ownership, notification ownership, marks, attendance, and report resolution
- UTC ISO timestamp strings
- Prepared statements and batch operations
- Idempotent or safely repeatable migrations

## Authentication and sessions

For the first migration:

- Preserve Firebase Admin ID-token verification for Google Sign-In.
- Preserve Firebase UID links and teacher profile UIDs.
- Replace process-memory application sessions with D1-backed opaque sessions.
- Store opaque session tokens only as SHA-256 hashes in D1.
- Use `student_sessions` for 6-hour student and teacher sessions, with `subscription_id`, `teacher_uid`, `email`, `expires_at`, `revoked_at`, `created_at`, and `last_used_at`.
- Use `admin_sessions` for 8-hour admin sessions and `staff_sessions` for 8-hour staff sessions, with hashed tokens and principal/account identifiers.
- Preserve the existing bearer-token and secure-cookie behavior across Flutter and the admin dashboard.
- Move admin access codes and Firebase service-account JSON to Workers secrets.
- Keep passwordless/institute-code login behavior compatible unless explicitly changed later.
- Add role and permission checks at route and repository boundaries.
- Preserve `HttpOnly` cookies. Use `SameSite=Lax` for verified development and Flutter browser flows, and `SameSite=None; Secure` only for the verified cross-site admin origin.
- Require `X-Elite-CSRF` and verified origin checks for cookie-authenticated mutations.
- Delete expired and revoked sessions during normal writes or scheduled maintenance.
- Revoke the exact principal session on logout, account suspension, and teacher deactivation.

Direct Google OAuth replacement is a later authentication project and is not assumed safe in this design.

## Authorization and abuse protection

- Keep role separation between student, teacher, staff, and admin.
- Reject unauthorized routes before data access.
- Restrict CORS to configured admin, Flutter, localhost, and staging origins.
- Require CSRF protection for cookie-authenticated mutation requests.
- Apply request-size limits and route-specific JSON validation.
- Replace process-memory rate limits with Durable Objects or another externally durable limit only if usage tests show it is necessary.
- For the initial migration, preserve D1-backed abuse counters where practical.

## Community Feed

The feed migration must preserve:

- Hidden-post filtering
- Search and cursor pagination
- Author identity without email leakage
- Owned-post behavior
- Reactions, comments, bookmarks, reports, and delete behavior
- Teacher and student role behavior

A dedicated test must cover at least three distinct student accounts, account switching, post creation, cross-account visibility, reaction/comment isolation, deletion, moderation hiding, and cache/session isolation.

No feed visibility fix is designed or claimed in this document until that reproduction and failing test are available.

## Storage

Student profile photos are stored as files below `student-photos/` and referenced by profile records. R2 is required for this existing object type, subject to object-count and byte-count verification.

Implementation rules:

- Store photo metadata and R2 object keys in D1.
- Use deterministic safe keys derived from a hashed account ID and extension.
- Accept only PNG, JPEG, and WebP.
- Preserve the existing 1.5 MB upload limit unless a migration test proves another limit is safe.
- Verify magic bytes and image content; do not trust a filename or declared MIME type alone.
- Read photos through the Worker or a controlled route rather than exposing R2 credentials.
- Deleting a profile photo removes the object after the D1 metadata update is committed.
- Export local objects, verify file count and SHA-256 digests, and import them into a staging R2 namespace before cutover.

## XLSX import compatibility

The existing marks preview and commit flow uses `ExcelJS`, `Buffer`, and `node:crypto` for up to 5 MB XLSX files and 5,000 data rows.

Native Worker implementation is allowed only after this gate passes:

- A staging build loads an XLSX under 5 MB and rejects formulas, extra sheets, wrong headers, malformed dates, duplicate keys, and oversized row counts.
- A Worker-compatible parser performs the same preview validation without Node `Buffer` assumptions or an undocumented polyfill.
- Any required `nodejs_compat` dependency is pinned and measured for bundle size, startup, and security.
- Preview state remains server-authoritative and expires; it is not stored only in an isolate memory map.
- If the gate fails, retain mark imports on the Render fallback or use a dedicated Worker-compatible parser service during migration. Do not cut over marks imports without the gate passing.

## Firebase compatibility

Keep temporary bindings for:

- Firebase Admin Google ID-token verification
- Firebase Cloud Messaging
- Firebase project configuration
- Firebase UID and installation-ID mappings

Do not remove Firebase dependencies until the dedicated auth and notification migration is tested. FCM is not replaceable by D1 or R2.

## Observability and operations

- Use structured Worker logs without passwords, tokens, service-account values, or student PII.
- Return consistent JSON errors and HTTP status codes.
- Expose `/api/health` for staging and fallback checks.
- Track D1 row-read and row-write metrics.
- Track authentication failures and request rejections without sensitive payloads.
- Configure spend management and email usage alerts.
- Document current Cloudflare limits from official pricing and limits pages.

## Cost assumptions

Checked against official Cloudflare documentation on 2026-12-08:

- Workers Free: 100,000 requests per day and 10 milliseconds CPU per invocation.
- D1 Free: 5 million rows read, 100,000 rows written, and 5 GB storage per day/account limits.
- R2 Free: 10 GB-month storage, 1 million Class A operations, and 10 million Class B operations per month.
- Workers Paid minimum is $5 USD per account per month and adds larger allocations.
- D1 on paid plans is billed on included rows read/written and storage above included amounts.
- R2 has no egress charge but mutating and reading operations are separately billed.

Do not enable paid resources or exceed a free plan as part of migration. Actual current usage, account plan, and quotas must be confirmed in the Cloudflare dashboard.

Official references:

- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/d1/platform/pricing/
- https://developers.cloudflare.com/r2/pricing/

## Incremental migration

1. Create staging-only Wrangler configuration and D1 database.
2. Add safe migrations and a read-only export utility.
3. Import a sanitized copy into staging D1.
4. Compare counts and relationships against SQLite.
5. Implement public/config routes first.
6. Implement auth and session routes.
7. Implement student/community routes.
8. Implement teacher and admin routes.
9. Implement notification compatibility.
10. Add staging Flutter and admin configuration.
11. Run functional, security, data, and community three-account tests.
12. Back up source SQLite and verify restore.
13. Enter an announced read-only maintenance window. Reject mutations at the Worker edge and Render before the final export.
14. Create a final SQLite backup and verify its SHA-256 digest and SQLite integrity.
15. Export source rows and student photo objects; import them into staging D1/R2 and compare counts, key values, relationships, and photo digests.
16. Promote staging D1 and R2 to production bindings only after verification.
17. Switch API and dashboard routes to the verified Worker deployment.
18. Run health, auth, profile-photo, marks-import, community, and notification smoke checks.
19. Keep writes disabled for a defined stabilization window.
20. Keep Render active until rollback and monitoring pass.

## Rollback

- Keep the current Render deployment enabled throughout staging and cutover.
- Keep a verified SQLite backup independent of Render disk.
- Record source record counts and D1 migration status.
- Use a Worker route/deployment switch to return clients to Render if verified.
- Restore only with the exact tested backup procedure.
- Do not delete Render or source SQLite until explicit final approval.

## Security

- No secrets in Wrangler configuration or source code.
- Restrict and validate CORS origins.
- Secure cookies and bearer tokens.
- Validate all JSON bodies, route parameters, and file metadata.
- Use constant-time comparisons where secrets are compared.
- Prevent IDOR through owner and role checks.
- Minimize logs and API response fields.
- Add security headers and HTTPS-only production configuration.
- Rotate any credential discovered outside secret storage.

## Verification gates

The design is complete only when:

- Staging D1 schema is migration-tested.
- Record counts and key values match a sanitized source.
- Three-account Community Feed tests pass.
- Existing Node tests remain passing.
- Flutter and admin staging flows pass.
- Firebase auth and FCM are tested in staging.
- Cost exposure and limits are confirmed.
- Rollback restore is tested.
- No production cutover has occurred.
