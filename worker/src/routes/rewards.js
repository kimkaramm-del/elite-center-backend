import { calculateRewardSummary, validRewardMonth } from '../../../server/rewards.js'
import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { readRewards, isRewardMonthClosed, submissionFromRow } from '../db/rewards.js'
import { jsonResponse } from '../security.js'

const mutationWindowMs = 10 * 60 * 1000
const mutationLimits = { homework: 20, objection: 5 }
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export async function handleRewardRoute(request, env) {
  const url = new URL(request.url)
  const route = `${request.method} ${url.pathname}`
  if (![
    'GET /api/rewards',
    'POST /api/rewards/homework',
    'POST /api/rewards/objection',
  ].includes(route)) return null

  const token = getRequestToken(request, ['elite_student_session'])
  const session = await findSession(env, token)
  if (!session) return fail(request, env, 'سجّل الدخول إلى حساب الطالب.', 401)
  if (session.role !== 'student') {
    return fail(request, env, 'حساب المكافآت متاح للطلاب المسجلين فقط.', 403)
  }

  const subscription = await env.DB.prepare(`
    SELECT * FROM subscriptions WHERE id = ? AND active = 1
  `).bind(session.principalId).first()
  if (!subscription) {
    await revokeSession(env, token)
    return fail(request, env, 'الاشتراك غير فعال.', 403)
  }

  if (request.method !== 'GET' && !cookieCsrfIsValid(request, env)) {
    return fail(request, env, 'تعذر التحقق من مصدر الطلب.', 403)
  }

  if (route === 'GET /api/rewards') return readStudentRewards(request, env, url, subscription)
  if (route === 'POST /api/rewards/homework') return submitHomework(request, env, subscription)
  return submitObjection(request, env, subscription)
}

async function readStudentRewards(request, env, url, subscription) {
  const month = url.searchParams.get('month') ?? currentDate(env).slice(0, 7)
  if (!validRewardMonth(month)) return fail(request, env, 'الشهر المطلوب غير صالح.', 400)

  const [rewards, attendanceRows, markRows] = await Promise.all([
    readRewards(env.DB),
    env.DB.prepare(`
      SELECT date, student_id AS studentId, status,
        date || ':' || grade_id || ':' || subject_id || ':' || student_id AS id
      FROM attendance_records WHERE student_id = ?
    `).bind(subscription.id).all(),
    env.DB.prepare(`
      SELECT id, subscription_id AS subscriptionId, subject, score,
        max_score AS maxScore, date
      FROM marks WHERE subscription_id = ?
    `).bind(subscription.id).all(),
  ])

  const student = {
    id: subscription.id,
    grade: subscription.grade,
    gradeId: numberOrNull(subscription.grade_id),
    subjectIds: parseArray(subscription.subject_ids_json),
    subjectNames: parseArray(subscription.subject_names_json),
  }
  const attendance = attendanceRows.results
  const marks = markRows.results
  const summary = calculateRewardSummary({
    month,
    subscriptionId: subscription.id,
    attendance,
    marks,
    rewards,
    subscription: student,
  })
  const referralCode = await ensureReferralCode(env.DB, subscription.id, currentDate(env))
  const assignments = rewards.assignments.filter((item) =>
    item.status === 'published' && matchesStudent(item, student))
    .map(({ id, title, dueAt, subject }) => ({ id, title, dueAt, subject }))
  return jsonResponse(request, env, {
    ...summary,
    referralCode,
    assignments,
    submissions: rewards.submissions.filter((item) => item.subscriptionId === subscription.id),
  })
}

