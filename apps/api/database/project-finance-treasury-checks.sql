CREATE TABLE treasury_balance_checks (
  id uuid PRIMARY KEY,
  bank_account_id uuid REFERENCES treasury_bank_accounts(id),
  recorded_cents bigint NOT NULL CHECK (recorded_cents BETWEEN -9007199254740991 AND 9007199254740991),
  verified_cents bigint NOT NULL CHECK (verified_cents BETWEEN -9007199254740991 AND 9007199254740991),
  note text CHECK (char_length(btrim(note)) BETWEEN 1 AND 500),
  checked_by bigint NOT NULL REFERENCES users(id),
  checked_at timestamptz NOT NULL,
  CHECK (bank_account_id IS NOT NULL OR verified_cents >= 0),
  CHECK (verified_cents - recorded_cents BETWEEN -9007199254740991 AND 9007199254740991),
  CHECK (verified_cents = recorded_cents OR note IS NOT NULL)
);

CREATE INDEX treasury_balance_checks_order_idx ON treasury_balance_checks (checked_at DESC, id DESC);

CREATE TRIGGER treasury_balance_check_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON treasury_balance_checks
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();
