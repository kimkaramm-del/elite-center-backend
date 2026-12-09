CREATE TABLE IF NOT EXISTS catalog_grades (
  id INTEGER PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  stage TEXT NOT NULL,
  position INTEGER NOT NULL,
  schedule_json TEXT NOT NULL DEFAULT '[]',
  extra_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS catalog_grades_position
  ON catalog_grades(position, id);

CREATE TABLE IF NOT EXISTS catalog_subjects (
  grade_id INTEGER NOT NULL REFERENCES catalog_grades(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  teachers_json TEXT NOT NULL DEFAULT '[]',
  price REAL NOT NULL,
  currency TEXT NOT NULL,
  position INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (grade_id, id)
);

CREATE INDEX IF NOT EXISTS catalog_subjects_position
  ON catalog_subjects(grade_id, position, id);

CREATE TABLE IF NOT EXISTS catalog_settings (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  settings_json TEXT NOT NULL,
  root_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS news_items (
  id TEXT PRIMARY KEY NOT NULL,
  position INTEGER NOT NULL,
  item_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS news_items_position
  ON news_items(position, id);

CREATE TABLE IF NOT EXISTS news_reactions (
  id TEXT PRIMARY KEY NOT NULL,
  news_id TEXT NOT NULL REFERENCES news_items(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  created_at TEXT,
  UNIQUE (news_id, subscription_id)
);

CREATE INDEX IF NOT EXISTS news_reactions_subscription
  ON news_reactions(subscription_id, news_id);
