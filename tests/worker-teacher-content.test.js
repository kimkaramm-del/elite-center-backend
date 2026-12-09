import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

test('teachers can read and update learning tips and class schedules', async () => {
  const env = createEnv()
  env.raw.prepare(`INSERT INTO teacher_profiles
    (firebase_uid, email, display_name, active, profile_json, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?)`)
    .run('teacher-1', 'teacher@example.test', 'Teacher', JSON.stringify({ specialty: 'Math' }),
      '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
  env.raw.prepare(`INSERT INTO subscriptions (id, email, student_name, active)
    VALUES ('student-1', 'student@example.test', 'Student', 1)`).run()
  await createSession(env, {
    principalId: 'teacher-1', role: 'teacher', email: 'teacher@example.test',
    token: 'teacher-learning-session-token', lifetimeSeconds: 3600,
  })

  const call = async (method, body) => {
    const response = await worker.fetch(new Request('https://worker.test/api/teacher/learning-content', {
      method,
      headers: {
        authorization: 'Bearer teacher-learning-session-token',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env)
    return { status: response.status, body: await response.json() }
  }

  const initial = await call('GET')
  assert.equal(initial.status, 200)
  assert.ok(Array.isArray(initial.body.studyTips))
  assert.ok(Array.isArray(initial.body.schedule))

  const update = await call('PUT', {
    studyTips: [{ title: 'Focus', text: 'Review your notes daily.' }],
    schedule: [{ gradeId: 8, subject: 'Mathematics', day: 'Sunday', time: '10:00', teacher: 'Teacher' }],
  })
  assert.deepEqual(update, { status: 200, body: { ok: true } })

  const saved = await call('GET')
  assert.deepEqual(saved.body.studyTips, [{ title: 'Focus', text: 'Review your notes daily.' }])
  assert.equal(saved.body.schedule[0].gradeId, 8)
  assert.equal(saved.body.schedule[0].subject, 'Mathematics')
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS count FROM notifications WHERE subscription_id = ?')
    .get('student-1').count, 2)

  assert.equal((await call('PUT', { schedule: [{ gradeId: 999, subject: 'x', day: 'x', time: 'x', teacher: '' }] })).status, 400)
})

function createEnv() {
  const raw = new Database(':memory:')
  raw.pragma('foreign_keys = ON')
  const directory = new URL('../worker/migrations/', import.meta.url)
  for (const name of readdirSync(directory).sort()) raw.exec(readFileSync(new URL(name, directory), 'utf8'))
  const DB = {
    prepare(sql) {
      let values = []
      const statement = {
        bind: (...next) => { values = next; return statement },
        first: async () => raw.prepare(sql).get(...values) ?? null,
        all: async () => ({ results: raw.prepare(sql).all(...values) }),
        run: async () => ({ meta: { changes: raw.prepare(sql).run(...values).changes } }),
      }
      return statement
    },
    batch: async (statements) => {
      const results = []
      for (const statement of statements) results.push(await statement.run())
      return results
    },
  }
  raw.exec(readFileSync(new URL('../worker/seed/catalog.sql', import.meta.url), 'utf8'))
  return { DB, raw }
}
