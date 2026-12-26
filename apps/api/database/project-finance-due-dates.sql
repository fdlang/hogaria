CREATE TABLE financial_obligation_due_dates (
  obligation_id uuid NOT NULL REFERENCES financial_obligations(id),
  revision integer NOT NULL CHECK (revision > 0),
  due_on date,
  changed_by bigint NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (obligation_id, revision)
);

CREATE OR REPLACE FUNCTION reject_financial_due_date_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El historial de vencimientos es inmutable';
END;
$$;

CREATE TRIGGER financial_due_date_history_guard
  BEFORE UPDATE OR DELETE ON financial_obligation_due_dates
  FOR EACH ROW EXECUTE FUNCTION reject_financial_due_date_rewrite();

CREATE TRIGGER financial_due_date_truncate_guard
  BEFORE TRUNCATE ON financial_obligation_due_dates
  FOR EACH STATEMENT EXECUTE FUNCTION reject_financial_due_date_rewrite();

CREATE OR REPLACE FUNCTION guard_financial_due_date_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE document_status text;
BEGIN
  SELECT status INTO document_status FROM financial_obligations WHERE id=NEW.obligation_id FOR UPDATE;
  IF document_status IS DISTINCT FROM 'posted' THEN
    RAISE EXCEPTION 'Solo se programa el vencimiento de documentos contabilizados';
  END IF;
  IF NEW.revision <> COALESCE((SELECT max(revision) FROM financial_obligation_due_dates WHERE obligation_id=NEW.obligation_id),0)+1 THEN
    RAISE EXCEPTION 'La revisión del vencimiento ha cambiado';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER financial_due_date_insert_guard
  BEFORE INSERT ON financial_obligation_due_dates
  FOR EACH ROW EXECUTE FUNCTION guard_financial_due_date_insert();
