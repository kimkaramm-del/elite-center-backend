import { createAccessCode, hashAccessCode } from '../auth/access-code.js'
import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession } from '../auth/sessions.js'
import { readCatalog } from '../db/catalog.js'
import { jsonResponse } from '../security.js'
import { createFirebaseBridge, FirebaseBridgeError } from '../services/firebase-bridge.js'

const registrationWindowMs = 15 * 60 * 1000
const maximumRegistrations = 4
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function handleSubscriptionRoute(request, env, dependencies = {}) {
  const { pathname } = new URL(request.url)
  const requestMatch = pathname.match(/^\/api\/admin\/requests\/([\da-f-]{36})$/i)
  const codeMatch = pathname.match(/^\/api\/admin\/codes\/([\da-f-]{36})$/i)
  const bridge = () => dependencies.bridge ?? createFirebaseBridge(env)

  let action
  if (request.method === 'POST' && pathname === '/api/requests') {
    action = () => register(request, env, bridge)
  } else if (request.method === 'DELETE' && requestMatch) {
    action = () => deleteRegistration(request, env, requestMatch[1])
  } else if (request.method === 'POST' && pathname === '/api/admin/codes') {
    action = () => createSubscription(request, env)
  } else if (['PATCH', 'DELETE'].includes(request.method) && codeMatch) {
    action = () => changeSubscription(request, env, codeMatch[1])
  } else {
    return null
  }

  if (!cookieCsrfIsValid(request, env)) return fail(request, env, 'تعذر التحقق من مصدر الطلب.', 403)
  if (pathname !== '/api/requests') {
    const session = await findSession(env, getRequestToken(request, ['elite_admin_session']))
    if (session?.role !== 'admin') return fail(request, env, 'سجّل الدخول إلى لوحة الإدارة.', 401)
  }
  try {
    return await action()
  } catch (error) {
    if (error instanceof SyntaxError) return fail(request, env, 'صيغة الطلب غير صحيحة.', 400)
    if (error instanceof RangeError) return fail(request, env, 'حجم الطلب أكبر من المسموح.', 413)
    if (error instanceof FirebaseBridgeError) {
      return fail(request, env, 'خدمة التحقق غير متاحة حالياً.', error.status)
    }
    throw error
  }
}

