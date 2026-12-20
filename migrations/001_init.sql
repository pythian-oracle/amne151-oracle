CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_kv (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sections (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS weeks (
  week_number INTEGER PRIMARY KEY CHECK (week_number BETWEEN 1 AND 12),
  label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quizzes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  filename TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS week_quizzes (
  week_number INTEGER PRIMARY KEY REFERENCES weeks(week_number),
  quiz_id TEXT REFERENCES quizzes(id)
);

CREATE TABLE IF NOT EXISTS students (
  id SERIAL PRIMARY KEY,
  section_id INTEGER NOT NULL REFERENCES sections(id),
  display_name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (section_id, name_key)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL,
  host_token TEXT NOT NULL,
  section_id INTEGER NOT NULL REFERENCES sections(id),
  week_number INTEGER NOT NULL REFERENCES weeks(week_number),
  quiz_id TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'question',
  current_q INTEGER NOT NULL DEFAULT 0,
  revealed BOOLEAN NOT NULL DEFAULT false,
  ended BOOLEAN NOT NULL DEFAULT false,
  review BOOLEAN NOT NULL DEFAULT false,
  hard_mode BOOLEAN NOT NULL DEFAULT false,
  question_opened_at BIGINT,
  opened_by_q JSONB NOT NULL DEFAULT '{}'::jsonb,
  cloud_rounds JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS sessions_active_room_code
  ON sessions (room_code)
  WHERE ended = false;

CREATE TABLE IF NOT EXISTS session_players (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  player_token TEXT NOT NULL UNIQUE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, student_id)
);

CREATE TABLE IF NOT EXISTS session_answers (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  q_index INTEGER NOT NULL,
  payload JSONB NOT NULL,
  answered_at BIGINT NOT NULL,
  PRIMARY KEY (session_id, student_id, q_index)
);

CREATE TABLE IF NOT EXISTS weekly_records (
  student_id INTEGER NOT NULL REFERENCES students(id),
  section_id INTEGER NOT NULL REFERENCES sections(id),
  week_number INTEGER NOT NULL REFERENCES weeks(week_number),
  session_id TEXT REFERENCES sessions(id),
  attended BOOLEAN NOT NULL DEFAULT true,
  score INTEGER NOT NULL DEFAULT 0,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, week_number)
);

CREATE TABLE IF NOT EXISTS self_study_unlocks (
  section_id INTEGER NOT NULL REFERENCES sections(id),
  week_number INTEGER NOT NULL REFERENCES weeks(week_number),
  quiz_id TEXT NOT NULL,
  unlocked BOOLEAN NOT NULL DEFAULT true,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (section_id, week_number, quiz_id)
);

INSERT INTO sections (id, name, sort_order) VALUES
  (1, 'Section 1', 1),
  (2, 'Section 2', 2),
  (3, 'Section 3', 3)
ON CONFLICT (id) DO NOTHING;

INSERT INTO weeks (week_number, label) VALUES
  (1, 'Week 1'), (2, 'Week 2'), (3, 'Week 3'), (4, 'Week 4'),
  (5, 'Week 5'), (6, 'Week 6'), (7, 'Week 7'), (8, 'Week 8'),
  (9, 'Week 9'), (10, 'Week 10'), (11, 'Week 11'), (12, 'Week 12')
ON CONFLICT (week_number) DO NOTHING;

INSERT INTO quizzes (id, title, filename) VALUES
  ('lecture-review-1', 'Heroes & Iliad', 'lecture-review-1.json'),
  ('lecture-review-3', 'Final Review', 'lecture-review-3.json'),
  ('lecture-review-3-mc', 'Final Review (multiple choice)', 'lecture-review-3-mc.json')
ON CONFLICT (id) DO NOTHING;

INSERT INTO week_quizzes (week_number, quiz_id) VALUES
  (9, 'lecture-review-1')
ON CONFLICT (week_number) DO NOTHING;
