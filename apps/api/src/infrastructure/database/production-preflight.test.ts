import { describe, expect, it } from "vitest";
import { assessSignatureInventory, inspectProductionEnvironment, runProductionPreflight } from "../../../scripts/preflight-production.mjs";

const validEnvironment = {
  DATABASE_URL: "postgres://example.invalid/db",
  HMAC_SECRET: "s".repeat(32),
  SIGNATURE_HMAC_SECRET: "f".repeat(32),
  SIGNATURE_HMAC_KEY_ID: "sig-2026-09",
  ACCOUNT_ACCESS_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString("base64url"),
};

describe("production preflight", () => {
  it.each([undefined, "", "   "])("blocks a database-only check without a connection (%s)", async (databaseUrl) => {
    const result = await runProductionPreflight({ DATABASE_URL: databaseUrl }, { databaseOnly: true });
    expect(result.errors).toEqual(["DATABASE_URL es obligatoria para comprobar el esquema"]);
    expect(result.signatures).toBeNull();
  });
  it("requires the transactional email channel in production", () => {
    const disabled = inspectProductionEnvironment(validEnvironment);
    expect(disabled.errors).toContain("CLIENT_NOTIFICATIONS_ENABLED debe ser true para garantizar avisos por correo");

    const enabled = inspectProductionEnvironment({
      ...validEnvironment,
      CLIENT_NOTIFICATIONS_ENABLED: "true",
      RESEND_API_KEY: "configured",
      EMAIL_FROM: "Hogaria <avisos@hogaria.test>",
      APP_URL: "https://hogaria.test",
      BLOB_READ_WRITE_TOKEN: "configured",
      CRON_SECRET: "c".repeat(32),
    });
    expect(enabled.errors).toEqual([]);
    expect(inspectProductionEnvironment({ ...validEnvironment, APP_URL: "http://hogaria.test" }).errors)
      .toEqual(expect.arrayContaining([expect.stringContaining("APP_URL debe ser"), expect.stringContaining("BLOB_READ_WRITE_TOKEN")]));
  });

  it("rejects missing, short or shared security keys without exposing their values", () => {
    const result = inspectProductionEnvironment({ DATABASE_URL: validEnvironment.DATABASE_URL, HMAC_SECRET: "shared", SIGNATURE_HMAC_SECRET: "shared", SIGNATURE_HMAC_KEY_ID: "invalid key id" });
    expect(result.errors).toEqual(expect.arrayContaining([expect.stringContaining("HMAC_SECRET debe tener"), expect.stringContaining("deben ser distintos"), expect.stringContaining("formato invalido")]));
    expect(result.errors.join(" ")).not.toContain("shared");
  });

  it("rejects development administrator seeds in production", () => {
    const result = inspectProductionEnvironment({ ...validEnvironment, SEED_ADMIN_EMAIL: "seed@hogaria.test", SEED_ADMIN_PASSWORD: "not-printed" });
    expect(result.errors.some(error => error.includes("SEED_ADMIN_EMAIL"))).toBe(true);
    expect(result.errors.join(" ")).not.toContain("seed@hogaria.test");
    expect(result.errors.join(" ")).not.toContain("not-printed");
  });

  it("blocks unverifiable historical signatures", () => {
    const result = assessSignatureInventory({ v1: 1, v2: 2, v3: 3, unknown: 1, v3KeyIds: ["retired"] }, validEnvironment);
    expect(result.errors).toEqual(expect.arrayContaining([expect.stringContaining("v1"), expect.stringContaining("v2"), expect.stringContaining("desconocido"), expect.stringContaining("retired")]));
  });

  it("accepts v2 and rotated v3 keys when their dedicated verification keys exist", () => {
    const result = assessSignatureInventory(
      { v1: 0, v2: 2, v3: 3, unknown: 0, v3KeyIds: ["sig-2026-08", "sig-2026-09"] },
      { ...validEnvironment, SIGNATURE_HMAC_LEGACY_V2_SECRET: "l".repeat(32), SIGNATURE_HMAC_PREVIOUS_KEYS: JSON.stringify({ "sig-2026-08": "p".repeat(32) }) },
    );
    expect(result.errors).toEqual([]);
  });

  it("allows an explicit, temporary session-key fallback for legacy v2 signatures", () => {
    const result = assessSignatureInventory(
      { v1: 0, v2: 3, v3: 0, unknown: 0, v3KeyIds: [] },
      { ...validEnvironment, SIGNATURE_HMAC_LEGACY_V2_USE_SESSION_KEY: "true" },
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining("temporalmente")]);
  });
});
