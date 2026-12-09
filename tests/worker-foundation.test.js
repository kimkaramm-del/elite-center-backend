import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const workerEntry = resolve(projectDirectory, 'worker/src/index.js')
const wranglerConfig = readFileSync(resolve(projectDirectory, 'worker/wrangler.jsonc'), 'utf8')
const worker = existsSync(workerEntry) ? await import('../worker/src/index.js') : null

test('serves health with security headers', async () => {
  assert.ok(worker, 'Worker entrypoint is not implemented')
  const response = await worker.default.fetch(
    new Request('https://worker.example.test/api/health'),
    {},
    {},
  )

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
})

test('allows only configured origins', async () => {
  assert.ok(worker, 'Worker entrypoint is not implemented')
  const env = { CORS_ORIGINS: 'https://admin.example.test,https://app.example.test' }
  const allowed = await worker.default.fetch(
    new Request('https://worker.example.test/api/health', {
      headers: { origin: 'https://admin.example.test' },
    }),
    env,
    {},
  )
  const rejected = await worker.default.fetch(
    new Request('https://worker.example.test/api/health', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://admin.example.test.attacker.test',
        'access-control-request-method': 'POST',
      },
    }),
    env,
    {},
  )

  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://admin.example.test')
  assert.equal(allowed.headers.get('vary'), 'Origin')
  assert.equal(rejected.status, 403)
  assert.equal(rejected.headers.get('access-control-allow-origin'), null)
})

test('returns CORS preflight methods and headers for allowed origins', async () => {
  assert.ok(worker, 'Worker entrypoint is not implemented')
  const response = await worker.default.fetch(
    new Request('https://worker.example.test/api/session', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://admin.example.test',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,x-elite-csrf',
      },
    }),
    { CORS_ORIGINS: 'https://admin.example.test' },
    {},
  )

  assert.equal(response.status, 204)
  assert.match(response.headers.get('access-control-allow-methods'), /POST/)
  assert.match(response.headers.get('access-control-allow-headers'), /X-Elite-CSRF/i)
})

test('returns explicit 501 for unmigrated routes', async () => {
  assert.ok(worker, 'Worker entrypoint is not implemented')
  const response = await worker.default.fetch(
    new Request('https://worker.example.test/api/admin/catalog'),
    {},
    {},
  )

  assert.equal(response.status, 501)
  assert.deepEqual(await response.json(), { error: 'Route not implemented.' })
})

test('configures local D1 without an R2 binding', () => {
  assert.match(wranglerConfig, /"binding"\s*:\s*"DB"/)
  assert.doesNotMatch(wranglerConfig, /"r2_buckets"\s*:/)
})

test('serves synthetic client config only in the local environment', async () => {
  assert.ok(worker, 'Worker entrypoint is not implemented')
  const response = await worker.default.fetch(
    new Request('http://127.0.0.1:8787/config.json', {
      headers: { origin: 'http://localhost:5173' },
    }),
    {
      ENVIRONMENT: 'local',
      API_BASE_URL: 'http://127.0.0.1:8787',
      CORS_ORIGINS: 'http://localhost:5173',
    },
    {},
  )

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), {
    configVersion: 1,
    environment: 'staging',
    apiBaseUrl: 'http://127.0.0.1:8787',
    firebase: {},
    google: {},
    features: {
      studentLogin: true,
      teacherLogin: true,
      notifications: true,
    },
    cachePolicy: {
      ttlSeconds: 300,
      maxStaleSeconds: 2592000,
    },
    maintenanceMode: false,
  })

  const remote = await worker.default.fetch(
    new Request('https://worker.example.test/config.json'),
    {
      ENVIRONMENT: 'local',
      API_BASE_URL: 'http://127.0.0.1:8787',
    },
    {},
  )
  assert.equal(remote.status, 404)
})
