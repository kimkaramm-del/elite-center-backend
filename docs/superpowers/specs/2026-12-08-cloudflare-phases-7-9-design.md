# Elite Centre Cloudflare Phases 7–9 Design

## Intent

Define the next three entries in `docs/migration-plan.md` as one verification-focused tranche:

1. Reproduce and validate Community Feed behavior with three accounts.
2. Verify D1 migration completeness and prove rollback on disposable data.
3. Connect isolated Flutter and admin clients to a non-production Worker environment.

Phase 7 overlaps the Feed work described in the phases 4–6 design. Treat it as an acceptance and regression gate, not a second Feed implementation.

## Why

The migration must preserve account-specific Feed state and existing data while proving that D1 can be restored or abandoned safely. The Flutter app and admin panel must be tested against a separate API target without changing their production defaults.

## Prerequisites and status

- The phases 4–6 design is not yet approved or implemented. Its Worker, D1 schema/import, session, and Feed work are prerequisites; this document does not imply they exist.
- The repository's migration plan is the source of truth for phase numbering: phase 7 is Community Feed, phase 8 is data validation and rollback, and phase 9 connects Flutter and admin staging environments.
- Phase 9 requires an isolated staging API and configuration. Remote Cloudflare resources, custom origins, and live Firebase staging credentials are not available in this workspace and are not authorized by this design.

## Goals

- Prove Feed visibility and ownership isolation with three synthetic student accounts.
- Prove account switching and delayed responses cannot leak one account's Feed state into another.
- Compare the migrated D1 dataset against the source export without logging or reporting raw student data.
- Prove repeatable import and rollback using disposable local or staging resources.
- Build Flutter and admin clients with explicit non-production API targets while keeping production defaults unchanged.
- Ensure staging credentials, test data, and app sessions cannot be confused with production.

## Non-goals

- No production cutover, production writes, or modification of the Render service, source SQLite database, production remote config, or Firebase project.
- No remote Cloudflare resource creation or paid resource use.
- No new Feed behavior or speculative fix unless a focused test reproduces a defect.
- No import of real student data into local tests or reports.
- No claim that local mocks prove live Firebase revocation or FCM delivery.

## Anti-goals

- Never connect a staging client to the production API or production data.
- Never switch the committed production `remote-config/config.json` or default client configuration to a test URL.
- Never validate rollback by deleting or overwriting the only copy of a database.
- Never use dual-write as a substitute for a tested rollback path.
- Never mark phase 9 complete based only on compiling clients; requests must reach the intended non-production Worker and pass smoke checks.

## Approaches

### Proposed: local verification first, remote staging only after approval

Complete API, migration, and client configuration tests against disposable local Worker/D1/R2 fixtures first. Once Cloudflare account/environment details, allowed origins, and Firebase staging credentials are supplied and remote staging is explicitly approved, repeat the integration gates against an isolated staging deployment.

This keeps the work reversible and preserves the prior design's no-remote-resources boundary while still defining a real client-to-Worker acceptance test.

### Alternative: connect clients directly to remote staging now

This gives an earlier end-to-end test, but requires account access, origin allowlists, and Firebase configuration that are not available. It risks creating external resources without approval and is not selected.

### Alternative: stop after API and migration tests

This avoids client setup but does not complete phase 9 or prove that the real Flutter/admin configuration reaches the Worker. It is not sufficient as the final acceptance path.

## Current client configuration facts

- Flutter reads `REMOTE_CONFIG_URL` at build time, then uses `apiBaseUrl` from the fetched configuration. Its default bootstrap URL and fallback API target are the current Render production endpoints.
- Flutter caches the last-good remote configuration in shared preferences. Staging must not reuse a production-target cache or silently fall back to production when a staging configuration is invalid.
- The admin panel's `build.mjs` requires `API_BASE_URL` and generates `runtime-config.js`; `index.html` loads this external script before `app.js`, preserving CSP compatibility.
- Android currently has one application ID and no declared staging flavor. A staging install must be distinguishable from production and use isolated app data/configuration.
- The committed remote config is marked `production` and points to Render. It remains unchanged by these phases.

