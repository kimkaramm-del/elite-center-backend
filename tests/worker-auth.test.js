import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const migration = ['0001_auth_feed', '0003_login_attempts']
  .map((name) => readFileSync(resolve(projectDirectory, `worker/migrations/${name}.sql`), 'utf8'))
  .join('\n')
const sessions = await importOptional('../worker/src/auth/sessions.js')
const authRoutes = await importOptional('../worker/src/routes/auth.js')

async function importOptional(path) {
  try {
    return await import(path)
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return null
    throw error
  }
}

test('rejects cookie-authenticated mutations without both Origin and CSRF', async () => {
  assert.ok(authRoutes, 'Worker auth routes are not implemented')
  const missingBoth = await authRoutes.handleAuthRoute(
    new Request('https://worker.test/api/logout', {
      method: 'POST',
      headers: { cookie: 'elite_student_session=test-token' },
    }),
    { CORS_ORIGINS: 'https://app.example.test' },
  )
  assert.equal(missingBoth.status, 403)

  const missingOrigin = await authRoutes.handleAuthRoute(
    new Request('https://worker.test/api/logout', {
      method: 'POST',
      headers: {
        cookie: 'elite_student_session=test-token',
        'X-Elite-CSRF': '1',
        'sec-fetch-site': 'same-origin',
      },
    }),
    { CORS_ORIGINS: 'https://app.example.test' },
  )
  assert.equal(missingOrigin.status, 403)
})

function createD1() {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  database.exec(migration)

  const adapter = {
    prepare(query) {
      return {
        bind(...values) {
          return {
            first: async () => database.prepare(query).get(...values) ?? null,
            all: async () => ({ results: database.prepare(query).all(...values) }),
            run: async () => {
              const result = database.prepare(query).run(...values)
              return { meta: { changes: result.changes } }
            },
            query,
            values,
          }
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
  return { database, adapter }
}

test('requires authentication before reading profile data', async () => {
  const { database, adapter } = createD1()

  try {
    const response = await worker.fetch(
      new Request('https://worker.test/api/profile'),
      { DB: adapter },
    )

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'سجّل الدخول لعرض ملفك الشخصي.' })
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM student_profiles').get().count, 0)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM student_photos').get().count, 0)
  } finally {
    database.close()
  }
})

test('requires authentication before updating profile data', async () => {
  const { database, adapter } = createD1()

  try {
    const response = await worker.fetch(
      new Request('https://worker.test/api/profile', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ displayName: 'Synthetic Student' }),
      }),
      { DB: adapter },
    )

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'سجّل الدخول لعرض ملفك الشخصي.' })
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM student_profiles').get().count, 0)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM student_photos').get().count, 0)
  } finally {
    database.close()
  }
})

test('stores only hashed session tokens', async () => {
  assert.ok(sessions, 'D1 session helpers are not implemented')
  const { database, adapter } = createD1()
  database.prepare("INSERT INTO subscriptions (id, student_name) VALUES ('subscription-a', 'Synthetic Student')").run()
  const env = { DB: adapter, now: () => Date.parse('2026-01-01T00:00:00.000Z') }
  const token = 'synthetic-session-token-a'

  try {
    await sessions.createSession(env, {
      principalId: 'subscription-a',
      role: 'student',
      token,
      lifetimeSeconds: 21_600,
    })
    const row = database.prepare('SELECT * FROM student_sessions').get()

    assert.equal(row.token_hash, createHash('sha256').update(token).digest('hex'))
    assert.equal(row.token_hash.includes(token), false)
    assert.equal(row.role, 'student')
    assert.equal(row.subscription_id, 'subscription-a')
    assert.equal(row.created_at, '2026-01-01T00:00:00.000Z')
    assert.equal(row.expires_at, '2026-01-01T06:00:00.000Z')
    assert.equal(await sessions.findSession(env, token).then((session) => session.role), 'student')
  } finally {
    database.close()
  }
})

