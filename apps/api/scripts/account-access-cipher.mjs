import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = 1;
const ALGORITHM = "aes-256-gcm";

export function isAccountAccessEncryptionKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  try { return Buffer.from(value, "base64url").length === 32; }
  catch { return false; }
}

export function createAccountAccessCipher(encodedKey) {
  if (!isAccountAccessEncryptionKey(encodedKey)) {
    throw new Error("ACCOUNT_ACCESS_ENCRYPTION_KEY debe ser una clave base64url de 32 bytes");
  }
  const key = Buffer.from(encodedKey, "base64url");
  return {
    encrypt(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
      return {
        version: VERSION,
        algorithm: ALGORITHM,
        iv: iv.toString("base64url"),
        tag: cipher.getAuthTag().toString("base64url"),
        ciphertext: ciphertext.toString("base64url"),
      };
    },
    decrypt(envelope) {
      if (!isEncryptedAccountAccessPayload(envelope)) throw new Error("Payload de acceso no cifrado o no compatible");
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(envelope.iv, "base64url"));
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plaintext);
    },
  };
}

export function isEncryptedAccountAccessPayload(value) {
  return Boolean(value && typeof value === "object" && value.version === VERSION &&
    value.algorithm === ALGORITHM && typeof value.iv === "string" &&
    typeof value.tag === "string" && typeof value.ciphertext === "string");
}
