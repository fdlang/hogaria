import pg from "pg";
import { ConflictError } from "@reformapro/domain/errors";
import type {
  ActivationToken,
  ActivationDelivery,
  IActivationTokenRepository,
} from "../../application/use-cases/account-activation.use-cases.js";
import type { InMemoryUserRepository } from "./inMemoryRepositories.js";
import type { AccountAccessCipher } from "../../../scripts/account-access-cipher.mjs";
const invalid = () =>
  new ConflictError("El enlace ha caducado, ya se utilizó o no es válido");
export class InMemoryActivationTokenRepository
  implements IActivationTokenRepository
{
  private items: ActivationToken[] = [];
  private deliveries = new Map<string, { delivery: ActivationDelivery; state: "pending" | "sending" | "failed"; attempts: number; nextAt: number }>();
  private readonly revisions = new Map<string, number>();
  constructor(
    private readonly users: Pick<InMemoryUserRepository, "activateAccount" | "activationRevision" | "update">,
  ) {}
  async reserve(token: ActivationToken, now: Date, delivery?: ActivationDelivery, markPendingActivation = false) {
    const expired = this.items.filter((item) => item.expiresAt <= now || item.usedAt);
    expired.forEach((item) => this.revisions.delete(item.tokenHash));
    this.items = this.items.filter((item) => item.expiresAt > now && !item.usedAt);
    if (this.items.some(item => item.userId === token.userId && !item.usedAt && item.expiresAt > now)) return false;
    await this.stage(token);
    if (delivery) this.deliveries.set(delivery.id, { delivery, state: "pending", attempts: 0, nextAt: 0 });
    if (markPendingActivation) await this.users.update(token.userId, { accountStatus: "pending_activation" });
    return true;
  }
  async stage(token: ActivationToken) {
    this.items.push(token);
    this.revisions.set(token.tokenHash, this.users.activationRevision(token.userId));
  }
  async promote(userId: number, tokenHash: string) {
    if (!this.items.some(token => token.userId === userId && token.tokenHash === tokenHash)) return;
    for (const old of this.items) if (old.userId === userId && old.tokenHash !== tokenHash) this.revisions.delete(old.tokenHash);
    this.items = this.items.filter(token => token.userId !== userId || token.tokenHash === tokenHash);
  }
  async discard(tokenHash: string) {
    this.items = this.items.filter(token => token.tokenHash !== tokenHash);
    for (const [id, row] of this.deliveries) if (row.delivery.tokenHash === tokenHash) this.deliveries.delete(id);
    this.revisions.delete(tokenHash);
  }
  async findValid(hash: string, now: Date) {
    return (
      this.items.find(
        (t) => t.tokenHash === hash && !t.usedAt && t.expiresAt > now && this.revisions.get(hash) === this.users.activationRevision(t.userId),
      ) ?? null
    );
  }
  async complete(hash: string, passwordHash: string) {
    const index = this.items.findIndex(
      (t) => t.tokenHash === hash && !t.usedAt && t.expiresAt > new Date(),
    );
    const token = this.items[index];
    if (!token) throw invalid();
    if (this.revisions.get(hash) !== this.users.activationRevision(token.userId)) throw invalid();
    this.users.activateAccount(token.userId, passwordHash);
    for (const item of this.items) if (item.userId === token.userId) this.revisions.delete(item.tokenHash);
    this.items = this.items.filter(item => item.userId !== token.userId);
    for (const [id, row] of this.deliveries) if (row.delivery.tokenHash === hash) this.deliveries.delete(id);
  }
  async claimDelivery(tokenHash?: string) {
    const now = Date.now();
    const row = [...this.deliveries.values()].find(item =>
      (!tokenHash || item.delivery.tokenHash === tokenHash) &&
      ["pending", "sending"].includes(item.state) && item.attempts < 5 && item.nextAt <= now &&
      this.items.some(token => token.tokenHash === item.delivery.tokenHash && token.expiresAt.getTime() > now),
    );
    if (!row) return null;
    row.state = "sending";
    row.attempts++;
    row.nextAt = now + 120_000;
    return row.delivery;
  }
  async finishDelivery(id: string, state: "accepted" | "pending") {
    const row = this.deliveries.get(id);
    if (!row) return;
    if (state === "accepted") this.deliveries.delete(id);
    else {
      row.state = row.attempts >= 5 ? "failed" : "pending";
      row.nextAt = Date.now() + 900_000;
    }
  }
}
export class PostgresActivationTokenRepository
  implements IActivationTokenRepository
{
  constructor(private readonly pool: pg.Pool, private readonly accessCipher: AccountAccessCipher) {}
  async reserve(token: ActivationToken, now: Date, delivery?: ActivationDelivery, markPendingActivation = false) {
    return this.transaction(async (client) => {
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [token.userId]);
      await client.query("DELETE FROM account_activation_tokens WHERE expires_at<=$1 OR used_at IS NOT NULL", [now]);
      const current = await client.query("SELECT 1 FROM account_activation_tokens WHERE user_id=$1 AND used_at IS NULL AND expires_at>$2 LIMIT 1", [token.userId, now]);
      if (current.rowCount === 1) return false;
      await client.query(
        "INSERT INTO account_activation_tokens(user_id,token_hash,expires_at,used_at) VALUES($1,$2,$3,$4)",
        [token.userId, token.tokenHash, token.expiresAt, token.usedAt],
      );
      if (delivery) await client.query(
        "INSERT INTO account_access_outbox(id,token_hash,payload) VALUES($1,$2,$3)",
        [delivery.id, token.tokenHash, this.accessCipher.encrypt(delivery)],
      );
      if (markPendingActivation) await client.query(
        "UPDATE users SET account_status='pending_activation' WHERE id=$1 AND account_status='archived'",
        [token.userId],
      );
      return true;
    });
  }
  private async transaction<T>(fn: (client: pg.PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async stage(token: ActivationToken) {
    await this.pool.query(
      "INSERT INTO account_activation_tokens(user_id,token_hash,expires_at,used_at) VALUES($1,$2,$3,$4)",
      [token.userId, token.tokenHash, token.expiresAt, token.usedAt],
    );
  }
  async promote(userId: number, tokenHash: string) {
    await this.transaction(async (client) => {
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
      await client.query(
        "DELETE FROM account_activation_tokens WHERE user_id=$1 AND token_hash<>$2 AND EXISTS (SELECT 1 FROM account_activation_tokens target WHERE target.user_id=$1 AND target.token_hash=$2)",
        [userId, tokenHash],
      );
    });
  }
  async discard(tokenHash: string) {
    await this.pool.query("DELETE FROM account_activation_tokens WHERE token_hash=$1", [tokenHash]);
  }
  async findValid(hash: string, now: Date) {
    const { rows } = await this.pool.query(
      "SELECT * FROM account_activation_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at>$2",
      [hash, now],
    );
    const row = rows[0];
    return row
      ? {
          userId: Number(row.user_id),
          tokenHash: row.token_hash,
          expiresAt: new Date(row.expires_at),
          usedAt: row.used_at ? new Date(row.used_at) : null,
        }
      : null;
  }
  async complete(hash: string, passwordHash: string) {
    await this.transaction(async (client) => {
      await client.query(
        "SELECT u.id FROM users u JOIN account_activation_tokens t ON t.user_id=u.id WHERE t.token_hash=$1 FOR UPDATE OF u",
        [hash],
      );
      const result = await client.query(
        "DELETE FROM account_activation_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at>clock_timestamp() RETURNING user_id",
        [hash],
      );
      if (result.rowCount !== 1) throw invalid();
      await client.query(
        "DELETE FROM account_activation_tokens WHERE user_id=$1",
        [result.rows[0].user_id],
      );
      const updated = await client.query(
        "UPDATE users SET password_hash=$2,activo=true,account_status='active',session_version=session_version+1 WHERE id=$1 AND rol IN ('admin','cliente','profesional') RETURNING id",
        [result.rows[0].user_id, passwordHash],
      );
      if (updated.rowCount !== 1) throw invalid();
    });
  }
  async claimDelivery(tokenHash?: string) {
    await this.pool.query(
      "DELETE FROM account_activation_tokens WHERE expires_at<=now() OR used_at IS NOT NULL",
    );
    await this.pool.query(
      "UPDATE account_access_outbox SET state='failed',failure_reason=CASE WHEN first_attempt_at<now()-interval '23 hours' THEN 'idempotency_window_expired' ELSE 'attempts_exhausted' END,updated_at=now() WHERE state IN ('pending','sending') AND (first_attempt_at<now()-interval '23 hours' OR (attempts>=5 AND next_attempt_at<=now()))",
    );
    const result = await this.pool.query(
      `WITH candidate AS (
        SELECT o.id FROM account_access_outbox o
        JOIN account_activation_tokens t ON t.token_hash=o.token_hash AND t.used_at IS NULL AND t.expires_at>now()
        WHERE o.state IN ('pending','sending') AND o.attempts<5 AND o.next_attempt_at<=now()
          AND ($1::text IS NULL OR o.token_hash=$1)
        ORDER BY o.created_at LIMIT 1 FOR UPDATE OF o SKIP LOCKED
      ) UPDATE account_access_outbox o SET state='sending',first_attempt_at=coalesce(first_attempt_at,now()),attempts=attempts+1,next_attempt_at=now()+interval '2 minutes',updated_at=now()
      FROM candidate c WHERE o.id=c.id RETURNING o.payload`,
      [tokenHash ?? null],
    );
    const encrypted = result.rows[0]?.payload as unknown;
    if (!encrypted) return null;
    const payload = this.accessCipher.decrypt(encrypted) as ActivationDelivery & { expiresAt: string | Date };
    return { ...payload, expiresAt: new Date(payload.expiresAt) };
  }
  async finishDelivery(id: string, state: "accepted" | "pending") {
    if (state === "accepted") {
      await this.pool.query("DELETE FROM account_access_outbox WHERE id=$1", [id]);
      return;
    }
    await this.pool.query(
      "UPDATE account_access_outbox SET state=CASE WHEN attempts>=5 THEN 'failed' ELSE 'pending' END,next_attempt_at=now()+interval '15 minutes',updated_at=now() WHERE id=$1",
      [id],
    );
  }
}
