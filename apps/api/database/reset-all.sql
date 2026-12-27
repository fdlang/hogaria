-- Full Hogaria reset. Every application table and its rows are removed.
-- Platform-managed objects outside this explicit list are never touched.
BEGIN;
DROP VIEW IF EXISTS contabilidad_importacion.apuntes_para_revision, contabilidad_importacion.cuadre_lotes, contabilidad_importacion.cuadre_obras;
DROP TABLE IF EXISTS contabilidad_importacion.movimientos, contabilidad_importacion.compras_detalle,
  contabilidad_importacion.control_obras, contabilidad_importacion.lotes;
DROP TABLE IF EXISTS account_access_outbox CASCADE;
DROP TABLE IF EXISTS
  expense_capture_reclassifications,
  expense_captures,
  financial_attachments,
  cash_allocations,
  cash_box_assignments,
  cash_box_opening,
  treasury_bank_assignments,
  treasury_transfer_reversals,
  treasury_balance_checks,
  treasury_transfers,
  treasury_bank_accounts,
  cash_movements,
  financial_obligation_due_dates,
  financial_historical_import_rows,
  financial_obligations,
  project_cost_plan_entries,
  project_cost_plan_versions,
  financial_parties,
  blob_cleanup_jobs,
  user_notifications,
  notification_event_outbox,
  catalog_price_history,
  professional_documents,
  professional_profiles,
  professional_trades,
  client_email_notifications,
  rate_limit_windows,
  work_events,
  work_entries,
  work_rates,
  work_budgets,
  work_sessions,
  project_files,
  signature_challenges,
  change_orders,
  projects,
  budget_versions,
  budgets,
  estimates,
  opportunities,
  catalog_items,
  account_activation_tokens,
  solicitudes,
  audit_entries,
  users,
  schema_migrations
CASCADE;
DROP FUNCTION IF EXISTS
  validate_financial_attachment(),
  guard_financial_attachment_history(),
  reject_cash_box_history_rewrite(),
  validate_expense_capture_file(),
  guard_expense_capture_original();
COMMIT;
