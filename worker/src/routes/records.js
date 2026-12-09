import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { readCatalog } from '../db/catalog.js'
import { isEnrolledForMark, isValidDate } from '../enrollment.js'
import { jsonResponse } from '../security.js'

const attendanceStatuses = new Set(['present', 'absent', 'late', 'excused'])
const adminPaths = new Set([
  'GET /api/admin/attendance',
  'POST /api/admin/attendance',
  'GET /api/admin/marks/roster',
  'POST /api/admin/marks/entry',
])

export async function handleRecordRoute(request, env) {
  const url = new URL(request.url)
  const route = `${request.method} ${url.pathname}`
  if (route === 'GET /api/marks') return studentMarks(request, env)
  if (!adminPaths.has(route)) return null

  // Administrators only for now; staff and teacher access is not migrated yet.
  const session = await findSession(env, getRequestToken(request, ['elite_admin_session']))
  if (session?.role !== 'admin') return fail(request, env, 'سجّل الدخول إلى لوحة الإدارة.', 401)
  if (request.method === 'POST' && !cookieCsrfIsValid(request, env)) {
    return fail(request, env, 'تعذر التحقق من مصدر الطلب.', 403)
  }

  let payload
  if (request.method === 'POST') {
    const body = await request.text()
    if (new TextEncoder().encode(body).length > 1_000_000) {
      return fail(request, env, 'حجم الطلب أكبر من المسموح.', 413)
    }
    try {
      payload = JSON.parse(body)
    } catch {
      return fail(request, env, 'صيغة الطلب غير صحيحة.', 400)
    }
  } else {
    payload = Object.fromEntries(url.searchParams)
  }

  const gradeId = Number(payload?.gradeId)
  const subjectId = typeof payload?.subjectId === 'string' ? payload.subjectId : ''
  if (!Number.isInteger(gradeId) || gradeId < 1 || !/^[A-Za-z0-9_-]{1,24}$/.test(subjectId)) {
    return fail(request, env, 'اختر صفاً ومادة صالحين.', 400)
  }
  const catalog = await readCatalog(env.DB)
  const grade = catalog.grades.find((item) => item.id === gradeId)
  const subject = grade?.subjects.find((item) => item.id === subjectId)
  if (!grade || !subject) return fail(request, env, 'الصف أو المادة غير موجودين.', 404)
  const students = await classRoster(env.DB, grade, subject)
  const context = { request, env, payload, grade, subject, students }

  if (route === 'GET /api/admin/marks/roster') return jsonResponse(request, env, { items: students })
  if (url.pathname === '/api/admin/marks/entry') return saveMarks(context)
  if (!isValidDate(payload.date)) return fail(request, env, 'اختر تاريخاً صالحاً.', 400)
  return request.method === 'GET' ? readAttendance(context) : saveAttendance(context)
}

async function classRoster(db, grade, subject) {
  const [subscriptions, requests] = await Promise.all([
    db.prepare('SELECT * FROM subscriptions WHERE active = 1').all(),
    db.prepare('SELECT id, grade_id, grade_title, subject_ids_json, subject_names_json FROM registration_requests').all(),
  ])
  const registrations = requests.results.map((row) => ({
    id: row.id,
    gradeId: row.grade_id,
    gradeTitle: row.grade_title,
    subjectIds: JSON.parse(row.subject_ids_json),
    subjectNames: JSON.parse(row.subject_names_json),
  }))
  return subscriptions.results
    .filter((row) => isEnrolledForMark({
      requestId: row.request_id,
      gradeId: row.grade_id,
      grade: row.grade,
      subjectIds: JSON.parse(row.subject_ids_json),
      subjectNames: JSON.parse(row.subject_names_json),
    }, registrations, grade, subject))
    .map((row) => ({
      id: row.id,
      studentName: String(row.student_name ?? 'طالب').slice(0, 100),
      grade: String(row.grade ?? grade.title).slice(0, 100),
    }))
    .sort((left, right) => left.studentName.localeCompare(right.studentName, 'ar'))
}

async function readAttendance({ request, env, payload, grade, subject, students }) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM attendance_records WHERE date = ? AND grade_id = ? AND subject_id = ?',
  ).bind(payload.date, grade.id, subject.id).all()
  const enrolled = new Set(students.map((student) => student.id))
  return jsonResponse(request, env, {
    students,
    records: results.filter((row) => enrolled.has(row.student_id)).map((row) => ({
      id: `${row.date}:${row.grade_id}:${row.subject_id}:${row.student_id}`,
      date: row.date,
      gradeId: row.grade_id,
      subjectId: row.subject_id,
      studentId: row.student_id,
      studentName: row.student_name,
      status: row.status,
      updatedAt: row.updated_at,
    })),
  })
}

