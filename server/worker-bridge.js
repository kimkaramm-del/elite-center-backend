import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { FirebaseConfigurationError, FirebaseIdentityError } from './firebase-auth.js'

const deriveAccessCodeHash = promisify(scrypt)
const accessCodeHashBytes = 64
const maximumBodyBytes = 64_000
const maximumClockSkewSeconds = 60
const bridgeOperations = new Set([
  'verify-id-token',
  'send-push',
  'hash-access-code',
  'verify-access-code',
])

class BridgeInputError extends Error {}

class BridgeUnavailableError extends Error {}

export function createWorkerBridge({ keys, store, dependencies = {}, now = Date.now }) {
  return {
    async handle({ method, path, headers, body }) {
      const requestBody = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '')
      if (requestBody.length > maximumBodyBytes) return failure(413, 'Request is too large.')
      if (method !== 'POST' || !isValidPath(path)) return failure(404, 'Route not found.')
      if (getHeader(headers, 'origin')) return failure(403, 'Request is not allowed.')

      const keyId = getHeader(headers, 'x-elite-key-id')
      const secret = keys?.[keyId]
      const timestamp = getHeader(headers, 'x-elite-timestamp')
      const nonce = getHeader(headers, 'x-elite-nonce')
      const suppliedSignature = getHeader(headers, 'x-elite-signature')
      if (!validKeyId(keyId) || typeof secret !== 'string' ||
          Buffer.byteLength(secret) < 32 ||
          !/^\d{10}$/.test(timestamp) ||
          !/^[A-Za-z0-9_-]{16,128}$/.test(nonce) ||
          !/^[a-f0-9]{64}$/.test(suppliedSignature)) {
        return failure(401, 'Bridge authentication failed.')
      }

      const timestampSeconds = Number(timestamp)
      const nowSeconds = Math.floor(now() / 1000)
      if (Math.abs(nowSeconds - timestampSeconds) > maximumClockSkewSeconds) {
        return failure(401, 'Bridge authentication failed.')
      }

      const bodyDigest = createHash('sha256').update(requestBody).digest('hex')
      const canonical = `${method}\n${path}\n${timestamp}\n${nonce}\n${bodyDigest}`
      const expectedSignature = createHmac('sha256', secret).update(canonical).digest()
      const actualSignature = Buffer.from(suppliedSignature, 'hex')
      if (!timingSafeEqual(expectedSignature, actualSignature)) {
        return failure(401, 'Bridge authentication failed.')
      }

      if (typeof store?.consumeNonce !== 'function') {
        return failure(503, 'Bridge replay protection is unavailable.')
      }
      let nonceAccepted
      try {
        nonceAccepted = await store.consumeNonce(
          `${keyId}:${nonce}`,
          timestampSeconds + maximumClockSkewSeconds + 1,
          nowSeconds,
        )
      } catch {
        return failure(503, 'Bridge replay protection is unavailable.')
      }
      if (nonceAccepted !== true) return failure(409, 'Bridge request was already used.')

      let payload
      try {
        payload = JSON.parse(requestBody.toString('utf8'))
      } catch {
        return failure(400, 'Request payload is invalid.')
      }

      const operation = path.slice('/__internal/worker-bridge/'.length)
      try {
        const result = await dispatch(operation, payload, dependencies)
        return { status: 200, body: result }
      } catch (error) {
        if (error instanceof BridgeInputError) return failure(400, 'Bridge operation was rejected.')
        if (error instanceof BridgeUnavailableError) return failure(503, 'Bridge operation is unavailable.')
        if (error instanceof FirebaseIdentityError) return failure(401, 'Firebase identity was rejected.')
        if (error instanceof FirebaseConfigurationError) return failure(503, 'Firebase identity verification is unavailable.')
        return failure(502, 'Bridge operation failed.')
      }
    },
  }
}

