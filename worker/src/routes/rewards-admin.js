import { calculateRewardSummary, validRewardMonth } from '../../../server/rewards.js'
import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession } from '../auth/sessions.js'
import { readCatalog } from '../db/catalog.js'
import { readRewards, isRewardMonthClosed } from '../db/rewards.js'
import { isValidDate } from '../enrollment.js'
import { jsonResponse } from '../security.js'

const rewardCategories = ['attendance', 'homework', 'results', 'referral']
const maximumBodyBytes = 20_000

export async function handleAdminRewardsRoute(request, env) {
  const url = new URL(request.url)
  const route = `${request.method} ${url.pathname}`
  const isSummary = route === 'GET /api/admin/rewards'
  const isTeacherReview = route === 'GET /api/admin/rewards/review'
  const isMutation = route === 'POST /api/admin/rewards'
  if (!isSummary && !isTeacherReview && !isMutation) return null

  const adminSession = isTeacherReview ? null : await findSession(
    env,
    getRequestToken(request, ['elite_admin_session']),
  )
  const teacherSession = isSummary ? null : await findSession(
    env,
    getRequestToken(request, ['elite_student_session']),
  )

  if (isTeacherReview) {
    if (teacherSession?.role !== 'teacher') return fail(request, env, 'سجّل الدخول بحساب الأستاذ.', 401)
    const teacher = await loadTeacher(env.DB, teacherSession)
    if (!teacher) return fail(request, env, 'حساب الأستاذ غير معتمد أو موقوف.', 403)
    return readTeacherReview(request, env, teacher)
  }

  if (isSummary && adminSession?.role !== 'admin') {
    return fail(request, env, 'سجّل الدخول إلى لوحة الإدارة.', 401)
  }
  if (isMutation && adminSession?.role !== 'admin' && teacherSession?.role !== 'teacher') {
    return fail(request, env, 'سجّل الدخول إلى لوحة الإدارة.', 401)
  }
  if (isMutation && !cookieCsrfIsValid(request, env)) {
    return fail(request, env, 'تعذر التحقق من مصدر الطلب.', 403)
  }

  if (isSummary) {
    const month = url.searchParams.get('month') ?? currentDate(env).slice(0, 7)
    if (!validRewardMonth(month)) return fail(request, env, 'الشهر المطلوب غير صالح.', 400)
    return readAdminSummary(request, env, month)
  }

  let payload
  try {
    payload = await readJson(request)
  } catch (error) {
    const status = error instanceof RangeError ? 413 : 400
    return fail(request, env, status === 413 ? 'حجم الطلب أكبر من المسموح.' : 'صيغة الطلب غير صالحة.', status)
  }
  const isTeacher = teacherSession?.role === 'teacher' && adminSession?.role !== 'admin'
  if (isTeacher && payload.action !== 'review-homework') {
    return fail(request, env, 'يُسمح للمعلم بمراجعة واجبات صفوفه فقط.', 403)
  }

  let actor = adminSession?.role === 'admin'
    ? { id: adminSession.principalId, role: 'admin' }
    : null
  if (isTeacher) {
    const teacher = await loadTeacher(env.DB, teacherSession)
    if (!teacher) return fail(request, env, 'حساب الأستاذ غير معتمد أو موقوف.', 403)
    actor = { id: teacher.uid, role: 'teacher', teacher }
  }
  return mutateRewards(request, env, payload, actor)
}

async function readAdminSummary(request, env, month) {
  const [rewards, subscriptions, attendanceRows, markRows] = await Promise.all([
    readRewards(env.DB),
    env.DB.prepare('SELECT * FROM subscriptions ORDER BY created_at DESC').all(),
    env.DB.prepare('SELECT * FROM attendance_records').all(),
    env.DB.prepare('SELECT * FROM marks').all(),
  ])
  const attendance = attendanceRows.results.map((row) => ({
    id: `${row.date}:${row.grade_id}:${row.subject_id}:${row.student_id}`,
    date: row.date,
    studentId: row.student_id,
    status: row.status,
  }))
  const marks = markRows.results.map((row) => ({
    id: row.id,
    subscriptionId: row.subscription_id,
    subject: row.subject,
    score: row.score,
    maxScore: row.max_score,
    date: row.date,
  }))
  const items = subscriptions.results.filter((row) => row.active === 1).map((row) => {
    const student = subscriptionFromRow(row)
    const summary = calculateRewardSummary({
      month,
      subscriptionId: student.id,
      attendance,
      marks,
      rewards,
      subscription: student,
    })
    return {
      subscriptionId: student.id,
      studentName: student.studentName || 'طالب',
      grade: student.grade || '',
      eligible: Boolean(student.gradeId || student.grade || student.requestId),
      ...summary,
    }
  })
  return jsonResponse(request, env, { month, rewards, items })
}

