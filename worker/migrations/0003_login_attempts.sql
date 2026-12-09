CREATE TABLE IF NOT EXISTS admin_login_attempts (
  ip TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_login_attempts_ip
  ON admin_login_attempts(ip, attempted_at);
