import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'

const origin = 'https://worker.test'
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('admin signs in, loads data, and edits the catalog without losing reactions', async () => {
  const env = createEnv()
  const login = await post(env, '/api/admin/login', { code: 'synthetic-admin-code' })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const browser = { cookie, origin, 'sec-fetch-site': 'same-origin', 'x-elite-csrf': '1', 'content-type': 'application/json' }
  const call = (path, method = 'GET', body, headers = browser) => worker.fetch(new Request(`${origin}${path}`, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  }), env)

  assert.equal((await call('/api/admin/data', 'GET', null, {})).status, 401)
  const data = await (await call('/api/admin/data')).json()
  assert.equal(data.catalog.grades.length, 6)

  const catalog = data.catalog
  catalog.grades[0].subjects[0].price = 99
  catalog.news = [{ id: 'news-one', title: 'Synthetic', description: 'Body' }]
  assert.equal((await call('/api/admin/catalog', 'PUT', catalog)).status, 200)
  env.raw.exec("INSERT INTO subscriptions (id, student_name) VALUES ('a', 'A')")
  env.raw.exec("INSERT INTO news_reactions (id, news_id, subscription_id) VALUES ('r', 'news-one', 'a')")
  assert.equal((await call('/api/admin/catalog', 'PUT', catalog)).status, 200)
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS n FROM news_reactions').get().n, 1)
  assert.deepEqual((await (await call('/api/catalog')).json()), catalog)

  assert.equal((await call('/api/admin/catalog', 'PUT', { grades: [] })).status, 400)
  const { 'x-elite-csrf': _csrf, ...forged } = browser
  assert.equal((await call('/api/admin/catalog', 'PUT', catalog, forged)).status, 403)
})

test('limits repeated administrator login guesses', async () => {
  const env = createEnv()
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await post(env, '/api/admin/login', { code: 'wrong' })).status, 401)
  }
  assert.equal((await post(env, '/api/admin/login', { code: 'synthetic-admin-code' })).status, 429)
})

function post(env, path, body) {
  return worker.fetch(new Request(`${origin}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env)
}

function createEnv() {
  const raw = new Database(':memory:')
  raw.pragma('foreign_keys = ON')
  for (const name of ['0001_auth_feed', '0002_catalog_news', '0003_login_attempts', '0005_marks_attendance', '0006_rewards']) {
    raw.exec(read(`../worker/migrations/${name}.sql`))
  }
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
      raw.exec('BEGIN')
      try {
        for (const statement of statements) await statement.run()
        raw.exec('COMMIT')
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    },
  }
  return { DB, raw, CORS_ORIGINS: origin, ADMIN_ACCESS_CODE: 'synthetic-admin-code' }
}
