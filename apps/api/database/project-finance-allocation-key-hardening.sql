BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'cash_allocations'::regclass
      AND conname = 'cash_allocations_idempotency_key_nonblank'
  ) THEN
    ALTER TABLE cash_allocations
      ADD CONSTRAINT cash_allocations_idempotency_key_nonblank
      CHECK (btrim(idempotency_key) <> '');
  END IF;
END $$;

COMMIT;
