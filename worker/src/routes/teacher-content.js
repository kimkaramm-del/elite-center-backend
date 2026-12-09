import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { readCatalog } from '../db/catalog.js'
import { replaceCatalog } from '../db/admin.js'
import { jsonResponse } from '../security.js'

const maximumBodyBytes = 1_000_000

export async function handleTeacherContentRoute(request, env) {
  const url = new URL(request.url)
  if (url.pathname !== '/api/teacher/learning-content') return null
  if (!['GET', 'PUT'].includes(request.method)) {
    return jsonResponse(request, env, { error: 'طريقة الطلب غير مدعومة.' }, 405)
  }

  const token = getRequestToken(request, ['elite_student_session'])
  const session = await findSession(env, token)
  if (!session) return jsonResponse(request, env, { error: 'سجّل الدخول لإدارة المحتوى التعليمي.' }, 401)
  if (session.role !== 'teacher') {
    return jsonResponse(request, env, { error: 'إدارة هذا المحتوى متاحة لحساب الأستاذ فقط.' }, 403)
  }
  if (request.method === 'PUT' && !cookieCsrfIsValid(request, env)) {
    return jsonResponse(request, env, { error: 'تعذر التحقق من مصدر الطلب.' }, 403)
  }

  const teacher = await env.DB.prepare(`
    SELECT * FROM teacher_profiles WHERE firebase_uid = ? AND active = 1
  `).bind(session.principalId).first()
  if (!teacher || teacher.email !== session.email) {
    await revokeSession(env, token)
    return jsonResponse(request, env, { error: 'حساب الأستاذ غير معتمد أو موقوف.' }, 403)
  }

  const catalog = await readCatalog(env.DB)
  if (request.method === 'GET') return jsonResponse(request, env, learningContent(catalog))

  let payload
  try {
    const body = await request.text()
    if (new TextEncoder().encode(body).length > maximumBodyBytes) {
      return jsonResponse(request, env, { error: 'حجم الطلب أكبر من المسموح.' }, 413)
    }
    payload = JSON.parse(body)
  } catch {
    return jsonResponse(request, env, { error: 'صيغة الطلب أو حجمه غير صالح.' }, 400)
  }

  const normalized = normalizeContent(payload, catalog)
  if (!normalized) {
    return jsonResponse(request, env, { error: 'بيانات النصائح أو جدول الحصص غير صالحة.' }, 400)
  }

  const nextCatalog = structuredClone(catalog)
  if (normalized.studyTips) {
    nextCatalog.settings = { ...nextCatalog.settings, studyTips: normalized.studyTips }
  }
  if (normalized.schedule) {
    const byGrade = new Map(nextCatalog.grades.map((grade) => [Number(grade.id), []]))
    for (const item of normalized.schedule) {
      byGrade.get(item.gradeId).push({
        subject: item.subject,
        day: item.day,
        time: item.time,
        teacher: item.teacher,
      })
    }
    nextCatalog.grades = nextCatalog.grades.map((grade) => ({
      ...grade,
      schedule: byGrade.get(Number(grade.id)),
    }))
  }

  const previous = learningContent(catalog)
  await replaceCatalog(env.DB, nextCatalog)

  const changed = []
  if (normalized.studyTips && JSON.stringify(previous.studyTips) !== JSON.stringify(normalized.studyTips)) {
    changed.push({ type: 'tips', text: 'أضاف الأستاذ تحديثاً إلى النصائح الإرشادية.' })
  }
  if (normalized.schedule && JSON.stringify(normalizeSchedule(previous.schedule)) !==
      JSON.stringify(normalized.schedule)) {
    changed.push({ type: 'schedule', text: 'أضاف الأستاذ تحديثاً إلى جدول الحصص.' })
  }
  if (changed.length) {
    const now = new Date(typeof env.now === 'function' ? env.now() : Date.now()).toISOString()
    const { results } = await env.DB.prepare('SELECT id FROM subscriptions WHERE active = 1').all()
    const statements = []
    for (const item of changed) {
      for (const subscription of results) {
        statements.push(env.DB.prepare(`
          INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).bind(crypto.randomUUID(), subscription.id, item.type, now, item.text, now))
      }
    }
    if (statements.length) await env.DB.batch(statements)
  }
  return jsonResponse(request, env, { ok: true })
}

function learningContent(catalog) {
  return {
    studyTips: Array.isArray(catalog.settings?.studyTips) ? catalog.settings.studyTips : [],
    schedule: (Array.isArray(catalog.grades) ? catalog.grades : []).flatMap((grade) =>
      (Array.isArray(grade.schedule) ? grade.schedule : []).map((item) => ({
        ...item,
        gradeId: grade.id,
        gradeTitle: grade.title,
      }))),
  }
}

function normalizeContent(payload, catalog) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).length === 0 ||
      Object.keys(payload).some((key) => !['studyTips', 'schedule'].includes(key)) ||
      !Array.isArray(catalog.grades) || !catalog.settings || typeof catalog.settings !== 'object' ||
      Array.isArray(catalog.settings)) return null

  const output = {}
  if (Object.hasOwn(payload, 'studyTips')) {
    if (!Array.isArray(payload.studyTips) || payload.studyTips.length > 300) return null
    const tips = []
    for (const tip of payload.studyTips) {
      if (typeof tip === 'string') {
        const text = tip.trim()
        if (!text || text.length > 1000) return null
        tips.push(text)
        continue
      }
      if (!tip || typeof tip !== 'object' || Array.isArray(tip) ||
          Object.keys(tip).some((key) => !['title', 'text', 'message'].includes(key))) return null
      const title = typeof tip.title === 'string' ? tip.title.trim() : ''
      const text = typeof tip.text === 'string' ? tip.text.trim()
        : typeof tip.message === 'string' ? tip.message.trim() : ''
      if (!text || title.length > 100 || text.length > 1000) return null
      tips.push({ ...(title ? { title } : {}), text })
    }
    output.studyTips = tips
  }

  if (Object.hasOwn(payload, 'schedule')) {
    if (!Array.isArray(payload.schedule) || payload.schedule.length > 2000) return null
    const grades = new Set(catalog.grades.map((grade) => Number(grade.id)))
    const schedule = []
    for (const item of payload.schedule) {
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
          Object.keys(item).some((key) => !['gradeId', 'subject', 'day', 'time', 'teacher'].includes(key)) ||
          !Number.isInteger(item.gradeId) || !grades.has(item.gradeId)) return null
      const subject = typeof item.subject === 'string' ? item.subject.trim() : ''
      const day = typeof item.day === 'string' ? item.day.trim() : ''
      const time = typeof item.time === 'string' ? item.time.trim() : ''
      const teacher = typeof item.teacher === 'string' ? item.teacher.trim() : ''
      if (!subject || subject.length > 100 || !day || day.length > 40 ||
          !time || time.length > 40 || teacher.length > 100) return null
      schedule.push({ gradeId: item.gradeId, subject, day, time, teacher })
    }
    output.schedule = schedule
  }
  return output
}

function normalizeSchedule(items) {
  return items.map((item) => ({
    gradeId: Number(item.gradeId),
    subject: String(item.subject ?? '').trim(),
    day: String(item.day ?? '').trim(),
    time: String(item.time ?? '').trim(),
    teacher: String(item.teacher ?? '').trim(),
  }))
}