async function readTeacherReview(request, env, teacher) {
  const [rewards, subscriptions, catalog] = await Promise.all([
    readRewards(env.DB),
    env.DB.prepare('SELECT id, student_name FROM subscriptions').all(),
    readCatalog(env.DB),
  ])
  const assignments = new Map()
  for (const assignment of rewards.assignments) {
    const grade = catalog.grades.find((item) => Number(item.id) === Number(assignment.gradeId))
    const subject = grade?.subjects.find((item) => item.id === assignment.subjectId)
    if (grade && subject && teacherOwnsClass(teacher, grade, subject)) {
      assignments.set(assignment.id, assignment)
    }
  }
  const studentNames = new Map(subscriptions.results.map((row) => [row.id, row.student_name || 'طالب']))
  const items = rewards.submissions.filter((item) =>
    item.status === 'pending' && assignments.has(item.assignmentId)).map((item) => ({
    ...item,
    studentName: studentNames.get(item.subscriptionId) ?? 'طالب',
    assignmentTitle: assignments.get(item.assignmentId).title,
    subject: assignments.get(item.assignmentId).subject,
  }))
  return jsonResponse(request, env, { items })
}

async function mutateRewards(request, env, payload, actor) {
  const action = payload.action
  if (action === 'settings') return saveSettings(request, env, payload, actor)
  if (action === 'assignment') return createAssignment(request, env, payload, actor)
  if (action === 'review-homework') return reviewHomework(request, env, payload, actor)
  if (action === 'referral') return createReferral(request, env, payload, actor)
  if (action === 'adjust') return createAdjustment(request, env, payload, actor)
  if (action === 'close-month') return closeMonth(request, env, payload, actor)
  if (action === 'statement') return updateStatement(request, env, payload, actor)
  return fail(request, env, 'إجراء المكافآت غير صالح.', 400)
}