async function submitHomework(request, env, subscription) {
  if (!isJsonRequest(request)) return fail(request, env, 'يجب إرسال تسليم الواجب بصيغة JSON.', 415)
  if (!await consumeMutationLimit(env.DB, subscription.id, 'homework', mutationLimits.homework, currentTime(env))) {
    return limited(request, env, 'عدد تسليمات الواجب كثير جداً. انتظر قليلاً ثم حاول مجدداً.')
  }

  let payload
  try {
    payload = await readJson(request, 5_000)
  } catch (error) {
    return fail(request, env, error instanceof RangeError ? 'حجم الطلب أكبر من المسموح.' : 'صيغة الطلب غير صالحة.',
      error instanceof RangeError ? 413 : 400)
  }
  const assignmentId = typeof payload.assignmentId === 'string' ? payload.assignmentId : ''
  const text = typeof payload.text === 'string' ? payload.text.trim() : ''
  if (!/^[\da-f-]{36}$/i.test(assignmentId) || !text || text.length > 2000) {
    return fail(request, env, 'أدخل واجباً صالحاً ونصاً لا يتجاوز 2000 حرف.', 400)
  }

  const assignmentRow = await env.DB.prepare(`
    SELECT id, grade_id, subject_id, due_at, status, item_json
    FROM reward_assignments WHERE id = ? AND status = 'published'
  `).bind(assignmentId).first()
  if (!assignmentRow) return fail(request, env, 'الواجب غير موجود أو غير متاح.', 400)
  const assignment = parseObject(assignmentRow.item_json)
  const student = {
    grade: subscription.grade,
    gradeId: numberOrNull(subscription.grade_id),
    subjectIds: parseArray(subscription.subject_ids_json),
    subjectNames: parseArray(subscription.subject_names_json),
  }
  if (!matchesStudent(assignment, student)) {
    return fail(request, env, 'هذا الواجب غير مخصص لاشتراكك.', 400)
  }
  const month = String(assignment.dueAt ?? assignmentRow.due_at).slice(0, 7)
  if (await isRewardMonthClosed(env.DB, month)) {
    return fail(request, env, 'أُغلق كشف شهر هذا الواجب ولم يعد التسليم متاحاً.', 400)
  }

  const existing = await env.DB.prepare(`
    SELECT * FROM reward_submissions WHERE assignment_id = ? AND subscription_id = ?
  `).bind(assignmentId, subscription.id).first()
  if (existing?.status === 'approved') return fail(request, env, 'تم اعتماد تسليمك لهذا الواجب.', 400)

  const submittedAt = currentDate(env)
  const id = existing?.id ?? crypto.randomUUID()
  await env.DB.prepare(`
    INSERT INTO reward_submissions
      (id, assignment_id, subscription_id, text, submitted_at, status, reviewed_at, reviewed_by, review_reason)
    VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, '')
    ON CONFLICT(assignment_id, subscription_id) DO UPDATE SET
      text = excluded.text,
      submitted_at = excluded.submitted_at,
      status = 'pending',
      reviewed_at = NULL,
      reviewed_by = NULL,
      review_reason = ''
    WHERE reward_submissions.status <> 'approved'
  `).bind(id, assignmentId, subscription.id, text, submittedAt).run()
  const saved = await env.DB.prepare(`
    SELECT * FROM reward_submissions WHERE assignment_id = ? AND subscription_id = ?
  `).bind(assignmentId, subscription.id).first()
  if (!saved || saved.status !== 'pending') {
    return fail(request, env, 'تم اعتماد تسليمك لهذا الواجب.', 409)
  }
  return jsonResponse(request, env, { item: submissionFromRow(saved) }, 201)
}

