import { readFileSync } from 'node:fs'
import { getDatabaseWithUrl } from 'firebase-admin/database'
import { FirebaseConfigurationError, getConfiguredFirebaseApp } from './firebase-auth.js'

const dataPath = 'elite_center_data'
const keyPattern = /^[A-Za-z][A-Za-z0-9_-]{0,80}$/
const encodedKeyPrefix = '__elite_key_v1__'
const invalidFirebaseKeyCharacters = /[.#$/\[\]\u0000-\u001f\u007f]/

function normalizeDatabaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return ''
  const cleaned = rawUrl.trim().replace(/^['"]+|['"]+$/g, '').trim()
  if (!cleaned) return ''
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned) && !cleaned.startsWith('localhost')) {
    return `https://${cleaned}`
  }
  if (cleaned.startsWith('localhost')) {
    return `http://${cleaned}`
  }
  return cleaned
}

function jsonValue(value) {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new TypeError('Firebase data values must be JSON serializable.')
  return JSON.parse(serialized)
}

function encodeKey(key) {
  if (!invalidFirebaseKeyCharacters.test(key) && key.trim() === key &&
      !key.startsWith(encodedKeyPrefix)) return key
  return `${encodedKeyPrefix}${Buffer.from(key, 'utf8').toString('base64url')}`
}

function decodeKey(key) {
  if (!key.startsWith(encodedKeyPrefix)) return key
  const encoded = key.slice(encodedKeyPrefix.length)
  const decoded = Buffer.from(encoded, 'base64url').toString('utf8')
  return Buffer.from(decoded, 'utf8').toString('base64url') === encoded ? decoded : key
}

function mapValueKeys(value, mapKey) {
  if (Array.isArray(value)) return value.map((item) => mapValueKeys(item, mapKey))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    mapKey(key),
    mapValueKeys(item, mapKey),
  ]))
}

function encodeValue(value) {
  return mapValueKeys(value, encodeKey)
}

function decodeValue(value) {
  return mapValueKeys(value, decodeKey)
}

export function createFirebaseDataStore({
  databaseUrl = process.env.FIREBASE_DATABASE_URL,
  getConfiguredApp = getConfiguredFirebaseApp,
  databaseFactory = (app, databaseUrl) => getDatabaseWithUrl(databaseUrl, app),
} = {}) {
  const normalizedUrl = normalizeDatabaseUrl(databaseUrl)

  if (!normalizedUrl) {
    throw new FirebaseConfigurationError('Firebase Realtime Database URL is not configured.')
  }

  let url
  try {
    url = new URL(normalizedUrl)
  } catch {
    throw new FirebaseConfigurationError('Firebase Realtime Database URL is invalid.')
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
    throw new FirebaseConfigurationError('Firebase Realtime Database URL must use HTTPS.')
  }

  let dataReference
  try {
    dataReference = databaseFactory(getConfiguredApp(), url.toString()).ref(dataPath)
  } catch (error) {
    // Keep the specific configuration message (e.g. invalid service-account JSON,
    // project ID mismatch) instead of hiding it behind a generic error.
    if (error instanceof FirebaseConfigurationError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new FirebaseConfigurationError(
      `Firebase Realtime Database could not be initialized: ${reason}`,
    )
  }

  function referenceFor(key) {
    if (typeof key !== 'string' || !keyPattern.test(key)) {
      throw new TypeError('Firebase data keys must be valid path segments.')
    }
    return dataReference.child(key)
  }

  async function get(key, fallback) {
    const snapshot = await referenceFor(key).get()
    return snapshot.exists() ? decodeValue(snapshot.val()) : structuredClone(fallback)
  }

  async function set(key, value) {
    const serializableValue = jsonValue(value)
    await referenceFor(key).set(encodeValue(serializableValue))
    return serializableValue
  }

  async function update(key, fallback, mutator) {
    let result
    const transaction = await referenceFor(key).transaction((current) => {
      const value = current === null ? structuredClone(fallback) : decodeValue(current)
      result = mutator(value)
      if (result && typeof result.then === 'function') {
        throw new TypeError('Firebase data mutators must be synchronous.')
      }
      return encodeValue(jsonValue(value))
    })
    return transaction.committed ? result : undefined
  }

  async function migrateLegacyFiles(entries) {
    for (const { key, path, fallback } of entries) {
      let value = fallback
      try {
        value = JSON.parse(readFileSync(path, 'utf8'))
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await referenceFor(key).transaction((current) =>
        current === null ? encodeValue(value) : undefined,
      )
    }
  }

  async function importFrom(sourceStore) {
    let imported = 0
    for (const { key, value } of sourceStore.entries()) {
      const serializableValue = jsonValue(value)
      const result = await referenceFor(key).transaction((current) =>
        current === null ? encodeValue(serializableValue) : undefined,
      )
      if (result.committed) imported += 1
    }
    return imported
  }

  return { get, set, update, migrateLegacyFiles, importFrom }
}