async function saveSettings(request, env, payload, actor) {
  const cash = payload.cash
  const points = payload.points
  const maxExcusedAbsences = Number(payload.maxExcusedAbsences)
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  const unclaimedPolicy = payload.unclaimedPolicy
  if (!isObject(cash) || !isObject(points) ||
      rewardCategories.some((key) => !validBoundedNumber(cash[key], 0, 1500) ||
        !validBoundedNumber(points[key], 0, 10000)) ||
      rewardCategories.reduce((total, key) => total + Number(cash[key]), 0) <= 0 ||
      rewardCategories.reduce((total, key) => total + Number(cash[key]), 0) > 1500 ||
      !Number.isInteger(maxExcusedAbsences) || maxExcusedAbsences < 0 || maxExcusedAbsences > 31 ||
      reason.length < 5 || reason.length > 500 ||
      !['forfeit', 'invoice-credit'].includes(unclaimedPolicy)) {
    return fail(request, env, 'تحقق من قواعد البرنامج وسبب التعديل (5 إلى 500 حرف).', 400)
  }

  const now = currentDate(env)
  const settings = {
    cash: Object.fromEntries(rewardCategories.map((key) => [key, Number(cash[key])])),
    points: Object.fromEntries(rewardCategories.map((key) => [key, Number(points[key])])),
    cap: 1500,
    maxExcusedAbsences,
    unclaimedPolicy,
  }
  const history = {
    effectiveAt: now,
    points: settings.points,
    cash: settings.cash,
    cap: 1500,
    changedBy: actor.id,
    reason,
  }
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO reward_settings (id, settings_json, settings_configured, updated_at)
      VALUES (1, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET
        settings_json = excluded.settings_json,
        settings_configured = 1,
        updated_at = excluded.updated_at
    `).bind(JSON.stringify(settings), now),
    env.DB.prepare(`
      INSERT INTO reward_settings_history (id, effective_at, item_json)
      VALUES (?, ?, ?)
    `).bind(crypto.randomUUID(), now, JSON.stringify(history)),
  ])
  return jsonResponse(request, env, { ok: true })
}

async function createAssignment(request, env, payload, actor) {
  const gradeId = Number(payload.gradeId)
  const subjectId = typeof payload.subjectId === 'string' ? payload.subjectId : ''
  const title = typeof payload.title === 'string' ? payload.title.trim() : ''
  const dueDate = payload.dueAt
  if (!Number.isInteger(gradeId) || !/^[A-Za-z0-9_-]{1,24}$/.test(subjectId) ||
      !title || title.length > 150 || !isValidDate(dueDate)) {
    return fail(request, env, 'أدخل صفاً ومادة وعنواناً وتاريخ استحقاق صالحاً.', 400)
  }
  if (await isRewardMonthClosed(env.DB, dueDate.slice(0, 7))) {
    return fail(request, env, 'لا يمكن نشر واجب ضمن شهر أُغلق كشفه.', 409)
  }
  const catalog = await readCatalog(env.DB)
  const grade = catalog.grades.find((item) => Number(item.id) === gradeId)
  const subject = grade?.subjects.find((item) => item.id === subjectId)
  if (!grade || !subject) return fail(request, env, 'الصف أو المادة غير موجودين.', 400)
  const assignment = {
    id: crypto.randomUUID(),
    gradeId,
    gradeTitle: grade.title,
    subjectId,
    subject: subject.name,
    title,
    dueAt: `${dueDate}T23:59:59.999Z`,
    status: 'published',
    createdAt: currentDate(env),
    createdBy: actor.id,
  }
  await env.DB.prepare(`
    INSERT INTO reward_assignments (id, grade_id, subject_id, due_at, status, item_json)
    VALUES (?, ?, ?, ?, 'published', ?)
  `).bind(assignment.id, assignment.gradeId, assignment.subjectId, assignment.dueAt,
    JSON.stringify(assignment)).run()
  return jsonResponse(request, env, { item: assignment }, 201)
}

async function reviewHomework(request, env, payload, actor) {
  const submissionId = typeof payload.submissionId === 'string' ? payload.submissionId : ''
  const decision = payload.decision
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  if (!isUuid(submissionId) || !['approve', 'reject'].includes(decision) ||
      decision === 'reject' && (!reason || reason.length > 500) || reason.length > 500) {
    return fail(request, env, 'بيانات مراجعة الواجب غير صالحة؛ سبب الرفض إلزامي.', 400)
  }
  const submission = await env.DB.prepare(
    'SELECT * FROM reward_submissions WHERE id = ?',
  ).bind(submissionId).first()
  if (!submission || submission.status !== 'pending') {
    return fail(request, env, 'تمت مراجعة التسليم أو لم يعد موجوداً.', 409)
  }
  const assignmentRow = await env.DB.prepare(
    'SELECT item_json, due_at FROM reward_assignments WHERE id = ?',
  ).bind(submission.assignment_id).first()
  if (!assignmentRow) return fail(request, env, 'الواجب المرتبط بالتسليم غير موجود.', 409)
  const month = String(assignmentRow.due_at).slice(0, 7)
  if (await isRewardMonthClosed(env.DB, month)) {
    return fail(request, env, 'أُغلق شهر هذا الواجب؛ سجّل التصحيح كاعتراض على الكشف.', 409)
  }
  if (actor.role === 'teacher') {
    const assignment = parseObject(assignmentRow.item_json)
    const catalog = await readCatalog(env.DB)
    const grade = catalog.grades.find((item) => Number(item.id) === Number(assignment.gradeId))
    const subject = grade?.subjects.find((item) => item.id === assignment.subjectId)
    if (!grade || !subject || !teacherOwnsClass(actor.teacher, grade, subject)) {
      return fail(request, env, 'لا تملك صلاحية مراجعة هذا الواجب.', 403)
    }
  }

  const reviewedAt = currentDate(env)
  const status = decision === 'approve' ? 'approved' : 'rejected'
  const audit = {
    id: crypto.randomUUID(),
    subscriptionId: submission.subscription_id,
    currency: 'audit',
    amount: 0,
    reason: `مراجعة واجب ${submissionId}: ${status}${reason ? ` — ${reason}` : ''}`,
    createdAt: reviewedAt,
    createdBy: actor.id,
  }
  const result = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO reward_adjustments (id, subscription_id, month, currency, amount, created_at, item_json)
      SELECT ?, ?, NULL, 'audit', 0, ?, ?
      WHERE EXISTS (SELECT 1 FROM reward_submissions WHERE id = ? AND status = 'pending')
    `).bind(audit.id, audit.subscriptionId, reviewedAt, JSON.stringify(audit), submissionId),
    env.DB.prepare(`
      UPDATE reward_submissions SET status = ?, reviewed_at = ?, reviewed_by = ?, review_reason = ?
      WHERE id = ? AND status = 'pending'
    `).bind(status, reviewedAt, actor.id, reason, submissionId),
    env.DB.prepare(`
      INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
      SELECT ?, subscription_id, 'reward', id, ?, ? FROM reward_submissions
      WHERE id = ? AND status = ?
        AND NOT EXISTS (
          SELECT 1 FROM notifications n
          WHERE n.subscription_id = reward_submissions.subscription_id
            AND n.type = 'reward'
            AND n.reference_id = reward_submissions.id
            AND n.text = ?
        )
    `).bind(crypto.randomUUID(),
      decision === 'approve' ? 'تم اعتماد تسليم الواجب واحتسابه ضمن المكافآت.' : 'تمت مراجعة تسليم الواجب ورفضه. راجع سبب المراجعة في صفحة المكافآت.',
      reviewedAt, submissionId, status,
      decision === 'approve' ? 'تم اعتماد تسليم الواجب واحتسابه ضمن المكافآت.' : 'تمت مراجعة تسليم الواجب ورفضه. راجع سبب المراجعة في صفحة المكافآت.'),
  ])
  if (!changed(result[1])) return fail(request, env, 'تمت مراجعة التسليم أو لم يعد موجوداً.', 409)
  return jsonResponse(request, env, { ok: true })
}

