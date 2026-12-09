import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  FirebaseConfigurationError,
  FirebaseIdentityError,
} from '../server/firebase-auth.js'
import { createSqliteStore } from '../server/sqlite-store.js'

const bridgeModule = await importOptional('../server/worker-bridge.js')
const workerBridgeModule = await importOptional('../worker/src/services/firebase-bridge.js')

async function importOptional(path) {
  try {
    return await import(path)
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return null
    throw error
  }
}

function signature(secret, method, path, timestamp, nonce, body) {
  const bodyHash = createHash('sha256').update(body).digest('hex')
  const canonical = `${method}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`
  return createHmac('sha256', secret).update(canonical).digest('hex')
}

function requestHeaders(secret, path, body, nonce, timestamp) {
  return {
    'x-elite-key-id': 'test-key',
    'x-elite-timestamp': String(timestamp),
    'x-elite-nonce': nonce,
    'x-elite-signature': signature(secret, 'POST', path, timestamp, nonce, body),
  }
}

test('rejects invalid and replayed bridge signatures', async () => {
  assert.ok(bridgeModule, 'Signed Node bridge is not implemented')
  const secret = 'synthetic-bridge-secret-0123456789abcdef'
  const now = 1_767_225_600_000
  const usedNonces = new Set()
  const bridge = bridgeModule.createWorkerBridge({
    keys: { 'test-key': secret },
    now: () => now,
    store: {
      async consumeNonce(nonce) {
        if (usedNonces.has(nonce)) return false
        usedNonces.add(nonce)
        return true
      },
    },
    dependencies: {
      async verifyGoogleIdentityToken() {
        return { uid: 'synthetic-uid', email: 'student@example.test', displayName: 'Synthetic Student' }
      },
    },
  })
  const path = '/__internal/worker-bridge/verify-id-token'
  const body = Buffer.from(JSON.stringify({ idToken: 'synthetic-firebase-id-token' }))
  const headers = requestHeaders(secret, path, body, 'nonce-1234567890', Math.floor(now / 1000))

  assert.equal((await bridge.handle({ method: 'POST', path, headers, body })).status, 200)
  assert.equal((await bridge.handle({ method: 'POST', path, headers, body })).status, 409)
  assert.equal((await bridge.handle({
    method: 'POST',
    path,
    headers: { ...headers, 'x-elite-signature': '0'.repeat(64), 'x-elite-nonce': 'nonce-another-1234' },
    body,
  })).status, 401)
})

test('retains future-dated bridge nonces until their timestamp acceptance window closes', async () => {
  assert.ok(bridgeModule, 'Signed Node bridge is not implemented')
  const secret = 'synthetic-bridge-secret-0123456789abcdef'
  const now = 1_767_225_600_000
  let nonceExpiry
  const bridge = bridgeModule.createWorkerBridge({
    keys: { 'test-key': secret },
    now: () => now,
    store: {
      async consumeNonce(_nonce, expiresAt) {
        nonceExpiry = expiresAt
        return true
      },
    },
    dependencies: {
      async verifyGoogleIdentityToken() {
        return { uid: 'synthetic-uid', email: 'student@example.test', displayName: 'Synthetic Student' }
      },
    },
  })
  const path = '/__internal/worker-bridge/verify-id-token'
  const body = Buffer.from(JSON.stringify({ idToken: 'synthetic-firebase-id-token' }))
  const timestamp = Math.floor(now / 1000) + 60
  const headers = requestHeaders(secret, path, body, 'nonce-future-123456', timestamp)

  assert.equal((await bridge.handle({ method: 'POST', path, headers, body })).status, 200)
  assert.equal(nonceExpiry, timestamp + 61)
})

