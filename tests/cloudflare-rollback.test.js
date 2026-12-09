import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { importD1Bundle } from '../worker/src/db/import.js'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDirectory = resolve(projectDirectory, 'tests/fixtures/d1-source')
const fixtureSource = JSON.parse(readFileSync(join(fixtureDirectory, 'source.json'), 'utf8'))
const fixturePhoto = Buffer.from(
  readFileSync(join(fixtureDirectory, 'photo.png.base64'), 'utf8').trim(),
  'base64',
)
const apiPath = resolve(projectDirectory, 'server/api.js')

function createTemporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'elite-center-rollback-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function exportSyntheticBundle(directory) {
  const sourcePath = join(directory, 'source.sqlite')
  const photoDirectory = join(directory, 'photos')
  const outputDirectory = join(directory, 'export')
  mkdirSync(photoDirectory)
  writeFileSync(join(photoDirectory, `${'a'.repeat(64)}.png`), fixturePhoto)

  const source = new Database(sourcePath)
  source.exec(`
    CREATE TABLE app_data (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  const insert = source.prepare('INSERT INTO app_data (key, value) VALUES (?, ?)')
  for (const [key, value] of Object.entries(fixtureSource)) {
    insert.run(key, JSON.stringify(value))
  }
  source.close()

  const result = spawnSync(process.execPath, [
    resolve(projectDirectory, 'scripts/export-d1-source.mjs'),
    '--input',
    sourcePath,
    '--output',
    outputDirectory,
    '--photos',
    photoDirectory,
  ], {
    cwd: projectDirectory,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)

  const manifest = JSON.parse(readFileSync(join(outputDirectory, 'manifest.json'), 'utf8'))
  const entities = Object.fromEntries(
    Object.entries(manifest.entities).map(([name, entry]) => [
      name,
      JSON.parse(readFileSync(join(outputDirectory, entry.file), 'utf8')),
    ]),
  )
  return {
    manifest: { ...manifest, photos: [] },
    entities,
    photos: [],
  }
}

function createD1Adapter(database) {
  return {
    prepare(query) {
      return {
        bind(...values) {
          return { query, values }
        },
      }
    },
    async batch(statements) {
      const execute = database.transaction(() => statements.map(({ query, values }) =>
        database.prepare(query).run(...values),
      ))
      return execute()
    },
  }
}

async function findAvailablePort() {
  const server = createServer()
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const { port } = server.address()
  await new Promise((resolveClose, reject) => {
    server.close((error) => error ? reject(error) : resolveClose())
  })
  return port
}

function startFallbackApi(dataDirectory, port) {
  return spawn(process.execPath, [apiPath], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      PORT: String(port),
      API_HOST: '127.0.0.1',
      ELITE_DATA_DIR: dataDirectory,
      ELITE_SKIP_DOTENV: 'true',
      FIREBASE_PROJECT_ID: '',
      FIREBASE_SERVICE_ACCOUNT_JSON: '',
    },
    stdio: 'ignore',
  })
}

async function waitForFallbackApi(serverProcess, baseUrl) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) {
      throw new Error(`Fallback API exited with code ${serverProcess.exitCode}.`)
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      assert.equal(response.status, 200)
      return
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
    }
  }
  throw new Error('Fallback API did not become ready in time.')
}

async function stopFallbackApi(serverProcess) {
  if (!serverProcess || serverProcess.exitCode !== null) return
  const exit = once(serverProcess, 'exit')
  serverProcess.kill()
  await exit
}

function applyAllMigrations(database) {
  const migrationDirectory = resolve(projectDirectory, 'worker/migrations')
  for (const name of readdirSync(migrationDirectory).filter((file) => file.endsWith('.sql')).sort()) {
    database.exec(readFileSync(join(migrationDirectory, name), 'utf8'))
  }
}

test('backs up and restores the synthetic imported D1 dataset', async (t) => {
  const directory = createTemporaryDirectory(t)
  const bundle = exportSyntheticBundle(directory)
  const database = new Database(join(directory, 'd1.sqlite'))
  database.pragma('foreign_keys = ON')
  applyAllMigrations(database)
  try {
    await importD1Bundle(createD1Adapter(database), bundle)
    const backupPath = join(directory, 'd1-backup.sqlite')
    await database.backup(backupPath)
    database.close()

    const backupHash = createHash('sha256').update(readFileSync(backupPath)).digest('hex')
    const restoredPath = join(directory, 'd1-restored.sqlite')
    copyFileSync(backupPath, restoredPath)
    assert.equal(
      createHash('sha256').update(readFileSync(restoredPath)).digest('hex'),
      backupHash,
    )

    const restored = new Database(restoredPath, { readonly: true })
    try {
      assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok')
      for (const [name, records] of Object.entries(bundle.entities)) {
        if (name === 'student_photos') continue
        assert.equal(
          restored.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get().count,
          records.length,
          `Restored ${name} row count`,
        )
      }
      assert.equal(
        restored.prepare('SELECT COUNT(*) AS count FROM student_photos').get().count,
        bundle.photos.length,
        'Restored student photo row count',
      )
    } finally {
      restored.close()
    }
  } finally {
    if (database.open) database.close()
  }
})

test('runs the Node fallback Feed against isolated synthetic data', async (t) => {
  const dataDirectory = createTemporaryDirectory(t)
  const code = 'ELITE-SYNTHETIC-CODE'
  const email = 'fallback-student@example.test'
  writeFileSync(join(dataDirectory, 'catalog.json'), JSON.stringify({
    grades: [{ id: 1, title: 'Synthetic Grade', subjects: [] }],
    news: [],
    digitalCourses: [],
    settings: { registrationOpen: true },
  }))
  writeFileSync(join(dataDirectory, 'requests.json'), '[]')
  writeFileSync(join(dataDirectory, 'subscriptions.json'), JSON.stringify({
    codes: [{
      code,
      email,
      studentName: 'Synthetic Fallback Student',
      phone: '0000000000',
      grade: 'Synthetic Grade',
      active: true,
    }],
  }))
  writeFileSync(join(dataDirectory, 'student-profiles.json'), JSON.stringify({ profiles: {} }))

  const port = await findAvailablePort()
  const baseUrl = `http://127.0.0.1:${port}`
  let serverProcess = startFallbackApi(dataDirectory, port)
  t.after(async () => {
    await stopFallbackApi(serverProcess)
  })
  await waitForFallbackApi(serverProcess, baseUrl)

  const login = await fetch(`${baseUrl}/api/verify-code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, code }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie?.startsWith('elite_student_session='))
  const authorization = { cookie }
  const mutationHeaders = {
    ...authorization,
    origin: 'http://127.0.0.1',
    'sec-fetch-site': 'same-origin',
    'X-Elite-CSRF': '1',
    'content-type': 'application/json',
  }
  const initialFeed = await fetch(`${baseUrl}/api/community/posts`, { headers: authorization })
  assert.equal(initialFeed.status, 200)
  assert.deepEqual((await initialFeed.json()).items, [])

  const created = await fetch(`${baseUrl}/api/community/posts`, {
    method: 'POST',
    headers: mutationHeaders,
    body: JSON.stringify({ text: 'Synthetic rollback Feed post' }),
  })
  assert.equal(created.status, 201)
  const postId = (await created.json()).item.id

  await stopFallbackApi(serverProcess)
  serverProcess = startFallbackApi(dataDirectory, port)
  await waitForFallbackApi(serverProcess, baseUrl)
  const restoredFeed = await fetch(`${baseUrl}/api/community/posts`, { headers: authorization })
  assert.equal(restoredFeed.status, 200)
  const restoredPost = (await restoredFeed.json()).items[0]
  assert.equal(restoredPost.id, postId)
  assert.equal(restoredPost.text, 'Synthetic rollback Feed post')

  const persistedDatabase = new Database(join(dataDirectory, 'elite-center.sqlite'), { readonly: true })
  try {
    const stored = JSON.parse(persistedDatabase.prepare(
      'SELECT value FROM app_data WHERE key = ?',
    ).get('community').value)
    assert.equal(stored.posts[0].id, postId)
  } finally {
    persistedDatabase.close()
  }
})