test('isolates session roles and expiry', async () => {
  assert.ok(sessions, 'D1 session helpers are not implemented')
  const { database, adapter } = createD1()
  database.prepare("INSERT INTO subscriptions (id, student_name) VALUES ('subscription-a', 'Synthetic Student')").run()
  database.prepare("INSERT INTO teacher_profiles (firebase_uid, email) VALUES ('teacher-a', 'teacher@example.test')").run()
  database.prepare("INSERT INTO staff_accounts (id, email, code_salt, code_hash, role) VALUES ('staff-a', 'staff@example.test', 'salt', 'hash', 'manager')").run()
  let time = Date.parse('2026-01-01T00:00:00.000Z')
  const env = { DB: adapter, now: () => time }

  try {
    for (const [principalId, role, token] of [
      ['subscription-a', 'student', 'student-session-token-0001'],
      ['teacher-a', 'teacher', 'teacher-session-token-0001'],
      ['admin-a', 'admin', 'admin-session-token-000001'],
      ['staff-a', 'staff', 'staff-session-token-000001'],
    ]) {
      await sessions.createSession(env, { principalId, role, token, lifetimeSeconds: 60 })
    }

    assert.equal((await sessions.findSession(env, 'teacher-session-token-0001')).role, 'teacher')
    assert.equal((await sessions.findSession(env, 'admin-session-token-000001')).role, 'admin')
    assert.equal((await sessions.findSession(env, 'staff-session-token-000001')).role, 'staff')
    time += 61_000
    assert.equal(await sessions.findSession(env, 'student-session-token-0001'), null)
  } finally {
    database.close()
  }
})

test('revokes only the supplied session', async () => {
  assert.ok(sessions, 'D1 session helpers are not implemented')
  const { database, adapter } = createD1()
  database.prepare("INSERT INTO subscriptions (id, student_name) VALUES ('subscription-a', 'Synthetic Student')").run()
  const env = { DB: adapter }

  try {
    await sessions.createSession(env, {
      principalId: 'subscription-a',
      role: 'student',
      token: 'session-one-long-enough',
      lifetimeSeconds: 60,
    })
    await sessions.createSession(env, {
      principalId: 'subscription-a',
      role: 'student',
      token: 'session-two-long-enough',
      lifetimeSeconds: 60,
    })

    assert.equal(await sessions.revokeSession(env, 'session-one-long-enough'), true)
    assert.equal(await sessions.findSession(env, 'session-one-long-enough'), null)
    assert.equal((await sessions.findSession(env, 'session-two-long-enough')).principalId, 'subscription-a')
  } finally {
    database.close()
  }
})

test('blocks inactive teachers from authenticated route access', async () => {
  assert.ok(authRoutes, 'Worker auth routes are not implemented')
  const { database, adapter } = createD1()
  database.prepare(`
    INSERT INTO teacher_profiles (firebase_uid, email, active, profile_json)
    VALUES ('teacher-a', 'teacher@example.test', 0, '{}')
  `).run()
  const env = { DB: adapter }
  const token = 'teacher-session-token-000001'

  try {
    await sessions.createSession(env, {
      principalId: 'teacher-a',
      role: 'teacher',
      email: 'teacher@example.test',
      token,
      lifetimeSeconds: 60,
    })
    const response = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/session', {
        headers: { authorization: `Bearer ${token}` },
      }),
      env,
    )
    assert.equal(response.status, 403)
    assert.ok(database.prepare('SELECT revoked_at FROM student_sessions').get().revoked_at)
  } finally {
    database.close()
  }
})

test('exposes the stable student subscription identity in the session response', async () => {
  const { database, adapter } = createD1()
  database.prepare(`
    INSERT INTO subscriptions (id, email, student_name, grade, active)
    VALUES ('subscription-feed-identity', 'student@example.test', 'Synthetic Student', 'Grade 10', 1)
  `).run()
  const env = { DB: adapter }
  const token = 'student-feed-identity-session'

  try {
    await sessions.createSession(env, {
      principalId: 'subscription-feed-identity',
      role: 'student',
      token,
      lifetimeSeconds: 21_600,
    })
    const response = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/session', {
        headers: { authorization: `Bearer ${token}` },
      }),
      env,
    )
    assert.equal(response.status, 200)
    assert.equal((await response.json()).subscriptionId, 'subscription-feed-identity')
  } finally {
    database.close()
  }
})

test('requires CSRF validation for cookie-authenticated mutations', async () => {
  const { database, adapter } = createD1()
  const env = { DB: adapter, CORS_ORIGINS: 'https://admin.example.test' }

  try {
    const blocked = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/logout', {
        method: 'POST',
        headers: { cookie: 'elite_student_session=synthetic-session-token' },
      }),
      env,
    )
    assert.equal(blocked.status, 403)

    const allowed = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/logout', {
        method: 'POST',
        headers: {
          cookie: 'elite_student_session=synthetic-session-token',
          origin: 'https://admin.example.test',
          'sec-fetch-site': 'same-origin',
          'x-elite-csrf': '1',
        },
      }),
      env,
    )
    assert.equal(allowed.status, 200)
    assert.match(allowed.headers.get('set-cookie'), /Max-Age=0/)
  } finally {
    database.close()
  }
})