## Phase 7: Community Feed verification

Run the three-account scenario against the migrated Feed API and the Flutter screen:

1. Synthetic student A creates a visible post.
2. B and C can see it, but do not inherit A's ownership, reaction, or saved state.
3. B reacts, bookmarks, comments, and reports; each state is attributed only to B.
4. C cannot delete A's post.
5. Admin moderation hides the post from feed, mine, and saved results.
6. Exercise A → signed out → B and A → B transitions in the persistent Feed widget.
7. Delay A's response until after logout/account switch; it must not overwrite B's state.
8. Re-login as A and verify A's state is restored from the server.

Use focused API and Flutter tests to separate server authorization/ownership failures from client caching or stale-response races. Add a behavior fix only after a failing reproduction identifies it. Do not change the existing global visibility or moderation contract.

## Phase 8: D1 validation and rollback

Use a disposable source snapshot and local/staging D1 namespace:

- Record source and target entity counts, stable identifiers, relationship checks, and photo counts/digests where applicable.
- Compare migrated fields needed by the selected routes and report only counts, missing/extra IDs, failed relationships, and digest mismatches. Do not emit names, emails, tokens, access codes, or row contents.
- Run the same import twice and prove it is idempotent.
- Exercise a failed/partial import and prove it can be safely retried or discarded without changing the source SQLite database.
- Verify a separate source backup using its checksum and SQLite integrity check, then restore it into a disposable location and compare the expected counts.
- For the local rollback rehearsal, run the existing Node API against a dedicated disposable `ELITE_DATA_DIR` populated only with synthetic fixtures. Never use its default data directory or Render's production endpoint as the staging fallback.
- Exercise the documented application rollback route from the non-production Worker target to that isolated Node fallback; verify reads and writes are routed consistently and that no dual-write is required.
- Preserve test evidence and data-manifest hashes, not student payloads.

The exact per-entity mapping and comparison rules depend on the phases 4–6 schema/export implementation. Do not declare this phase passed until those mappings exist and every migrated entity in scope has a comparison rule.

## Phase 9: Flutter and admin staging connection

- Build a separate Flutter staging variant that explicitly selects a staging `REMOTE_CONFIG_URL` and has a distinct Android application ID/app-data namespace. Reject a configuration whose declared environment does not match the build's expected environment; do not silently use the production fallback for a staging build.
- Build the admin panel with an explicit staging `API_BASE_URL`, generating its existing external `runtime-config.js`. Keep secrets out of the generated asset and preserve the CSP-compatible script arrangement.
- Keep staging config and test data isolated from production. Validate exact CORS origins, HTTPS, login/session behavior, and representative Feed/admin operations.
- Keep the existing Render production defaults and committed production remote config unchanged.
- Local client tests may be used for development, but phase 9's final acceptance requires a separately approved staging endpoint reachable by the clients. Do not claim remote end-to-end completion before that gate.

### Remote staging gate

Before any remote phase 9 setup, obtain explicit approval and the Cloudflare account/environment, exact allowed Flutter/admin/OAuth origins, and Firebase staging project/credentials. Store secrets outside source and client assets. If these are unavailable, complete only local verification and report remote staging as blocked; do not invent URLs or credentials.

## Verification gates

- Existing Node and Flutter suites pass, plus focused Feed and migration tests.
- Three-account API and Flutter tests pass, including delayed response and account switching.
- Repeated import produces identical counts and relationships with no duplicates.
- Backup restore and non-production rollback are demonstrated on disposable data.
- Flutter staging build selects only its staging config and cannot silently fall back to the production endpoint.
- Admin staging build embeds only the explicitly selected API origin and no private values.
- A remote staging smoke test is required to mark phase 9 complete; local builds alone do not satisfy it.
- Render, production SQLite, production remote config, and production Firebase remain untouched.

## Approval boundary

This document is a proposal. It does not authorize implementation, remote staging setup, deployment, or cutover. The phases 4–6 design and this phases 7–9 design must be approved before their implementation plans are executed.