export function parseWorkerBridgeKeys(value) {
  if (!value) return {}
  let keys
  try {
    keys = JSON.parse(value)
  } catch {
    throw new Error('Worker bridge key configuration is invalid.')
  }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys) ||
      Object.entries(keys).some(([id, secret]) => !validKeyId(id) ||
        typeof secret !== 'string' || Buffer.byteLength(secret) < 32)) {
    throw new Error('Worker bridge key configuration is invalid.')
  }
  return keys
}

export async function hashAccessCode(code) {
  if (typeof code !== 'string' || code.length < 1 || code.length > 200) {
    throw new TypeError('Access code is invalid.')
  }
  const salt = randomBytes(16)
  const hash = await deriveAccessCodeHash(code.trim().toUpperCase(), salt, accessCodeHashBytes)
  return { codeSalt: salt.toString('hex'), codeHash: hash.toString('hex') }
}

export async function matchesAccessCode(code, record) {
  if (typeof code !== 'string' || code.length > 200 ||
      !/^[a-f0-9]{32}$/.test(record?.codeSalt ?? '') ||
      !/^[a-f0-9]{128}$/.test(record?.codeHash ?? '')) {
    return false
  }
  const expectedHash = Buffer.from(record.codeHash, 'hex')
  const actualHash = await deriveAccessCodeHash(
    code.trim().toUpperCase(),
    Buffer.from(record.codeSalt, 'hex'),
    accessCodeHashBytes,
  )
  return timingSafeEqual(expectedHash, actualHash)
}

function isValidPath(path) {
  if (typeof path !== 'string' || path.includes('?') || path.includes('#')) return false
  const prefix = '/__internal/worker-bridge/'
  if (!path.startsWith(prefix)) return false
  return bridgeOperations.has(path.slice(prefix.length))
}

async function dispatch(operation, payload, dependencies) {
  if (operation === 'verify-id-token') {
    if (typeof payload?.idToken !== 'string' || payload.idToken.length > 10_000 ||
        payload.idToken.length < 20) {
      throw new BridgeInputError('Identity verification input is invalid.')
    }
    if (typeof dependencies.verifyGoogleIdentityToken !== 'function') throw new BridgeUnavailableError()
    const identity = await dependencies.verifyGoogleIdentityToken(payload.idToken)
    return {
      uid: identity.uid,
      email: identity.email,
      displayName: identity.displayName,
    }
  }

  if (operation === 'send-push') {
    if (!Array.isArray(payload?.fids) || payload.fids.length > 500 ||
        typeof payload.title !== 'string' || payload.title.length > 200 ||
        typeof payload.body !== 'string' || payload.body.length > 2_000) {
      throw new BridgeInputError('Push request is invalid.')
    }
    if (typeof dependencies.sendFirebasePush !== 'function') throw new BridgeUnavailableError()
    return dependencies.sendFirebasePush(payload.fids, {
      title: payload.title,
      body: payload.body,
      data: payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
        ? payload.data
        : {},
    })
  }

  if (operation === 'hash-access-code') {
    if (typeof payload?.code !== 'string' || payload.code.length < 1 || payload.code.length > 200) {
      throw new BridgeInputError('Access code is invalid.')
    }
    return hashAccessCode(payload?.code)
  }
  if (operation === 'verify-access-code') {
    if (typeof payload?.code !== 'string' || payload.code.length > 200) {
      throw new BridgeInputError('Access code is invalid.')
    }
    const valid = await matchesAccessCode(payload?.code, {
      codeSalt: payload?.codeSalt,
      codeHash: payload?.codeHash,
    })
    return { valid }
  }
  throw new TypeError('Bridge operation is not supported.')
}

function getHeader(headers, name) {
  if (headers instanceof Headers) return headers.get(name) ?? ''
  const value = headers?.[name] ?? headers?.[name.toLowerCase()]
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')
}

function validKeyId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value)
}

function failure(status, message) {
  return { status, body: { error: message } }
}
