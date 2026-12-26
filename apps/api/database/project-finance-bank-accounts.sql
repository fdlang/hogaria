CREATE TABLE treasury_bank_accounts (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  opening_on date NOT NULL,
  opening_cents bigint NOT NULL CHECK (opening_cents BETWEEN -9007199254740991 AND 9007199254740991),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX treasury_bank_accounts_name_idx ON treasury_bank_accounts (lower(name));

CREATE TABLE treasury_bank_assignments (
  movement_id uuid NOT NULL REFERENCES cash_movements(id),
  revision integer NOT NULL CHECK (revision > 0),
  account_id uuid REFERENCES treasury_bank_accounts(id),
  changed_by bigint NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (movement_id, revision)
);

CREATE TRIGGER treasury_bank_account_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON treasury_bank_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();

CREATE TRIGGER treasury_bank_assignment_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON treasury_bank_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();
