CREATE TABLE IF NOT EXISTS registration_requests (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  grade_id TEXT NOT NULL,
  grade_title TEXT NOT NULL,
  program_type TEXT NOT NULL,
  subject_ids_json TEXT NOT NULL DEFAULT '[]',
  subject_names_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  status_message TEXT NOT NULL DEFAULT '',
  firebase_uid TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS registration_requests_email_status
  ON registration_requests(email, status);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT REFERENCES registration_requests(id) ON DELETE SET NULL,
  email TEXT,
  student_name TEXT NOT NULL,
  phone TEXT,
  grade TEXT,
  grade_id TEXT,
  subject_ids_json TEXT NOT NULL DEFAULT '[]',
  subject_names_json TEXT NOT NULL DEFAULT '[]',
  code_salt TEXT,
  code_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT,
  updated_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_request_id_unique
  ON subscriptions(request_id);

CREATE INDEX IF NOT EXISTS subscriptions_email_active
  ON subscriptions(email, active);

CREATE TABLE IF NOT EXISTS student_profiles (
  subscription_id TEXT PRIMARY KEY NOT NULL
    REFERENCES subscriptions(id) ON DELETE CASCADE,
  profile_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS firebase_student_links (
  firebase_uid TEXT PRIMARY KEY NOT NULL,
  subscription_id TEXT NOT NULL UNIQUE
    REFERENCES subscriptions(id) ON DELETE CASCADE,
  email TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS teacher_profiles (
  firebase_uid TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  profile_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS staff_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  code_salt TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS student_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
  subscription_id TEXT REFERENCES subscriptions(id) ON DELETE CASCADE,
  teacher_uid TEXT REFERENCES teacher_profiles(firebase_uid) ON DELETE CASCADE,
  email TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT,
  CHECK (
    (role = 'student' AND subscription_id IS NOT NULL AND teacher_uid IS NULL) OR
    (role = 'teacher' AND teacher_uid IS NOT NULL AND subscription_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS student_sessions_principal_expiry
  ON student_sessions(subscription_id, expires_at, revoked_at);

CREATE INDEX IF NOT EXISTS teacher_sessions_principal_expiry
  ON student_sessions(teacher_uid, expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  principal_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS admin_sessions_principal_expiry
  ON admin_sessions(principal_id, expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS staff_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  staff_id TEXT NOT NULL REFERENCES staff_accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS staff_sessions_principal_expiry
  ON staff_sessions(staff_id, expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS student_photos (
  subscription_id TEXT PRIMARY KEY NOT NULL
    REFERENCES subscriptions(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 1500000),
  sha256 TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS community_posts (
  id TEXT PRIMARY KEY NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('student', 'teacher')),
  author_id TEXT NOT NULL,
  author_snapshot_json TEXT NOT NULL DEFAULT '{}',
  text TEXT NOT NULL,
  hidden_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS community_posts_visible_created
  ON community_posts(hidden_at, created_at DESC);

CREATE INDEX IF NOT EXISTS community_posts_author_created
  ON community_posts(author_type, author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS community_comments (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('student', 'teacher')),
  author_id TEXT,
  author_snapshot_json TEXT NOT NULL DEFAULT '{}',
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS community_comments_post_created
  ON community_comments(post_id, created_at);

CREATE TABLE IF NOT EXISTS community_reactions (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('student', 'teacher')),
  owner_id TEXT NOT NULL,
  created_at TEXT,
  UNIQUE (post_id, owner_type, owner_id)
);

CREATE TABLE IF NOT EXISTS community_bookmarks (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('student', 'teacher')),
  owner_id TEXT NOT NULL,
  created_at TEXT,
  UNIQUE (post_id, owner_type, owner_id)
);

CREATE TABLE IF NOT EXISTS community_reports (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('student', 'teacher')),
  owner_id TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  UNIQUE (post_id, owner_type, owner_id)
);

CREATE INDEX IF NOT EXISTS community_reports_status_created
  ON community_reports(status, created_at);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  published_by_admin_id TEXT,
  created_at TEXT NOT NULL,
  archived_at TEXT,
  edited_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY NOT NULL,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  reference_id TEXT,
  text TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS announcements_created
  ON announcements(archived_at, created_at DESC);

CREATE INDEX IF NOT EXISTS notifications_subscription_created
  ON notifications(subscription_id, created_at DESC);

CREATE INDEX IF NOT EXISTS notifications_subscription_type
  ON notifications(subscription_id, type, read_at);
