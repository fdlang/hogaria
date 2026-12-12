BEGIN;

CREATE TABLE IF NOT EXISTS financial_parties (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('client','supplier','professional','other')),
  user_id BIGINT UNIQUE REFERENCES users(id),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (kind IN ('client','professional') AND user_id IS NOT NULL) OR
    (kind IN ('supplier','other') AND user_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS financial_parties_kind_idx
  ON financial_parties(kind, archived_at);
CREATE INDEX IF NOT EXISTS financial_parties_active_name_idx
  ON financial_parties(archived_at, name, id);

CREATE TABLE IF NOT EXISTS project_cost_plan_versions (
  id UUID PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id),
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','superseded','cancelled')),
  approved_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(project_id, version_number),
  CHECK (
    (status = 'draft' AND approved_at IS NULL AND superseded_at IS NULL AND cancelled_at IS NULL AND cancellation_reason IS NULL) OR
    (status = 'approved' AND approved_at IS NOT NULL AND superseded_at IS NULL AND cancelled_at IS NULL AND cancellation_reason IS NULL) OR
    (status = 'superseded' AND approved_at IS NOT NULL AND superseded_at IS NOT NULL AND cancelled_at IS NULL AND cancellation_reason IS NULL) OR
    (status = 'cancelled' AND approved_at IS NOT NULL AND superseded_at IS NULL AND cancelled_at IS NOT NULL AND btrim(cancellation_reason) <> '')
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS project_cost_plan_versions_one_draft_idx
  ON project_cost_plan_versions(project_id) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS project_cost_plan_versions_one_approved_idx
  ON project_cost_plan_versions(project_id) WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS project_cost_plan_entries (
  id UUID PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id),
  party_id UUID REFERENCES financial_parties(id),
  plan_version_id UUID REFERENCES project_cost_plan_versions(id),
  kind TEXT NOT NULL CHECK (kind IN ('budget','commitment')),
  category TEXT NOT NULL CHECK (btrim(category) <> '' AND char_length(category) <= 120),
  description TEXT NOT NULL CHECK (btrim(description) <> '' AND char_length(description) <= 500),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','cancelled')),
  approved_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (kind = 'budget' AND party_id IS NULL AND plan_version_id IS NOT NULL) OR
    (kind = 'commitment' AND party_id IS NOT NULL AND plan_version_id IS NULL)
  ),
  CHECK (
    (status = 'draft' AND approved_at IS NULL AND cancelled_at IS NULL AND cancellation_reason IS NULL) OR
    (status = 'approved' AND approved_at IS NOT NULL AND cancelled_at IS NULL AND cancellation_reason IS NULL) OR
    (status = 'cancelled' AND approved_at IS NOT NULL AND cancelled_at IS NOT NULL AND btrim(cancellation_reason) <> '')
  )
);
CREATE INDEX IF NOT EXISTS project_cost_plan_entries_project_idx
  ON project_cost_plan_entries(project_id, kind, status, created_at DESC);
CREATE INDEX IF NOT EXISTS project_cost_plan_entries_party_idx
  ON project_cost_plan_entries(party_id, status) WHERE party_id IS NOT NULL;

CREATE OR REPLACE FUNCTION validate_cost_plan_entry_classification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  party_kind TEXT;
  plan_project_id BIGINT;
  plan_status TEXT;
BEGIN
  IF NEW.kind = 'budget' AND (
    TG_OP = 'INSERT' OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.plan_version_id IS DISTINCT FROM OLD.plan_version_id
  ) THEN
    SELECT project_id,status INTO plan_project_id,plan_status FROM project_cost_plan_versions WHERE id = NEW.plan_version_id;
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
DROP TRIGGER IF EXISTS cost_plan_entry_classification ON project_cost_plan_entries;
CREATE TRIGGER cost_plan_entry_classification
  BEFORE INSERT OR UPDATE ON project_cost_plan_entries
  FOR EACH ROW EXECUTE FUNCTION validate_cost_plan_entry_classification();

