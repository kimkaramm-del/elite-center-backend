import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

test('students can read profile data and update their display name and phone', async () => {
  const env = createEnv()
  env.raw.exec(`
    INSERT INTO subscriptions
      (id, email, student_name, phone, grade, grade_id, subject_names_json, active)
    VALUES
      ('student-1', 'student@example.test', 'Original Name', '0900000000', 'الصف الثامن', '8', '["اللغة العربية"]', 1),
      ('student-2', 'other@example.test', 'Other Student', '', 'الصف الثامن', '8', '["اللغة العربية"]', 1);
    INSERT INTO attendance_records
      (date, grade_id, subject_id, student_id, grade_title, subject, student_name, status, recorded_by, updated_at)
    VALUES ('2026-12-08', 8, 'ar', 'student-1', 'الصف الثامن', 'اللغة العربية', 'Original Name', 'present', 'admin', '2026-12-08T10:00:00.000Z');
    INSERT INTO marks
      (subscription_id, subject, exam, term, id, score, max_score, date, batch_id, created_at)
    VALUES ('student-1', 'اللغة العربية', 'Quiz', 'First', 'mark-1', 19, 20, '2026-12-08', 'batch-1', '2026-12-08T10:00:00.000Z');
  `)
  await createSession(env, {
    principalId: 'student-1', role: 'student', email: 'student@example.test',
    token: 'student-profile-session-token', lifetimeSeconds: 3600,
  })

  const call = async (method = 'GET', body) => {
    const response = await worker.fetch(new Request('https://worker.test/api/profile', {
      method,
      headers: {
        authorization: 'Bearer student-profile-session-token',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env)
    return { status: response.status, body: await response.json() }
  }

  const initial = await call()
  assert.equal(initial.status, 200)
  assert.equal(initial.body.name, 'Original Name')
  assert.equal(initial.body.phone, '0900000000')
  assert.deepEqual(initial.body.subjects, ['اللغة العربية'])
  assert.equal(initial.body.studyStreak, 1)
  assert.equal(initial.body.attendanceStreak, 1)
  assert.equal(initial.body.performanceRank, 1)
  assert.equal(initial.body.instituteSize, 2)
  assert.ok(Array.isArray(initial.body.schedule))
  assert.ok(Array.isArray(initial.body.studyTips))

  const updated = await call('PUT', { displayName: 'New Student', contactPhone: '+40 700 000 000' })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.name, 'New Student')
  assert.equal(updated.body.phone, '+40 700 000 000')
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS count FROM student_profiles').get().count, 1)

  assert.equal((await call('PUT', { displayName: 'x' })).status, 400)
  assert.equal((await call('PUT', { contactPhone: 'not-a-phone' })).status, 400)
  assert.equal((await call('PUT', { isAdmin: true })).status, 400)
  assert.equal((await call('PUT', { photoDataUrl: 'data:image/png;base64,AAAA' })).status, 501)
})

test('teachers can read their profile but cannot edit it through the student profile route', async () => {
  const env = createEnv()
  env.raw.prepare(`INSERT INTO teacher_profiles
    (firebase_uid, email, display_name, active, profile_json, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?)`)
    .run('teacher-1', 'teacher@example.test', 'Teacher Name', JSON.stringify({ specialty: 'Math', title: 'Senior', subjects: ['Math'] }),
      '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
  await createSession(env, {
    principalId: 'teacher-1', role: 'teacher', email: 'teacher@example.test',
    token: 'teacher-profile-session-token', lifetimeSeconds: 3600,
  })
  const request = (method, body) => worker.fetch(new Request('https://worker.test/api/profile', {
    method,
    headers: {
      authorization: 'Bearer teacher-profile-session-token',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), env)

  const profile = await request('GET')
  assert.equal(profile.status, 200)
  const data = await profile.json()
  assert.equal(data.role, 'teacher')
  assert.equal(data.name, 'Teacher Name')
  assert.deepEqual(data.subjects, ['Math'])
  assert.equal((await request('PUT', { displayName: 'Changed' })).status, 403)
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
