CREATE TABLE IF NOT EXISTS registration_attempts (
  ip TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS registration_attempts_ip
  ON registration_attempts(ip, attempted_at);
