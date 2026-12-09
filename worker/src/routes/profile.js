import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { readCatalog } from '../db/catalog.js'
import { jsonResponse } from '../security.js'

const maximumBodyBytes = 12_000
const phonePattern = /^[+\d\s()-]{7,24}$/
const attendanceStatuses = new Set(['present', 'late', 'absent', 'excused'])

export async function handleProfileRoute(request, env) {
  const url = new URL(request.url)
  if (url.pathname !== '/api/profile') return null
  if (!['GET', 'PUT'].includes(request.method)) {
    return jsonResponse(request, env, { error: 'طريقة الطلب غير مدعومة.' }, 405)
  }

  const token = getRequestToken(request, ['elite_student_session'])
  const session = await findSession(env, token)
  if (!session) return jsonResponse(request, env, { error: 'سجّل الدخول لعرض ملفك الشخصي.' }, 401)
  if (request.method === 'PUT' && !cookieCsrfIsValid(request, env)) {
    return jsonResponse(request, env, { error: 'تعذر التحقق من مصدر الطلب.' }, 403)
  }

  if (session.role === 'teacher') return teacherProfile(request, env, token, session)
  if (session.role !== 'student') {
    return jsonResponse(request, env, { error: 'هذا الملف الشخصي غير متاح لهذا الحساب.' }, 403)
  }

  const subscription = await env.DB.prepare(`
    SELECT * FROM subscriptions WHERE id = ? AND active = 1
  `).bind(session.principalId).first()
  if (!subscription) {
    await revokeSession(env, token)
    return jsonResponse(request, env, { error: 'الاشتراك غير فعال.' }, 403)
  }

  if (request.method === 'PUT') {
    const result = await updateStudentProfile(request, env, subscription)
    if (result) return result
  }

  return readStudentProfile(request, env, subscription)
}

async function teacherProfile(request, env, token, session) {
  if (request.method === 'PUT') {
    return jsonResponse(request, env, { error: 'تُعدّل بيانات حساب الأستاذ من إدارة المركز.' }, 403)
  }
  const teacher = await env.DB.prepare(`
    SELECT * FROM teacher_profiles WHERE firebase_uid = ? AND active = 1
  `).bind(session.principalId).first()
  if (!teacher || teacher.email !== session.email) {
    await revokeSession(env, token)
    return jsonResponse(request, env, { error: 'حساب الأستاذ غير معتمد أو موقوف.' }, 403)
  }
  const profile = parseObject(teacher.profile_json)
  const catalog = await readCatalog(env.DB)
  return jsonResponse(request, env, {
    email: teacher.email,
    name: teacher.display_name ?? '',
    phone: '',
    grade: profile.specialty || 'أستاذ',
    title: profile.title ?? '',
    role: 'teacher',
    isTeacher: true,
    isVerified: true,
    subjects: Array.isArray(profile.subjects) ? profile.subjects : [],
    photoDataUrl: '',
    ...learningContent(catalog),
  })
}

