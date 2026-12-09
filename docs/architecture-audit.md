# Architecture Audit

## Audit status

- Status: PASS
- Scope: read-only repository and local database inspection
- Tests: `npm test` passed 29/29
- Production deployment, production database, and Cloudflare resources were not modified

## Inspected

- Repository structure, package scripts, Node dependencies, test suite, and Render configuration
- Node HTTP server entry point and route implementation
- SQLite storage implementation and local SQLite database
- Community store and community API routes
- Admin API and admin dashboard API usage
- Flutter API client and Google/Firebase integrations
- Remote-config and runtime configuration

## Current architecture

```text
Flutter Android app + static Render admin dashboard
                         |
                         v
              Node.js HTTP API on Render
                         |
                         v
      better-sqlite3 + app_data key/value rows
                         |
                         v
               Persistent Render disk
```

The server is a native Node.js HTTP server, not Express. It starts in `server/api.js`, listens on `API_PORT` or `PORT`, and serves public, student, teacher, staff, and admin routes. The admin dashboard is statically built by `admin-panel/build.mjs` and receives `API_BASE_URL` as `window.ELITE_ADMIN_CONFIG`.

Runtime data is stored in `/var/data/elite-center.sqlite` on Render when `ELITE_DATA_DIR=/var/data`; locally it defaults to `server/elite-center.sqlite`.

## Database

SQLite is the authoritative current database:

- Library: `better-sqlite3`
- File: `elite-center.sqlite`
- Physical model: one `app_data` table whose `key` column maps to JSON documents
- Persistence: WAL + synchronous FULL
- Migrated legacy JSON files are imported once into `app_data`

The data is document-style rather than relational. The migration therefore requires preserving JSON semantics and designing normalized D1 tables only where stable relationships justify it.

## Firebase dependencies

Firebase is used for:

- Google Sign-In and Firebase ID-token verification on the server
- Firebase Cloud Messaging push delivery
- Flutter Firebase Core and Firebase Auth initialization
- Firebase installation/FID device registration

Firebase Admin is initialized from `FIREBASE_SERVICE_ACCOUNT_JSON` and `FIREBASE_PROJECT_ID`. It is not Firestore or Firebase Storage usage.

No evidence was found of Firebase Hosting or Firebase Realtime Database usage in the repository.

## Google Sign-In

Flutter obtains Google credentials, exchanges them through Firebase Auth, sends the Firebase ID token to the server, and receives an application session token. The server verifies the token with Firebase Admin and enforces:

- Verified Google sign-in provider
- Verified email
- Subscription and Google-account linking
- Teacher approval
- Registration and access-code rules

Google Sign-In can remain Firebase-backed temporarily, or be replaced with direct Google OAuth only after dedicated testing.

## Community Feed

The feed is stored as a JSON document under the `community` key in SQLite.

Visible posts are selected by:

- `hiddenAt == null`
- optional text/author search
- descending `createdAt`
- cursor pagination in groups of 20

Posts, comments, reactions, bookmarks, reports, and hidden posts use in-memory JSON mutations serialized by `createCommunityStore`.

Static and test evidence does not identify a server-side cross-account visibility filter that deliberately hides posts from other accounts. The existing test suite tests create/list/mine/reaction/comment/bookmark/report/delete for one student flow and hidden/deleted behavior, but it does not execute a reproducible three-account scenario.

Root-cause status: **NOT REPRODUCED**. The server currently returns hiddenAt-less posts to all authenticated students. The most likely unresolved issue is that the reported visibility symptom is not specified by a failing test or log. A three-account test must confirm whether the defect occurs in the API, account switching, cache/session state, or UI refresh. It is not safe to claim a code fix until that reproduction exists.

## External integrations

- Firebase Admin / Google Sign-In
- Firebase Cloud Messaging
- Render static and web services
- XLSX/Excel workbook processing
- HTTP/JSON API consumers
- Flutter secure storage

No email provider or external file-storage integration was identified. Student profile photos are local files below `student-photos/` and require separate migration to R2 or an approved object store.

## Discovered risks

1. Single-key JSON storage makes D1 migration and referential integrity a major risk.
2. Application state is held in SQLite plus process-memory maps for sessions and rate limits.
3. Workers would require durable handling or redesign for sessions and rate-limit state.
4. `better-sqlite3` is not compatible with the native Cloudflare Workers runtime and must be replaced or isolated.
5. FCM requires Firebase service-account access and cannot be replaced by D1/R2.
6. No migration of live production data was performed.
7. The actual production Cloudflare account, quotas, custom domains, and Render database contents are UNKNOWN.
8. Student profile photos are stored below `student-photos/` and must be migrated separately to R2 or another approved object store.

