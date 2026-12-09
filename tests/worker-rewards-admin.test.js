import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import worker from '../worker/src/index.js'
import { createSession } from '../worker/src/auth/sessions.js'

const origin = 'https://worker.test'
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const adminToken = 'admin-reward-admin-session-token'
const teacherToken = 'teacher-reward-review-session-token'
const studentToken = 'student-reward-admin-session-token'

test('admin configures rewards, creates assignments, and reads monthly summaries', async () => {
  const env = createEnv()
  await seedStudents(env)

  const settings = await call(env, '/api/admin/rewards', 'POST', {
    action: 'settings',
    cash: { attendance: 100, homework: 100, results: 100, referral: 100 },
    points: { attendance: 1, homework: 2, results: 3, referral: 4 },
    maxExcusedAbsences: 1,
    unclaimedPolicy: 'invoice-credit',
    reason: 'إعداد قواعد البرنامج للموسم الدراسي',
  })
  assert.equal(settings.status, 200)
  assert.equal(env.raw.prepare('SELECT settings_configured FROM reward_settings WHERE id = 1').get().settings_configured, 1)
  assert.equal(env.raw.prepare('SELECT COUNT(*) AS count FROM reward_settings_history').get().count, 1)

  const assignment = await call(env, '/api/admin/rewards', 'POST', {
    action: 'assignment', gradeId: 8, subjectId: 'ar',
    title: 'واجب تجريبي', dueAt: '2026-12-20',
  })
  assert.equal(assignment.status, 201)
  const assignmentBody = await assignment.json()
  assert.equal(assignmentBody.item.dueAt, '2026-12-20T23:59:59.999Z')

  const summary = await call(env, '/api/admin/rewards?month=2026-12')
  assert.equal(summary.status, 200)
  const summaryBody = await summary.json()
  assert.equal(summaryBody.items.length, 2)
  assert.equal(summaryBody.items[0].winnerAccount.cap, 1500)
  assert.equal(summaryBody.rewards.assignments.length, 1)

  const invalidMonth = await call(env, '/api/admin/rewards?month=2026-13')
  assert.equal(invalidMonth.status, 400)
})

test('teachers can review assigned-class homework only and cannot manage reward settings', async () => {
  const env = createEnv()
  await seedStudents(env)
  await addAssignment(env, {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    gradeId: 8, subjectId: 'ar', gradeTitle: 'الصف الثامن', subject: 'اللغة العربية',
    dueAt: '2026-12-20T23:59:59.999Z', title: 'واجب عربي',
  })
  await addAssignment(env, {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    gradeId: 9, subjectId: 'ar', gradeTitle: 'الصف التاسع', subject: 'اللغة العربية',
    dueAt: '2026-12-20T23:59:59.999Z', title: 'واجب آخر',
  })
  env.raw.prepare(`INSERT INTO reward_submissions
    (id, assignment_id, subscription_id, text, submitted_at, status)
    VALUES (?, ?, 'student-1', 'إجابة الطالب', '2026-12-08T10:00:00.000Z', 'pending')`)
    .run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  env.raw.prepare(`INSERT INTO teacher_profiles
    (firebase_uid, email, display_name, active, profile_json, created_at, updated_at)
    VALUES ('teacher-1', 'teacher@example.test', 'Teacher', 1,
      '{"classes":[{"gradeId":8,"subjectId":"ar"}]}', '2026-12-01', '2026-12-01')`).run()
  await createSession(env, {
    principalId: 'teacher-1', role: 'teacher', email: 'teacher@example.test',
    token: teacherToken, lifetimeSeconds: 3600,
  })

  const review = await callAs(env, '/api/admin/rewards/review', teacherToken, 'GET')
  assert.equal(review.status, 200)
  const reviewBody = await review.json()
  assert.equal(reviewBody.items.length, 1)
  assert.equal(reviewBody.items[0].assignmentTitle, 'واجب عربي')

  const forbiddenSettings = await callAs(env, '/api/admin/rewards', teacherToken, 'POST', {
    action: 'settings',
  })
  assert.equal(forbiddenSettings.status, 403)

  const approved = await callAs(env, '/api/admin/rewards', teacherToken, 'POST', {
    action: 'review-homework',
    submissionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    decision: 'approve',
  })
  assert.equal(approved.status, 200)
  assert.equal(env.raw.prepare('SELECT status FROM reward_submissions WHERE id = ?')
    .get('cccccccc-cccc-4ccc-8ccc-cccccccccccc').status, 'approved')
  assert.equal(env.raw.prepare("SELECT COUNT(*) AS count FROM reward_adjustments WHERE currency = 'audit'").get().count, 1)
})