async function submitObjection(request, env, subscription) {
  if (!isJsonRequest(request)) return fail(request, env, 'يجب إرسال الاعتراض بصيغة JSON.', 415)
  if (!await consumeMutationLimit(env.DB, subscription.id, 'objection', mutationLimits.objection, currentTime(env))) {
    return limited(request, env, 'طلبات الاعتراض كثيرة جداً. انتظر قليلاً ثم حاول مجدداً.')
  }

  let payload
  try {
    payload = await readJson(request, 2_000)
  } catch (error) {
    return fail(request, env, error instanceof RangeError ? 'حجم الطلب أكبر من المسموح.' : 'صيغة الطلب غير صالحة.',
      error instanceof RangeError ? 413 : 400)
  }
  const month = payload.month
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (!validRewardMonth(month) || reason.length < 5 || reason.length > 1000) {
    return fail(request, env, 'اختر شهراً صالحاً واكتب سبب الاعتراض (5 إلى 1000 حرف).', 400)
  }

  const row = await env.DB.prepare(`
    SELECT id, item_json FROM reward_statements
    WHERE subscription_id = ? AND month = ? AND status = 'review' AND review_until >= ?
  `).bind(subscription.id, month, currentDate(env)).first()
  if (!row) return fail(request, env, 'انتهت مهلة الاعتراض أو لا يوجد كشف قيد المراجعة.', 409)
  const statement = parseObject(row.item_json)
  if (statement.objection?.status === 'open') {
    return fail(request, env, 'لديك اعتراض مفتوح على هذا الكشف بالفعل.', 409)
  }
  statement.objection = { status: 'open', reason, createdAt: currentDate(env) }
  const saved = await env.DB.prepare(`
    UPDATE reward_statements SET item_json = ?
    WHERE id = ? AND status = 'review' AND review_until >= ?
      AND COALESCE(json_extract(item_json, '$.objection.status'), '') <> 'open'
  `).bind(JSON.stringify(statement), row.id, currentDate(env)).run()
  if (!changed(saved)) {
    return fail(request, env, 'انتهت مهلة الاعتراض أو لديك اعتراض مفتوح بالفعل.', 409)
  }
  return jsonResponse(request, env, { ok: true }, 201)
}

async function ensureReferralCode(db, subscriptionId, createdAt) {
  const existing = await db.prepare(
    'SELECT code FROM reward_referral_codes WHERE subscription_id = ?',
  ).bind(subscriptionId).first()
  if (existing) return existing.code

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = hex(crypto.getRandomValues(new Uint8Array(6))).toUpperCase()
    await db.prepare(`
      INSERT OR IGNORE INTO reward_referral_codes (subscription_id, code, created_at)
      VALUES (?, ?, ?)
    `).bind(subscriptionId, code, createdAt).run()
    const saved = await db.prepare(
      'SELECT code FROM reward_referral_codes WHERE subscription_id = ?',
    ).bind(subscriptionId).first()
    if (saved) return saved.code
  }
  throw new Error('Unable to allocate a unique referral code.')
}

async function consumeMutationLimit(db, subscriptionId, action, maximum, now) {
  await db.prepare('DELETE FROM reward_mutation_attempts WHERE attempted_at <= ?')
    .bind(now - mutationWindowMs).run()
  const result = await db.prepare(`
    INSERT INTO reward_mutation_attempts (subscription_id, action, attempted_at)
    SELECT ?, ?, ?
    WHERE (
      SELECT COUNT(*) FROM reward_mutation_attempts
      WHERE subscription_id = ? AND action = ? AND attempted_at > ?
    ) < ?
  `).bind(subscriptionId, action, now, subscriptionId, action, now - mutationWindowMs, maximum).run()
  return changed(result)
}

function matchesStudent(assignment, student) {
  const sameGrade = Number(student.gradeId) === Number(assignment.gradeId) ||
    (student.gradeId === null && student.grade === assignment.gradeTitle)
  const subjectAllowed =
    (!student.subjectIds.length || student.subjectIds.includes(assignment.subjectId)) &&
    (!student.subjectNames.length || student.subjectNames.includes(assignment.subject))
  return sameGrade && subjectAllowed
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

function parseArray(value) {
  try {
    const parsed = JSON.parse(value ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseObject(value) {
  try {
    const parsed = JSON.parse(value ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function numberOrNull(value) {
  return value === null || value === undefined || value === '' ? null : Number(value)
}

function isJsonRequest(request) {
  return String(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')
}

function currentTime(env) {
  return typeof env.now === 'function' ? env.now() : Date.now()
}

function currentDate(env) {
  return new Date(currentTime(env)).toISOString()
}

function changed(result) {
  return (result?.meta?.changes ?? result?.changes ?? 0) > 0
}

function limited(request, env, error) {
  const response = jsonResponse(request, env, { error }, 429)
  response.headers.set('retry-after', String(Math.ceil(mutationWindowMs / 1000)))
  return response
}

function fail(request, env, error, status) {
  return jsonResponse(request, env, { error }, status)
}
