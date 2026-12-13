BEGIN;

-- Approved scope deductions are immutable positive credit documents. Their
-- accounting effect comes from direction=payable, never from negative money.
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
    (party_kind = 'client' AND (party_user_id IS DISTINCT FROM project_client_id OR NEW.source_type <> 'change_order')) OR
    (party_kind <> 'client' AND NEW.source_type NOT IN ('supplier_invoice','expense_receipt','work_entry','opening_balance'))
  ) THEN RAISE EXCEPTION 'Fuente o contraparte no válida para una obligación de pago'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION validate_cash_movement_party_direction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE party_kind TEXT;
BEGIN
  SELECT kind INTO party_kind FROM financial_parties WHERE id = NEW.party_id;
  IF party_kind <> 'client' AND NEW.direction <> 'outflow' THEN
    RAISE EXCEPTION 'La dirección del movimiento no corresponde al tipo de contraparte';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
