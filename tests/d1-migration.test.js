import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDirectory = resolve(projectDirectory, 'tests/fixtures/d1-source')
const fixtureSource = JSON.parse(readFileSync(join(fixtureDirectory, 'source.json'), 'utf8'))
const fixturePhoto = Buffer.from(readFileSync(join(fixtureDirectory, 'photo.png.base64'), 'utf8').trim(), 'base64')
const exporterPath = resolve(projectDirectory, 'scripts/export-d1-source.mjs')
const importerPath = resolve(projectDirectory, 'worker/src/db/import.js')
const comparatorPath = resolve(projectDirectory, 'scripts/compare-d1-source.mjs')
const importModule = await importModuleIfPresent(importerPath)
const entityKeyFields = {
  announcements: 'id',
  catalog_grades: 'id',
  catalog_settings: 'id',
  catalog_subjects: 'id',
  community_bookmarks: 'id',
  community_comments: 'id',
  community_posts: 'id',
  community_reactions: 'id',
  community_reports: 'id',
  firebase_student_links: 'firebase_uid',
  news_items: 'id',
  news_reactions: 'id',
  notifications: 'id',
  registration_requests: 'id',
  reward_adjustments: 'id',
  reward_assignments: 'id',
  reward_closed_months: 'month',
  reward_referral_codes: 'subscription_id',
  reward_referrals: 'id',
  reward_settings: 'id',
  reward_settings_history: 'id',
  reward_statements: 'id',
  reward_submissions: 'id',
  staff_accounts: 'id',
  student_photos: 'subscription_id',
  student_profiles: 'subscription_id',
  subscriptions: 'id',
  teacher_profiles: 'firebase_uid',
}

async function importModuleIfPresent(path) {
  try {
    return await import(path)
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return null
    throw error
  }
}

function createTemporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'elite-center-d1-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function createSourceDatabase(path, source = fixtureSource) {
  const database = new Database(path)
  database.exec(`
    CREATE TABLE app_data (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
  const insert = database.prepare('INSERT INTO app_data (key, value) VALUES (?, ?)')
  for (const [key, value] of Object.entries(source)) {
    insert.run(key, JSON.stringify(value))
  }
  database.close()
}

function applyAllMigrations(database) {
  const migrationDirectory = resolve(projectDirectory, 'worker/migrations')
  for (const name of readdirSync(migrationDirectory).filter((file) => file.endsWith('.sql')).sort()) {
    database.exec(readFileSync(join(migrationDirectory, name), 'utf8'))
  }
}

function runCli(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: projectDirectory,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
}

function exportFixture(t, directory, source = fixtureSource) {
  const inputPath = join(directory, 'source.sqlite')
  const photoDirectory = join(directory, 'photos')
  const outputPath = join(directory, 'export')
  mkdirSync(photoDirectory, { recursive: true })
  createSourceDatabase(inputPath, source)
  const sourceHashBefore = createHash('sha256').update(readFileSync(inputPath)).digest('hex')
  writeFileSync(
    join(photoDirectory, 'a'.repeat(64) + '.png'),
    fixturePhoto,
  )

  const result = runCli(exporterPath, [
    '--input',
    inputPath,
    '--output',
    outputPath,
    '--photos',
    photoDirectory,
  ])
  assert.equal(result.status, 0, result.stderr)
  return {
    output: outputPath,
    input: inputPath,
    sourceHashBefore,
    manifestPath: join(outputPath, 'manifest.json'),
    result,
  }
}

function readBundle(manifestPath) {
  const outputDirectory = dirname(manifestPath)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const entities = Object.fromEntries(
    Object.entries(manifest.entities).map(([name, entry]) => [
      name,
      JSON.parse(readFileSync(join(outputDirectory, entry.file), 'utf8')),
    ]),
  )
  const photos = manifest.photos.map((photo) => ({
    ...photo,
    bytes: readFileSync(join(outputDirectory, photo.file)),
  }))
  return { manifest, entities, photos }
}

function withoutPhotos(bundle) {
  const result = structuredClone(bundle)
  result.manifest.photos = []
  result.photos = []
  return result
}

test('exports only deterministic synthetic entities', (t) => {
  const directory = createTemporaryDirectory(t)
  const first = exportFixture(t, join(directory, 'first'))
  const second = exportFixture(t, join(directory, 'second'))
  const firstManifest = JSON.parse(readFileSync(first.manifestPath, 'utf8'))
  const secondManifest = JSON.parse(readFileSync(second.manifestPath, 'utf8'))

  assert.deepEqual(firstManifest, secondManifest)
  assert.deepEqual(
    readdirSync(join(first.output, 'entities')).sort(),
    Object.keys(firstManifest.entities).map((name) => `${name}.json`).sort(),
  )
  assert.equal(firstManifest.photos.length, 1)
  assert.equal(
    createHash('sha256').update(readFileSync(first.input)).digest('hex'),
    first.sourceHashBefore,
  )
  assert.equal(firstManifest.entities.student_sessions, undefined)
  assert.equal(firstManifest.entities.notification_devices, undefined)

  for (const entry of Object.values(firstManifest.entities)) {
    assert.deepEqual(
      readFileSync(join(first.output, entry.file)),
      readFileSync(join(second.output, entry.file)),
    )
  }
})

test('exports catalog, news, and student reactions as deterministic D1 entities', (t) => {
  const source = structuredClone(fixtureSource)
  source.subscriptions.codes.push({
    ...source.subscriptions.codes[0],
    id: 'synthetic-subscription-b',
    requestId: null,
    email: 'student-b@example.test',
    studentName: 'Synthetic Student B',
  })
  source.catalog = {
    settings: { registrationOpen: true, studyTips: ['Synthetic tip'] },
    grades: [
      {
        id: 1,
        name: 'Grade One',
        title: 'Grade One Title',
        stage: 'Middle School',
        schedule: [{ day: 'Sunday', time: '10:00' }],
        legacyLabel: 'Preserved grade field',
        subjects: [{
          id: 'science',
          name: 'Synthetic Science',
          teachers: ['Teacher One'],
          price: 20,
          currency: '$',
          legacySubjectField: true,
        }],
      },
      {
        id: 2,
        name: 'Grade Two',
        title: 'Grade Two Title',
        stage: 'High School',
        subjects: [{
          id: 'math',
          name: 'Synthetic Mathematics',
          teachers: [],
          price: 25,
          currency: '$',
        }],
      },
    ],
    news: [
      { id: 'news-one', title: 'Synthetic News One', summary: 'Short summary', link: '' },
      { id: 'news-two', title: 'Synthetic News Two', description: 'Full description' },
    ],
    digitalCourses: [{ id: 'legacy-course', title: 'Must not be exported' }],
    legacyRootField: { retained: true },
  }
  source.newsReactions = {
    reactions: {
      'news-one': ['student-a@example.test', 'student-b@example.test'],
    },
  }
  source.rewards = {
    settings: { cash: { attendance: 10, homework: 20, results: 30, referral: 40 },
      points: { attendance: 1, homework: 2, results: 3, referral: 4 }, cap: 1500,
      maxExcusedAbsences: 1 },
    settingsConfigured: true,
    settingsHistory: [{ effectiveAt: '2026-01-02T00:00:00.000Z', points: { attendance: 1 },
      cash: { attendance: 10 }, changedBy: 'synthetic-admin', reason: 'Synthetic test' }],
    assignments: [{ id: 'synthetic-reward-assignment', gradeId: 1, gradeTitle: 'Grade One Title',
      subjectId: 'science', subject: 'Synthetic Science', title: 'Synthetic homework',
      dueAt: '2026-01-10T23:59:59.999Z', status: 'published', createdAt: '2026-01-02T00:00:00.000Z' }],
    submissions: [{ id: 'synthetic-reward-submission', assignmentId: 'synthetic-reward-assignment',
      subscriptionId: 'synthetic-subscription-a', text: 'Submitted', submittedAt: '2026-01-09T12:00:00.000Z',
      status: 'approved', reviewedAt: '2026-01-10T10:00:00.000Z', reviewedBy: 'synthetic-admin', reviewReason: '' }],
    referralCodes: [{ subscriptionId: 'synthetic-subscription-a', code: 'SYNTHETIC1',
      createdAt: '2026-01-02T00:00:00.000Z' }],
    referrals: [{ id: 'synthetic-referral', referrerSubscriptionId: 'synthetic-subscription-a',
      referredSubscriptionId: 'synthetic-subscription-b', referralCode: 'SYNTHETIC1', status: 'confirmed',
      firstPaymentAt: '2026-01-05T00:00:00.000Z', createdAt: '2026-01-04T00:00:00.000Z', createdBy: 'synthetic-admin' }],
    adjustments: [{ id: 'synthetic-adjustment', subscriptionId: 'synthetic-subscription-a', month: '2026-01',
      currency: 'points', amount: 5, createdAt: '2026-01-11T00:00:00.000Z', reason: 'Synthetic adjustment' }],
    statements: [{ id: 'synthetic-statement', subscriptionId: 'synthetic-subscription-a', month: '2026-01',
      amount: 100, status: 'review', reviewUntil: '2026-01-20T00:00:00.000Z' }],
    closedMonths: ['2025-12'],
  }

  const exported = exportFixture(t, createTemporaryDirectory(t), source)
  const { manifest, entities } = readBundle(exported.manifestPath)
  const expectedEntities = [
    'announcements',
    'catalog_grades',
    'catalog_settings',
    'catalog_subjects',
    'community_bookmarks',
    'community_comments',
    'community_posts',
    'community_reactions',
    'community_reports',
    'firebase_student_links',
    'news_items',
    'news_reactions',
    'notifications',
    'registration_requests',
    'reward_adjustments',
    'reward_assignments',
    'reward_closed_months',
    'reward_referral_codes',
    'reward_referrals',
    'reward_settings',
    'reward_settings_history',
    'reward_statements',
    'reward_submissions',
    'staff_accounts',
    'student_photos',
    'student_profiles',
    'subscriptions',
    'teacher_profiles',
  ]

  assert.deepEqual(Object.keys(manifest.entities).sort(), expectedEntities.sort())
  assert.equal(entities.catalog_grades.length, 2)
  assert.deepEqual(JSON.parse(entities.catalog_grades[0].schedule_json), [
    { day: 'Sunday', time: '10:00' },
  ])
  assert.deepEqual(JSON.parse(entities.catalog_grades[0].extra_json), {
    legacyLabel: 'Preserved grade field',
  })
  assert.equal(entities.catalog_subjects.length, 2)
  assert.deepEqual(JSON.parse(entities.catalog_subjects[0].teachers_json), ['Teacher One'])
  assert.deepEqual(JSON.parse(entities.catalog_subjects[0].extra_json), {
    legacySubjectField: true,
  })
  assert.deepEqual(JSON.parse(entities.catalog_settings[0].settings_json), source.catalog.settings)
  assert.equal(entities.reward_settings[0].settings_configured, 1)
  assert.deepEqual(JSON.parse(entities.reward_settings[0].settings_json), source.rewards.settings)
  assert.equal(entities.reward_assignments[0].id, 'synthetic-reward-assignment')
  assert.equal(entities.reward_submissions[0].subscription_id, 'synthetic-subscription-a')
  assert.equal(entities.reward_referral_codes[0].code, 'SYNTHETIC1')
  assert.equal(entities.reward_referrals[0].referred_subscription_id, 'synthetic-subscription-b')
  assert.equal(entities.reward_adjustments[0].amount, 5)
  assert.equal(entities.reward_statements[0].status, 'review')
  assert.equal(entities.reward_closed_months[0].month, '2025-12')
  assert.deepEqual(JSON.parse(entities.catalog_settings[0].root_json), {
    legacyRootField: { retained: true },
  })
  assert.deepEqual(
    entities.news_items.map((item) => JSON.parse(item.item_json)),
    source.catalog.news,
  )
  assert.deepEqual(
    entities.news_reactions
      .map(({ news_id, subscription_id }) => `${news_id}:${subscription_id}`)
      .sort(),
    ['news-one:synthetic-subscription-a', 'news-one:synthetic-subscription-b'],
  )
  assert.equal(entities.news_reactions.every((reaction) => !('email' in reaction)), true)
})

test('does not include row contents in output', (t) => {
  const directory = createTemporaryDirectory(t)
  const { result } = exportFixture(t, directory)
  const output = `${result.stdout}\n${result.stderr}`

  assert.match(output, /export/i)
  assert.equal(output.includes('student-a@example.test'), false)
  assert.equal(output.includes('synthetic-session-token'), false)
  assert.equal(output.includes('synthetic-push-token'), false)
  assert.equal(output.includes('synthetic-unrelated-sentinel'), false)
})

test('exports teacher feed owners with the Firebase UID used by Worker sessions', (t) => {
  const source = structuredClone(fixtureSource)
  source.community.bookmarks.push({
    subscriptionId: 'teacher:synthetic-teacher-uid',
    postId: 'synthetic-post-a',
    createdAt: '2026-01-02T00:00:00.000Z',
  })
  source.community.reports.push({
    id: 'synthetic-teacher-report',
    postId: 'synthetic-post-a',
    subscriptionId: 'teacher:synthetic-teacher-uid',
    reason: 'Synthetic teacher report',
    createdAt: '2026-01-02T00:00:00.000Z',
    resolvedAt: null,
  })
  const exported = exportFixture(t, createTemporaryDirectory(t), source)
  const { entities } = readBundle(exported.manifestPath)
  const teacherPost = entities.community_posts.find((post) => post.author_type === 'teacher')
  const teacherReaction = entities.community_reactions.find((reaction) => reaction.owner_type === 'teacher')
  const teacherBookmark = entities.community_bookmarks.find((bookmark) => bookmark.owner_type === 'teacher')
  const teacherReport = entities.community_reports.find((report) => report.owner_type === 'teacher')

  assert.equal(teacherPost.author_id, 'synthetic-teacher-uid')
  assert.equal(teacherReaction.owner_id, 'synthetic-teacher-uid')
  assert.equal(teacherBookmark.owner_id, 'synthetic-teacher-uid')
  assert.equal(teacherReport.owner_id, 'synthetic-teacher-uid')
})

test('rejects profile photo symlinks outside the supplied photo directory', (t) => {
  const directory = createTemporaryDirectory(t)
  const inputPath = join(directory, 'source.sqlite')
  const photoDirectory = join(directory, 'photos')
  const outputPath = join(directory, 'export')
  const filename = 'a'.repeat(64) + '.png'
  const externalPhoto = join(directory, filename)
  mkdirSync(photoDirectory)
  createSourceDatabase(inputPath)
  writeFileSync(externalPhoto, fixturePhoto)
  symlinkSync(externalPhoto, join(photoDirectory, filename))

  const result = runCli(exporterPath, [
    '--input',
    inputPath,
    '--output',
    outputPath,
    '--photos',
    photoDirectory,
  ])

  assert.equal(result.status, 1)
  assert.match(result.stderr, /outside the supplied photo directory/i)
  assert.equal(readdirSync(directory).includes('export'), false)
})

test('imports the same manifest without duplicates', async (t) => {
  assert.ok(importModule, 'D1 importer is not implemented')
  const directory = createTemporaryDirectory(t)
  const exported = exportFixture(t, directory)
  const { manifestPath } = exported
  const bundle = withoutPhotos(readBundle(manifestPath))
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  applyAllMigrations(database)
  try {
    const incompleteBundle = structuredClone(bundle)
    delete incompleteBundle.entities.announcements
    delete incompleteBundle.manifest.entities.announcements
    await assert.rejects(
      importModule.importD1Bundle(createD1Adapter(database), incompleteBundle),
      /incomplete or unsupported/,
    )
    await assert.rejects(
      importModule.importD1Bundle(createD1Adapter(database, { failOnBatch: 3 }), bundle),
      /simulated transient failure/,
    )
    const d1 = createD1Adapter(database)
    const first = await importModule.importD1Bundle(d1, bundle)
    const second = await importModule.importD1Bundle(d1, bundle)

    assert.equal(first.importedRecords, second.importedRecords)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM community_posts').get().count, 2)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM community_comments').get().count, 1)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM community_reactions').get().count, 2)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM community_bookmarks').get().count, 1)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM student_photos').get().count, 0)
    assert.deepEqual(database.pragma('foreign_key_check'), [])
    for (const [name, records] of Object.entries(bundle.entities)) {
      if (name === 'student_photos') continue
      const key = entityKeyFields[name]
      const imported = database.prepare(
        `SELECT * FROM "${name}" ORDER BY "${key}"`,
      ).all()
      const mappedRecords = records.map((record) => Object.fromEntries(
        database.pragma(`table_info("${name}")`).map((columnInfo) => {
          const value = record[columnInfo.name] ?? null
          return [
            columnInfo.name,
            columnInfo.type === 'INTEGER' && value !== null ? Number(value) : value,
          ]
        }),
      ))
      assert.deepEqual(imported, mappedRecords, `Imported ${name} rows match the source export`)
    }
    assert.equal(
      createHash('sha256').update(readFileSync(exported.input)).digest('hex'),
      exported.sourceHashBefore,
    )
  } finally {
    database.close()
  }
})

test('imports version 2 manifests without reward entities into the current schema', async (t) => {
  assert.ok(importModule, 'D1 importer is not implemented')
  const exported = exportFixture(t, createTemporaryDirectory(t))
  const bundle = withoutPhotos(readBundle(exported.manifestPath))
  const rewardEntities = Object.keys(bundle.entities).filter((name) => name.startsWith('reward_'))
  for (const name of rewardEntities) {
    delete bundle.entities[name]
    delete bundle.manifest.entities[name]
  }
  bundle.manifest.version = 2

  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  applyAllMigrations(database)
  try {
    await importModule.importD1Bundle(createD1Adapter(database), bundle)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subscriptions').get().count, 1)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM reward_settings').get().count, 0)
    assert.deepEqual(database.pragma('foreign_key_check'), [])
  } finally {
    database.close()
  }
})

test('rejects photo-bearing D1 imports before writing entities', async (t) => {
  assert.ok(importModule, 'D1 importer is not implemented')
  const directory = createTemporaryDirectory(t)
  const exported = exportFixture(t, directory)
  const bundle = readBundle(exported.manifestPath)
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  database.exec(readFileSync(
    resolve(projectDirectory, 'worker/migrations/0001_auth_feed.sql'),
    'utf8',
  ))
  database.exec(readFileSync(
    resolve(projectDirectory, 'worker/migrations/0002_catalog_news.sql'),
    'utf8',
  ))
  const d1 = createD1Adapter(database)
  let batchCalls = 0
  const originalBatch = d1.batch.bind(d1)
  d1.batch = async (statements) => {
    batchCalls += 1
    return originalBatch(statements)
  }

  try {
    await assert.rejects(
      importModule.importD1Bundle(d1, bundle),
      /profile photo imports are deferred/i,
    )
    assert.equal(batchCalls, 0)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subscriptions').get().count, 0)
  } finally {
    database.close()
  }
})

test('rejects local photo imports before decoding their payloads', async (t) => {
  const directory = createTemporaryDirectory(t)
  const database = new Database(join(directory, 'd1.sqlite'))
  database.exec(readFileSync(
    resolve(projectDirectory, 'worker/migrations/0001_auth_feed.sql'),
    'utf8',
  ))
  const d1 = createD1Adapter(database)
  let batchCalls = 0
  const originalBatch = d1.batch.bind(d1)
  d1.batch = async (statements) => {
    batchCalls += 1
    return originalBatch(statements)
  }

  try {
    const response = await worker.fetch(
      new Request('http://127.0.0.1/__local/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ photos: [{ bytes_base64: 'not-base64' }] }),
      }),
      { ENVIRONMENT: 'local', DB: d1 },
    )
    const result = await response.json()

    assert.equal(response.status, 400)
    assert.match(result.error, /profile photo imports are deferred/i)
    assert.equal(batchCalls, 0)
  } finally {
    database.close()
  }
})

test('reports broken relationships without PII', (t) => {
  const directory = createTemporaryDirectory(t)
  const brokenSource = structuredClone(fixtureSource)
  brokenSource.firebaseStudentLinks.users['synthetic-firebase-uid'].subscriptionId =
    'synthetic-missing-subscription'
  const source = exportFixture(t, join(directory, 'source'), brokenSource)
  const target = exportFixture(t, join(directory, 'target'), fixtureSource)
  const result = runCli(comparatorPath, [
    '--source',
    source.manifestPath,
    '--target',
    target.manifestPath,
  ])

  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.ok(report.relationshipFailures.total > 0)
  assert.equal(result.stdout.includes('student-a@example.test'), false)
  assert.equal(result.stdout.includes('synthetic-firebase-uid'), false)
  assert.equal(result.stdout.includes('synthetic-missing-subscription'), false)
})

test('reports duplicate subscription request relationships before import', (t) => {
  const directory = createTemporaryDirectory(t)
  const exported = exportFixture(t, directory)
  const { entities } = readBundle(exported.manifestPath)
  entities.subscriptions.push({
    ...entities.subscriptions[0],
    id: 'synthetic-duplicate-subscription',
  })

  const failures = importModule.findRelationshipFailures(entities)

  assert.ok(failures.some((failure) =>
    failure.entity === 'subscriptions' && failure.relationship === 'request_id_unique',
  ))
})

function createD1Adapter(database, { failOnBatch = null } = {}) {
  let batchCount = 0
  return {
    prepare(query) {
      return {
        bind(...values) {
          return { query, values }
        },
      }
    },
    async batch(statements) {
      batchCount += 1
      if (batchCount === failOnBatch) throw new Error('simulated transient failure')
      const execute = database.transaction(() => statements.map(({ query, values }) =>
        database.prepare(query).run(...values),
      ))
      return execute()
    },
  }
}

test('imports repeated subject IDs and news reactions twice without duplicates', async (t) => {
  const source = structuredClone(fixtureSource)
  const grade = (id) => ({
    id, name: `Grade ${id}`, title: `Grade ${id}`, stage: 'Synthetic',
    subjects: [{ id: 'ar', name: 'Arabic', teachers: [], price: 20, currency: '$' }],
  })
  source.catalog = { settings: {}, grades: [grade(8), grade(9)], news: [{ id: 'news-one', title: 'News' }] }
  source.newsReactions = { reactions: { 'news-one': ['student-a@example.test'] } }
  const exported = exportFixture(t, createTemporaryDirectory(t), source)
  const bundle = withoutPhotos(readBundle(exported.manifestPath))

  const database = new Database(':memory:')
  t.after(() => database.close())
  database.pragma('foreign_keys = ON')
  applyAllMigrations(database)
  const adapter = {
    prepare: (sql) => ({ bind: (...values) => ({ run: () => database.prepare(sql).run(...values) }) }),
    batch: async (statements) => database.transaction(() => statements.map((item) => item.run()))(),
  }
  await importModule.importD1Bundle(adapter, bundle)
  await importModule.importD1Bundle(adapter, bundle)

  const count = (table) => database.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total
  assert.equal(count('catalog_subjects'), 2)
  assert.equal(count('news_reactions'), 1)
  assert.deepEqual(database.pragma('foreign_key_check'), [])
})
