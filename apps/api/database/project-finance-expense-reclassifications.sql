CREATE TABLE expense_capture_reclassifications (
  capture_id uuid NOT NULL REFERENCES expense_captures(id),
  revision integer NOT NULL CHECK (revision > 0),
  review_lines jsonb NOT NULL CHECK (jsonb_typeof(review_lines) = 'array'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  changed_by bigint NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (capture_id, revision)
);

CREATE OR REPLACE FUNCTION reject_expense_reclassification_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El historial de clasificación de gastos es inmutable';
END;
$$;

CREATE TRIGGER expense_reclassification_history_guard
  BEFORE UPDATE OR DELETE ON expense_capture_reclassifications
  FOR EACH ROW EXECUTE FUNCTION reject_expense_reclassification_rewrite();

CREATE TRIGGER expense_reclassification_truncate_guard
  BEFORE TRUNCATE ON expense_capture_reclassifications
  FOR EACH STATEMENT EXECUTE FUNCTION reject_expense_reclassification_rewrite();