test('sets secure administrator session cookies', async () => {
  const { database, adapter } = createD1()
  const env = { DB: adapter, ADMIN_ACCESS_CODE: 'synthetic-admin-access-code' }

  try {
    const response = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/admin/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'synthetic-admin-access-code' }),
      }),
      env,
    )
    const cookie = response.headers.get('set-cookie')
    assert.equal(response.status, 200)
    assert.match(cookie, /elite_admin_session=/)
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /Secure/)
    assert.match(cookie, /SameSite=None/)
    assert.match(cookie, /Max-Age=28800/)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM admin_sessions').get().count, 1)
  } finally {
    database.close()
  }
})

test('approves registration only through an admin session', async () => {
  const { database, adapter } = createD1()
  database.prepare(`
    INSERT INTO registration_requests
      (id, name, email, phone, grade_id, grade_title, program_type,
       subject_ids_json, subject_names_json, status, status_message, created_at, updated_at)
    VALUES
      ('request-a', 'Synthetic Student A', 'a@example.test', '0000000000',
       '1', 'Synthetic Grade', 'center', '[]', '[]', 'pending', '', ?, ?)
  `).run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
  const env = { DB: adapter }

  try {
    const unauthorized = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/admin/requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'request-a', status: 'approved' }),
      }),
      env,
    )
    assert.equal(unauthorized.status, 401)
    assert.equal(database.prepare('SELECT status FROM registration_requests').get().status, 'pending')

    const token = 'synthetic-admin-session-token-0001'
    await sessions.createSession(env, {
      principalId: 'admin',
      role: 'admin',
      token,
      lifetimeSeconds: 28_800,
    })
    const approved = await authRoutes.handleAuthRoute(
      new Request('https://worker.test/api/admin/requests', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ id: 'request-a', status: 'approved' }),
      }),
      env,
    )
    const result = await approved.json()
    assert.equal(approved.status, 200)
    assert.equal(result.request.status, 'approved')
    assert.match(result.code, /^ELITE-[A-F0-9]{32}$/)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subscriptions').get().count, 1)
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM notifications').get().count, 1)
  } finally {
    database.close()
  }
})

test('prevents concurrent approvals from creating duplicate subscriptions', async () => {
  const { database, adapter } = createD1()
  database.prepare(`
    INSERT INTO registration_requests
      (id, name, email, phone, grade_id, grade_title, program_type,
       subject_ids_json, subject_names_json, status, status_message, created_at, updated_at)
    VALUES
      ('request-race', 'Synthetic Student A', 'a@example.test', '0000000000',
       '1', 'Synthetic Grade', 'center', '[]', '[]', 'pending', '', ?, ?)
  `).run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
  const token = 'synthetic-admin-session-race'
  const env = { DB: adapter }
  await sessions.createSession(env, {
    principalId: 'admin',
    role: 'admin',
    token,
    lifetimeSeconds: 28_800,
  })
  const makeRequest = () => new Request('https://worker.test/api/admin/requests', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ id: 'request-race', status: 'approved' }),
  })

  try {
    const responses = await Promise.all([
      authRoutes.handleAuthRoute(makeRequest(), env),
      authRoutes.handleAuthRoute(makeRequest(), env),
    ])
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409])
    assert.equal(database.prepare(
      'SELECT COUNT(*) AS count FROM subscriptions WHERE request_id = ?',
    ).get('request-race').count, 1)
    assert.equal(database.prepare(
      'SELECT COUNT(*) AS count FROM notifications WHERE reference_id = ?',
    ).get('request-race').count, 1)
  } finally {
    database.close()
  }
})

test('cookie CSRF matrix matches the legacy backend: every missing signal is rejected', async () => {
  const { cookieCsrfIsValid } = await import('../worker/src/auth/request.js')
  const env = { CORS_ORIGINS: 'https://admin.example.test' }
  const good = {
    cookie: 'elite_student_session=t',
    origin: 'https://admin.example.test',
    'sec-fetch-site': 'same-origin',
    'x-elite-csrf': '1',
  }
  const check = (overrides) => {
    const headers = { ...good, ...overrides }
    for (const key of Object.keys(headers)) if (headers[key] === null) delete headers[key]
    return cookieCsrfIsValid(new Request('https://worker.test/api/x', { method: 'POST', headers }), env)
  }
  assert.equal(check({}), true)
  assert.equal(check({ origin: null, 'x-elite-csrf': null }), false)
  assert.equal(check({ origin: null }), false)
  assert.equal(check({ 'x-elite-csrf': null }), false)
  assert.equal(check({ 'sec-fetch-site': 'cross-site' }), false)
  assert.equal(check({ origin: 'https://evil.example.test' }), false)
  assert.equal(check({ authorization: 'Bearer abc' , origin: null, 'x-elite-csrf': null }), true)
})
