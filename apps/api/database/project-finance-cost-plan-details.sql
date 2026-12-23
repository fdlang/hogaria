BEGIN;

ALTER TABLE project_cost_plan_entries
  ADD COLUMN IF NOT EXISTS quantity_milli BIGINT,
  ADD COLUMN IF NOT EXISTS measurement_unit TEXT,
  ADD COLUMN IF NOT EXISTS unit_price_cents BIGINT,
  ADD COLUMN IF NOT EXISTS vat_rate_basis_points INTEGER,
  ADD COLUMN IF NOT EXISTS planned_start_on DATE,
  ADD COLUMN IF NOT EXISTS planned_end_on DATE;

-- Historical totals remain unchanged and explicitly represent one global unit.
UPDATE project_cost_plan_entries
SET quantity_milli = 1000,
    measurement_unit = 'global',
    unit_price_cents = amount_cents
WHERE quantity_milli IS NULL OR measurement_unit IS NULL OR unit_price_cents IS NULL;

ALTER TABLE project_cost_plan_entries
  ALTER COLUMN quantity_milli SET NOT NULL,
  ALTER COLUMN measurement_unit SET NOT NULL,
  ALTER COLUMN unit_price_cents SET NOT NULL,
  ADD CONSTRAINT project_cost_plan_entries_quantity_range CHECK (quantity_milli BETWEEN 1 AND 10000000),
  ADD CONSTRAINT project_cost_plan_entries_measurement_unit CHECK (measurement_unit IN ('m²','ml','ud','h','global')),
  ADD CONSTRAINT project_cost_plan_entries_unit_price_range CHECK (unit_price_cents BETWEEN 1 AND 900000000),
  ADD CONSTRAINT project_cost_plan_entries_vat_rate_range CHECK (vat_rate_basis_points IS NULL OR vat_rate_basis_points BETWEEN 0 AND 10000),
  ADD CONSTRAINT project_cost_plan_entries_amount_composition CHECK (amount_cents = floor((quantity_milli::numeric * unit_price_cents::numeric + 500) / 1000)),
  ADD CONSTRAINT project_cost_plan_entries_planned_dates CHECK (planned_start_on IS NULL OR planned_end_on IS NULL OR planned_start_on <= planned_end_on);

-- Keep rolling deployments compatible with the previous API until every instance
-- sends the detailed composition. The historical meaning is explicit: one global
-- unit whose unit price equals the already stored net amount.
CREATE OR REPLACE FUNCTION normalize_legacy_cost_plan_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.quantity_milli := COALESCE(NEW.quantity_milli, 1000);
  NEW.measurement_unit := COALESCE(NEW.measurement_unit, 'global');
  NEW.unit_price_cents := COALESCE(NEW.unit_price_cents, NEW.amount_cents);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS project_cost_plan_entries_normalize_legacy ON project_cost_plan_entries;
CREATE TRIGGER project_cost_plan_entries_normalize_legacy
BEFORE INSERT ON project_cost_plan_entries
FOR EACH ROW EXECUTE FUNCTION normalize_legacy_cost_plan_entry();

-- Keep rolling deployments compatible with the previous API until every instance
-- sends the detailed composition. Historical rows mean one global unit whose
-- unit price equals the already stored net amount.
CREATE OR REPLACE FUNCTION normalize_legacy_cost_plan_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.quantity_milli := COALESCE(NEW.quantity_milli, 1000);
  NEW.measurement_unit := COALESCE(NEW.measurement_unit, 'global');
  NEW.unit_price_cents := COALESCE(NEW.unit_price_cents, NEW.amount_cents);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS project_cost_plan_entries_normalize_legacy ON project_cost_plan_entries;
CREATE TRIGGER project_cost_plan_entries_normalize_legacy
BEFORE INSERT ON project_cost_plan_entries
FOR EACH ROW EXECUTE FUNCTION normalize_legacy_cost_plan_entry();

CREATE OR REPLACE FUNCTION guard_cost_plan_entry_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'La previsión aprobada es inmutable'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'Revisión de previsión obsoleta'; END IF;
  IF OLD.status = 'cancelled' THEN RAISE EXCEPTION 'La previsión cancelada es inmutable'; END IF;
  IF OLD.status = 'approved' THEN
    IF ROW(NEW.idempotency_key,NEW.project_id,NEW.party_id,NEW.plan_version_id,NEW.kind,NEW.category,NEW.description,NEW.quantity_milli,NEW.measurement_unit,NEW.unit_price_cents,NEW.amount_cents,NEW.vat_rate_basis_points,NEW.planned_start_on,NEW.planned_end_on,NEW.currency,NEW.created_by,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.idempotency_key,OLD.project_id,OLD.party_id,OLD.plan_version_id,OLD.kind,OLD.category,OLD.description,OLD.quantity_milli,OLD.measurement_unit,OLD.unit_price_cents,OLD.amount_cents,OLD.vat_rate_basis_points,OLD.planned_start_on,OLD.planned_end_on,OLD.currency,OLD.created_by,OLD.created_at)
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
