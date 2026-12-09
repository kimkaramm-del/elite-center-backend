CREATE TABLE IF NOT EXISTS reward_settings (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  settings_json TEXT NOT NULL,
  settings_configured INTEGER NOT NULL DEFAULT 0 CHECK (settings_configured IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reward_settings_history (
  id TEXT PRIMARY KEY NOT NULL,
  effective_at TEXT NOT NULL,
  item_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS reward_settings_history_effective
  ON reward_settings_history(effective_at DESC);

CREATE TABLE IF NOT EXISTS reward_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  grade_id INTEGER NOT NULL,
  subject_id TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published', 'cancelled')),
  item_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS reward_assignments_grade_subject_due
  ON reward_assignments(grade_id, subject_id, due_at, status);

CREATE TABLE IF NOT EXISTS reward_submissions (
  id TEXT PRIMARY KEY NOT NULL,
  assignment_id TEXT NOT NULL REFERENCES reward_assignments(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_at TEXT,
  reviewed_by TEXT,
  review_reason TEXT NOT NULL DEFAULT '',
  UNIQUE (assignment_id, subscription_id)
);

CREATE INDEX IF NOT EXISTS reward_submissions_subscription
  ON reward_submissions(subscription_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS reward_submissions_review
  ON reward_submissions(status, assignment_id, submitted_at);

CREATE TABLE IF NOT EXISTS reward_referral_codes (
  subscription_id TEXT PRIMARY KEY NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reward_referrals (
  id TEXT PRIMARY KEY NOT NULL,
  referrer_subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  referred_subscription_id TEXT NOT NULL UNIQUE REFERENCES subscriptions(id) ON DELETE CASCADE,
  referral_code TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected')),
  first_payment_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS reward_referrals_referrer
  ON reward_referrals(referrer_subscription_id, first_payment_at);

CREATE TABLE IF NOT EXISTS reward_adjustments (
  id TEXT PRIMARY KEY NOT NULL,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  month TEXT,
  currency TEXT NOT NULL CHECK (currency IN ('points', 'cash', 'audit')),
  amount REAL NOT NULL,
  created_at TEXT NOT NULL,
  item_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS reward_adjustments_subscription_month
  ON reward_adjustments(subscription_id, month, currency, created_at);

CREATE TABLE IF NOT EXISTS reward_statements (
  id TEXT PRIMARY KEY NOT NULL,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('review', 'approved', 'paid', 'expired', 'credited')),
  review_until TEXT NOT NULL,
  approved_at TEXT,
  item_json TEXT NOT NULL,
  UNIQUE (subscription_id, month)
);

CREATE INDEX IF NOT EXISTS reward_statements_month_status
  ON reward_statements(month, status, review_until);

CREATE TABLE IF NOT EXISTS reward_closed_months (
  month TEXT PRIMARY KEY NOT NULL,
  closed_at TEXT NOT NULL,
  closed_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reward_mutation_attempts (
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('homework', 'objection')),
  attempted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS reward_mutation_attempts_window
  ON reward_mutation_attempts(subscription_id, action, attempted_at);
