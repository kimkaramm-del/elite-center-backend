import { emptyRewards } from '../../../server/rewards.js'

export async function readRewards(db) {
  const [settingsRow, history, assignments, submissions, referrals, referralCodes, adjustments, statements, closedMonths] =
    await Promise.all([
      db.prepare('SELECT settings_json, settings_configured FROM reward_settings WHERE id = 1').first(),
      rows(db, 'SELECT item_json FROM reward_settings_history ORDER BY effective_at, id'),
      rows(db, 'SELECT item_json FROM reward_assignments ORDER BY due_at, id'),
      rows(db, 'SELECT * FROM reward_submissions ORDER BY submitted_at, id'),
      rows(db, 'SELECT * FROM reward_referrals ORDER BY created_at, id'),
      rows(db, 'SELECT subscription_id, code FROM reward_referral_codes ORDER BY subscription_id'),
      rows(db, 'SELECT item_json FROM reward_adjustments ORDER BY created_at, id'),
      rows(db, 'SELECT item_json FROM reward_statements ORDER BY month, subscription_id'),
      rows(db, 'SELECT month FROM reward_closed_months ORDER BY month'),
    ])
  const defaults = emptyRewards()
  return {
    ...defaults,
    settings: parse(settingsRow?.settings_json, defaults.settings),
    settingsConfigured: settingsRow?.settings_configured === 1,
    settingsHistory: history.map((row) => parse(row.item_json, {})),
    assignments: assignments.map((row) => parse(row.item_json, {})),
    submissions: submissions.map(submissionFromRow),
    referrals: referrals.map(referralFromRow),
    referralCodes: referralCodes.map((row) => ({ subscriptionId: row.subscription_id, code: row.code })),
    adjustments: adjustments.map((row) => parse(row.item_json, {})),
    statements: statements.map((row) => parse(row.item_json, {})),
    closedMonths: closedMonths.map((row) => row.month),
  }
}

export async function isRewardMonthClosed(db, month) {
  const row = await db.prepare(`
    SELECT month FROM reward_closed_months WHERE month = ?
    UNION ALL
    SELECT month FROM reward_statements WHERE month = ?
    LIMIT 1
  `).bind(month, month).first()
  return Boolean(row)
}

export function submissionFromRow(row) {
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    subscriptionId: row.subscription_id,
    text: row.text,
    submittedAt: row.submitted_at,
    status: row.status,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    reviewReason: row.review_reason ?? '',
  }
}

export function referralFromRow(row) {
  return {
    id: row.id,
    referrerSubscriptionId: row.referrer_subscription_id,
    referredSubscriptionId: row.referred_subscription_id,
    referralCode: row.referral_code,
    status: row.status,
    firstPaymentAt: row.first_payment_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }
}

async function rows(db, sql) {
  return (await db.prepare(sql).all()).results
}

function parse(value, fallback) {
  try {
    const parsed = JSON.parse(value)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}