test('admin records referrals and adjustments without accepting duplicate referrals', async () => {
  const env = createEnv()
  await seedStudents(env)
  env.raw.prepare(`INSERT INTO reward_referral_codes (subscription_id, code, created_at)
    VALUES ('student-1', 'ABCDEF123456', '2026-12-01T00:00:00.000Z')`).run()

  const referral = await call(env, '/api/admin/rewards', 'POST', {
    action: 'referral',
    referrerSubscriptionId: 'student-1',
    referredSubscriptionId: 'student-2',
    referralCode: 'abcdef123456',
    firstPaymentAt: '2026-11-15',
    sameFamilyConfirmed: true,
  })
  assert.equal(referral.status, 201)
  assert.equal((await referral.json()).item.status, 'confirmed')

  const duplicate = await call(env, '/api/admin/rewards', 'POST', {
    action: 'referral',
    referrerSubscriptionId: 'student-1',
    referredSubscriptionId: 'student-2',
    referralCode: 'ABCDEF123456',
    firstPaymentAt: '2026-11-15',
    sameFamilyConfirmed: true,
  })
  assert.equal(duplicate.status, 409)

  const adjustment = await call(env, '/api/admin/rewards', 'POST', {
    action: 'adjust', subscriptionId: 'student-1', currency: 'points',
    amount: 25, month: '2026-11', reason: 'تصحيح رصيد الطالب يدوياً',
  })
  assert.equal(adjustment.status, 201)
  assert.equal(env.raw.prepare('SELECT amount FROM reward_adjustments WHERE currency = ?').get('points').amount, 25)
})

test('month closing, objections, approval, and payment follow the statement state machine', async () => {
  const env = createEnv()
  await seedStudents(env)
  await call(env, '/api/admin/rewards', 'POST', {
    action: 'settings',
    cash: { attendance: 100, homework: 100, results: 100, referral: 100 },
    points: { attendance: 1, homework: 2, results: 3, referral: 4 },
    maxExcusedAbsences: 0,
    unclaimedPolicy: 'forfeit',
    reason: 'تجهيز قواعد احتساب مكافآت الشهر',
  })
  env.raw.prepare(`INSERT INTO attendance_records
    (date, grade_id, subject_id, student_id, grade_title, subject, student_name, status, recorded_by, updated_at)
    VALUES ('2026-11-08', 8, 'ar', 'student-1', 'الصف الثامن', 'اللغة العربية', 'Student One',
      'present', 'admin', '2026-11-08T10:00:00.000Z')`).run()

  const close = await call(env, '/api/admin/rewards', 'POST', {
    action: 'close-month', month: '2026-11',
  })
  assert.equal(close.status, 201)
  const closeBody = await close.json()
  assert.equal(closeBody.count, 2)

  const repeatedClose = await call(env, '/api/admin/rewards', 'POST', {
    action: 'close-month', month: '2026-11',
  })
  assert.equal(repeatedClose.status, 409)

  const summary = await (await call(env, '/api/admin/rewards?month=2026-11')).json()
  const statement = summary.rewards.statements.find((item) => item.subscriptionId === 'student-1')
  assert.ok(statement)

  const objection = await callAs(env, '/api/rewards/objection', studentToken, 'POST', {
    month: '2026-11', reason: 'لم تُحتسب كل سجلات الحضور لهذا الشهر.',
  })
  assert.equal(objection.status, 201)

  const earlyApprove = await call(env, '/api/admin/rewards', 'POST', {
    action: 'statement', decision: 'approve', statementId: statement.id,
  })
  assert.equal(earlyApprove.status, 409)

  const resolution = await call(env, '/api/admin/rewards', 'POST', {
    action: 'statement', decision: 'resolve-objection', statementId: statement.id,
    resolution: 'accept', amount: 125, reason: 'اعتماد التصحيح بعد مراجعة سجلات الحضور',
  })
  assert.equal(resolution.status, 200)

  env.setNow(Date.parse('2026-12-13T06:00:00.000Z'))

  // Simulate a fresh admin login after the review period has elapsed.
  const renewedAdminToken = 'admin-renewed-session-token'
  await createSession(env, {
    principalId: 'admin-one',
    role: 'admin',
    token: renewedAdminToken,
    lifetimeSeconds: 3600,
  })

  const approval = await callAs(env, '/api/admin/rewards', renewedAdminToken, 'POST', {
    action: 'statement', decision: 'approve', statementId: statement.id,
  })
  assert.equal(approval.status, 200)

  const payment = await callAs(env, '/api/admin/rewards', renewedAdminToken, 'POST', {
    action: 'statement', decision: 'pay', statementId: statement.id,
    method: 'cash', receivedBy: 'Student One', receiptReference: 'RECEIPT-001',
  })
  assert.equal(payment.status, 200)
  const paid = env.raw.prepare('SELECT status, amount, item_json FROM reward_statements WHERE id = ?')
    .get(statement.id)
  assert.equal(paid.status, 'paid')
  assert.equal(paid.amount, 125)
  assert.equal(JSON.parse(paid.item_json).payment.receiptReference, 'RECEIPT-001')
})

