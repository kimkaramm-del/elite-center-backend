const scheme = 'sha256$'

export function createAccessCode() {
  return `ELITE-${randomHex(16).toUpperCase()}`
}

// Student codes carry 128 random bits, so a salted SHA-256 is enough and fits the Workers CPU limit.
// Never use this for human-chosen passwords.
export async function hashAccessCode(code) {
  const codeSalt = randomHex(16)
  return { codeSalt, codeHash: scheme + await digest(codeSalt, code) }
}

// Hashes imported from the Node server (scrypt) never match here; those codes must be reissued.
export async function matchesAccessCode(code, { codeSalt, codeHash }) {
  if (!codeSalt || !codeHash?.startsWith(scheme)) return false
  const expected = codeHash.slice(scheme.length)
  const actual = await digest(codeSalt, code)
  let difference = actual.length ^ expected.length
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index)
  }
  return difference === 0
}

async function digest(salt, code) {
  const bytes = new TextEncoder().encode(`${salt}\0${code}`)
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

function randomHex(length) {
  return toHex(crypto.getRandomValues(new Uint8Array(length)))
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
