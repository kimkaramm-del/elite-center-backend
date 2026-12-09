import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

const origin = 'https://worker.test'
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

 test('students can read their reward summary and receive a stable referral code', async () => {
  const env = createEnv()
  await seedStudent(env)
  const first = await call(env, '/api/rewards?month=2026-12')
  assert.equal(first.status, 200)
  const firstBody = await first.json()
  assert.match(firstBody.referralCode, /^[A-F0-9]{12}$/)
  assert.equal(firstBody.points.balance, 5)
  assert.equal(firstBody.metrics.counts.attendance, 1)
  assert.equal(firstBody.metrics.counts.results, 1)
  assert.equal(firstBody.assignments.length, 1)
  assert.equal(firstBody.assignments[0].id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')

  const second = await call(env, '/api/rewards?month=2026-12')
  assert.equal(second.status, 200)
  assert.equal((await second.json()).referralCode, firstBody.referralCode)
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS count FROM reward_referral_codes').get().count, 1)
})

test('students can resubmit pending homework but cannot submit after approval or to another class', async () => {
  const env = createEnv()
  await seedStudent(env)
  const path = '/api/rewards/homework'
  const assignmentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

  const submitted = await call(env, path, 'POST', { assignmentId, text: 'My first answer' })
  assert.equal(submitted.status, 201)
  assert.equal((await submitted.json()).item.status, 'pending')

  const resubmitted = await call(env, path, 'POST', { assignmentId, text: 'Updated answer' })
  assert.equal(resubmitted.status, 201)
  assert.equal((await resubmitted.json()).item.text, 'Updated answer')
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS count FROM reward_submissions').get().count, 1)

  env.raw.prepare(`UPDATE reward_submissions SET status = 'approved' WHERE assignment_id = ?`)
    .run(assignmentId)
  assert.equal((await call(env, path, 'POST', { assignmentId, text: 'Third answer' })).status, 400)
  assert.equal((await call(env, path, 'POST', {
    assignmentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', text: 'Not for my class',
  })).status, 400)
})

test('students can object once to an open reward statement within its review window', async () => {
  const env = createEnv()
  await seedStudent(env)
  const now = new Date(env.now()).toISOString()
  const reviewUntil = new Date(env.now() + 24 * 60 * 60 * 1000).toISOString()
  const statement = {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    month: '2026-11',
    subscriptionId: 'student-1',
    amount: 250,
    status: 'review',
    openedAt: now,
    reviewUntil,
    objection: null,
  }
  env.raw.prepare(`INSERT INTO reward_statements
    (id, subscription_id, month, amount, status, review_until, item_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(statement.id, statement.subscriptionId, statement.month, statement.amount,
      statement.status, statement.reviewUntil, JSON.stringify(statement))

  const payload = { month: '2026-11', reason: 'لم تُحتسب علامة الاختبار الأخير.' }
  const first = await call(env, '/api/rewards/objection', 'POST', payload)
  assert.equal(first.status, 201)
  const stored = JSON.parse(env.raw.prepare('SELECT item_json FROM reward_statements WHERE id = ?')
    .get(statement.id).item_json)
  assert.equal(stored.objection.status, 'open')
  assert.equal(stored.objection.reason, payload.reason)

  const duplicate = await call(env, '/api/rewards/objection', 'POST', payload)
  assert.equal(duplicate.status, 409)
})

test('reward endpoints reject unauthenticated and teacher sessions', async () => {
  const env = createEnv()
  const unauthenticated = await worker.fetch(new Request(`${origin}/api/rewards`), env)
  assert.equal(unauthenticated.status, 401)

  env.raw.prepare(`INSERT INTO teacher_profiles
    (firebase_uid, email, display_name, active, profile_json, created_at, updated_at)
    VALUES ('teacher-1', 'teacher@example.test', 'Teacher', 1, '{}', '2026-12-01', '2026-12-01')`).run()
  await createSession(env, {
    principalId: 'teacher-1', role: 'teacher', email: 'teacher@example.test',
    token: 'teacher-reward-session-token', lifetimeSeconds: 3600,
  })
  const response = await worker.fetch(new Request(`${origin}/api/rewards`, {
    headers: { authorization: 'Bearer teacher-reward-session-token' },
  }), env)
  assert.equal(response.status, 403)
})

async function seedStudent(env) {
  env.raw.prepare(`INSERT INTO subscriptions
    (id, email, student_name, phone, grade, grade_id, subject_ids_json, subject_names_json, active, created_at)
    VALUES ('student-1', 'student@example.test', 'Student', '0900000000', 'Grade 8', '8', '["ar"]', '["Arabic"]', 1, '2026-12-01')`).run()
  await createSession(env, {
    principalId: 'student-1', role: 'student', email: 'student@example.test',
    token: 'student-reward-session-token', lifetimeSeconds: 3600,
  })
  const settings = {
    cash: { attendance: 100, homework: 100, results: 100, referral: 100 },
    points: { attendance: 2, homework: 4, results: 3, referral: 5 },
    cap: 1500,
    maxExcusedAbsences: 0,
  }
  env.raw.prepare(`INSERT INTO reward_settings (id, settings_json, settings_configured, updated_at)
    VALUES (1, ?, 1, '2026-12-01T00:00:00.000Z')`).run(JSON.stringify(settings))
  const assignment = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    gradeId: 8,
    gradeTitle: 'Grade 8',
    subjectId: 'ar',
    subject: 'Arabic',
    title: 'Assignment 1',
    dueAt: '2026-12-20T23:59:59.999Z',
    status: 'published',
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'admin',
  }
  const otherAssignment = {
    ...assignment,
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    gradeId: 9,
    gradeTitle: 'Grade 9',
    title: 'Other assignment',
  }
  for (const item of [assignment, otherAssignment]) {
    env.raw.prepare(`INSERT INTO reward_assignments (id, grade_id, subject_id, due_at, status, item_json)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(item.id, item.gradeId, item.subjectId, item.dueAt, item.status, JSON.stringify(item))
  }
  env.raw.prepare(`INSERT INTO attendance_records
    (date, grade_id, subject_id, student_id, grade_title, subject, student_name, status, recorded_by, updated_at)
    VALUES ('2026-12-08', 8, 'ar', 'student-1', 'Grade 8', 'Arabic', 'Student', 'present', 'admin', '2026-12-08T10:00:00.000Z')`).run()
  env.raw.prepare(`INSERT INTO marks
    (subscription_id, subject, exam, term, id, score, max_score, date, created_at)
    VALUES ('student-1', 'Arabic', 'Quiz', 'First', 'mark-1', 18, 20, '2026-12-08', '2026-12-08T10:00:00.000Z')`).run()
}

async function call(env, path, method = 'GET', body = undefined) {
  const response = await worker.fetch(new Request(`${origin}${path}`, {
    method,
    headers: {
      authorization: 'Bearer student-reward-session-token',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env)
  return response
}

function createEnv() {
  const raw = new Database(':memory:')
  raw.pragma('foreign_keys = ON')
  const directory = new URL('../worker/migrations/', import.meta.url)
  for (const name of readdirSync(directory).sort()) raw.exec(read(`../worker/migrations/${name}`))
  raw.exec(read('../worker/seed/catalog.sql'))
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
  return { DB, raw, now: () => Date.parse('2026-12-09T05:00:00.000Z') }
}
