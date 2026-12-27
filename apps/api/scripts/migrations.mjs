import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const LEGACY_EOL_CHECKSUMS = Object.freeze({
  "notification-outbox.sql": ["d125ca904b462c883d2c57498ee4840190767d9be10360d86716a95d83e954bb"],
});

export const MIGRATIONS = [
  "schema.sql",
  "migrate-account-activation.sql",
  "migrate-estimate-rejection.sql",
  "migrate-sales-signature.sql",
  "migrate-catalog.sql",
  "migrate-rate-limits.sql",
  "professional-users.sql",
  "work-tracking.sql",
  "client-notifications.sql",
  "notification-outbox.sql",
  "commercial-workflow.sql",
  "durable-audit.sql",
  "app-notifications.sql",
  "catalog-pricing.sql",
  "catalog-governance.sql",
  "catalog-approved-prices.sql",
  "work-tracking-hardening.sql",
  "catalog-cost-composition.sql",
  "administrative-retirement.sql",
  "project-retention-hardening.sql",
  "archived-work-history-hardening.sql",
  "change-order-optimistic-locking.sql",
  "blob-cleanup-outbox.sql",
  "work-entry-assignment-guard.sql",
  "account-access-outbox.sql",
  "project-finance.sql",
  "project-finance-allocation-idempotency.sql",
  "project-finance-cost-plan-integrity.sql",
  "project-finance-allocation-key-hardening.sql",
  "project-finance-receivable-ownership.sql",
  "project-finance-client-credits.sql",
  "project-finance-cost-plan-details.sql",
  "project-finance-attachments.sql",
  "project-finance-expense-captures.sql",
  "project-finance-due-dates.sql",
  "project-finance-expense-reclassifications.sql",
  "project-finance-cash-box.sql",
  "project-finance-bank-accounts.sql",
  "project-finance-treasury-transfers.sql",
  "project-finance-treasury-checks.sql",
  "professional-profiles.sql",
  "professional-profile-trades.sql",
  "project-finance-external-professionals.sql",
  "project-finance-historical-import.sql",
  "project-finance-accounting-staging.sql",
  "project-finance-historical-projects.sql",
  "project-finance-historical-counterparties.sql",
  "project-finance-service-receivables.sql",
];

const sha256 = (sql) => createHash("sha256").update(sql).digest("hex");
export const normalizeMigrationSql = (sql) => sql.replace(/\r\n?/g, "\n");
export const migrationChecksum = (sql) => sha256(normalizeMigrationSql(sql));
export function unwrapMigrationTransaction(sql) {
  const normalized = normalizeMigrationSql(sql);
  const match = normalized.match(/^\s*BEGIN\s*;([\s\S]*?)COMMIT\s*;\s*$/i);
  return match ? match[1] : normalized;
}
export function migrationChecksumCandidates(name, sql) {
  const normalized = normalizeMigrationSql(sql);
  return new Set([
    migrationChecksum(normalized),
    sha256(sql),
    sha256(normalized.replace(/\n/g, "\r\n")),
    ...(LEGACY_EOL_CHECKSUMS[name] ?? []),
  ]);
}

export async function applyMigrations(pool, load = (name) =>
  readFile(new URL(`../database/${name}`, import.meta.url), "utf8")) {
  const client = typeof pool.connect === "function" ? await pool.connect() : pool;
  try {
    await client.query("SELECT pg_advisory_lock(48127, 9026)");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const applied = new Map((await client.query(
      "SELECT name,checksum FROM schema_migrations",
    )).rows.map((row) => [row.name, row.checksum]));
    const completed = [];
    for (const name of MIGRATIONS) {
      const sql = await load(name);
      const digest = migrationChecksum(sql);
      const previous = applied.get(name);
      if (previous && !migrationChecksumCandidates(name, sql).has(previous)) {
        throw new Error(`La migracion aplicada ${name} ha cambiado; crea una migracion incremental nueva`);
      }
      if (previous) continue;
      await client.query("BEGIN");
      try {
        await client.query(unwrapMigrationTransaction(sql));
        await client.query(
          "INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)",
          [name, digest],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
      completed.push(name);
    }
    return completed;
  } finally {
    await client.query("SELECT pg_advisory_unlock(48127, 9026)").catch(() => undefined);
    client.release?.();
  }
}
