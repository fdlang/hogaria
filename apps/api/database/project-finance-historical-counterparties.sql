ALTER TABLE financial_parties
  ADD COLUMN historical_project_id BIGINT REFERENCES projects(id),
  ADD COLUMN historical_name_key TEXT;

ALTER TABLE financial_parties DROP CONSTRAINT financial_parties_user_link_check;

ALTER TABLE financial_parties
  ADD CONSTRAINT financial_parties_user_link_check CHECK (
    (kind = 'client' AND (
      (user_id IS NOT NULL AND historical_project_id IS NULL) OR
      (user_id IS NULL AND historical_project_id IS NOT NULL)
    )) OR
    (kind = 'professional' AND historical_project_id IS NULL) OR
    (kind IN ('supplier', 'other') AND user_id IS NULL AND historical_project_id IS NULL)
  ),
  ADD CONSTRAINT financial_parties_historical_identity_check CHECK (
    (historical_project_id IS NULL AND historical_name_key IS NULL)
    OR (historical_project_id IS NOT NULL AND historical_name_key IS NOT NULL AND btrim(historical_name_key) <> '')
  ),
  ADD CONSTRAINT financial_parties_historical_identity_unique UNIQUE (historical_project_id, historical_name_key);

CREATE OR REPLACE FUNCTION guard_historical_client_obligation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM financial_parties WHERE id=NEW.party_id AND historical_project_id IS NOT NULL) THEN
    RAISE EXCEPTION 'El cliente histórico solo admite movimientos de tesorería';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER historical_client_obligation_guard
  BEFORE INSERT OR UPDATE OF party_id ON financial_obligations
  FOR EACH ROW EXECUTE FUNCTION guard_historical_client_obligation();
