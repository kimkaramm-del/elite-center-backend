import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('serves the seeded catalog exactly as stored, and the seed file is current', async () => {
  const { env } = createEnv()
  const seed = execFileSync(process.execPath, ['scripts/catalog-seed-sql.mjs'], { encoding: 'utf8' })
  assert.equal(read('../worker/seed/catalog.sql'), seed)
  env.raw.exec(seed)
  env.raw.exec(seed)

  const response = await worker.fetch(new Request('https://worker.test/api/catalog'), env)
  assert.equal(response.status, 200)
  const expected = JSON.parse(read('../server/catalog.json'))
  delete expected.digitalCourses
  for (const grade of expected.grades) grade.schedule ??= []
  assert.deepEqual(await response.json(), expected)
})

test('keeps news reactions per active student', async () => {
  const { env } = createEnv()
  env.raw.prepare('INSERT INTO news_items (id, position, item_json) VALUES (?, 0, ?)')
    .run('news-one', JSON.stringify({ id: 'news-one', title: 'Synthetic' }))
  for (const id of ['a', 'b']) {
    env.raw.prepare('INSERT INTO subscriptions (id, student_name, active) VALUES (?, ?, 1)').run(id, id)
    await createSession(env, { principalId: id, role: 'student', token: `student-${id}-session-token`, lifetimeSeconds: 3600 })
  }
  const call = (path, id, method = 'GET', headers) => worker.fetch(new Request(`https://worker.test${path}`, {
    method,
    headers: headers ?? (id ? { authorization: `Bearer student-${id}-session-token` } : {}),
  }), env)
  const first = async (id) => (await (await call('/api/news', id)).json()).items[0]
  const path = '/api/news/news-one/reaction'

  assert.deepEqual(await (await call(path, 'a', 'POST')).json(), { isLiked: true, reactionCount: 1 })
  assert.equal((await first('a')).isLiked, true)
  assert.equal((await first('b')).isLiked, false)
  assert.equal((await first(null)).reactionCount, 1)
  assert.deepEqual(await (await call(path, 'a', 'POST')).json(), { isLiked: false, reactionCount: 0 })
  assert.equal((await call(path, null, 'POST')).status, 401)
  assert.equal((await call('/api/news/missing/reaction', 'a', 'POST')).status, 404)
  assert.equal((await call(path, 'a', 'POST', { cookie: 'elite_student_session=student-a-session-token' })).status, 403)
  env.raw.prepare("UPDATE subscriptions SET active = 0 WHERE id = 'b'").run()
  assert.equal((await call(path, 'b', 'POST')).status, 403)
  assert.equal((await call(path, 'b', 'POST')).status, 401)
})

function createEnv() {
  const raw = new Database(':memory:')
  raw.pragma('foreign_keys = ON')
  for (const name of ['0001_auth_feed', '0002_catalog_news']) raw.exec(read(`../worker/migrations/${name}.sql`))
  const DB = {
    prepare(sql) {
      let values = []
      const statement = {
        bind: (...next) => { values = next.map((v) => typeof v === 'boolean' ? Number(v) : v); return statement },
        first: async () => raw.prepare(sql).get(...values) ?? null,
        all: async () => ({ results: raw.prepare(sql).all(...values) }),
        run: async () => ({ meta: { changes: raw.prepare(sql).run(...values).changes } }),
      }
      return statement
    },
  }
  return { env: { DB, raw } }
}