test('preserves Firebase identity rejection and configuration statuses', async () => {
  assert.ok(bridgeModule, 'Signed Node bridge is not implemented')
  const secret = 'synthetic-bridge-secret-0123456789abcdef'
  const now = 1_767_225_600_000
  const path = '/__internal/worker-bridge/verify-id-token'
  const body = Buffer.from(JSON.stringify({ idToken: 'synthetic-firebase-id-token' }))
  const request = (error, nonce) => {
    const bridge = bridgeModule.createWorkerBridge({
      keys: { 'test-key': secret },
      now: () => now,
      store: { async consumeNonce() { return true } },
      dependencies: {
        async verifyGoogleIdentityToken() { throw error },
      },
    })
    const headers = requestHeaders(secret, path, body, nonce, Math.floor(now / 1000))
    return bridge.handle({ method: 'POST', path, headers, body })
  }

  assert.equal((await request(new FirebaseIdentityError(), 'nonce-invalid-id-1234')).status, 401)
  assert.equal((await request(new FirebaseConfigurationError(), 'nonce-config-error-123')).status, 503)
})

test('preserves authentication and availability statuses in the Worker bridge client', async () => {
  assert.ok(workerBridgeModule, 'Worker Firebase bridge client is not implemented')
  const env = {
    BRIDGE_URL: 'http://127.0.0.1:3000',
    BRIDGE_KEY_ID: 'test-key',
    BRIDGE_SECRET: 'synthetic-bridge-secret-0123456789abcdef',
  }

  for (const [responseStatus, expectedStatus] of [[401, 401], [503, 503]]) {
    const bridge = workerBridgeModule.createFirebaseBridge(env, {
      fetchImpl: async () => new Response('{}', { status: responseStatus }),
    })
    await assert.rejects(
      bridge.verifyIdentity('synthetic-firebase-id-token'),
      (error) => error.status === expectedStatus,
    )
  }
})

test('preserves legacy scrypt access-code checks', async () => {
  assert.ok(bridgeModule, 'Signed Node bridge is not implemented')
  assert.equal(typeof bridgeModule.hashAccessCode, 'function')
  assert.equal(typeof bridgeModule.matchesAccessCode, 'function')
  const stored = await bridgeModule.hashAccessCode('ELITE-SYNTHETIC-CODE')
  assert.match(stored.codeSalt, /^[a-f0-9]{32}$/)
  assert.match(stored.codeHash, /^[a-f0-9]{128}$/)
  assert.equal(await bridgeModule.matchesAccessCode('elite-synthetic-code', stored), true)
  assert.equal(await bridgeModule.matchesAccessCode('wrong-code', stored), false)
  assert.ok(workerBridgeModule)
})

test('signs Worker requests for fixed bridge operations', async () => {
  assert.ok(workerBridgeModule, 'Worker Firebase bridge client is not implemented')
  const secret = 'synthetic-bridge-secret-0123456789abcdef'
  const now = 1_767_225_600_000
  let received
  const bridge = workerBridgeModule.createFirebaseBridge({
    BRIDGE_URL: 'http://127.0.0.1:3000',
    BRIDGE_KEY_ID: 'test-key',
    BRIDGE_SECRET: secret,
  }, {
    now: () => now,
    fetchImpl: async (url, init) => {
      received = { url: String(url), init }
      return new Response(JSON.stringify({
        uid: 'synthetic-uid',
        email: 'student@example.test',
        displayName: 'Synthetic Student',
      }), { status: 200 })
    },
  })

  const identity = await bridge.verifyIdentity('synthetic-firebase-id-token')
  assert.equal(identity.uid, 'synthetic-uid')
  assert.equal(received.url, 'http://127.0.0.1:3000/__internal/worker-bridge/verify-id-token')
  assert.equal(received.init.method, 'POST')
  const bodyHash = createHash('sha256').update(received.init.body).digest('hex')
  const timestamp = received.init.headers['x-elite-timestamp']
  const nonce = received.init.headers['x-elite-nonce']
  const canonical = `POST\n/__internal/worker-bridge/verify-id-token\n${timestamp}\n${nonce}\n${bodyHash}`
  assert.equal(
    received.init.headers['x-elite-signature'],
    createHmac('sha256', secret).update(canonical).digest('hex'),
  )
})

test('stores and expires bridge nonces atomically', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'elite-center-bridge-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = createSqliteStore(join(directory, 'bridge.sqlite'))

  try {
    assert.equal(store.consumeNonce('test-key:nonce-a', 120, 60), true)
    assert.equal(store.consumeNonce('test-key:nonce-a', 120, 60), false)
    assert.equal(store.consumeNonce('test-key:nonce-a', 240, 120), true)
  } finally {
    store.close()
  }
})
