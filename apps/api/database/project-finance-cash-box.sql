CREATE TABLE cash_box_opening (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  opening_on date NOT NULL,
  opening_cents bigint NOT NULL CHECK (opening_cents BETWEEN 0 AND 9007199254740991),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cash_box_assignments (
  movement_id uuid NOT NULL REFERENCES cash_movements(id),
  revision integer NOT NULL CHECK (revision > 0),
  assigned boolean NOT NULL,
  changed_by bigint NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (movement_id, revision)
);

CREATE FUNCTION reject_cash_box_history_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El histórico de caja es inmutable';
END;
$$;

CREATE TRIGGER cash_box_opening_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON cash_box_opening
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();

CREATE TRIGGER cash_box_assignment_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON cash_box_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();
