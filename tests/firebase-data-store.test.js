import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createFirebaseDataStore,
} from '../server/firebase-data-store.js'
import { FirebaseConfigurationError } from '../server/firebase-auth.js'

function fakeDatabase() {
  const values = new Map()
  function assertFirebaseSafeKeys(value) {
    if (Array.isArray(value)) {
      value.forEach(assertFirebaseSafeKeys)
      return
    }
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      assert.doesNotMatch(key, /[.#$/\[\]\u0000-\u001f\u007f]/)
      assert.equal(key.trim(), key)
      assertFirebaseSafeKeys(child)
    }
  }

  const root = {
    child(key) {
      return {
        async get() {
          return {
            exists: () => values.has(key),
            val: () => structuredClone(values.get(key)),
          }
        },
        async set(value) {
          assertFirebaseSafeKeys(value)
          values.set(key, structuredClone(value))
        },
        async transaction(update) {
          const current = values.has(key) ? structuredClone(values.get(key)) : null
          const next = update(current)
          if (next === undefined) return { committed: false }
          assertFirebaseSafeKeys(next)
          values.set(key, structuredClone(next))
          return { committed: true }
        },
      }
    },
  }
  return { values, root }
}

function createStore(root) {
  return createFirebaseDataStore({
    databaseUrl: 'https://elite-center-default-rtdb.firebaseio.com',
    getConfiguredApp: () => ({}),
    databaseFactory: () => ({ ref: (path) => {
      assert.equal(path, 'elite_center_data')
      return root
    } }),
  })
}

test('Firebase store supports defaults, writes, and transactional updates', async () => {
  const { root, values } = fakeDatabase()
  const store = createStore(root)
  const fallback = { items: [] }

  const firstRead = await store.get('catalog', fallback)
  firstRead.items.push('local-only')
  assert.deepEqual(await store.get('catalog', fallback), { items: [] })

  await store.set('catalog', { items: ['math'] })
  const result = await store.update('catalog', fallback, (catalog) => {
    catalog.items.push('science')
    return catalog.items.length
  })

  assert.equal(result, 2)
  assert.deepEqual(values.get('catalog'), { items: ['math', 'science'] })
})

test('Firebase store round-trips email and UID object keys', async () => {
  const { root, values } = fakeDatabase()
  const store = createStore(root)
  const profiles = {
    profiles: {
      'student@example.test': { displayName: 'طالب' },
      'google.com:uid.with.periods': { displayName: 'طالب آخر' },
    },
  }

  await store.set('studentProfiles', profiles)
  assert.deepEqual(await store.get('studentProfiles', {}), profiles)
  assert.equal(JSON.stringify(values.get('studentProfiles')).includes('student@example.test'), false)

  await store.update('studentProfiles', { profiles: {} }, (value) => {
    value.profiles['new.student@example.test'] = { displayName: 'طالب جديد' }
    return true
  })
  assert.equal(
    (await store.get('studentProfiles', {})).profiles['new.student@example.test'].displayName,
    'طالب جديد',
  )
})

test('Firebase migration seeds missing values without replacing Firebase data', async () => {
  const { root, values } = fakeDatabase()
  const store = createStore(root)
  const directory = await mkdtemp(join(tmpdir(), 'elite-firebase-store-'))
  try {
    await writeFile(join(directory, 'catalog.json'), '{"grades":[1]}')
    values.set('catalog', { grades: [2] })
    await store.migrateLegacyFiles([
      { key: 'catalog', path: join(directory, 'catalog.json'), fallback: {} },
      { key: 'requests', path: join(directory, 'missing.json'), fallback: [] },
    ])
    assert.deepEqual(values.get('catalog'), { grades: [2] })
    assert.deepEqual(values.get('requests'), [])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('SQLite import only copies Firebase keys that do not already exist', async () => {
  const { root, values } = fakeDatabase()
  const store = createStore(root)
  values.set('catalog', { source: 'firebase' })

  const imported = await store.importFrom({
    entries: () => [
      { key: 'catalog', value: { source: 'sqlite' } },
      { key: 'requests', value: [] },
    ],
  })

  assert.equal(imported, 1)
  assert.deepEqual(values.get('catalog'), { source: 'firebase' })
  assert.deepEqual(values.get('requests'), [])
})

test('Firebase store rejects missing database configuration', () => {
  assert.throws(() => createFirebaseDataStore({ databaseUrl: '' }), FirebaseConfigurationError)
})