async function updateStudentProfile(request, env, subscription) {
  let payload
  try {
    const body = await request.text()
    if (new TextEncoder().encode(body).length > maximumBodyBytes) {
      return jsonResponse(request, env, { error: 'حجم الطلب أكبر من المسموح.' }, 413)
    }
    payload = JSON.parse(body)
  } catch {
    return jsonResponse(request, env, { error: 'صيغة الملف الشخصي غير صحيحة.' }, 400)
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !['photoDataUrl', 'displayName', 'contactPhone'].includes(key))) {
    return jsonResponse(request, env, { error: 'بيانات الملف الشخصي غير صالحة.' }, 400)
  }

  if (payload.photoDataUrl !== undefined && payload.photoDataUrl !== '') {
    return jsonResponse(request, env, {
      error: 'رفع الصور غير متاح في Worker حالياً؛ يلزم إعداد تخزين الصور R2 أولاً.',
    }, 501)
  }

  const displayName = payload.displayName === undefined ? undefined
    : typeof payload.displayName === 'string' ? payload.displayName.trim() : null
  if (displayName === null || (displayName !== undefined && displayName.length > 0 &&
      (displayName.length < 2 || displayName.length > 100))) {
    return jsonResponse(request, env, { error: 'أدخل اسماً من حرفين إلى 100 حرف.' }, 400)
  }
  const contactPhone = payload.contactPhone === undefined ? undefined
    : typeof payload.contactPhone === 'string' ? payload.contactPhone.trim() : null
  if (contactPhone === null || (contactPhone !== undefined && contactPhone.length > 0 &&
      !phonePattern.test(contactPhone))) {
    return jsonResponse(request, env, { error: 'أدخل رقم هاتف صحيحاً أو اتركه فارغاً.' }, 400)
  }

  const existing = await env.DB.prepare(
    'SELECT profile_json FROM student_profiles WHERE subscription_id = ?',
  ).bind(subscription.id).first()
  const profile = parseObject(existing?.profile_json)
  delete profile.name
  delete profile.phone
  if (displayName !== undefined) {
    if (displayName) profile.displayName = displayName
    else delete profile.displayName
  }
  if (contactPhone !== undefined) {
    if (contactPhone) profile.contactPhone = contactPhone
    else delete profile.contactPhone
  }
  const updatedAt = new Date(typeof env.now === 'function' ? env.now() : Date.now()).toISOString()
  await env.DB.prepare(`
    INSERT INTO student_profiles (subscription_id, profile_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(subscription_id) DO UPDATE SET
      profile_json = excluded.profile_json, updated_at = excluded.updated_at
  `).bind(subscription.id, JSON.stringify(profile), updatedAt).run()
  return null
}

async function readStudentProfile(request, env, subscription) {
  const [stored, catalog, attendanceRows, markRows, cohortRows] = await Promise.all([
    env.DB.prepare('SELECT profile_json FROM student_profiles WHERE subscription_id = ?')
      .bind(subscription.id).first(),
    readCatalog(env.DB),
    env.DB.prepare('SELECT date, student_id, subject, status FROM attendance_records').all(),
    env.DB.prepare('SELECT subscription_id, subject, score, max_score, date FROM marks').all(),
    env.DB.prepare('SELECT * FROM subscriptions WHERE active = 1').all(),
  ])
  const profile = parseObject(stored?.profile_json)
  const subjects = parseArray(subscription.subject_names_json)
  const cohort = cohortRows.results.map((row) => ({
    id: row.id,
    subjectNames: parseArray(row.subject_names_json),
  }))
  const attendance = attendanceRows.results.map((row) => ({
    date: row.date,
    studentId: row.student_id,
    subject: row.subject,
    status: row.status,
  })).filter((row) => attendanceStatuses.has(row.status))
  const marks = markRows.results.map((row) => ({
    subscriptionId: row.subscription_id,
    subject: row.subject,
    score: row.score,
    maxScore: row.max_score,
    date: row.date,
  }))
  const performance = calculatePerformance(subscription.id, subjects, cohort, attendance, marks)
  const grade = catalog.grades?.find((item) =>
    String(item.id) === String(subscription.grade_id) ||
    String(item.title) === String(subscription.grade))
  const settings = catalog.settings ?? {}

  return jsonResponse(request, env, {
    email: subscription.email ?? '',
    name: profile.displayName ?? subscription.student_name ?? '',
    phone: profile.contactPhone ?? subscription.phone ?? '',
    grade: subscription.grade ?? 'البكالوريا',
    programType: 'center',
    subjects,
    photoDataUrl: '',
    ...performance,
    schedule: Array.isArray(grade?.schedule) ? grade.schedule : [],
    studyTips: Array.isArray(settings.studyTips) ? settings.studyTips : [],
    streakSettings: {
      attendanceTargetDays: numberOr(settings.streakAttendanceTargetDays, 7),
      studyTargetCount: numberOr(settings.streakStudyTargetCount, 3),
      rewardSYP: numberOr(settings.streakRewardSYP, 0),
    },
  })
}

