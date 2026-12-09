-- numbered study problems: every problem shown gets a number friends can share ("#123")
CREATE TABLE problems (
  no INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  quiz TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  solvers INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE quiz_attempts ADD COLUMN problem_no INTEGER;
CREATE INDEX quiz_attempts_problem ON quiz_attempts (problem_no, user_id);
