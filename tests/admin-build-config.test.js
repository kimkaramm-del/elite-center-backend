import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  createRuntimeConfigScript,
  resolveAdminBuildConfig,
} from '../admin-panel/build-config.js'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('requires a non-production API origin for staging builds', () => {
  assert.throws(
    () => resolveAdminBuildConfig({
      APP_ENV: 'staging',
      API_BASE_URL: 'https://elite-center-backend.onrender.com',
    }),
    /must not target the production API/i,
  )

  assert.deepEqual(
    resolveAdminBuildConfig({
      APP_ENV: 'staging',
      API_BASE_URL: 'http://127.0.0.1:8787/path',
    }),
    {
      environment: 'staging',
      apiBaseUrl: 'http://127.0.0.1:8787',
    },
  )
})

test('generates only the external public runtime API origin', () => {
  const config = resolveAdminBuildConfig({
    APP_ENV: 'staging',
    API_BASE_URL: 'http://localhost:8787',
    ADMIN_ACCESS_CODE: 'synthetic-private-value',
    FIREBASE_SERVICE_ACCOUNT_JSON: '{"private_key":"synthetic-private-value"}',
  })
  const script = createRuntimeConfigScript(config)

  assert.equal(
    script,
    'window.ELITE_ADMIN_CONFIG = Object.freeze({"apiBaseUrl":"http://localhost:8787"});\n',
  )
  assert.equal(script.includes('synthetic-private-value'), false)
  assert.equal(script.includes('FIREBASE_SERVICE_ACCOUNT_JSON'), false)
})

test('preserves production build validation and requires the API origin', () => {
  assert.throws(
    () => resolveAdminBuildConfig({ APP_ENV: 'staging' }),
    /API_BASE_URL must be set/i,
  )
  assert.throws(
    () => resolveAdminBuildConfig({
      APP_ENV: 'staging',
      API_BASE_URL: 'http://api.example.test',
    }),
    /must use HTTPS/i,
  )
  assert.equal(
    resolveAdminBuildConfig({
      API_BASE_URL: 'https://elite-center-backend.onrender.com',
    }).environment,
    'production',
  )
})

test('builds the staging panel into isolated output without private values', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'elite-admin-build-'))
  const panelDirectory = join(directory, 'admin-panel')
  const outputDirectory = join(panelDirectory, 'dist')
  mkdirSync(panelDirectory)
  for (const file of [
    'app.js',
    'build-config.js',
    'build.mjs',
    'index.html',
    'navigation.css',
    'styles.css',
  ]) {
    copyFileSync(
      resolve(projectDirectory, 'admin-panel', file),
      join(panelDirectory, file),
    )
  }
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const result = spawnSync(process.execPath, [join(panelDirectory, 'build.mjs')], {
    cwd: panelDirectory,
    encoding: 'utf8',
    env: {
      ...process.env,
      APP_ENV: 'staging',
      API_BASE_URL: 'http://127.0.0.1:8787',
      ADMIN_ACCESS_CODE: 'synthetic-admin-secret',
      FIREBASE_SERVICE_ACCOUNT_JSON: '{"private_key":"synthetic-private-key"}',
    },
  })

  assert.equal(result.status, 0, result.stderr)
  const assets = readdirSync(outputDirectory).sort()
  assert.deepEqual(assets, [
    'app.js',
    'index.html',
    'navigation.css',
    'runtime-config.js',
    'styles.css',
  ])
  const runtimeConfig = readFileSync(join(outputDirectory, 'runtime-config.js'), 'utf8')
  assert.equal(
    runtimeConfig,
    'window.ELITE_ADMIN_CONFIG = Object.freeze({"apiBaseUrl":"http://127.0.0.1:8787"});\n',
  )
  assert.equal(runtimeConfig.includes('synthetic-admin-secret'), false)
  assert.equal(runtimeConfig.includes('synthetic-private-key'), false)
  const indexHtml = readFileSync(join(outputDirectory, 'index.html'), 'utf8')
  assert.match(indexHtml, /connect-src 'self' http:\/\/127\.0\.0\.1:8787/)
  assert.doesNotMatch(indexHtml, /connect-src[^;]*https:/)
})
