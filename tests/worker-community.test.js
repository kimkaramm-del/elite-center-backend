import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const migration = readFileSync(resolve(projectDirectory, 'worker/migrations/0001_auth_feed.sql'), 'utf8')

test('isolates feed ownership and moderation across three students', async () => {
  const { database, adapter } = createD1()
  const env = {
    DB: adapter,
    CORS_ORIGINS: 'https://worker.test',
    now: () => Date.parse('2026-01-01T00:00:00.000Z'),
  }
  const tokens = ['student-a-session-token', 'student-b-session-token', 'student-c-session-token']

  try {
    for (const [index, token] of tokens.entries()) {
      const id = `subscription-${index + 1}`
      database.prepare(`
        INSERT INTO subscriptions (id, email, student_name, grade, active)
        VALUES (?, ?, ?, ?, 1)
      `).run(id, `student-${index + 1}@example.test`, `Synthetic Student ${index + 1}`, 'Grade 10')
      await createSession(env, {
        principalId: id,
        role: 'student',
        token,
        lifetimeSeconds: 21_600,
        email: `student-${index + 1}@example.test`,
      })
    }
    await createSession(env, {
      principalId: 'synthetic-admin',
      role: 'admin',
      token: 'administrator-session-token',
      lifetimeSeconds: 28_800,
    })

    const invalidJson = await worker.fetch(new Request('https://worker.test/api/community/posts', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens[0]}`, 'content-type': 'application/json' },
      body: '{',
    }), env)
    assert.equal(invalidJson.status, 400)
    const oversizedPost = await worker.fetch(new Request('https://worker.test/api/community/posts', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens[0]}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x'.repeat(5_001) }),
    }), env)
    assert.equal(oversizedPost.status, 413)
    const cookieMutation = await worker.fetch(new Request('https://worker.test/api/community/posts', {
      method: 'POST',
      headers: { cookie: `elite_student_session=${tokens[0]}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Blocked without CSRF' }),
    }), env)
    assert.equal(cookieMutation.status, 403)

    const firstPost = await send('/api/community/posts', tokens[0], 'POST', { text: 'Post by student A' })
    assert.equal(firstPost.status, 201)
    const postA = (await firstPost.json()).item
    assert.equal((await send(`/api/community/posts/${postA.id}/reaction`, tokens[0], 'POST')).status, 200)
    assert.equal((await send(`/api/community/posts/${postA.id}/bookmark`, tokens[0], 'POST')).status, 200)

    const search = await send('/api/community/posts?q=Post%20by%20student%20A', tokens[1])
    assert.equal((await search.json()).items[0].id, postA.id)
    const longSearch = await send(`/api/community/posts?q=${'x'.repeat(101)}`, tokens[1])
    assert.equal(longSearch.status, 400)
    const feedB = await send('/api/community/posts', tokens[1])
    const feedC = await send('/api/community/posts', tokens[2])
    assert.equal(feedB.status, 200)
    assert.equal(feedC.status, 200)
    const visibleToB = (await feedB.json()).items[0]
    assert.equal(visibleToB.id, postA.id)
    assert.equal(visibleToB.isLiked, false)
    assert.equal(visibleToB.isSaved, false)
    const visibleToC = (await feedC.json()).items[0]
    assert.equal(visibleToC.isLiked, false)
    assert.equal(visibleToC.isSaved, false)
    assert.equal('email' in visibleToC.author, false)
    assert.equal('firebaseUid' in visibleToC.author, false)

    assert.equal((await send(`/api/community/posts/${postA.id}`, tokens[2], 'DELETE')).status, 403)
    assert.equal((await send(`/api/community/posts/${postA.id}/reaction`, tokens[1], 'POST')).status, 200)
    assert.equal((await send(`/api/community/posts/${postA.id}/bookmark`, tokens[1], 'POST')).status, 200)
    const comment = await send(`/api/community/posts/${postA.id}/comments`, tokens[1], 'POST', {
      text: 'Comment by student B',
    })
    assert.equal(comment.status, 201)
    const commentAuthor = (await comment.json()).item.author
    assert.equal('email' in commentAuthor, false)
    assert.equal('firebaseUid' in commentAuthor, false)
    const updatedFeedB = (await (await send('/api/community/posts', tokens[1])).json()).items[0]
    assert.equal(updatedFeedB.isLiked, true)
    assert.equal(updatedFeedB.isSaved, true)
    const updatedFeedC = (await (await send('/api/community/posts', tokens[2])).json()).items[0]
    assert.equal(updatedFeedC.isLiked, false)
    assert.equal(updatedFeedC.isSaved, false)

    const reported = await send(`/api/community/posts/${postA.id}/report`, tokens[1], 'POST', {
      reason: 'Synthetic report reason',
    })
    assert.equal(reported.status, 201)
    const duplicateReport = await send(`/api/community/posts/${postA.id}/report`, tokens[1], 'POST', {
      reason: 'Duplicate synthetic report',
    })
    assert.equal(duplicateReport.status, 200)
    assert.equal((await duplicateReport.json()).duplicate, true)

    assert.equal((await send('/api/logout', tokens[0], 'POST')).status, 200)
    const tokenAReLogin = 'student-a-session-relogin'
    tokens[0] = tokenAReLogin
    await createSession(env, {
      principalId: 'subscription-1',
      role: 'student',
      token: tokenAReLogin,
      lifetimeSeconds: 21_600,
      email: 'student-1@example.test',
    })
    const reloadedA = (await (await send('/api/community/posts', tokenAReLogin)).json()).items
      .find((post) => post.id === postA.id)
    assert.equal(reloadedA.isLiked, true)
    assert.equal(reloadedA.isSaved, true)
    assert.equal((await (await send('/api/community/mine', tokenAReLogin)).json()).items[0].id, postA.id)

    const reportA = database.prepare('SELECT id FROM community_reports WHERE post_id = ?').get(postA.id)
    assert.equal((await send(`/api/admin/reports/${reportA.id}`, 'administrator-session-token', 'POST', {
      action: 'hide',
    })).status, 200)
    assert.deepEqual((await (await send('/api/community/posts', tokens[0])).json()).items, [])
    assert.deepEqual((await (await send('/api/community/mine', tokens[0])).json()).items, [])
    assert.deepEqual((await (await send('/api/community/saved', tokens[1])).json()).items, [])

    const secondPost = await send('/api/community/posts', tokens[1], 'POST', { text: 'Post by student B' })
    const postB = (await secondPost.json()).item
    await send(`/api/community/posts/${postB.id}/report`, tokens[2], 'POST', { reason: 'Resolve only' })
    const reportB = database.prepare('SELECT id FROM community_reports WHERE post_id = ?').get(postB.id)
    assert.equal((await send(`/api/admin/reports/${reportB.id}`, 'administrator-session-token', 'POST', {
      action: 'resolve',
    })).status, 200)
    assert.equal(database.prepare('SELECT status FROM community_reports WHERE id = ?').get(reportB.id).status, 'resolved')
    assert.equal((await (await send('/api/community/posts', tokens[0])).json()).items[0].id, postB.id)
  } finally {
    database.close()
  }

  async function send(path, token, method = 'GET', body) {
    return worker.fetch(new Request(`https://worker.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env)
  }
})

function createD1() {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  database.exec(migration)

  const adapter = {
    prepare(query) {
      const createStatement = (values) => ({
        query,
        values,
        first: async () => database.prepare(query).get(...values) ?? null,
        all: async () => ({ results: database.prepare(query).all(...values) }),
        run: async () => {
          const result = database.prepare(query).run(...values)
          return { meta: { changes: result.changes } }
        },
      })
      return {
        ...createStatement([]),
        bind: (...values) => createStatement(values),
      }
    },
    async batch(statements) {
      const execute = database.transaction(() => statements.map(({ query, values }) =>
        database.prepare(query).run(...values),
      ))
      return execute().map((result) => ({ meta: { changes: result.changes } }))
    },
  }
  return { database, adapter }
}