async function register(request, env, bridge) {
  const timestamp = currentTime(env)
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  await env.DB.prepare('DELETE FROM registration_attempts WHERE attempted_at <= ?')
    .bind(timestamp - registrationWindowMs).run()
  const recent = await env.DB.prepare('SELECT COUNT(*) AS total FROM registration_attempts WHERE ip = ?')
    .bind(ip).first()
  if (Number(recent.total) >= maximumRegistrations) {
    return fail(request, env, 'وصلت إلى الحد المؤقت للطلبات. حاول بعد قليل.', 429)
  }

  const payload = await readJson(request, 24_000)
  let identity = null
  if (Object.hasOwn(payload, 'googleIdToken')) {
    if (typeof payload.googleIdToken !== 'string' || payload.googleIdToken.length > 10_000) {
      return fail(request, env, 'رمز Google غير صالح.', 400)
    }
    identity = await bridge().verifyIdentity(payload.googleIdToken)
  }
  const submittedEmail = text(payload.email).toLowerCase()
  const identityEmail = identity?.email.toLowerCase()
  if (identity && submittedEmail && submittedEmail !== identityEmail) {
    return fail(request, env, 'يجب أن يطابق البريد الإلكتروني حساب Google الموثق.', 403)
  }
  const name = typeof payload.name === 'string' ? payload.name.trim() : (identity?.displayName ?? '').trim()
  const phone = text(payload.phone)
  const email = identityEmail ?? submittedEmail
  const gradeId = Number(payload.gradeId)
  const programType = payload.programType === undefined || payload.programType === 'center' ? 'center' : ''
  const subjectIds = Array.isArray(payload.subjectIds)
    ? [...new Set(payload.subjectIds.filter((id) => typeof id === 'string'))]
    : []
  if (name.length < 2 || name.length > 100 || !/^[+\d\s()-]{7,24}$/.test(phone) ||
      !emailPattern.test(email) || !programType || subjectIds.length < 1 || subjectIds.length > 8) {
    return fail(request, env, 'تحقق من الاسم والهاتف والبريد والمواد المختارة.', 400)
  }

  const catalog = await readCatalog(env.DB)
  if (catalog.settings.registrationOpen === false || catalog.settings.registrationOpen === 'false') {
    return fail(request, env, 'التسجيل مغلق حالياً. تواصل مع إدارة المركز.', 403)
  }
  const grade = catalog.grades.find((item) => item.id === gradeId)
  if (!grade) return fail(request, env, 'الصف المختار غير موجود.', 400)
  const subjects = subjectIds.map((id) => grade.subjects.find((subject) => subject.id === id))
  if (subjects.some((subject) => !subject)) {
    return fail(request, env, 'إحدى المواد المختارة غير متاحة لهذا الصف.', 400)
  }

  const id = crypto.randomUUID()
  const createdAt = new Date(timestamp).toISOString()
  // One statement, so two simultaneous submissions cannot both create a pending request.
  const inserted = await env.DB.prepare(`
    INSERT INTO registration_requests
      (id, name, email, phone, grade_id, grade_title, program_type, subject_ids_json,
       subject_names_json, status, status_message, firebase_uid, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM registration_requests
      WHERE email = ? AND grade_id = ? AND program_type = ? AND status = 'pending'
    )
  `).bind(
    id, name, email, phone, String(gradeId), grade.title, programType, JSON.stringify(subjectIds),
    JSON.stringify(subjects.map((subject) => subject.name)), identity?.uid ?? null, createdAt, createdAt,
    email, String(gradeId), programType,
  ).run()

  if (inserted.meta?.changes === 1) {
    await env.DB.prepare('INSERT INTO registration_attempts (ip, attempted_at) VALUES (?, ?)')
      .bind(ip, timestamp).run()
    return jsonResponse(request, env, publicRequest(await findRequest(env.DB, id)), 201)
  }

  const duplicate = await env.DB.prepare(`
    SELECT * FROM registration_requests
    WHERE email = ? AND grade_id = ? AND program_type = ? AND status = 'pending'
  `).bind(email, String(gradeId), programType).first()
  if (!identity) {
    return jsonResponse(request, env, {
      error: 'لديك طلب قيد المراجعة لهذا الصف بالفعل.', requestId: duplicate.id,
    }, 409)
  }
  if (duplicate.firebase_uid && duplicate.firebase_uid !== identity.uid) {
    return fail(request, env, 'طلب التسجيل مرتبط مسبقاً بحساب Google آخر.', 409)
  }
  await env.DB.prepare('UPDATE registration_requests SET firebase_uid = ? WHERE id = ?')
    .bind(identity.uid, duplicate.id).run()
  return jsonResponse(request, env, publicRequest(duplicate))
}

async function deleteRegistration(request, env, id) {
  const result = await env.DB.prepare('DELETE FROM registration_requests WHERE id = ?').bind(id).run()
  return result.meta?.changes > 0
    ? jsonResponse(request, env, { ok: true })
    : fail(request, env, 'الطلب غير موجود.', 404)
}

async function createSubscription(request, env) {
  const payload = await readJson(request, 4_000)
  const fields = subscriptionFields(payload, {})
  if (!fields) return fail(request, env, 'أدخل بريداً صحيحاً واسم الطالب والمرحلة.', 400)
  const code = createAccessCode()
  const hashes = await hashAccessCode(code)
  const id = crypto.randomUUID()
  const createdAt = new Date(currentTime(env)).toISOString()
  const inserted = await env.DB.prepare(`
    INSERT INTO subscriptions
      (id, email, student_name, grade, code_salt, code_hash, active, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM subscriptions WHERE lower(email) = ? AND active = 1)
  `).bind(id, fields.email, fields.studentName, fields.grade, hashes.codeSalt, hashes.codeHash,
    createdAt, createdAt, fields.email).run()
  if (inserted.meta?.changes !== 1) return fail(request, env, 'يوجد اشتراك نشط لهذا البريد.', 409)
  return jsonResponse(request, env, { item: await summary(env.DB, id), code }, 201)
}

