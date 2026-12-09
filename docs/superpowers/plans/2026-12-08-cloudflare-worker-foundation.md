# Cloudflare Worker Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a local Cloudflare Worker foundation that preserves the current health endpoint contract without deploying or binding production resources.

**Architecture:** Add a small ES-module Worker using the standard `fetch` handler, with no Hono until route growth justifies it. Keep `/api/health` compatible with the Render API and preserve its CORS and security headers using exact configured origins. Wrangler runs and dry-runs locally; no D1/R2 production resources are created in this increment.

**Tech Stack:** Node.js 22 ESM, Cloudflare Workers, Wrangler, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-cloudflare-target-design.md`

## Global Constraints

- “Worker code must use the standard Workers runtime.”
- “Existing `/api/*` routes remain compatible unless a migration task proves a versioned route is necessary.”
- “Cloudflare secrets and bindings are used for production credentials.”
- “Production cutover requires explicit approval.”
- “Do not enable paid resources or exceed a free plan as part of migration.”
- Do not deploy, create Cloudflare resources, change Render, or touch production data.
- Preserve unrelated existing worktree changes.

## Review Focus

- Method other than GET against `/api/health` — test that it returns a non-success status and JSON error.
- Query string on `/api/health` — test that the health route remains available.
- Allowed origin — test that the exact configured origin receives credentialed CORS headers.
- Unconfigured or wildcard origin — test that no permissive `Access-Control-Allow-Origin` is returned.
- Request with no Origin header — test that health remains accessible to native clients without adding CORS headers.
- OPTIONS from an unlisted origin — test that it returns 403 and never adds allow-origin headers.

---

### Task 1: Add a local Worker health slice

**Files:**
- Create: `worker/src/index.js`
- Create: `worker/test/index.test.js`
- Create: `worker/wrangler.jsonc`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: `env.CORS_ORIGINS` as a comma-separated list of exact allowed origins; `env.ENVIRONMENT` to distinguish local development from production.
- Produces: default Worker export with `fetch(request, env)` returning a Web `Response`; `GET /api/health` returns HTTP 200 and JSON `{ "ok": true }`.

- [ ] **Step 1: Write the failing Worker handler tests**

Add Node built-in tests with named cases:

1. `serves existing health payload for GET requests`: `GET /api/health` and `/api/health?probe=1` return status 200 and JSON `{ ok: true }`.
2. `rejects unsupported health methods`: `POST /api/health` returns 405 and `{ error: 'طريقة الطلب غير مدعومة.' }`.
3. `allows configured exact origins`: matching origin gets its exact `Access-Control-Allow-Origin`, credentials `true`, `Vary: Origin`, methods `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS`, headers `Authorization, Content-Type, Range, X-Elite-CSRF`, exposed headers `Accept-Ranges, Content-Range, Content-Length`, and max-age `600`.
4. `blocks unlisted preflight origins`: no allow-origin header and status 403.
5. `answers allowed preflight`: OPTIONS returns 204 with the configured CORS response headers.
6. `never reflects wildcard origins`: a `*` entry in `CORS_ORIGINS` does not produce `Access-Control-Allow-Origin: *`.
7. `supports native requests without Origin`: health succeeds and has no CORS allow-origin header.
8. `sets existing security headers on every response`: `Cache-Control: no-store`; CSP `default-src 'none'; frame-ancestors 'none'; base-uri 'none'`; COOP `same-origin`; CORP `same-origin`; Permissions-Policy `camera=(), microphone=(), geolocation=(), payment=()`; HSTS `max-age=31536000; includeSubDomains`; `X-Content-Type-Options: nosniff`; X-Frame-Options `DENY`; Referrer-Policy `no-referrer`.

- [ ] **Step 2: Run the tests and verify the expected assertion failure**

Run: `node --test worker/test/index.test.js`

Expected: tests fail because the expected Worker export/response contract is not implemented. Ensure the test runner reports assertion failures rather than an import or syntax error.

To keep the red result an assertion failure while the module is absent, dynamically import the expected Worker module in test setup, catch only `ERR_MODULE_NOT_FOUND`, then assert that the default export has a `fetch` function. Re-throw all other import errors.

- [ ] **Step 3: Implement the Worker handler**

Implement `worker/src/index.js` with the native `fetch` and `Response` APIs only. Match the current health payload `{ ok: true }`; preserve existing CORS origins, preflight behavior, and response security headers. Use exact origin matching; never reflect untrusted origins or accept `*`.

- [ ] **Step 4: Add Wrangler configuration**

Create `worker/wrangler.jsonc` with one Worker entry point, a fixed compatibility date, local development origin variables, and no D1/R2 bindings or credentials. Set `ENVIRONMENT` and the exact local origins `http://localhost:5173`, `http://127.0.0.1:5173`, and `https://localhost` for local development. Do not add a production environment block until resource identifiers and approval exist.

- [ ] **Step 5: Add local scripts and Wrangler**

Add a Wrangler development dependency and scripts:

- `worker:dev`: run Wrangler in local mode
- `worker:dry-run`: bundle the Worker without deploying
- `worker:test`: run `node --test worker/test/*.test.js`

Do not install packages until this plan is approved.

- [ ] **Step 6: Run targeted tests**

Run: `npm run worker:test`

Expected: all Worker tests pass.

- [ ] **Step 7: Validate Wrangler bundling without deployment**

Run: `npm run worker:dry-run`

Expected: Wrangler completes a dry-run bundle; it does not publish or create resources.

- [ ] **Step 8: Run the existing suite**

Run: `npm test`

Expected: all existing Node tests and Worker tests pass with no production code behavior changed.

- [ ] **Step 9: Commit the isolated foundation**

```bash
git add worker/src/index.js worker/test/index.test.js worker/wrangler.jsonc package.json package-lock.json
git commit -m "feat: add local Cloudflare Worker foundation" \
  -m "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

## Scope boundary

This plan does not implement D1 schema or repositories, R2 photo migration, auth/session migration, XLSX import, admin/student routes, Cloudflare account provisioning, staging deployment, or production cutover. Each requires a separate plan and test gate.

