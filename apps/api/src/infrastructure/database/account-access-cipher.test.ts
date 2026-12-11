import { describe, expect, it } from "vitest";
import {
  createAccountAccessCipher,
  isAccountAccessEncryptionKey,
  isEncryptedAccountAccessPayload,
} from "../../../scripts/account-access-cipher.mjs";

const key = Buffer.alloc(32, 7).toString("base64url");

describe("account access outbox encryption", () => {
  it("round-trips an access delivery without exposing its link", () => {
    const cipher = createAccountAccessCipher(key);
    const delivery = { id: "delivery", activationUrl: "https://hogaria.test/activar?token=secret", expiresAt: "2027-01-01T00:00:00.000Z" };
    const encrypted = cipher.encrypt(delivery);

    expect(isEncryptedAccountAccessPayload(encrypted)).toBe(true);
    expect(JSON.stringify(encrypted)).not.toContain("secret");
    expect(cipher.decrypt(encrypted)).toEqual(delivery);
  });

  it("rejects malformed keys and tampered ciphertext", () => {
    expect(isAccountAccessEncryptionKey("short")).toBe(false);
    expect(() => createAccountAccessCipher("short")).toThrow("32 bytes");
    const cipher = createAccountAccessCipher(key);
    const encrypted = cipher.encrypt({ value: "safe" });
    const first = encrypted.ciphertext[0] === "A" ? "B" : "A";
    expect(() => cipher.decrypt({ ...encrypted, ciphertext: `${first}${encrypted.ciphertext.slice(1)}` })).toThrow();
  });
});
