CREATE TABLE IF NOT EXISTS marks (
  subscription_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  exam TEXT NOT NULL,
  term TEXT NOT NULL,
  id TEXT NOT NULL,
  score REAL NOT NULL,
  max_score REAL NOT NULL,
  date TEXT NOT NULL,
  batch_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (subscription_id, subject, exam, term)
);

CREATE TABLE IF NOT EXISTS mark_imports (
  id TEXT PRIMARY KEY NOT NULL,
  imported_at TEXT NOT NULL,
  import_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance_records (
  date TEXT NOT NULL,
  grade_id INTEGER NOT NULL,
  subject_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  grade_title TEXT NOT NULL,
  subject TEXT NOT NULL,
  student_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
  recorded_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (date, grade_id, subject_id, student_id)
);
