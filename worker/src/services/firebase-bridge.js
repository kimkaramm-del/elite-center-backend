const bridgeOperations = new Set([
  'verify-id-token',
  'send-push',
  'hash-access-code',
  'verify-access-code',
])

export class FirebaseBridgeError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

export function createFirebaseBridge(env, { fetchImpl = fetch, now = Date.now } = {}) {
  let baseUrl
  try {
    baseUrl = validateBridgeUrl(env?.BRIDGE_URL)
  } catch {
    throw new FirebaseBridgeError('Firebase bridge URL is unavailable.', 503)
  }
  const keyId = env?.BRIDGE_KEY_ID
  const secret = env?.BRIDGE_SECRET
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(keyId) ||
      typeof secret !== 'string' || new TextEncoder().encode(secret).length < 32) {
    throw new FirebaseBridgeError('Firebase bridge credentials are unavailable.', 503)
  }

  async function call(operation, payload) {
    if (!bridgeOperations.has(operation)) throw new TypeError('Firebase bridge operation is unsupported.')
    const path = `/__internal/worker-bridge/${operation}`
    const body = JSON.stringify(payload)
    const timestamp = String(Math.floor(now() / 1000))
    const nonce = createNonce()
    const bodyDigest = await digestHex(new TextEncoder().encode(body))
    const canonical = `POST\n${path}\n${timestamp}\n${nonce}\n${bodyDigest}`
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signatureBytes = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(canonical)),
    )
    const signature = toHex(signatureBytes)

    let response
    try {
      response = await fetchImpl(new URL(path, baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-elite-key-id': keyId,
          'x-elite-timestamp': timestamp,
          'x-elite-nonce': nonce,
          'x-elite-signature': signature,
        },
        body,
      })
    } catch {
      throw new FirebaseBridgeError('Firebase bridge is unavailable.', 503)
    }
    if (!response.ok) {
      const status = response.status === 401 || response.status === 403
        ? 401
        : response.status === 503
          ? 503
          : 502
      throw new FirebaseBridgeError('Firebase bridge rejected the operation.', status)
    }

    try {
      return await response.json()
    } catch {
      throw new FirebaseBridgeError('Firebase bridge returned an invalid response.', 502)
    }
  }

  return {
    async verifyIdentity(idToken) {
      const identity = await call('verify-id-token', { idToken })
      if (typeof identity.uid !== 'string' ||
          typeof identity.email !== 'string' ||
          typeof identity.displayName !== 'string') {
        throw new FirebaseBridgeError('Firebase bridge returned an invalid identity.', 502)
      }
      return identity
    },
    sendPush(payload) {
      return call('send-push', payload)
    },
    hashAccessCode(code) {
      return call('hash-access-code', { code })
    },
    async matchesAccessCode(code, record) {
      const result = await call('verify-access-code', {
        code,
        codeSalt: record.codeSalt,
        codeHash: record.codeHash,
      })
      if (typeof result.valid !== 'boolean') {
        throw new FirebaseBridgeError('Firebase bridge returned an invalid access-code result.', 502)
      }
      return result.valid
    },
  }
}

function validateBridgeUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('Firebase bridge URL is invalid.')
  }
  const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if ((!isLoopback && url.protocol !== 'https:') ||
      (isLoopback && !['http:', 'https:'].includes(url.protocol)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Firebase bridge URL is invalid.')
  }
  return url
}

function createNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return encodeBase64Url(bytes)
}

function encodeBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function digestHex(bytes) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
