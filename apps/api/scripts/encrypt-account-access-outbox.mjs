import pg from "pg";
import { createAccountAccessCipher, isEncryptedAccountAccessPayload } from "./account-access-cipher.mjs";

if (process.argv[2] !== "--confirm=ENCRYPT_ACCOUNT_ACCESS") {
  throw new Error("Confirma con --confirm=ENCRYPT_ACCOUNT_ACCESS");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL no configurada");
const cipher = createAccountAccessCipher(process.env.ACCOUNT_ACCESS_ENCRYPTION_KEY);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const rows = (await client.query("SELECT id,payload FROM account_access_outbox FOR UPDATE")).rows;
  let converted = 0;
  for (const row of rows) {
    if (isEncryptedAccountAccessPayload(row.payload)) continue;
    await client.query("UPDATE account_access_outbox SET payload=$2,updated_at=now() WHERE id=$1", [row.id, cipher.encrypt(row.payload)]);
    converted++;
  }
  await client.query("COMMIT");
  console.log(`[db] ${converted} acceso(s) pendiente(s) cifrado(s)`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
