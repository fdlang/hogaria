BEGIN;

CREATE TABLE financial_attachments (
  id UUID PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id),
  file_id BIGINT NOT NULL REFERENCES project_files(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('offer','purchase_order','supplier_invoice','expense_receipt')),
  cost_plan_entry_id UUID REFERENCES project_cost_plan_entries(id) ON DELETE RESTRICT,
  obligation_id UUID REFERENCES financial_obligations(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  removed_at TIMESTAMPTZ,
  removal_reason TEXT,
  removed_by BIGINT REFERENCES users(id),
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (kind IN ('offer','purchase_order') AND cost_plan_entry_id IS NOT NULL AND obligation_id IS NULL) OR
    (kind IN ('supplier_invoice','expense_receipt') AND obligation_id IS NOT NULL AND cost_plan_entry_id IS NULL)
  ),
  CHECK (
    (removed_at IS NULL AND removal_reason IS NULL AND removed_by IS NULL) OR
    (removed_at IS NOT NULL AND btrim(removal_reason) <> '' AND removed_by IS NOT NULL)
  )
);

CREATE UNIQUE INDEX financial_attachments_active_file_idx
  ON financial_attachments(file_id) WHERE removed_at IS NULL;
CREATE INDEX financial_attachments_project_idx
  ON financial_attachments(project_id, created_at DESC) WHERE removed_at IS NULL;
CREATE INDEX financial_attachments_cost_entry_idx
  ON financial_attachments(cost_plan_entry_id) WHERE cost_plan_entry_id IS NOT NULL AND removed_at IS NULL;
CREATE INDEX financial_attachments_obligation_idx
  ON financial_attachments(obligation_id) WHERE obligation_id IS NOT NULL AND removed_at IS NULL;

CREATE FUNCTION validate_financial_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  file_project BIGINT;
  file_sensitive BOOLEAN;
  file_classification TEXT;
  target_project BIGINT;
  target_kind TEXT;
BEGIN
  SELECT project_id,
         COALESCE((payload->>'sensitive')::boolean, false),
         COALESCE(payload->>'classification', 'reservado')
    INTO file_project,file_sensitive,file_classification
    FROM project_files WHERE id=NEW.file_id;
  IF file_project IS DISTINCT FROM NEW.project_id OR NOT file_sensitive OR file_classification <> 'reservado' THEN
    RAISE EXCEPTION 'El archivo financiero debe ser privado, reservado y pertenecer a la misma obra';
  END IF;

  IF NEW.cost_plan_entry_id IS NOT NULL THEN
    SELECT project_id,kind INTO target_project,target_kind FROM project_cost_plan_entries WHERE id=NEW.cost_plan_entry_id;
    IF target_project IS DISTINCT FROM NEW.project_id OR target_kind <> 'commitment' THEN
      RAISE EXCEPTION 'La oferta o pedido debe pertenecer a un compromiso de la misma obra';
    END IF;
  ELSE
    SELECT project_id,source_type INTO target_project,target_kind FROM financial_obligations WHERE id=NEW.obligation_id;
    IF target_project IS DISTINCT FROM NEW.project_id OR target_kind <> NEW.kind THEN
      RAISE EXCEPTION 'La factura o justificante no coincide con el documento de la misma obra';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER financial_attachment_validation
  BEFORE INSERT ON financial_attachments
  FOR EACH ROW EXECUTE FUNCTION validate_financial_attachment();

CREATE FUNCTION guard_financial_attachment_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'El vínculo documental forma parte del histórico'; END IF;
  IF OLD.removed_at IS NOT NULL THEN RAISE EXCEPTION 'El vínculo retirado es inmutable'; END IF;
  IF NEW.revision <> OLD.revision + 1 OR NEW.removed_at IS NULL OR NEW.removed_by IS NULL OR btrim(NEW.removal_reason) = '' THEN
    RAISE EXCEPTION 'La retirada del vínculo no es válida';
  END IF;
  IF ROW(NEW.project_id,NEW.file_id,NEW.kind,NEW.cost_plan_entry_id,NEW.obligation_id,NEW.created_by,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.project_id,OLD.file_id,OLD.kind,OLD.cost_plan_entry_id,OLD.obligation_id,OLD.created_by,OLD.created_at) THEN
    RAISE EXCEPTION 'La identidad del vínculo documental es inmutable';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER financial_attachment_history_guard
  BEFORE UPDATE OR DELETE ON financial_attachments
  FOR EACH ROW EXECUTE FUNCTION guard_financial_attachment_history();

COMMIT;
