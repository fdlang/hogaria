BEGIN;

ALTER TABLE project_cost_plan_entries
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

UPDATE project_cost_plan_entries
SET idempotency_key = 'legacy-cost-plan:' || id::text
WHERE idempotency_key IS NULL;

ALTER TABLE project_cost_plan_entries
  ALTER COLUMN idempotency_key SET DEFAULT (gen_random_uuid()::text),
  ALTER COLUMN idempotency_key SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'project_cost_plan_entries'::regclass
      AND conname = 'project_cost_plan_entries_idempotency_key_nonblank'
  ) THEN
    ALTER TABLE project_cost_plan_entries
      ADD CONSTRAINT project_cost_plan_entries_idempotency_key_nonblank
      CHECK (btrim(idempotency_key) <> '');
  END IF;
END $$;

DROP INDEX IF EXISTS project_cost_plan_entries_idempotency_key_idx;
CREATE UNIQUE INDEX project_cost_plan_entries_actor_idempotency_key_idx
  ON project_cost_plan_entries(created_by,idempotency_key);

CREATE OR REPLACE FUNCTION validate_cost_plan_entry_classification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  party_kind TEXT;
  plan_project_id BIGINT;
  plan_status TEXT;
  project_archived_at TEXT;
BEGIN
  SELECT payload->>'archivedAt' INTO project_archived_at FROM projects WHERE id = NEW.project_id FOR SHARE;
  IF project_archived_at IS NOT NULL AND (
    TG_OP = 'INSERT' OR OLD.status <> 'approved' OR NEW.status <> 'cancelled'
  ) THEN
    RAISE EXCEPTION 'No se admiten previsiones nuevas en una obra archivada';
  END IF;
  IF NEW.kind = 'budget' AND (
    TG_OP = 'INSERT' OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.plan_version_id IS DISTINCT FROM OLD.plan_version_id
  ) THEN
    SELECT project_id,status INTO plan_project_id,plan_status
    FROM project_cost_plan_versions WHERE id = NEW.plan_version_id FOR SHARE;
    IF plan_project_id IS DISTINCT FROM NEW.project_id OR plan_status <> 'draft' THEN
      RAISE EXCEPTION 'El presupuesto requiere una versión en borrador de la misma obra';
    END IF;
  END IF;
  IF NEW.kind = 'commitment' THEN
    SELECT kind INTO party_kind FROM financial_parties WHERE id = NEW.party_id;
    IF party_kind IS NULL OR party_kind = 'client' THEN
      RAISE EXCEPTION 'Un compromiso requiere una contraparte de coste';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_cost_plan_entry_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'La previsión aprobada es inmutable'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'Revisión de previsión obsoleta'; END IF;
  IF OLD.status = 'cancelled' THEN RAISE EXCEPTION 'La previsión cancelada es inmutable'; END IF;
  IF OLD.status = 'approved' THEN
    IF ROW(NEW.idempotency_key,NEW.project_id,NEW.party_id,NEW.plan_version_id,NEW.kind,NEW.category,NEW.description,NEW.amount_cents,NEW.currency,NEW.created_by,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.idempotency_key,OLD.project_id,OLD.party_id,OLD.plan_version_id,OLD.kind,OLD.category,OLD.description,OLD.amount_cents,OLD.currency,OLD.created_by,OLD.created_at)
       OR NEW.status NOT IN ('approved','cancelled') THEN
      RAISE EXCEPTION 'La previsión aprobada es inmutable';
    END IF;
  ELSIF OLD.status = 'draft' AND NEW.status NOT IN ('draft','approved') THEN
    RAISE EXCEPTION 'Transición de previsión no permitida';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

COMMIT;