async function saveAttendance({ request, env, payload, grade, subject, students }) {
  const { date, entries } = payload
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 5000) {
    return fail(request, env, 'تحقق من قائمة الحضور.', 400)
  }
  const byId = new Map(students.map((student) => [student.id, student]))
  const seen = new Set()
  for (const entry of entries) {
    if (!byId.has(entry?.studentId) || seen.has(entry.studentId) || !attendanceStatuses.has(entry.status)) {
      return fail(request, env, 'إحدى سجلات الحضور غير صالحة أو الطالب غير مسجل في المادة.', 400)
    }
    seen.add(entry.studentId)
  }
  const updatedAt = new Date().toISOString()
  await env.DB.batch(entries.map((entry) => env.DB.prepare(`
    INSERT INTO attendance_records
      (date, grade_id, subject_id, student_id, grade_title, subject, student_name, status, recorded_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'admin', ?)
    ON CONFLICT(date, grade_id, subject_id, student_id)
    DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at
  `).bind(date, grade.id, subject.id, entry.studentId, grade.title, subject.name,
    byId.get(entry.studentId).studentName, entry.status, updatedAt)))
  return jsonResponse(request, env, { saved: entries.length })
}

async function saveMarks({ request, env, payload, grade, subject, students }) {
  const exam = typeof payload.exam === 'string' ? payload.exam.trim() : ''
  const term = typeof payload.term === 'string' ? payload.term.trim() : ''
  const maxScore = Number(payload.maxScore)
  const { date, entries } = payload
  if (!exam || exam.length > 120 || !term || term.length > 120 || !isValidDate(date) ||
      !Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 100000 ||
      !Array.isArray(entries) || entries.length < 1 || entries.length > 5000) {
    return fail(request, env, 'تحقق من الاختبار والفصل والتاريخ والدرجات المدخلة.', 400)
  }
  const enrolled = new Set(students.map((student) => student.id))
  const seen = new Set()
  const scores = []
  for (const entry of entries) {
    const value = entry?.score
    const hasScore = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
    const score = hasScore ? Number(value) : Number.NaN
    if (!enrolled.has(entry?.subscriptionId) || seen.has(entry.subscriptionId) ||
        !Number.isFinite(score) || score < 0 || score > maxScore) {
      return fail(request, env, 'إحدى العلامات غير صالحة أو أن الطالب غير مسجل في هذه المادة.', 400)
    }
    seen.add(entry.subscriptionId)
    scores.push({ subscriptionId: entry.subscriptionId, score })
  }

  const existing = await env.DB.prepare(
    'SELECT subscription_id FROM marks WHERE subject = ? AND exam = ? AND term = ?',
  ).bind(subject.name, exam, term).all()
  const replacedCount = existing.results.filter((row) => seen.has(row.subscription_id)).length
  const batchId = crypto.randomUUID()
  const importedAt = new Date().toISOString()
  const statements = scores.flatMap(({ subscriptionId, score }) => [
    env.DB.prepare(`
      INSERT INTO marks
        (subscription_id, subject, exam, term, id, score, max_score, date, batch_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(subscription_id, subject, exam, term) DO UPDATE SET
        score = excluded.score, max_score = excluded.max_score, date = excluded.date,
        batch_id = excluded.batch_id, created_at = excluded.created_at
    `).bind(subscriptionId, subject.name, exam, term, crypto.randomUUID(), score, maxScore, date,
      batchId, importedAt),
    env.DB.prepare(`
      INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
      VALUES (?, ?, 'marks', ?, 'نُشرت علامات جديدة في ملفك الدراسي.', ?)
    `).bind(crypto.randomUUID(), subscriptionId, batchId, importedAt),
  ])
  const importId = crypto.randomUUID()
  statements.push(env.DB.prepare('INSERT INTO mark_imports (id, imported_at, import_json) VALUES (?, ?, ?)')
    .bind(importId, importedAt, JSON.stringify({
      id: importId, source: 'manual', batchId, gradeId: grade.id, gradeTitle: grade.title,
      subjectId: subject.id, subject: subject.name, exam, term, rowCount: scores.length,
      replacedCount, importedByAdminId: 'web-admin', importedAt,
    })))
  await env.DB.batch(statements)
  return jsonResponse(request, env, { count: scores.length, replacedCount, batchId })
}

async function studentMarks(request, env) {
  const token = getRequestToken(request, ['elite_student_session'])
  const session = await findSession(env, token)
  if (session?.role !== 'student') return fail(request, env, 'سجّل الدخول للمتابعة.', 401)
  const active = await env.DB.prepare('SELECT id FROM subscriptions WHERE id = ? AND active = 1')
    .bind(session.principalId).first()
  if (!active) {
    await revokeSession(env, token)
    return fail(request, env, 'الاشتراك غير فعال.', 403)
  }
  const { results } = await env.DB.prepare(
    'SELECT * FROM marks WHERE subscription_id = ? ORDER BY date DESC, created_at DESC',
  ).bind(session.principalId).all()
  return jsonResponse(request, env, {
    items: results.map((row) => ({
      id: row.id,
      subject: row.subject,
      exam: row.exam,
      term: row.term,
      score: row.score,
      maxScore: row.max_score,
      date: row.date,
    })),
  })
}

function fail(request, env, error, status) {
  return jsonResponse(request, env, { error }, status)
}
