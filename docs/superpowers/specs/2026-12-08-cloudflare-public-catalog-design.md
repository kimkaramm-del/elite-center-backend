# Cloudflare Public Catalog and News Design

## Intent

Continue the existing incremental Cloudflare migration by implementing the public catalog and news API routes in the Worker. Preserve the current API response and reaction behavior so local clients can be tested against D1 without changing production routing.

## Goals

- Implement `GET /api/catalog`, `GET /api/news`, and `POST /api/news/:id/reaction` in the Worker.
- Persist catalog, news, and news-reaction data in D1 and include it in the existing synthetic export/import comparison flow.
- Preserve the current response shapes, public news visibility, and student-owned reaction state.
- Keep Node/Render and the source SQLite database unchanged as fallback.

## Non-goals

- No remote Cloudflare resources, deployment, production writes, or cutover.
- No migration of admin catalog editing, teacher learning content, notification devices, rewards, attendance, or marks in this slice.
- No changes to the Flutter or admin clients.
- No migration or inspection of production records.

## Constraints

- Use the native Workers runtime and existing D1 bindings; do not add dependencies.
- Keep SQL parameterized and validate route identifiers before database access.
- News is public to read; only an active student session may toggle a reaction.
- Use synthetic fixtures for tests and migration checks.
- Preserve the current Node implementation and fallback behavior.

## Approaches

### Native Worker routes with D1 — selected

Implement a focused Worker route module, add ordered D1 tables for catalog data and reactions, and extend the deterministic source export/import/compare tools. This matches the target architecture and keeps the existing Node service available as rollback.

### Temporary Worker-to-Node bridge — not selected

Forward these requests to the legacy API while other routes remain unsupported. This adds a second runtime dependency and does not establish D1 behavior or data parity for the module.

### Production cutover — not viable

The Worker still returns `501` for other required API domains, and no isolated remote staging environment is configured. A cutover would break unsupported routes.

## Data and behavior

- Preserve nested grade/subject and news fields required by the existing API. Store stable entities as D1 rows and retain structured JSON only for nested fields whose existing shape is not relationally consumed in this slice, including any unmodeled catalog root or grade fields.
- Store news reactions by stable `subscription_id`, uniquely per news item and student, rather than by email.
- `GET /api/catalog` returns the catalog without `digitalCourses`.
- `GET /api/news` returns `{ items }`, adding `reactionCount` and `isLiked` per item; anonymous viewers receive `isLiked: false`.
- `POST /api/news/:id/reaction` toggles the authenticated student's reaction and returns `{ isLiked, reactionCount }`; invalid session, inactive subscription, and missing news retain explicit error responses.
- Export and import must be repeatable and include relationship checks for reaction ownership and news references. Existing reactions are keyed by source email, so export must resolve them to exactly one source subscription; unresolved or ambiguous owners must fail rather than be dropped or guessed.
- Increase the export bundle version to `2` because the required entity set and row mappings change; old incomplete version-1 bundles remain explicitly unsupported and can be regenerated from their source.

## Acceptance

- Focused Worker tests cover catalog shape, public news, anonymous and authenticated reaction state, toggling, invalid IDs, unknown news, and inactive sessions.
- Synthetic export/import comparison proves catalog/news fields and reactions survive repeated import without duplicates.
- Existing Node tests and Worker tests pass.
- No remote command, deploy, production data access, or client target change is part of this design.
