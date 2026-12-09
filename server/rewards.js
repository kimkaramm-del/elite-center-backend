const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/
const rewardCategories = ['attendance', 'homework', 'results', 'referral']

export function validRewardMonth(value) {
  return typeof value === 'string' && monthPattern.test(value)
}

export function emptyRewards() {
  return {
    settings: {
      cash: { attendance: 0, homework: 0, results: 0, referral: 0 },
      points: { attendance: 1, homework: 1, results: 1, referral: 1 },
      cap: 1500,
      maxExcusedAbsences: 0,
    },
    settingsHistory: [],
    assignments: [],
    submissions: [],
    referrals: [],
    referralCodes: [],
    adjustments: [],
    statements: [],
    closedMonths: [],
  }
}

function inMonth(value, month) {
  return typeof value === 'string' && value.slice(0, 7) === month
}

function safeNumber(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function rewardEvent(id, type, occurredAt, points, source) {
  return { id, type, occurredAt, points, source }
}

export function calculateRewardSummary({
  month,
  subscriptionId,
  attendance = [],
  marks = [],
  rewards = emptyRewards(),
  subscription = null,
}) {
  const settings = { ...emptyRewards().settings, ...rewards.settings }
  settings.cash = { ...emptyRewards().settings.cash, ...rewards.settings?.cash }
  settings.points = { ...emptyRewards().settings.points, ...rewards.settings?.points }
  const assignments = rewards.assignments.filter((item) =>
    !subscription || (
      (Number(subscription.gradeId) === item.gradeId ||
        !subscription.gradeId && subscription.grade === item.gradeTitle) &&
      (!Array.isArray(subscription.subjectIds) || !subscription.subjectIds.length ||
        subscription.subjectIds.includes(item.subjectId)) &&
      (!Array.isArray(subscription.subjectNames) || !subscription.subjectNames.length ||
        subscription.subjectNames.includes(item.subject))
    ))
  const assignmentPointValue = (occurredAt) => {
    const historical = (rewards.settingsHistory ?? [])
      .filter((entry) => entry.effectiveAt <= occurredAt)
      .sort((left, right) => right.effectiveAt.localeCompare(left.effectiveAt))[0]
    return historical?.points ?? settings.points
  }

  const events = []
  for (const record of attendance) {
    if (record.studentId !== subscriptionId) continue
    if (!['present', 'late'].includes(record.status)) continue
    const occurredAt = record.date ?? ''
    events.push(rewardEvent(record.id, 'attendance', occurredAt, assignmentPointValue(occurredAt).attendance, 'attendance'))
  }
  for (const mark of marks) {
    if (mark.subscriptionId !== subscriptionId) continue
    const occurredAt = mark.date ?? ''
    events.push(rewardEvent(mark.id, 'results', occurredAt, assignmentPointValue(occurredAt).results, 'mark'))
  }
  const assignmentsById = new Map(assignments.map((item) => [item.id, item]))
  for (const submission of rewards.submissions) {
    const assignment = assignmentsById.get(submission.assignmentId)
    if (submission.subscriptionId !== subscriptionId || submission.status !== 'approved' ||
        !assignment ||
        submission.submittedAt > assignment.dueAt) continue
    const occurredAt = submission.reviewedAt ?? ''
    events.push(rewardEvent(submission.id, 'homework', occurredAt, assignmentPointValue(occurredAt).homework, 'homework'))
  }
  for (const referral of rewards.referrals) {
    if (referral.referrerSubscriptionId !== subscriptionId || referral.status !== 'confirmed' ||
        !referral.firstPaymentAt) continue
    const occurredAt = referral.firstPaymentAt
    events.push(rewardEvent(referral.id, 'referral', occurredAt, assignmentPointValue(occurredAt).referral, 'referral'))
  }
  events.sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))

  const monthEvents = events.filter((event) => inMonth(event.occurredAt, month))
  const categories = Object.fromEntries(rewardCategories.map((category) => [
    category,
    monthEvents.filter((event) => event.type === category).length,
  ]))
  const monthAttendance = attendance.filter((record) =>
    record.studentId === subscriptionId && inMonth(record.date, month))
  const excused = monthAttendance
    .filter((record) => record.status === 'excused')
    .sort((left, right) => left.date.localeCompare(right.date))
  const allowedExcused = safeNumber(settings.maxExcusedAbsences)
  const attendanceRecords = [
    ...monthAttendance.filter((record) => ['present', 'late', 'absent'].includes(record.status)),
    ...excused.slice(Math.floor(allowedExcused)),
  ]
  const attended = attendanceRecords.filter((record) => ['present', 'late'].includes(record.status)).length
  const attendanceRate = attendanceRecords.length ? attended / attendanceRecords.length : 0
  const assignmentCount = assignments.filter((item) =>
    inMonth(item.dueAt, month) && item.status !== 'cancelled').length
  const approvedHomeworkCount = rewards.submissions.filter((submission) => {
    const assignment = assignmentsById.get(submission.assignmentId)
    return submission.subscriptionId === subscriptionId && submission.status === 'approved' &&
      Boolean(assignment) && inMonth(assignment.dueAt, month) && submission.submittedAt <= assignment.dueAt
  }).length
  const homeworkRate = assignmentCount ? Math.min(1, approvedHomeworkCount / assignmentCount) : 0
  const monthlyMarks = marks.filter((mark) => mark.subscriptionId === subscriptionId && inMonth(mark.date, month))
  const resultRate = monthlyMarks.length
    ? monthlyMarks.reduce((total, mark) =>
      total + Math.min(1, safeNumber(mark.score) / Math.max(1, safeNumber(mark.maxScore))), 0) / monthlyMarks.length
    : 0

  const earnedCash = Math.round(
    attendanceRate * safeNumber(settings.cash.attendance) +
    homeworkRate * safeNumber(settings.cash.homework) +
    resultRate * safeNumber(settings.cash.results) +
    categories.referral * safeNumber(settings.cash.referral),
  )
  const cashAdjustment = rewards.adjustments
    .filter((item) => item.subscriptionId === subscriptionId && item.currency === 'cash' &&
      (item.month ? item.month === month : inMonth(item.createdAt, month)))
    .reduce((total, item) => total + Number(item.amount), 0)
  const cashConfigured = rewards.settingsConfigured === true
  const statement = rewards.statements.find((item) =>
    item.subscriptionId === subscriptionId && item.month === month)
  const adjustmentPoints = rewards.adjustments
    .filter((item) => item.subscriptionId === subscriptionId && item.currency === 'points')
    .reduce((total, item) => total + Number(item.amount), 0)
  const lifetimePoints = events.reduce((total, event) => total + safeNumber(event.points), 0) + adjustmentPoints
  const currentPoints = monthEvents.reduce((total, event) => total + safeNumber(event.points), 0) +
    rewards.adjustments
      .filter((item) => item.subscriptionId === subscriptionId && item.currency === 'points' &&
        (item.month ? item.month === month : inMonth(item.createdAt, month)))
      .reduce((total, item) => total + Number(item.amount), 0)

  return {
    month,
    points: { balance: Math.max(0, lifetimePoints), earnedThisMonth: Math.max(0, currentPoints) },
    winnerAccount: {
      earned: statement?.amount ?? Math.max(0, Math.min(safeNumber(settings.cap), earnedCash + cashAdjustment)),
      cap: safeNumber(settings.cap),
      status: statement?.status ?? 'open',
      statement: statement ?? null,
    },
    metrics: { attendanceRate, homeworkRate, resultRate, counts: categories },
    events: monthEvents,
    cashConfigured,
    streak: calculateStreak(events, attendance, subscriptionId),
  }
}

function calculateStreak(events, attendance, subscriptionId) {
  let current = 0
  let longest = 0
  const timeline = [
    ...attendance.filter((record) =>
      record.studentId === subscriptionId &&
      ['present', 'late', 'absent', 'excused'].includes(record.status))
      .map((record) => ({ type: record.status, occurredAt: record.date ?? '' })),
    ...events.filter((event) => event.type === 'homework'),
  ].sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) ||
    left.type.localeCompare(right.type))
  for (const event of timeline) {
    if (['present', 'late', 'homework'].includes(event.type)) {
      current += 1
      longest = Math.max(longest, current)
    } else if (event.type === 'absent') {
      current = 0
    }
  }
  return { current, longest, achieved: Math.floor(current / 4) }
}
