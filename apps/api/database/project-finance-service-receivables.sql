ALTER TABLE financial_obligations DROP CONSTRAINT financial_obligations_source_type_check;
ALTER TABLE financial_obligations ADD CONSTRAINT financial_obligations_source_type_check CHECK (
  source_type IN ('estimate','change_order','supplier_invoice','expense_receipt','work_entry','opening_balance','service_receivable')
);

CREATE OR REPLACE FUNCTION guard_historical_client_obligation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE historical_project BIGINT;
BEGIN
  SELECT historical_project_id INTO historical_project FROM financial_parties WHERE id=NEW.party_id;
  IF historical_project IS NOT NULL AND (
    NEW.project_id <> historical_project OR NEW.direction <> 'receivable' OR NEW.source_type <> 'service_receivable'
  ) THEN
    RAISE EXCEPTION 'El cliente histórico solo admite documentos de servicio en su propia obra';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER historical_client_obligation_guard ON financial_obligations;
CREATE TRIGGER historical_client_obligation_guard
  BEFORE INSERT OR UPDATE OF party_id, project_id, direction, source_type ON financial_obligations
  FOR EACH ROW EXECUTE FUNCTION guard_historical_client_obligation();

CREATE OR REPLACE FUNCTION validate_financial_obligation_classification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  party_kind TEXT;
  party_user_id BIGINT;
  project_client_id BIGINT;
  project_archived_at TEXT;
BEGIN
  SELECT kind,user_id INTO party_kind,party_user_id FROM financial_parties WHERE id=NEW.party_id;
  SELECT cliente_id,payload->>'archivedAt' INTO project_client_id,project_archived_at FROM projects WHERE id=NEW.project_id FOR SHARE;
  IF project_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'No se admiten documentos financieros nuevos en una obra archivada';
  END IF;
  IF NEW.direction='receivable' AND (
    party_kind <> 'client' OR party_user_id IS DISTINCT FROM project_client_id OR
    NEW.source_type NOT IN ('estimate','change_order','opening_balance','service_receivable')
  ) THEN RAISE EXCEPTION 'Fuente, obra o contraparte no válida para un derecho de cobro'; END IF;
  IF NEW.direction='payable' AND (
    (party_kind='client' AND (party_user_id IS DISTINCT FROM project_client_id OR NEW.source_type <> 'change_order')) OR
    (party_kind <> 'client' AND NEW.source_type NOT IN ('supplier_invoice','expense_receipt','work_entry','opening_balance'))
  ) THEN RAISE EXCEPTION 'Fuente o contraparte no válida para una obligación de pago'; END IF;
  RETURN NEW;
END $$;
