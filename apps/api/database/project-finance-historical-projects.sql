ALTER TABLE projects
  ALTER COLUMN cliente_id DROP NOT NULL,
  ALTER COLUMN estimate_id DROP NOT NULL,
  ADD COLUMN historical_import_key TEXT UNIQUE,
  ADD CONSTRAINT project_contract_or_historical CHECK (
    (historical_import_key IS NULL AND cliente_id IS NOT NULL AND estimate_id IS NOT NULL)
    OR (historical_import_key IS NOT NULL AND cliente_id IS NULL AND estimate_id IS NULL)
  );
