CREATE TABLE IF NOT EXISTS financial_historical_import_rows (
  origin_id TEXT PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id),
  source_row INTEGER NOT NULL CHECK (source_row > 0),
  details JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'linked')),
  obligation_id UUID REFERENCES financial_obligations(id),
  movement_id UUID REFERENCES cash_movements(id),
  review_note TEXT,
  reviewed_category TEXT,
  created_by BIGINT NOT NULL REFERENCES users(id),
  reviewed_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  CHECK ((status = 'pending') = (obligation_id IS NULL AND movement_id IS NULL)),
  CHECK (obligation_id IS NULL OR movement_id IS NULL),
  CHECK (status <> 'created' OR obligation_id IS NOT NULL),
  CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL)),
  UNIQUE (obligation_id),
  UNIQUE (movement_id)
);

CREATE INDEX IF NOT EXISTS financial_historical_import_rows_project_idx ON financial_historical_import_rows(project_id);
