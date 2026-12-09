-- daily study challenge: one row per user per (KST) day; answers can't be changed once given
CREATE TABLE daily_results (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  answers TEXT NOT NULL DEFAULT '[]',
  answered INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX daily_results_day ON daily_results (day, correct);
