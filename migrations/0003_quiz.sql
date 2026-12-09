-- push/fold study quiz: every answered question, so players can review what they got right/wrong
CREATE TABLE quiz_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  answer TEXT NOT NULL,
  kind TEXT NOT NULL,
  quiz TEXT NOT NULL
);
CREATE INDEX quiz_attempts_user ON quiz_attempts (user_id, created_at);
