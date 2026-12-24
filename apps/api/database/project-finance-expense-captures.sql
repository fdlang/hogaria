BEGIN;

CREATE TABLE expense_captures (
  id UUID PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id),
  file_id BIGINT NOT NULL REFERENCES project_files(id) ON DELETE RESTRICT,
  content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  status TEXT NOT NULL DEFAULT 'pending_analysis'
    CHECK (status IN ('pending_analysis','processing','review_required','approved','rejected','failed')),
  category TEXT CHECK (category IS NULL OR category IN ('materials','tools','fuel','professional_services','transport','other')),
  review_lines JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(review_lines) = 'array'),
  document_kind TEXT CHECK (document_kind IS NULL OR document_kind IN ('supplier_invoice','expense_receipt')),
  supplier_name TEXT,
  document_number TEXT,
  issued_on DATE,
  base_cents BIGINT CHECK (base_cents IS NULL OR base_cents >= 0),
  tax_cents BIGINT CHECK (tax_cents IS NULL OR tax_cents >= 0),
  gross_cents BIGINT CHECK (gross_cents IS NULL OR gross_cents >= 0),
  confidence_basis_points INTEGER CHECK (confidence_basis_points IS NULL OR confidence_basis_points BETWEEN 0 AND 10000),
  analysis_attempts SMALLINT NOT NULL DEFAULT 0 CHECK (analysis_attempts BETWEEN 0 AND 8),
  next_analysis_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  failure_code TEXT,
  obligation_id UUID REFERENCES financial_obligations(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by BIGINT NOT NULL REFERENCES users(id),
  reviewed_by BIGINT REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (gross_cents IS NULL OR (base_cents IS NOT NULL AND tax_cents IS NOT NULL AND gross_cents = base_cents + tax_cents)),
  CHECK ((status = 'approved' AND obligation_id IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL) OR status <> 'approved'),
  CHECK (status <> 'rejected' OR (NULLIF(btrim(rejection_reason), '') IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);

CREATE UNIQUE INDEX expense_captures_active_hash_unique
  ON expense_captures(project_id, content_sha256) WHERE status <> 'rejected';
CREATE UNIQUE INDEX expense_captures_file_unique ON expense_captures(file_id);
CREATE INDEX expense_captures_project_created_idx ON expense_captures(project_id, created_at DESC, id DESC);
CREATE INDEX expense_captures_analysis_queue_idx ON expense_captures(next_analysis_at, created_at)
  WHERE status IN ('pending_analysis','processing','failed');

CREATE FUNCTION validate_expense_capture_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM projects WHERE id=NEW.project_id AND NULLIF(payload->>'archivedAt','') IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Obra no disponible'; END IF;
  PERFORM 1 FROM project_files WHERE id=NEW.file_id AND project_id=NEW.project_id
    AND payload->>'sensitive'='true' AND payload->>'classification'='reservado'
    AND payload->>'deleting' IS DISTINCT FROM 'true'
    AND payload->>'contentSha256'=NEW.content_sha256 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Justificante reservado no disponible'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expense_capture_file_validation BEFORE INSERT ON expense_captures
  FOR EACH ROW EXECUTE FUNCTION validate_expense_capture_file();

CREATE FUNCTION guard_expense_capture_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM expense_captures WHERE file_id=OLD.id)
    AND ROW(NEW.project_id,NEW.payload) IS DISTINCT FROM ROW(OLD.project_id,OLD.payload) THEN
    RAISE EXCEPTION 'El justificante original forma parte del histórico';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expense_capture_original_guard BEFORE UPDATE ON project_files
  FOR EACH ROW EXECUTE FUNCTION guard_expense_capture_original();

CREATE OR REPLACE FUNCTION guard_expense_capture_history() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('approved','rejected') THEN
    RAISE EXCEPTION 'Captura de gasto cerrada';
  END IF;
  IF NEW.revision <> OLD.revision + 1 OR
     ROW(NEW.id,NEW.project_id,NEW.file_id,NEW.content_sha256,NEW.created_by,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id,OLD.project_id,OLD.file_id,OLD.content_sha256,OLD.created_by,OLD.created_at) THEN
    RAISE EXCEPTION 'Revisión de captura obsoleta';
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER expense_capture_history_guard BEFORE UPDATE ON expense_captures
  FOR EACH ROW EXECUTE FUNCTION guard_expense_capture_history();

CREATE OR REPLACE FUNCTION prevent_expense_capture_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Las capturas de gasto forman parte del historial financiero';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER expense_capture_no_delete BEFORE DELETE ON expense_captures
  FOR EACH ROW EXECUTE FUNCTION prevent_expense_capture_delete();
CREATE TRIGGER expense_capture_no_truncate BEFORE TRUNCATE ON expense_captures
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_expense_capture_delete();

COMMIT;