function calculatePerformance(subscriptionId, subjects, cohort, attendance, marks) {
  const normalize = (value) => String(value ?? '').normalize('NFKC').trim()
    .replace(/\s+/g, ' ').toLocaleLowerCase('ar')
  const scoreFor = (student, subjectName = null) => {
    const studentAttendance = attendance.filter((row) => row.studentId === student.id &&
      (!subjectName || normalize(row.subject) === normalize(subjectName)))
    const held = studentAttendance.filter((row) => ['present', 'late', 'absent'].includes(row.status))
    const attendanceScore = held.length
      ? held.filter((row) => ['present', 'late'].includes(row.status)).length / held.length : 0
    const studentMarks = marks.filter((row) => row.subscriptionId === student.id &&
      (!subjectName || normalize(row.subject) === normalize(subjectName)))
    const marksScore = studentMarks.length
      ? studentMarks.reduce((sum, row) => {
        const max = Number(row.maxScore)
        const score = Number(row.score)
        return sum + (Number.isFinite(max) && max > 0 && Number.isFinite(score)
          ? Math.min(1, Math.max(0, score / max)) : 0)
      }, 0) / studentMarks.length : 0
    return attendanceScore * 0.5 + marksScore * 0.5
  }
  const percentile = (members, subjectName = null) => {
    if (members.length < 2) return { performancePercentile: null, performanceRank: null, instituteSize: members.length }
    const ranked = members.map((student) => ({ id: student.id, score: scoreFor(student, subjectName) }))
      .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    const index = ranked.findIndex((student) => student.id === subscriptionId)
    if (index < 0) return { performancePercentile: null, performanceRank: null, instituteSize: members.length }
    return {
      performancePercentile: Math.max(0, Math.round(100 * (members.length - index - 1) / members.length)),
      performanceRank: index + 1,
      instituteSize: members.length,
    }
  }

  const overall = percentile(cohort)
  const uniqueSubjects = [...new Set(subjects.map(normalize).filter(Boolean))]
  const performanceBySubject = uniqueSubjects.map((normalizedSubject) => {
    const members = cohort.filter((student) => student.subjectNames.map(normalize).includes(normalizedSubject))
    const subjectName = subjects.find((item) => normalize(item) === normalizedSubject) ?? normalizedSubject
    return { subject: subjectName, ...percentile(members.length ? members : cohort, subjectName) }
  })

  const byDate = new Map()
  for (const row of attendance) {
    if (row.studentId !== subscriptionId || !row.date) continue
    const previous = byDate.get(row.date)
    if (!previous || row.status === 'present' || row.status === 'late') byDate.set(row.date, row.status)
  }
  let attendanceStreak = 0
  for (const [, status] of [...byDate.entries()].sort((a, b) => b[0].localeCompare(a[0]))) {
    if (['present', 'late', 'excused'].includes(status)) attendanceStreak += 1
    else break
  }
  let studyStreak = 0
  const ownMarks = marks.filter((row) => row.subscriptionId === subscriptionId)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
  for (const row of ownMarks) {
    const max = Number(row.maxScore)
    const score = Number(row.score)
    if (Number.isFinite(max) && max > 0 && Number.isFinite(score) && score / max >= 0.95) studyStreak += 1
    else break
  }
  return {
    ...overall,
    performanceBySubject,
    attendanceStreak,
    studyStreak,
    studyStreakThreshold: 95,
  }
}

function learningContent(catalog) {
  return {
    studyTips: Array.isArray(catalog.settings?.studyTips) ? catalog.settings.studyTips : [],
    schedule: (Array.isArray(catalog.grades) ? catalog.grades : []).flatMap((grade) =>
      (Array.isArray(grade.schedule) ? grade.schedule : []).map((item) => ({
        ...item, gradeId: grade.id, gradeTitle: grade.title,
      }))),
  }
}

function parseObject(value) {
  try {
    const parsed = JSON.parse(value ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch { return {} }
}

function parseArray(value) {
  try {
    const parsed = JSON.parse(value ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}

function numberOr(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}