CREATE OR REPLACE FUNCTION guard_cost_plan_entry_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'La previsión aprobada es inmutable'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'Revisión de previsión obsoleta'; END IF;
  IF OLD.status = 'cancelled' THEN RAISE EXCEPTION 'La previsión cancelada es inmutable'; END IF;
  IF OLD.status = 'approved' THEN
    IF ROW(NEW.project_id,NEW.party_id,NEW.plan_version_id,NEW.kind,NEW.category,NEW.description,NEW.amount_cents,NEW.currency,NEW.created_by,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.project_id,OLD.party_id,OLD.plan_version_id,OLD.kind,OLD.category,OLD.description,OLD.amount_cents,OLD.currency,OLD.created_by,OLD.created_at)
       OR NEW.status NOT IN ('approved','cancelled') THEN
      RAISE EXCEPTION 'La previsión aprobada es inmutable';
    END IF;
  ELSIF OLD.status = 'draft' AND NEW.status NOT IN ('draft','approved') THEN
    RAISE EXCEPTION 'Transición de previsión no permitida';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cost_plan_entry_history_guard ON project_cost_plan_entries;
CREATE TRIGGER cost_plan_entry_history_guard
  BEFORE UPDATE OR DELETE ON project_cost_plan_entries
  FOR EACH ROW EXECUTE FUNCTION guard_cost_plan_entry_history();

CREATE OR REPLACE FUNCTION guard_cost_plan_version_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'El histórico de versiones presupuestarias es inmutable'; END IF;
  IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'Revisión presupuestaria obsoleta'; END IF;
  IF OLD.status IN ('superseded','cancelled') THEN RAISE EXCEPTION 'La versión presupuestaria cerrada es inmutable'; END IF;
  IF OLD.status = 'draft' AND NEW.status NOT IN ('draft','approved') THEN RAISE EXCEPTION 'Transición de versión presupuestaria no permitida'; END IF;
  IF OLD.status = 'approved' AND NEW.status NOT IN ('approved','superseded','cancelled') THEN RAISE EXCEPTION 'Transición de versión presupuestaria no permitida'; END IF;
  IF ROW(NEW.project_id,NEW.version_number,NEW.created_by,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.project_id,OLD.version_number,OLD.created_by,OLD.created_at) THEN
    RAISE EXCEPTION 'La identidad de la versión presupuestaria es inmutable';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cost_plan_version_history_guard ON project_cost_plan_versions;
CREATE TRIGGER cost_plan_version_history_guard
  BEFORE UPDATE OR DELETE ON project_cost_plan_versions
  FOR EACH ROW EXECUTE FUNCTION guard_cost_plan_version_history();

CREATE TABLE IF NOT EXISTS financial_obligations (
  id UUID PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id),
  party_id UUID NOT NULL REFERENCES financial_parties(id),
  direction TEXT NOT NULL CHECK (direction IN ('receivable','payable')),
  source_type TEXT NOT NULL CHECK (source_type IN (
    'estimate','change_order','supplier_invoice','expense_receipt',
    'work_entry','opening_balance'
  )),
  source_id TEXT NOT NULL CHECK (btrim(source_id) <> ''),
  currency CHAR(3) NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  base_cents BIGINT NOT NULL CHECK (base_cents >= 0),
  tax_cents BIGINT NOT NULL CHECK (tax_cents >= 0),
  gross_cents BIGINT NOT NULL CHECK (gross_cents > 0 AND gross_cents = base_cents + tax_cents),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','voided')),
  posted_at TIMESTAMPTZ,
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(party_id, source_type, source_id),
  CHECK (
    (status = 'draft' AND posted_at IS NULL AND voided_at IS NULL AND void_reason IS NULL) OR
    (status = 'posted' AND posted_at IS NOT NULL AND voided_at IS NULL AND void_reason IS NULL) OR
    (status = 'voided' AND posted_at IS NOT NULL AND voided_at IS NOT NULL AND btrim(void_reason) <> '')
  )
);
CREATE INDEX IF NOT EXISTS financial_obligations_project_idx
  ON financial_obligations(project_id, direction, status, created_at DESC);