test('admin reward mutations reject missing CSRF for cookie-authenticated requests', async () => {
  const env = createEnv()
  await createSession(env, {
    principalId: 'admin-one', role: 'admin', token: adminToken, lifetimeSeconds: 3600,
  })
  const response = await worker.fetch(new Request(`${origin}/api/admin/rewards`, {
    method: 'POST',
    headers: { cookie: `elite_admin_session=${adminToken}`, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'settings' }),
  }), env)
  assert.equal(response.status, 403)
})

async function seedStudents(env) {
  env.raw.prepare(`INSERT INTO subscriptions
    (id, email, student_name, phone, grade, grade_id, subject_ids_json, subject_names_json, active, created_at)
    VALUES
    ('student-1', 'one@example.test', 'Student One', '0900000001', 'الصف الثامن', '8', '["ar"]', '["اللغة العربية"]', 1, '2026-11-01'),
    ('student-2', 'two@example.test', 'Student Two', '0900000002', 'الصف الثامن', '8', '["ar"]', '["اللغة العربية"]', 1, '2026-11-02')`).run()
  await createSession(env, {
    principalId: 'student-1', role: 'student', email: 'one@example.test',
    token: studentToken, lifetimeSeconds: 3600,
  })
  await createSession(env, {
    principalId: 'admin-one', role: 'admin', token: adminToken, lifetimeSeconds: 24 * 60 * 60,
  })
}

async function addAssignment(env, item) {
  env.raw.prepare(`INSERT INTO reward_assignments (id, grade_id, subject_id, due_at, status, item_json)
    VALUES (?, ?, ?, ?, 'published', ?)`)
    .run(item.id, item.gradeId, item.subjectId, item.dueAt, JSON.stringify({ ...item, status: 'published' }))
}

async function call(env, path, method = 'GET', body = undefined) {
  return callAs(env, path, adminToken, method, body)
}

