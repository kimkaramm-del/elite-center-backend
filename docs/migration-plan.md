# Migration Plan

## Status

Phase A complete. Phase B begins only after this audit is approved.

## Goals

- Preserve student app, admin dashboard, API behavior, and business rules
- Move the Node API to Cloudflare Workers incrementally
- Move authoritative data to Cloudflare D1
- Preserve Google Sign-In and FCM until replacements are proven
- Keep Render and the existing SQLite database as fallback and rollback targets

## Non-goals

- No UI redesign
- No destructive database operation
- No final cutover
- No paid Cloudflare resource
- No Firebase removal before verification

## Recommended target

Use Cloudflare Workers with TypeScript/Hono only if Hono provides enough benefit. Do not migrate `better-sqlite3` directly. Replace the key/value store with explicit D1 repositories.

Use D1 for relational application data. Use R2 only for actual file/image attachments or generated files; no R2 requirement is currently identified.

Keep Firebase Admin temporarily for Google verification and FCM.

Use Cloudflare Pages or the existing static host for the admin dashboard, if approved after deployment testing.

## Compatibility issues

- `better-sqlite3` and Node filesystem APIs are incompatible with a standard Workers runtime
- The server relies on process memory for sessions and rate limits
- Persistent scheduling currently uses `setInterval` and is unsuitable for Workers
- SQLite JSON keys have no referential constraints
- Environment variables and secrets must move to Workers bindings
- CORS, cookies, bearer tokens, and secure headers need staging verification

## Migration sequence

1. Approve this audit and architecture review
2. Create a read-only Cloudflare staging configuration
3. Create D1 migrations for the verified entity set
4. Build an export and idempotent import utility for non-production testing
5. Implement one API module at a time behind existing routes
6. Implement Google/Firebase compatibility until auth migration is approved
7. Implement and test Community Feed with a three-account scenario
8. Run D1 data validation and migration rollback tests
9. Connect Flutter and admin staging environments
10. Perform maintenance-window cutover only with explicit approval

## Data entities to verify before D1 design

- catalog and grades
- news
- subscriptions
- registration requests
- student profiles
- sessions
- attendance
- marks/imports
- community posts/comments/reactions
- bookmarks and reports
- announcements and notifications
- teacher profiles
- staff accounts and staff sessions
- rewards
- Firebase links and notification devices

## Risks

- JSON to relational migration may lose implicit relationships
- Worker process isolation requires external or D1-backed session state
- Free-tier quotas and runtime limits require official, current verification
- FCM credentials and Google OAuth settings must be provisioned safely
- A cutover requires a read-only maintenance window with final SQLite and R2 export verification

## Unknowns requiring verification

- Production row counts and source database contents
- Live current Firebase configuration and whether all IDs belong to the same project
- Live OAuth Web client configuration
- Render persistent disk backup policy
- Production custom domains
- Cloudflare account availability and free-plan eligibility
- Whether any file uploads or durable attachments exist outside the already identified student profile photos
- Student profile photo objects under `student-photos/` must be exported and verified separately