CREATE INDEX IF NOT EXISTS financial_obligations_party_idx
  ON financial_obligations(party_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS financial_obligations_status_idx
  ON financial_obligations(status, created_at DESC);

CREATE OR REPLACE FUNCTION validate_financial_obligation_classification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE party_kind TEXT;
BEGIN
  SELECT kind INTO party_kind FROM financial_parties WHERE id = NEW.party_id;
  IF NEW.direction = 'receivable' AND (
    party_kind <> 'client' OR NEW.source_type NOT IN ('estimate','change_order','opening_balance')
  ) THEN RAISE EXCEPTION 'Fuente o contraparte no válida para un derecho de cobro'; END IF;
  IF NEW.direction = 'payable' AND (
    party_kind = 'client' OR NEW.source_type NOT IN ('supplier_invoice','expense_receipt','work_entry','opening_balance')
  ) THEN RAISE EXCEPTION 'Fuente o contraparte no válida para una obligación de pago'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS financial_obligation_classification ON financial_obligations;
CREATE TRIGGER financial_obligation_classification
  BEFORE INSERT OR UPDATE ON financial_obligations
  FOR EACH ROW EXECUTE FUNCTION validate_financial_obligation_classification();

CREATE TABLE IF NOT EXISTS cash_movements (
  id UUID PRIMARY KEY,
  party_id UUID NOT NULL REFERENCES financial_parties(id),
  direction TEXT NOT NULL CHECK (direction IN ('inflow','outflow')),
  occurred_on DATE NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  method TEXT NOT NULL CHECK (method IN ('transfer','cash','card','direct_debit','other')),
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','reversed')),
  confirmed_at TIMESTAMPTZ,
  reversed_at TIMESTAMPTZ,
  reversal_reason TEXT,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (reference IS NULL OR btrim(reference) <> ''),
  CHECK (
    (status = 'draft' AND confirmed_at IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL) OR
    (status = 'confirmed' AND confirmed_at IS NOT NULL AND reversed_at IS NULL AND reversal_reason IS NULL) OR
    (status = 'reversed' AND confirmed_at IS NOT NULL AND reversed_at IS NOT NULL AND btrim(reversal_reason) <> '')
  )
);
CREATE INDEX IF NOT EXISTS cash_movements_party_idx
  ON cash_movements(party_id, status, occurred_on DESC);
CREATE INDEX IF NOT EXISTS cash_movements_pending_reconciliation_idx
  ON cash_movements(direction, occurred_on DESC)
  WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS cash_movements_status_date_idx
  ON cash_movements(status, occurred_on DESC, created_at DESC);

CREATE OR REPLACE FUNCTION validate_cash_movement_party_direction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE party_kind TEXT;
BEGIN
  SELECT kind INTO party_kind FROM financial_parties WHERE id = NEW.party_id;
  IF (party_kind = 'client' AND NEW.direction <> 'inflow') OR
     (party_kind <> 'client' AND NEW.direction <> 'outflow') THEN
    RAISE EXCEPTION 'La dirección del movimiento no corresponde al tipo de contraparte';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cash_movement_party_direction_validation ON cash_movements;
CREATE TRIGGER cash_movement_party_direction_validation
  BEFORE INSERT OR UPDATE OF party_id, direction ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION validate_cash_movement_party_direction();

CREATE TABLE IF NOT EXISTS cash_allocations (
  id UUID PRIMARY KEY,
  cash_movement_id UUID NOT NULL REFERENCES cash_movements(id),
  obligation_id UUID NOT NULL REFERENCES financial_obligations(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  reversal_of UUID UNIQUE REFERENCES cash_allocations(id),
  reason TEXT,
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (reversal_of IS NULL AND reason IS NULL) OR
    (reversal_of IS NOT NULL AND btrim(reason) <> '')
  )
);
CREATE INDEX IF NOT EXISTS cash_allocations_movement_idx
  ON cash_allocations(cash_movement_id, created_at);
CREATE INDEX IF NOT EXISTS cash_allocations_obligation_idx
  ON cash_allocations(obligation_id, created_at);

CREATE OR REPLACE FUNCTION guard_financial_obligation_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_allocations BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'La obligación contabilizada es inmutable'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'Revisión financiera obsoleta'; END IF;
  IF OLD.status = 'voided' THEN RAISE EXCEPTION 'La obligación anulada es inmutable'; END IF;
  IF OLD.status = 'posted' THEN
    IF ROW(NEW.project_id,NEW.party_id,NEW.direction,NEW.source_type,NEW.source_id,NEW.currency,
           NEW.base_cents,NEW.tax_cents,NEW.gross_cents,NEW.created_by,NEW.created_at)
       IS DISTINCT FROM
       ROW(OLD.project_id,OLD.party_id,OLD.direction,OLD.source_type,OLD.source_id,OLD.currency,
           OLD.base_cents,OLD.tax_cents,OLD.gross_cents,OLD.created_by,OLD.created_at)
       OR NEW.status NOT IN ('posted','voided') THEN
      RAISE EXCEPTION 'La obligación contabilizada es inmutable';
    END IF;
    IF NEW.status = 'voided' THEN
      SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END),0)
        INTO active_allocations FROM cash_allocations WHERE obligation_id = OLD.id;
      IF active_allocations <> 0 THEN
        RAISE EXCEPTION 'No se puede anular una obligación con conciliaciones activas';
      END IF;
    END IF;
  ELSIF OLD.status = 'draft' AND NEW.status NOT IN ('draft','posted') THEN
    RAISE EXCEPTION 'Transición de obligación no permitida';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS financial_obligation_history_guard ON financial_obligations;
