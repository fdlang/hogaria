BEGIN;

CREATE OR REPLACE FUNCTION validate_financial_obligation_classification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  party_kind TEXT;
  party_user_id BIGINT;
  project_client_id BIGINT;
  project_archived_at TEXT;
BEGIN
  SELECT kind,user_id INTO party_kind,party_user_id FROM financial_parties WHERE id = NEW.party_id;
  SELECT cliente_id,payload->>'archivedAt' INTO project_client_id,project_archived_at FROM projects WHERE id = NEW.project_id FOR SHARE;
  IF project_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'No se admiten documentos financieros nuevos en una obra archivada';
  END IF;
  IF NEW.direction = 'receivable' AND (
    party_kind <> 'client' OR party_user_id IS DISTINCT FROM project_client_id OR
    NEW.source_type NOT IN ('estimate','change_order','opening_balance')
  ) THEN RAISE EXCEPTION 'Fuente, obra o contraparte no válida para un derecho de cobro'; END IF;
  IF NEW.direction = 'payable' AND (
    party_kind = 'client' OR NEW.source_type NOT IN ('supplier_invoice','expense_receipt','work_entry','opening_balance')
  ) THEN RAISE EXCEPTION 'Fuente o contraparte no válida para una obligación de pago'; END IF;
  RETURN NEW;
END $$;

COMMIT;
