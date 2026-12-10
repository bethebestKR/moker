-- problems a user starred to review later ("내 기록 → ⭐ 별표")
CREATE TABLE problem_stars (
  user_id TEXT NOT NULL,
  problem_no INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, problem_no)
);
