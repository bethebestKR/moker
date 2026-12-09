-- preflop decision charts (open / vs open / vs 3-bet) pasted in by admins; data = PfChart JSON
CREATE TABLE preflop_charts (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);
