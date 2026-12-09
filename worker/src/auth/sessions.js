const studentRoles = new Set(['student', 'teacher'])
const administrativeRoles = new Set(['admin', 'staff'])

export async function createSession(env, { principalId, role, token, lifetimeSeconds, email = null }) {
  if (!env?.DB || typeof env.DB.prepare !== 'function') {
    throw new TypeError('D1 database binding is unavailable.')
  }
  if (typeof principalId !== 'string' || principalId.length === 0 ||
      typeof token !== 'string' || token.length < 16 || token.length > 512 ||
      !Number.isInteger(lifetimeSeconds) || lifetimeSeconds < 1 ||
      lifetimeSeconds > 86_400 ||
      (!studentRoles.has(role) && !administrativeRoles.has(role))) {
    throw new TypeError('Session input is invalid.')
  }

  const now = currentTime(env)
  const createdAt = new Date(now).toISOString()
  const expiresAt = new Date(now + lifetimeSeconds * 1000).toISOString()
  const tokenHash = await hashToken(token)
  const id = crypto.randomUUID()

  if (studentRoles.has(role)) {
    await env.DB.prepare(`
      INSERT INTO student_sessions
        (id, token_hash, role, subscription_id, teacher_uid, email, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      tokenHash,
      role,
      role === 'student' ? principalId : null,
      role === 'teacher' ? principalId : null,
      email,
      createdAt,
      expiresAt,
    ).run()
  } else if (role === 'admin') {
    await env.DB.prepare(`
      INSERT INTO admin_sessions (id, token_hash, principal_id, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).bind(id, tokenHash, principalId, createdAt, expiresAt).run()
  } else {
    await env.DB.prepare(`
      INSERT INTO staff_sessions (id, token_hash, staff_id, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).bind(id, tokenHash, principalId, createdAt, expiresAt).run()
  }

  return { createdAt, expiresAt }
}

export async function findSession(env, token) {
  if (!env?.DB || typeof env.DB.prepare !== 'function' ||
      typeof token !== 'string' || token.length < 16 || token.length > 512) {
    return null
  }

  const tokenHash = await hashToken(token)
  const now = new Date(currentTime(env)).toISOString()
  const queries = [
    {
      table: 'student_sessions',
      sql: `SELECT role, subscription_id, teacher_uid, email, created_at, expires_at
        FROM student_sessions
        WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
    },
    {
      table: 'admin_sessions',
      sql: `SELECT 'admin' AS role, principal_id AS principal_id, created_at, expires_at
        FROM admin_sessions
        WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
    },
    {
      table: 'staff_sessions',
      sql: `SELECT 'staff' AS role, staff_id AS principal_id, created_at, expires_at
        FROM staff_sessions
        WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
    },
  ]

  for (const { table, sql } of queries) {
    const row = await env.DB.prepare(sql).bind(tokenHash, now).first()
    if (!row) continue

    await env.DB.prepare(`UPDATE ${table} SET last_used_at = ? WHERE token_hash = ?`)
      .bind(now, tokenHash)
      .run()
    const principalId = row.role === 'student'
      ? row.subscription_id
      : row.role === 'teacher'
        ? row.teacher_uid
        : row.principal_id
    return {
      principalId,
      role: row.role,
      email: row.email ?? null,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    }
  }

  return null
}

export async function revokeSession(env, token) {
  if (!env?.DB || typeof env.DB.prepare !== 'function' ||
      typeof token !== 'string' || token.length < 16 || token.length > 512) {
    return false
  }

  const tokenHash = await hashToken(token)
  const revokedAt = new Date(currentTime(env)).toISOString()
  let changed = false
  for (const table of ['student_sessions', 'admin_sessions', 'staff_sessions']) {
    const result = await env.DB.prepare(`
      UPDATE ${table}
      SET revoked_at = ?
      WHERE token_hash = ? AND revoked_at IS NULL
    `).bind(revokedAt, tokenHash).run()
    changed = changed || result.meta?.changes > 0
  }
  return changed
}

async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return toHex(new Uint8Array(digest))
}

function currentTime(env) {
  return typeof env.now === 'function' ? env.now() : Date.now()
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
