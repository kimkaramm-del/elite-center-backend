import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const migrationPath = resolve(projectDirectory, 'worker/migrations/0001_auth_feed.sql')
const migrationSql = existsSync(migrationPath) ? readFileSync(migrationPath, 'utf8') : null
const catalogMigrationPath = resolve(projectDirectory, 'worker/migrations/0002_catalog_news.sql')
const catalogMigrationSql = existsSync(catalogMigrationPath)
  ? readFileSync(catalogMigrationPath, 'utf8')
  : null

test('applies the core D1 migration repeatedly', () => {
  assert.ok(migrationSql, 'Core D1 migration is not implemented')
  const database = new Database(':memory:')

  try {
    database.exec(migrationSql)
    database.exec(migrationSql)

    const tables = database
      .prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `)
      .all()
      .map(({ name }) => name)

    assert.deepEqual(tables, [
      'admin_sessions',
      'announcements',
      'community_bookmarks',
      'community_comments',
      'community_posts',
      'community_reactions',
      'community_reports',
      'firebase_student_links',
      'notifications',
      'registration_requests',
      'staff_accounts',
      'staff_sessions',
      'student_photos',
      'student_profiles',
      'student_sessions',
      'subscriptions',
      'teacher_profiles',
    ])
  } finally {
    database.close()
  }
})

test('preserves source fields required by auth and notification records', () => {
  assert.ok(migrationSql, 'Core D1 migration is not implemented')
  const database = new Database(':memory:')

  try {
    database.exec(migrationSql)

    const expectedColumns = {
      registration_requests: [
        'name',
        'grade_id',
        'grade_title',
        'program_type',
        'subject_ids_json',
        'subject_names_json',
        'status_message',
        'firebase_uid',
      ],
      subscriptions: ['subject_ids_json', 'subject_names_json'],
      staff_accounts: ['email', 'code_salt', 'code_hash'],
      announcements: ['text', 'published_by_admin_id', 'archived_at', 'edited_at'],
      notifications: ['subscription_id', 'type', 'reference_id', 'text', 'read_at'],
      community_posts: ['author_snapshot_json'],
      community_comments: ['author_snapshot_json', 'author_id'],
    }

    for (const [table, requiredColumns] of Object.entries(expectedColumns)) {
      const actualColumns = new Set(
        database.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name),
      )
      for (const column of requiredColumns) {
        assert.ok(actualColumns.has(column), `${table} is missing ${column}`)
      }
    }
    const commentAuthorId = database
      .prepare('PRAGMA table_info(community_comments)')
      .all()
      .find(({ name }) => name === 'author_id')
    assert.equal(commentAuthorId.notnull, 0)
  } finally {
    database.close()
  }
})

test('allows community ownership by students and teachers with per-owner uniqueness', () => {
  assert.ok(migrationSql, 'Core D1 migration is not implemented')
  const database = new Database(':memory:')

  try {
    database.exec(migrationSql)
    database.exec(`
      INSERT INTO community_posts (id, author_type, author_id, text, created_at, updated_at)
      VALUES ('post-a', 'student', 'student-a', 'Synthetic post', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `)
    const addReaction = database.prepare(`
      INSERT INTO community_reactions (id, post_id, owner_type, owner_id, created_at)
      VALUES (?, 'post-a', ?, ?, '2026-01-01T00:00:00.000Z')
    `)

    addReaction.run('reaction-a', 'student', 'student-a')
    assert.throws(
      () => addReaction.run('reaction-a-duplicate', 'student', 'student-a'),
      /UNIQUE constraint failed/,
    )
    addReaction.run('reaction-teacher', 'teacher', 'teacher-a')
  } finally {
    database.close()
  }
})

test('applies the catalog and news migration repeatedly and enforces reaction ownership', () => {
  assert.ok(catalogMigrationSql, 'Catalog and news D1 migration is not implemented')
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')

  try {
    database.exec(migrationSql)
    database.exec(catalogMigrationSql)
    database.exec(catalogMigrationSql)

    const tables = database
      .prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `)
      .all()
      .map(({ name }) => name)
    assert.deepEqual(tables.filter((name) =>
      ['catalog_grades', 'catalog_settings', 'catalog_subjects', 'news_items', 'news_reactions'].includes(name),
    ), [
      'catalog_grades',
      'catalog_settings',
      'catalog_subjects',
      'news_items',
      'news_reactions',
    ])

    database.prepare(`
      INSERT INTO subscriptions (id, student_name, active)
      VALUES ('subscription-a', 'Synthetic Student A', 1)
    `).run()
    database.prepare(`
      INSERT INTO catalog_grades
        (id, name, title, stage, position, schedule_json, extra_json)
      VALUES (1, 'Grade One', 'Grade One', 'Middle School', 0, '[]', '{}')
    `).run()
    database.prepare(`
      INSERT INTO catalog_subjects
        (grade_id, id, name, teachers_json, price, currency, position, extra_json)
      VALUES (1, 'science', 'Science', '[]', 20, '$', 0, '{}')
    `).run()
    database.prepare(`
      INSERT INTO catalog_settings (id, settings_json, root_json)
      VALUES (1, '{}', '{}')
    `).run()
    database.prepare(`
      INSERT INTO news_items (id, position, item_json)
      VALUES ('news-one', 0, '{"id":"news-one","title":"Synthetic News"}')
    `).run()
    const insertReaction = database.prepare(`
      INSERT INTO news_reactions (id, news_id, subscription_id, created_at)
      VALUES (?, 'news-one', 'subscription-a', NULL)
    `)
    insertReaction.run('reaction-a')

    assert.throws(
      () => insertReaction.run('reaction-a-duplicate'),
      /UNIQUE constraint failed/,
    )
    assert.throws(
      () => database.prepare(`
        INSERT INTO news_reactions (id, news_id, subscription_id)
        VALUES ('missing-news', 'missing-news', 'subscription-a')
      `).run(),
      /FOREIGN KEY constraint failed/,
    )
    assert.deepEqual(database.pragma('foreign_key_check'), [])
  } finally {
    database.close()
  }
})