async function createReferral(request, env, payload, actor) {
  const referrerSubscriptionId = typeof payload.referrerSubscriptionId === 'string'
    ? payload.referrerSubscriptionId.trim() : ''
  const referredSubscriptionId = typeof payload.referredSubscriptionId === 'string'
    ? payload.referredSubscriptionId.trim() : ''
  const referralCode = typeof payload.referralCode === 'string'
    ? payload.referralCode.trim().toUpperCase() : ''
  if (!referrerSubscriptionId || !referredSubscriptionId ||
      referrerSubscriptionId === referredSubscriptionId || payload.sameFamilyConfirmed !== true) {
    return fail(request, env, 'يجب تحديد طالبين مختلفين وتأكيد أن الإحالة ليست داخل الأسرة نفسها.', 400)
  }
  const codeOwner = await env.DB.prepare(
    'SELECT subscription_id FROM reward_referral_codes WHERE code = ?',
  ).bind(referralCode).first()
  if (!codeOwner || codeOwner.subscription_id !== referrerSubscriptionId) {
    return fail(request, env, 'رمز الإحالة غير معروف أو لا يطابق الطالب المُحيل.', 400)
  }
  const [referrer, referred] = await Promise.all([
    env.DB.prepare('SELECT id, email, active, created_at FROM subscriptions WHERE id = ?')
      .bind(referrerSubscriptionId).first(),
    env.DB.prepare('SELECT id, email, active, created_at FROM subscriptions WHERE id = ?')
      .bind(referredSubscriptionId).first(),
  ])
  const referrerEmail = String(referrer?.email ?? '').trim().toLowerCase()
  const referredEmail = String(referred?.email ?? '').trim().toLowerCase()
  if (!referrer || !referred || referrer.active !== 1 || referred.active !== 1 ||
      !referrerEmail || !referredEmail || referrerEmail === referredEmail) {
    return fail(request, env, 'يجب أن يكون الطرفان اشتراكين نشطين ومختلفين.', 400)
  }
  if (!isValidDate(payload.firstPaymentAt) || payload.firstPaymentAt > currentDate(env).slice(0, 10) ||
      referred.created_at && payload.firstPaymentAt < String(referred.created_at).slice(0, 10)) {
    return fail(request, env, 'سجّل تاريخاً صالحاً لدفع أول شهر بعد تسجيل الطالب الجديد.', 400)
  }
  if (await isRewardMonthClosed(env.DB, payload.firstPaymentAt.slice(0, 7))) {
    return fail(request, env, 'أُغلق شهر الدفع الأول؛ سجّل الإحالة في دورة المكافآت التالية.', 409)
  }
  const item = {
    id: crypto.randomUUID(),
    referrerSubscriptionId,
    referredSubscriptionId,
    referralCode,
    status: 'confirmed',
    firstPaymentAt: `${payload.firstPaymentAt}T00:00:00.000Z`,
    createdAt: currentDate(env),
    createdBy: actor.id,
  }
  try {
    await env.DB.prepare(`
      INSERT INTO reward_referrals
        (id, referrer_subscription_id, referred_subscription_id, referral_code, status,
          first_payment_at, created_at, created_by)
      VALUES (?, ?, ?, ?, 'confirmed', ?, ?, ?)
    `).bind(item.id, item.referrerSubscriptionId, item.referredSubscriptionId, item.referralCode,
      item.firstPaymentAt, item.createdAt, item.createdBy).run()
  } catch (error) {
    if (isUniqueError(error)) return fail(request, env, 'سُجلت إحالة لهذا الطالب الجديد مسبقاً.', 409)
    throw error
  }
  return jsonResponse(request, env, { item }, 201)
}