async function changeSubscription(request, env, id) {
  const current = await env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first()
  if (!current) return fail(request, env, 'الاشتراك غير موجود.', 404)

  if (request.method === 'DELETE') {
    // Sessions, Google links, profiles and reactions are removed by ON DELETE CASCADE.
    await env.DB.prepare('DELETE FROM subscriptions WHERE id = ?').bind(id).run()
    return jsonResponse(request, env, { ok: true })
  }

  const payload = await readJson(request, 4_000)
  const updatedAt = new Date(currentTime(env)).toISOString()
  const revoke = () => env.DB.prepare(
    'UPDATE student_sessions SET revoked_at = ? WHERE subscription_id = ? AND revoked_at IS NULL',
  ).bind(updatedAt, id)
  const unlink = () => env.DB.prepare('DELETE FROM firebase_student_links WHERE subscription_id = ?').bind(id)

  if (payload.action === 'toggle') {
    const active = current.active === 1 ? 0 : 1
    await env.DB.batch([
      env.DB.prepare('UPDATE subscriptions SET active = ?, updated_at = ? WHERE id = ?')
        .bind(active, updatedAt, id),
      ...(active ? [] : [revoke()]),
    ])
    return jsonResponse(request, env, { item: await summary(env.DB, id) })
  }
  if (payload.action === 'reissue') {
    const code = createAccessCode()
    const hashes = await hashAccessCode(code)
    await env.DB.batch([
      env.DB.prepare(`
        UPDATE subscriptions SET code_salt = ?, code_hash = ?, active = 1, updated_at = ? WHERE id = ?
      `).bind(hashes.codeSalt, hashes.codeHash, updatedAt, id),
      revoke(),
      unlink(),
    ])
    return jsonResponse(request, env, { item: await summary(env.DB, id), code })
  }

  const fields = subscriptionFields(payload, current)
  if (!fields) return fail(request, env, 'بيانات الاشتراك غير صالحة.', 400)
  const emailChanged = fields.email !== String(current.email ?? '').toLowerCase()
  await env.DB.batch([
    env.DB.prepare('UPDATE subscriptions SET email = ?, student_name = ?, grade = ?, updated_at = ? WHERE id = ?')
      .bind(fields.email, fields.studentName, fields.grade, updatedAt, id),
    ...(emailChanged ? [revoke(), unlink()] : []),
  ])
  return jsonResponse(request, env, { item: await summary(env.DB, id) })
}

function subscriptionFields(payload, current) {
  const email = String(payload.email ?? current.email ?? '').trim().toLowerCase()
  const studentName = String(payload.studentName ?? current.student_name ?? '').trim()
  const grade = String(payload.grade ?? current.grade ?? '').trim()
  return emailPattern.test(email) && studentName && studentName.length <= 100 && grade && grade.length <= 100
    ? { email, studentName, grade }
    : null
}

async function summary(db, id) {
  const row = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first()
  return {
    id: row.id,
    email: row.email,
    studentName: row.student_name,
    grade: row.grade,
    active: row.active === 1,
    createdAt: row.created_at,
  }
}

function findRequest(db, id) {
  return db.prepare('SELECT * FROM registration_requests WHERE id = ?').bind(id).first()
}

function publicRequest(row) {
  return {
    id: row.id,
    status: row.status,
    statusMessage: row.status_message,
    gradeTitle: row.grade_title,
    programType: 'center',
    subjects: JSON.parse(row.subject_names_json),
    createdAt: row.created_at,
  }
}

async function readJson(request, maximumBytes) {
  const body = await request.text()
  if (new TextEncoder().encode(body).length > maximumBytes) throw new RangeError('Body too large.')
  const payload = JSON.parse(body)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new SyntaxError('Body must be an object.')
  }
  return payload
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function currentTime(env) {
  return typeof env.now === 'function' ? env.now() : Date.now()
}

function fail(request, env, error, status) {
  return jsonResponse(request, env, { error }, status)
}
