import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

test('records attendance and marks for enrolled students only', async () => {
  const env = createEnv()
  env.raw.exec(`INSERT INTO subscriptions (id, student_name, grade_id, subject_ids_json)
    VALUES ('a', 'A', '8', '["ar"]'), ('b', 'B', '9', '["ar"]')`)
  await createSession(env, { principalId: 'admin', role: 'admin', token: 'administrator-session-token', lifetimeSeconds: 3600 })
  await createSession(env, { principalId: 'a', role: 'student', token: 'student-a-session-token', lifetimeSeconds: 3600 })
  const call = async (path, body, token = 'administrator-session-token') => {
    const response = await worker.fetch(new Request(`https://worker.test${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env)
    return { status: response.status, body: await response.json() }
  }
  const lesson = { gradeId: 8, subjectId: 'ar', date: '2026-12-01' }
  const query = '/api/admin/attendance?gradeId=8&subjectId=ar&date=2026-12-01'
  assert.deepEqual((await call('/api/admin/marks/roster?gradeId=8&subjectId=ar')).body.items.map((s) => s.id), ['a'])

  for (const status of ['absent', 'present']) {
    assert.equal((await call('/api/admin/attendance', { ...lesson, entries: [{ studentId: 'a', status }] })).body.saved, 1)
  }
  assert.deepEqual((await call(query)).body.records.map((r) => r.status), ['present'])
  assert.equal((await call('/api/admin/attendance', { ...lesson, entries: [{ studentId: 'b', status: 'present' }] })).status, 400)

  const exam = { ...lesson, exam: 'Quiz', term: 'First', maxScore: 20 }
  const save = (score) => call('/api/admin/marks/entry', { ...exam, entries: [{ subscriptionId: 'a', score }] })
  assert.equal((await save(15)).body.replacedCount, 0)
  assert.equal((await save(18)).body.replacedCount, 1)
  assert.equal((await save(21)).status, 400)
  const marks = (await call('/api/marks', null, 'student-a-session-token')).body.items
  assert.deepEqual(marks.map((m) => [m.score, m.maxScore]), [[18, 20]])
  assert.equal((await call('/api/admin/data')).body.marks.length, 1)
  assert.equal((await call(query, null, 'student-a-session-token')).status, 401)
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
