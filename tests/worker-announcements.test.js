import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

test('publishes, delivers, reads, edits, archives, and deletes announcements', async () => {
  const env = createEnv()
  env.raw.exec("INSERT INTO subscriptions (id, student_name) VALUES ('a', 'A')")
  await createSession(env, { principalId: 'admin', role: 'admin', token: 'administrator-session-token', lifetimeSeconds: 3600 })
  await createSession(env, { principalId: 'a', role: 'student', token: 'student-a-session-token', lifetimeSeconds: 3600 })
  const call = async (token, path, body) => {
    const response = await worker.fetch(new Request(`https://worker.test${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env)
    return { status: response.status, body: await response.json() }
  }
  const admin = (body) => call('administrator-session-token', '/api/admin/announcements', body)
  const student = (path, body) => call('student-a-session-token', path, body)

  const { body: { id }, status } = await admin({ action: 'publish', text: 'Synthetic notice' })
  assert.equal(status, 201)
  const first = (await student('/api/announcements')).body.items[0]
  assert.equal(first.isRead, false)
  assert.match(first.notificationId, /^[\da-f-]{36}$/)
  assert.equal((await student('/api/notifications')).body.unreadCount, 1)
  assert.equal((await student(`/api/notifications/${first.notificationId}/read`, {})).status, 200)
  assert.equal((await student('/api/notifications')).body.unreadCount, 0)
  assert.equal((await student('/api/notifications/read-section', { type: 'nope' })).status, 400)

  assert.equal((await admin({ action: 'edit', id, text: 'Edited' })).status, 200)
  assert.equal((await student('/api/announcements')).body.items[0].text, 'Edited')
  assert.equal((await admin({ action: 'archive', id })).status, 200)
  assert.equal((await admin({ action: 'archive', id })).status, 404)
  assert.deepEqual((await student('/api/announcements')).body.items, [])
  assert.equal((await admin({ action: 'delete', id })).status, 200)
  assert.deepEqual((await student('/api/notifications')).body.items, [])
  assert.equal((await call('student-a-session-token', '/api/admin/announcements', { action: 'publish', text: 'x' })).status, 401)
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
  return { DB, raw }
}