CREATE TRIGGER financial_obligation_history_guard
  BEFORE UPDATE OR DELETE ON financial_obligations
  FOR EACH ROW EXECUTE FUNCTION guard_financial_obligation_history();

CREATE OR REPLACE FUNCTION guard_cash_movement_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_allocations BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'El movimiento confirmado es inmutable'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN RAISE EXCEPTION 'Revisión de movimiento obsoleta'; END IF;
  IF OLD.status = 'reversed' THEN RAISE EXCEPTION 'El movimiento revertido es inmutable'; END IF;
  IF OLD.status = 'confirmed' THEN
    IF ROW(NEW.party_id,NEW.direction,NEW.occurred_on,NEW.amount_cents,NEW.currency,NEW.method,
           NEW.reference,NEW.idempotency_key,NEW.created_by,NEW.created_at)
       IS DISTINCT FROM
       ROW(OLD.party_id,OLD.direction,OLD.occurred_on,OLD.amount_cents,OLD.currency,OLD.method,
           OLD.reference,OLD.idempotency_key,OLD.created_by,OLD.created_at)
       OR NEW.status NOT IN ('confirmed','reversed') THEN
      RAISE EXCEPTION 'El movimiento confirmado es inmutable';
    END IF;
    IF NEW.status = 'reversed' THEN
      SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END),0)
        INTO active_allocations FROM cash_allocations WHERE cash_movement_id = OLD.id;
      IF active_allocations <> 0 THEN
        RAISE EXCEPTION 'No se puede revertir un movimiento con conciliaciones activas';
      END IF;
    END IF;
  ELSIF OLD.status = 'draft' AND NEW.status NOT IN ('draft','confirmed') THEN
    RAISE EXCEPTION 'Transición de movimiento no permitida';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cash_movement_history_guard ON cash_movements;
CREATE TRIGGER cash_movement_history_guard
  BEFORE UPDATE OR DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION guard_cash_movement_history();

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
  IF EXISTS (
    SELECT 1 FROM cash_allocations active
    WHERE active.cash_movement_id = NEW.cash_movement_id
      AND active.obligation_id = NEW.obligation_id
      AND active.reversal_of IS NULL
      AND NOT EXISTS (SELECT 1 FROM cash_allocations reversal WHERE reversal.reversal_of = active.id)
  ) THEN RAISE EXCEPTION 'Ya existe una conciliación activa entre movimiento y obligación'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cash_allocation_validation ON cash_allocations;
CREATE TRIGGER cash_allocation_validation
  BEFORE INSERT ON cash_allocations
  FOR EACH ROW EXECUTE FUNCTION validate_cash_allocation();

CREATE OR REPLACE FUNCTION protect_cash_allocation_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'El histórico de conciliaciones es inmutable'; END $$;
DROP TRIGGER IF EXISTS cash_allocation_history_immutable ON cash_allocations;
CREATE TRIGGER cash_allocation_history_immutable
  BEFORE UPDATE OR DELETE ON cash_allocations
  FOR EACH ROW EXECUTE FUNCTION protect_cash_allocation_history();
DROP TRIGGER IF EXISTS cash_allocation_no_truncate ON cash_allocations;
CREATE TRIGGER cash_allocation_no_truncate
  BEFORE TRUNCATE ON cash_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION protect_cash_allocation_history();

DO $$ DECLARE target TEXT; BEGIN
  FOREACH target IN ARRAY ARRAY[
    'financial_parties','project_cost_plan_versions','project_cost_plan_entries','financial_obligations','cash_movements','cash_allocations'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS durable_business_audit ON %I', target);
    EXECUTE format('CREATE TRIGGER durable_business_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_business_write()', target);
  END LOOP;
END $$;

COMMIT;
