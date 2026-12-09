import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { matchesAccessCode } from '../worker/src/auth/access-code.js'
import { createSession } from '../worker/src/auth/sessions.js'

const origin = 'https://worker.test'
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('registers, approves, signs in with the code, and manages the subscription without a bridge', async () => {
  const env = createEnv()
  await createSession(env, { principalId: 'admin', role: 'admin', token: 'administrator-session-token', lifetimeSeconds: 3600 })
  const admin = { authorization: 'Bearer administrator-session-token' }
  const call = (path, method, body, headers = {}) => worker.fetch(new Request(`${origin}${path}`, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
  }), env)

  const form = { name: 'Synthetic Student', phone: '0900000000', email: 'a@example.test', gradeId: 8, subjectIds: ['ar'] }
  const created = await call('/api/requests', 'POST', form)
  assert.equal(created.status, 201)
  const { id } = await created.json()
  assert.equal((await call('/api/requests', 'POST', form)).status, 409)
  assert.equal((await call('/api/requests', 'POST', { ...form, subjectIds: ['missing'] })).status, 400)

  const approved = await (await call('/api/admin/requests', 'POST', { id, status: 'approved' }, admin)).json()
  const signIn = (code) => call('/api/verify-code', 'POST', { email: form.email, code })
  assert.equal((await signIn(approved.code)).status, 200)

  const subscription = env.raw.prepare('SELECT id FROM subscriptions').get().id
  const path = `/api/admin/codes/${subscription}`
  assert.equal((await call(path, 'PATCH', { action: 'toggle' })).status, 401)
  const reissued = await (await call(path, 'PATCH', { action: 'reissue' }, admin)).json()
  assert.notEqual((await signIn(approved.code)).status, 200)
  assert.equal((await signIn(reissued.code)).status, 200)
  assert.equal((await (await call(path, 'PATCH', { action: 'toggle' }, admin)).json()).item.active, false)
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS n FROM student_sessions WHERE revoked_at IS NULL').get().n, 0)

  const manual = { studentName: 'Second', email: 'b@example.test', grade: 'Grade' }
  assert.equal((await call('/api/admin/codes', 'POST', manual, admin)).status, 201)
  assert.equal((await call('/api/admin/codes', 'POST', manual, admin)).status, 409)
  assert.equal((await call(path, 'DELETE', null, admin)).status, 200)
  assert.equal((await call(`/api/admin/requests/${id}`, 'DELETE', null, admin)).status, 200)
})

test('limits registrations and reports unconfigured Google verification clearly', async () => {
  const env = createEnv()
  const send = (path, body, headers = {}) => worker.fetch(new Request(`${origin}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  }), env)
  for (let index = 0; index < 5; index += 1) {
    const response = await send('/api/requests', {
      name: 'Student', phone: '0900000000', email: `s${index}@example.test`, gradeId: 8, subjectIds: ['ar'],
    })
    assert.equal(response.status, index < 4 ? 201 : 429)
  }
  env.raw.exec('DELETE FROM registration_attempts')
  const response = await send('/api/requests', { googleIdToken: 'synthetic-token' })
  assert.equal(response.status, 503)
  assert.equal(await matchesAccessCode('ELITE-0123456789ABCDEF', { codeSalt: 'salt', codeHash: 'a'.repeat(128) }), false)
})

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
    batch: async (statements) => { for (const statement of statements) await statement.run() },
  }
  return { DB, raw }
}