async function createAdjustment(request, env, payload, actor) {
  const subscriptionId = typeof payload.subscriptionId === 'string' ? payload.subscriptionId : ''
  const currency = payload.currency
  const amount = Number(payload.amount)
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
  const month = payload.month
  if (!subscriptionId || !['points', 'cash'].includes(currency) || !Number.isFinite(amount) ||
      amount === 0 || currency === 'cash' && Math.abs(amount) > 1500 ||
      currency === 'points' && Math.abs(amount) > 10000 || !validRewardMonth(month) ||
      reason.length < 5 || reason.length > 500) {
    return fail(request, env, 'الشهر أو تعديل الرصيد أو سببه غير صالح.', 400)
  }
  const subscription = await env.DB.prepare('SELECT id FROM subscriptions WHERE id = ?')
    .bind(subscriptionId).first()
  if (!subscription) return fail(request, env, 'اشتراك الطالب غير موجود.', 404)
  if (await isRewardMonthClosed(env.DB, month)) {
    return fail(request, env, 'أُغلق كشف الشهر المحدد؛ استخدم معالجة الاعتراض لتعديل المبلغ.', 409)
  }
  const item = {
    id: crypto.randomUUID(), subscriptionId, month, currency, amount,
    reason, createdAt: currentDate(env), createdBy: actor.id,
  }
  await env.DB.prepare(`
    INSERT INTO reward_adjustments (id, subscription_id, month, currency, amount, created_at, item_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).bind(item.id, subscriptionId, month, currency, amount, item.createdAt, JSON.stringify(item)).run()
  return jsonResponse(request, env, { item }, 201)
}

async function closeMonth(request, env, payload, actor) {
  const result = await closeRewardMonthInDatabase(env, payload.month, actor.id)
  return result.ok
    ? jsonResponse(request, env, result.body, result.status)
    : fail(request, env, result.error, result.status)
}

async function closeRewardMonthInDatabase(env, month, actorId, scheduledNow = currentTime(env)) {
  const now = new Date(scheduledNow)
  const currentMonth = now.toISOString().slice(0, 7)
  if (!validRewardMonth(month) || month >= currentMonth) {
    return { ok: false, status: 400, error: 'لا يمكن إغلاق شهر غير مكتمل.' }
  }
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString().slice(0, 7)
  if (month === previousMonth && now.getUTCDate() <= 3) {
    return { ok: false, status: 409, error: 'تستمر مراجعة المعلم والإدارة حتى اليوم الثالث قبل إصدار الكشف.' }
  }
  const rewards = await readRewards(env.DB)
  if (!rewards.settingsConfigured) {
    return { ok: false, status: 409, error: 'أدخل قواعد توزيع المكافآت قبل إغلاق الشهر.' }
  }
  if (await isRewardMonthClosed(env.DB, month)) {
    return { ok: false, status: 409, error: 'أُغلق كشف هذا الشهر مسبقاً.' }
  }

  const [subscriptions, attendanceRows, markRows] = await Promise.all([
    env.DB.prepare('SELECT * FROM subscriptions WHERE active = 1').all(),
    env.DB.prepare('SELECT * FROM attendance_records').all(),
    env.DB.prepare('SELECT * FROM marks').all(),
  ])
  const attendance = attendanceRows.results.map((row) => ({
    id: `${row.date}:${row.grade_id}:${row.subject_id}:${row.student_id}`,
    date: row.date, studentId: row.student_id, status: row.status,
  }))
  const marks = markRows.results.map((row) => ({
    id: row.id, subscriptionId: row.subscription_id, subject: row.subject,
    score: row.score, maxScore: row.max_score, date: row.date,
  }))
  const openedAt = now.toISOString()
  const reviewUntil = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString()
  const statements = subscriptions.results.map(subscriptionFromRow)
    .filter((student) => Boolean(student.gradeId || student.grade || student.requestId))
    .map((student) => {
      const summary = calculateRewardSummary({
        month, subscriptionId: student.id, attendance, marks, rewards, subscription: student,
      })
      return {
        id: crypto.randomUUID(), month, subscriptionId: student.id,
        studentName: student.studentName || 'طالب', amount: summary.winnerAccount.earned,
        points: summary.points, metrics: summary.metrics, status: 'review',
        openedAt, reviewUntil, objection: null, closedBy: actorId,
      }
    })
  const operations = [env.DB.prepare(`
    INSERT INTO reward_closed_months (month, closed_at, closed_by) VALUES (?, ?, ?)
  `).bind(month, openedAt, actorId)]
  for (const statement of statements) {
    operations.push(env.DB.prepare(`
      INSERT INTO reward_statements
        (id, subscription_id, month, amount, status, review_until, approved_at, item_json)
      VALUES (?, ?, ?, ?, 'review', ?, NULL, ?)
    `).bind(statement.id, statement.subscriptionId, statement.month, statement.amount,
      statement.reviewUntil, JSON.stringify(statement)))
    operations.push(env.DB.prepare(`
      INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
      VALUES (?, ?, 'reward', ?, ?, ?)
    `).bind(crypto.randomUUID(), statement.subscriptionId, statement.id,
      `تم إصدار كشف مكافآت شهر ${month}. يمكنك مراجعته وتقديم اعتراض خلال المهلة المحددة.`, openedAt))
  }
  try {
    await env.DB.batch(operations)
  } catch (error) {
    if (isUniqueError(error)) {
      return { ok: false, status: 409, error: 'أُغلق كشف هذا الشهر مسبقاً.' }
    }
    throw error
  }
  return { ok: true, status: 201, body: { count: statements.length, reviewUntil, month } }
}

export async function runScheduledRewards(env, scheduledTime = currentTime(env)) {
  const now = new Date(scheduledTime)
  if (!Number.isFinite(now.getTime())) throw new TypeError('Invalid scheduled timestamp.')
  const expired = await expireUnclaimedStatements(env, now)
  let closed = null
  if (now.getUTCDate() > 3) {
    const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
      .toISOString().slice(0, 7)
    if (await isRewardMonthClosed(env.DB, previousMonth)) {
      closed = { month: previousMonth, alreadyClosed: true }
    } else {
      const result = await closeRewardMonthInDatabase(env, previousMonth, 'system', now.getTime())
      if (result.ok) closed = result.body
      else if (result.error === 'أدخل قواعد توزيع المكافآت قبل إغلاق الشهر.') {
        closed = { month: previousMonth, skipped: 'settings-not-configured' }
      } else {
        throw new Error(result.error)
      }
    }
  }
  return { expired, closed }
}

async function expireUnclaimedStatements(env, now) {
  const settings = await readRewards(env.DB)
  const policy = settings.settings?.unclaimedPolicy
  if (!['forfeit', 'invoice-credit'].includes(policy)) return 0
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()
  const rows = await env.DB.prepare(`
    SELECT * FROM reward_statements
    WHERE status = 'approved' AND approved_at IS NOT NULL AND approved_at <= ?
    ORDER BY approved_at, id
  `).bind(cutoff).all()
  let expired = 0
  for (const row of rows.results) {
    const statement = parseObject(row.item_json)
    const nextStatus = policy === 'invoice-credit' ? 'credited' : 'expired'
    const processedAt = now.toISOString()
    statement.status = nextStatus
    statement.payment = {
      method: policy === 'invoice-credit' ? 'invoice-credit' : 'forfeit',
      amount: row.amount,
      paidAt: processedAt,
      paidBy: 'system',
      reason: 'تطبيق سياسة الرصيد غير المستلم بعد 30 يوماً.',
    }
    const audit = {
      id: crypto.randomUUID(), subscriptionId: row.subscription_id, currency: 'audit', amount: 0,
      reason: `انتهاء مهلة استلام كشف ${row.month}: ${nextStatus}.`,
      createdAt: processedAt, createdBy: 'system',
    }
    const result = await env.DB.batch([
      env.DB.prepare(`
        UPDATE reward_statements SET status = ?, item_json = ?
        WHERE id = ? AND status = 'approved' AND approved_at <= ?
      `).bind(nextStatus, JSON.stringify(statement), row.id, cutoff),
      env.DB.prepare(`
        INSERT INTO reward_adjustments (id, subscription_id, month, currency, amount, created_at, item_json)
        SELECT ?, ?, ?, 'audit', 0, ?, ?
        WHERE EXISTS (SELECT 1 FROM reward_statements WHERE id = ? AND status = ?)
          AND NOT EXISTS (SELECT 1 FROM reward_adjustments WHERE subscription_id = ? AND month = ?
            AND currency = 'audit' AND json_extract(item_json, '$.reason') = ?)
      `).bind(audit.id, row.subscription_id, row.month, processedAt, JSON.stringify(audit),
        row.id, nextStatus, row.subscription_id, row.month, audit.reason),
      env.DB.prepare(`
        INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
        SELECT ?, ?, 'reward', ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM reward_statements WHERE id = ? AND status = ?)
          AND NOT EXISTS (SELECT 1 FROM notifications WHERE subscription_id = ? AND type = 'reward' AND reference_id = ? AND text = ?)
      `).bind(crypto.randomUUID(), row.subscription_id, row.id,
        policy === 'invoice-credit'
          ? `تم تحويل مكافأة شهر ${row.month} إلى رصيد دائن وفق سياسة الرصيد غير المستلم.`
          : `انتهت مهلة استلام مكافأة شهر ${row.month} وفق سياسة الرصيد غير المستلم.`,
        processedAt, row.id, nextStatus, row.subscription_id, row.id,
        policy === 'invoice-credit'
          ? `تم تحويل مكافأة شهر ${row.month} إلى رصيد دائن وفق سياسة الرصيد غير المستلم.`
          : `انتهت مهلة استلام مكافأة شهر ${row.month} وفق سياسة الرصيد غير المستلم.`),
    ])
    if (changed(result[0])) expired += 1
  }
  return expired
}

async function updateStatement(request, env, payload, actor) {
  const statementId = typeof payload.statementId === 'string' ? payload.statementId : ''
  const decision = payload.decision
  if (!isUuid(statementId)) return fail(request, env, 'معرّف الكشف غير صالح.', 400)
  const row = await env.DB.prepare('SELECT * FROM reward_statements WHERE id = ?')
    .bind(statementId).first()
  if (!row) return fail(request, env, 'الكشف غير موجود.', 404)
  const statement = parseObject(row.item_json)
  const now = currentDate(env)

  if (decision === 'approve') {
    if (row.status !== 'review' || currentTime(env) < Date.parse(row.review_until) ||
        statement.objection?.status === 'open') {
      return fail(request, env, 'لا يمكن اعتماد الكشف قبل انتهاء نافذة الاعتراض وإغلاق الاعتراضات.', 409)
    }
    statement.status = 'approved'
    statement.approvedAt = now
    statement.approvedBy = actor.id
    const result = await env.DB.batch([
      env.DB.prepare(`
        UPDATE reward_statements SET status = 'approved', approved_at = ?, item_json = ?
        WHERE id = ? AND status = 'review' AND review_until <= ?
          AND COALESCE(json_extract(item_json, '$.objection.status'), '') <> 'open'
      `).bind(now, JSON.stringify(statement), statementId, now),
      env.DB.prepare(`
        INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
        SELECT ?, subscription_id, 'reward', id, ?, ? FROM reward_statements
        WHERE id = ? AND status = 'approved'
          AND NOT EXISTS (SELECT 1 FROM notifications WHERE type = 'reward' AND reference_id = ? AND text = ?)
      `).bind(crypto.randomUUID(), `تم اعتماد كشف مكافآت شهر ${row.month}.`, now,
        statementId, statementId, `تم اعتماد كشف مكافآت شهر ${row.month}.`),
    ])
    return changed(result[0])
      ? jsonResponse(request, env, { ok: true })
      : fail(request, env, 'تعذر اعتماد الكشف؛ ربما عولج بطلب آخر.', 409)
  }

  if (decision === 'resolve-objection') {
    const resolution = payload.resolution
    const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
    const amount = Number(payload.amount)
    if (row.status !== 'review' || statement.objection?.status !== 'open' ||
        !['accept', 'reject'].includes(resolution) || !reason || reason.length > 500 ||
        resolution === 'accept' && (!Number.isFinite(amount) || amount < 0 || amount > 1500)) {
      return fail(request, env, 'أدخل قراراً وسبباً صالحين لمعالجة الاعتراض.', 400)
    }
    statement.objection.status = 'resolved'
    statement.objection.resolution = resolution
    statement.objection.response = reason
    statement.objection.resolvedAt = now
    if (resolution === 'accept') statement.amount = amount
    const result = await env.DB.batch([
      env.DB.prepare(`
        UPDATE reward_statements SET amount = ?, item_json = ?
        WHERE id = ? AND status = 'review'
          AND COALESCE(json_extract(item_json, '$.objection.status'), '') = 'open'
      `).bind(resolution === 'accept' ? amount : row.amount, JSON.stringify(statement), statementId),
      env.DB.prepare(`
        INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
        SELECT ?, subscription_id, 'reward', id, ?, ? FROM reward_statements
        WHERE id = ? AND status = 'review'
          AND COALESCE(json_extract(item_json, '$.objection.status'), '') = 'resolved'
          AND NOT EXISTS (
            SELECT 1 FROM notifications n
            WHERE n.subscription_id = reward_statements.subscription_id
              AND n.type = 'reward'
              AND n.reference_id = reward_statements.id
              AND n.text = ?
          )
      `).bind(crypto.randomUUID(), 'تمت معالجة اعتراضك على كشف المكافآت.',
        now, statementId, 'تمت معالجة اعتراضك على كشف المكافآت.'),
    ])
    return changed(result[0])
      ? jsonResponse(request, env, { ok: true })
      : fail(request, env, 'تمت معالجة الاعتراض مسبقاً.', 409)
  }

  if (decision === 'pay') {
    const method = payload.method
    const receivedBy = typeof payload.receivedBy === 'string' ? payload.receivedBy.trim() : ''
    const receiptReference = typeof payload.receiptReference === 'string' ? payload.receiptReference.trim() : ''
    if (row.status !== 'approved' || !['cash', 'invoice-credit'].includes(method) ||
        receivedBy.length < 2 || receivedBy.length > 100 ||
        receiptReference.length < 2 || receiptReference.length > 100) {
      return fail(request, env, 'اعتمد الكشف وأدخل طريقة الصرف واسم المستلم ومرجع توقيع الاستلام.', 400)
    }
    statement.status = 'paid'
    statement.payment = {
      method, receivedBy, receiptReference, amount: row.amount,
      paidAt: now, paidBy: actor.id,
    }
    const result = await env.DB.batch([
      env.DB.prepare(`
        UPDATE reward_statements SET status = 'paid', item_json = ?
        WHERE id = ? AND status = 'approved'
      `).bind(JSON.stringify(statement), statementId),
      env.DB.prepare(`
        INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
        SELECT ?, subscription_id, 'reward', id, ?, ? FROM reward_statements
        WHERE id = ? AND status = 'paid'
          AND NOT EXISTS (
            SELECT 1 FROM notifications n
            WHERE n.subscription_id = reward_statements.subscription_id
              AND n.type = 'reward'
              AND n.reference_id = reward_statements.id
              AND n.text = ?
          )
      `).bind(crypto.randomUUID(), `تم تسجيل صرف مكافأة شهر ${row.month}.`,
        now, statementId, `تم تسجيل صرف مكافأة شهر ${row.month}.`),
    ])
    return changed(result[0])
      ? jsonResponse(request, env, { ok: true })
      : fail(request, env, 'تم تسجيل صرف الكشف مسبقاً.', 409)
  }

  return fail(request, env, 'قرار الكشف غير صالح.', 400)
}

async function loadTeacher(db, session) {
  const row = await db.prepare(`
    SELECT firebase_uid, email, display_name, active, profile_json
    FROM teacher_profiles WHERE firebase_uid = ?
  `).bind(session.principalId).first()
  if (!row || row.active !== 1 || String(row.email).toLowerCase() !== String(session.email ?? '').toLowerCase()) {
    return null
  }
  return {
    ...parseObject(row.profile_json),
    uid: row.firebase_uid,
    email: row.email,
    displayName: row.display_name ?? '',
    active: row.active === 1,
  }
}

function teacherOwnsClass(teacher, grade, subject) {
  if (teacher.active === false) return false
  const classes = [
    ...(Array.isArray(teacher.classes) ? teacher.classes : []),
    ...(Array.isArray(teacher.classIds) ? teacher.classIds : []),
  ]
  const classKey = `${grade.id}:${subject.id}`
  if (classes.some((entry) => typeof entry === 'string'
    ? [classKey, `${grade.id}/${subject.id}`].includes(entry)
    : entry && typeof entry === 'object' && Number(entry.gradeId) === Number(grade.id) &&
      entry.subjectId === subject.id)) return true
  const gradeIds = Array.isArray(teacher.gradeIds) ? teacher.gradeIds : []
  const subjects = (Array.isArray(teacher.subjects) ? teacher.subjects : []).map(normalizeLabel)
  if (gradeIds.some((id) => Number(id) === Number(grade.id)) &&
      [subject.id, subject.name].some((value) => subjects.includes(normalizeLabel(value)))) return true
  const identities = [teacher.uid, teacher.email, teacher.displayName, teacher.name]
    .filter((value) => typeof value === 'string').map(normalizeLabel)
  return Array.isArray(subject.teachers) && subject.teachers.some((name) =>
    identities.includes(normalizeLabel(name)))
}

function subscriptionFromRow(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    email: row.email,
    studentName: row.student_name,
    phone: row.phone,
    grade: row.grade,
    gradeId: numberOrNull(row.grade_id),
    subjectIds: parseArray(row.subject_ids_json),
    subjectNames: parseArray(row.subject_names_json),
    active: row.active === 1,
    createdAt: row.created_at,
  }
}

async function readJson(request) {
  if (!String(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new TypeError('Expected JSON content type.')
  }
  const body = await request.text()
  if (new TextEncoder().encode(body).length > maximumBodyBytes) throw new RangeError('Body too large.')
  const payload = JSON.parse(body)
  if (!isObject(payload)) throw new SyntaxError('Body must be an object.')
  return payload
}

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function parseObject(value) {
  try {
    const parsed = JSON.parse(value ?? '{}')
    return isObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function parseArray(value) {
  try {
    const parsed = JSON.parse(value ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function normalizeLabel(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ar')
}

function numberOrNull(value) {
  return value === null || value === undefined || value === '' ? null : Number(value)
}

function validBoundedNumber(value, minimum, maximum) {
  return (typeof value === 'number' || typeof value === 'string' && value.trim() !== '') &&
    Number.isFinite(Number(value)) && Number(value) >= minimum && Number(value) <= maximum
}

function isUuid(value) {
  return typeof value === 'string' && /^[\da-f-]{36}$/i.test(value)
}

function isUniqueError(error) {
  return /unique constraint|primary key/i.test(String(error?.message ?? error))
}

function changed(result) {
  return (result?.meta?.changes ?? result?.changes ?? 0) > 0
}

function currentTime(env) {
  return typeof env.now === 'function' ? env.now() : Date.now()
}

function currentDate(env) {
  return new Date(currentTime(env)).toISOString()
}

function fail(request, env, error, status) {
  return jsonResponse(request, env, { error }, status)
}
