ALTER TABLE cash_allocations
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

UPDATE cash_allocations
SET idempotency_key = CASE
  WHEN reversal_of IS NULL THEN 'legacy:allocation:' || id::text
  ELSE 'reversal:' || reversal_of::text
END
WHERE idempotency_key IS NULL;

ALTER TABLE cash_allocations
  ALTER COLUMN idempotency_key SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS cash_allocations_idempotency_key_uidx
  ON cash_allocations(idempotency_key);

CREATE OR REPLACE FUNCTION validate_cash_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE movement cash_movements%ROWTYPE; obligation financial_obligations%ROWTYPE;
 original cash_allocations%ROWTYPE; movement_total BIGINT; obligation_total BIGINT;
BEGIN
  IF NEW.reversal_of IS NOT NULL THEN
    SELECT * INTO original FROM cash_allocations WHERE id = NEW.reversal_of FOR UPDATE;
    IF NOT FOUND OR original.reversal_of IS NOT NULL THEN RAISE EXCEPTION 'Conciliación original no válida'; END IF;
    IF ROW(NEW.cash_movement_id,NEW.obligation_id,NEW.amount_cents)
       IS DISTINCT FROM ROW(original.cash_movement_id,original.obligation_id,original.amount_cents) THEN
      RAISE EXCEPTION 'La reversión debe compensar exactamente la conciliación original';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO movement FROM cash_movements WHERE id = NEW.cash_movement_id FOR UPDATE;
  SELECT * INTO obligation FROM financial_obligations WHERE id = NEW.obligation_id FOR UPDATE;
  IF movement.status <> 'confirmed' THEN RAISE EXCEPTION 'El movimiento debe estar confirmado'; END IF;
  IF obligation.status <> 'posted' THEN RAISE EXCEPTION 'La obligación debe estar contabilizada'; END IF;
  IF movement.party_id <> obligation.party_id THEN RAISE EXCEPTION 'La contraparte no coincide'; END IF;
  IF (obligation.direction = 'receivable' AND movement.direction <> 'inflow') OR
     (obligation.direction = 'payable' AND movement.direction <> 'outflow') THEN
    RAISE EXCEPTION 'La dirección de cobro o pago no coincide';
  END IF;
  IF movement.currency <> obligation.currency THEN RAISE EXCEPTION 'La moneda no coincide'; END IF;

  SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END),0)
    INTO movement_total FROM cash_allocations WHERE cash_movement_id = NEW.cash_movement_id;
  IF movement_total + NEW.amount_cents > movement.amount_cents THEN
    RAISE EXCEPTION 'La conciliación supera el importe del movimiento';
  END IF;
  SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END),0)
    INTO obligation_total FROM cash_allocations WHERE obligation_id = NEW.obligation_id;
  IF obligation_total + NEW.amount_cents > obligation.gross_cents THEN
    RAISE EXCEPTION 'La conciliación supera el saldo de la obligación';
  END IF;
  RETURN NEW;
END $$;