async function callAs(env, path, token, method = 'GET', body = undefined) {
  return worker.fetch(new Request(`${origin}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env)
}

function createEnv() {
  const raw = new Database(':memory:')
  raw.pragma('foreign_keys = ON')
  const directory = new URL('../worker/migrations/', import.meta.url)
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.sql')).sort()) {
    raw.exec(read(`../worker/migrations/${name}`))
  }
  raw.exec(read('../worker/seed/catalog.sql'))
  const DB = {
    prepare(sql) {
      let values = []
      const statement = {
        bind: (...next) => { values = next; return statement },
        first: async () => raw.prepare(sql).get(...values) ?? null,
        all: async () => ({ results: raw.prepare(sql).all(...values) }),
        run: async () => ({ meta: { changes: raw.prepare(sql).run(...values).changes } }),
      }
      return statement
    },
    batch: async (statements) => {
      const results = []
      raw.exec('BEGIN')
      try {
        for (const statement of statements) results.push(await statement.run())
        raw.exec('COMMIT')
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
      return results
    },
  }
  let now = Date.parse('2026-12-09T05:00:00.000Z')
  return {
    DB, raw, CORS_ORIGINS: origin,
    now: () => now,
    setNow: (value) => { now = value },
  }
}

test('scheduled rewards close the previous month and expire unclaimed statements idempotently', async () => {
  const env = createEnv()
  await seedStudents(env)
  await call(env, '/api/admin/rewards', 'POST', {
    action: 'settings',
    cash: { attendance: 100, homework: 100, results: 100, referral: 100 },
    points: { attendance: 1, homework: 2, results: 3, referral: 4 },
    maxExcusedAbsences: 0,
    unclaimedPolicy: 'invoice-credit',
    reason: 'إعداد سياسة الرصيد غير المستلم للاختبار',
  })
  const oldStatement = {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    month: '2026-10', subscriptionId: 'student-1', amount: 75,
    status: 'approved', approvedAt: '2026-10-01T00:00:00.000Z',
  }
  env.raw.prepare(`INSERT INTO reward_statements
    (id, subscription_id, month, amount, status, review_until, approved_at, item_json)
    VALUES (?, ?, ?, ?, 'approved', ?, ?, ?)`)
    .run(oldStatement.id, oldStatement.subscriptionId, oldStatement.month, oldStatement.amount,
      '2026-10-04T00:00:00.000Z', oldStatement.approvedAt, JSON.stringify(oldStatement))

  const scheduledTime = Date.parse('2026-12-09T04:15:00.000Z')
  // Simulate a delayed cron delivery: month selection and statement dates must
  // use the scheduled timestamp, not the later wall-clock time.
  env.setNow(Date.parse('2027-01-10T12:00:00.000Z'))
  await worker.scheduled({ scheduledTime }, env)
  const expired = env.raw.prepare('SELECT status, item_json FROM reward_statements WHERE id = ?')
    .get(oldStatement.id)
  assert.equal(expired.status, 'credited')
  assert.equal(JSON.parse(expired.item_json).payment.method, 'invoice-credit')
  assert.equal(env.raw.prepare(`SELECT COUNT(*) AS count FROM reward_adjustments
    WHERE subscription_id = 'student-1' AND month = '2026-10' AND currency = 'audit'`).get().count, 1)
  assert.equal(env.raw.prepare(`SELECT COUNT(*) AS count FROM notifications
    WHERE subscription_id = 'student-1' AND type = 'reward' AND reference_id = ?`).get(oldStatement.id).count, 1)

  const closed = env.raw.prepare("SELECT COUNT(*) AS count FROM reward_closed_months WHERE month = '2026-11'").get()
  assert.equal(closed.count, 1)
  const statementDates = env.raw.prepare("SELECT closed_at FROM reward_closed_months WHERE month = '2026-11'").get()
  assert.equal(statementDates.closed_at, '2026-12-09T04:15:00.000Z')
  assert.equal(env.raw.prepare("SELECT COUNT(*) AS count FROM notifications WHERE type = 'reward' AND text LIKE '%2026-11%'").get().count, 2)

  await worker.scheduled({ scheduledTime }, env)
  assert.equal(env.raw.prepare("SELECT COUNT(*) AS count FROM reward_closed_months WHERE month = '2026-11'").get().count, 1)
  assert.equal(env.raw.prepare(`SELECT COUNT(*) AS count FROM reward_adjustments
    WHERE subscription_id = 'student-1' AND month = '2026-10' AND currency = 'audit'`).get().count, 1)
})
