CREATE TABLE treasury_transfers (
  id uuid PRIMARY KEY,
  source_bank_id uuid REFERENCES treasury_bank_accounts(id),
  destination_bank_id uuid REFERENCES treasury_bank_accounts(id),
  occurred_on date NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
  reference text CHECK (char_length(reference) BETWEEN 1 AND 200),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_bank_id IS DISTINCT FROM destination_bank_id)
);

CREATE INDEX treasury_transfers_date_idx ON treasury_transfers (occurred_on DESC, created_at DESC, id DESC);

CREATE TABLE treasury_transfer_reversals (
  transfer_id uuid PRIMARY KEY REFERENCES treasury_transfers(id),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  reversed_by bigint NOT NULL REFERENCES users(id),
  reversed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER treasury_transfer_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON treasury_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();

CREATE TRIGGER treasury_transfer_reversal_history
  BEFORE UPDATE OR DELETE OR TRUNCATE ON treasury_transfer_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION reject_cash_box_history_rewrite();

CREATE VIEW active_treasury_transfer_totals AS
SELECT leg.bank_id, leg.direction, SUM(t.amount_cents) AS amount_cents
FROM treasury_transfers t
CROSS JOIN LATERAL (VALUES (t.source_bank_id, 'outflow'), (t.destination_bank_id, 'inflow')) AS leg(bank_id, direction)
WHERE NOT EXISTS (SELECT 1 FROM treasury_transfer_reversals r WHERE r.transfer_id=t.id)
GROUP BY leg.bank_id, leg.direction;
