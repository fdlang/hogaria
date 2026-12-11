import { describe, expect, it } from "vitest";
import { Email } from "@reformapro/domain/value-objects";
import { InMemoryUserRepository } from "../../infrastructure/database/inMemoryRepositories.js";
import { InMemoryActivationTokenRepository } from "../../infrastructure/database/activationTokenRepositories.js";
import { AccountActivationUseCases, configureActivationPasswordHasher } from "./account-activation.use-cases.js";
import { InMemoryCooldownGate } from "./solicitud.use-cases.js";

const hasher = {
  hash: async (value: string) => `hash:${value}`,
  verify: async (value: string, hash: string) => hash === `hash:${value}`,
};

describe("AccountActivationUseCases", () => {
  it("checks administrator permission before exposing email configuration state", async () => {
    const users = new InMemoryUserRepository(hasher);
    const client = await users.save({ id: 0, email: Email.of("caller@hogaria.test"), nombre: "Caller", rol: "cliente", activo: true, createdAt: new Date() }, "hash:client");
    const target = await users.save({ id: 0, email: Email.of("target@hogaria.test"), nombre: "Target", rol: "cliente", activo: false, createdAt: new Date() }, "");
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), { isConfigured: () => false, sendActivation: async () => undefined }, "http://invalid.local");
    await expect(useCases.invite(client.id, target.id, { ip: "127.0.0.1", userAgent: "vitest" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects duplicate email identities regardless of letter case", async () => {
    const users = new InMemoryUserRepository(hasher);
    await users.save({ id: 0, email: Email.of("pro@hogaria.test"), nombre: "Uno", rol: "profesional", profesion: "reformista", activo: false, createdAt: new Date() });
    await expect(users.save({ id: 0, email: Email.of("PRO@hogaria.test"), nombre: "Dos", rol: "profesional", profesion: "reformista", activo: false, createdAt: new Date() })).rejects.toThrow("Ya existe");
  });

  it("destroys an activation link after successful use", async () => {
    configureActivationPasswordHasher(hasher.hash);
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("cliente@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, createdAt: new Date() }, "");
    let url = "";
    const email = {
      isConfigured: () => true,
      sendActivation: async (input: { activationUrl: string }) => { url = input.activationUrl; },
    };
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), email, "https://hogaria.test");
    await useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" });
    const token = new URLSearchParams(url.split("?")[1]).get("token");
    expect(token).toBeTruthy();

    configureActivationPasswordHasher(async () => { throw new Error("hash unavailable"); });
    await expect(useCases.activate(token!, "ClaveSegura2026")).rejects.toThrow("hash unavailable");
    expect((await users.findById(client.id))?.activo).toBe(false);
    configureActivationPasswordHasher(hasher.hash);
    await useCases.activate(token!, "ClaveSegura2026");
    expect((await users.findById(client.id))?.activo).toBe(true);
    await expect(useCases.activate(token!, "OtraClave2026")).rejects.toThrow("caducado");
  });

  it("lets an administrator issue a one-time password reset for an active account", async () => {
    configureActivationPasswordHasher(hasher.hash);
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-reset@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("reset@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: true, accountStatus: "active", createdAt: new Date() }, "hash:old");
    let deliveredUrl = "";
    let purpose = "";
    const events = { emit: async (event: { type: string; actorId: number; userId?: number }) => { expect(event).toMatchObject({ type: "UserAccessResetRequested", actorId: admin.id, userId: client.id }); }, subscribe: () => () => undefined };
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), {
      isConfigured: () => true,
      sendActivation: async (input) => { deliveredUrl = input.activationUrl; purpose = input.purpose ?? ""; },
    }, "https://hogaria.test", undefined, events);

    await expect(useCases.resetAccess(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" }))
      .resolves.toMatchObject({ sent: true, email: client.email.value });
    expect(purpose).toBe("password_reset");
    await expect(users.findById(client.id)).resolves.toMatchObject({ activo: true, accountStatus: "active" });
    const token = new URLSearchParams(deliveredUrl.split("?")[1]).get("token")!;
    const previousSessionVersion = (await users.findById(client.id))?.sessionVersion ?? 0;
    await useCases.activate(token, "NuevaClave2026");
    expect((await users.verifyPassword(client.email.value, "NuevaClave2026"))?.id).toBe(client.id);
    expect((await users.findById(client.id))?.sessionVersion).toBe(previousSessionVersion + 1);
    await expect(useCases.activate(token, "OtraClave2026")).rejects.toThrow("caducado");
  });

  it("lets an active user request a queued reset without revealing account existence", async () => {
    const users = new InMemoryUserRepository(hasher);
    const client = await users.save({ id: 0, email: Email.of("self-service@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: true, accountStatus: "active", createdAt: new Date() }, "hash:old");
    const tokens = new InMemoryActivationTokenRepository(users);
    let deliveries = 0;
    const useCases = new AccountActivationUseCases(users, tokens, {
      isConfigured: () => true,
      sendActivation: async () => { deliveries += 1; },
    }, "https://hogaria.test", undefined, undefined, new InMemoryCooldownGate(), 0);

    await expect(useCases.requestPasswordReset(" SELF-SERVICE@HOGARIA.TEST ", { ip: "203.0.113.8", userAgent: "vitest" }))
      .resolves.toEqual({ accepted: true });
    await expect(useCases.requestPasswordReset("missing@hogaria.test", { ip: "203.0.113.8", userAgent: "vitest" }))
      .resolves.toEqual({ accepted: true });
    expect(deliveries).toBe(0);
    await expect(useCases.retry(1)).resolves.toMatchObject({ processed: 1, configured: true });
    expect(deliveries).toBe(1);
    await expect(tokens.claimDelivery()).resolves.toBeNull();
  });

  it("rate limits repeated public reset requests by account", async () => {
    const users = new InMemoryUserRepository(hasher);
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), {
      isConfigured: () => true, sendActivation: async () => undefined,
    }, "https://hogaria.test", undefined, undefined, new InMemoryCooldownGate(), 0);
    const context = { ip: "203.0.113.9", userAgent: "vitest" };
    await useCases.requestPasswordReset("absent@hogaria.test", context);
    await useCases.requestPasswordReset("absent@hogaria.test", context);
    await useCases.requestPasswordReset("absent@hogaria.test", context);
    await expect(useCases.requestPasswordReset("absent@hogaria.test", context)).rejects.toMatchObject({ code: "RATE_LIMIT" });
  });

  it("does not use password reset to reactivate an archived account", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-reset-archived@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("archived-reset@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, accountStatus: "archived", createdAt: new Date() }, "");
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), { isConfigured: () => true, sendActivation: async () => undefined }, "https://hogaria.test");
    await expect(useCases.resetAccess(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" }))
      .rejects.toThrow("activa");
  });

  it("invites a professional through the same one-time activation flow", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin2@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const professional = await users.save({ id: 0, email: Email.of("pro@hogaria.test"), nombre: "Profesional", rol: "profesional", profesion: "electricista", activo: false, accountStatus: "pending_activation", createdAt: new Date() }, "");
    configureActivationPasswordHasher(hasher.hash);
    let delivered = false, url = "";
    const email = { isConfigured: () => true, sendActivation: async (input: {activationUrl: string}) => { delivered = true; url=input.activationUrl; } };
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), email, "https://hogaria.test");
    await useCases.invite(admin.id, professional.id, { ip: "127.0.0.1", userAgent: "vitest" });
    expect(delivered).toBe(true);
    const token = new URLSearchParams(url.split("?")[1]).get("token")!;
    const previousSessionVersion = (await users.findById(professional.id))?.sessionVersion ?? 0;
    await useCases.activate(token, "ClaveSegura2026");
    expect((await users.verifyPassword(professional.email.value,"ClaveSegura2026"))?.id).toBe(professional.id);
    expect((await users.findById(professional.id))?.sessionVersion).toBe(previousSessionVersion + 1);
    await expect(useCases.activate(token,"OtraClaveSegura2026")).rejects.toThrow();
  });

  it("reuses the current invitation without sending another email", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin3@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("resend@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, createdAt: new Date() }, "");
    const tokens = new InMemoryActivationTokenRepository(users);
    let firstUrl = "";
    let attempts = 0;
    const email = {
      isConfigured: () => true,
      sendActivation: async (input: { activationUrl: string }) => {
        attempts += 1;
        if (attempts === 1) firstUrl = input.activationUrl;
        else throw new Error("a second email must never be attempted");
      },
    };
    configureActivationPasswordHasher(hasher.hash);
    const useCases = new AccountActivationUseCases(users, tokens, email, "https://hogaria.test");
    await useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" });
    await expect(useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" })).resolves.toMatchObject({ sent: false, status: "existing_or_in_progress" });
    expect(attempts).toBe(1);

    const firstToken = new URLSearchParams(firstUrl.split("?")[1]).get("token")!;
    await expect(useCases.activate(firstToken, "ClaveSegura2026")).resolves.toBeUndefined();
  });

  it("keeps a queued activation link valid after an ambiguous delivery failure", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin4@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("promotion@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, createdAt: new Date() }, "");
    const tokens = new InMemoryActivationTokenRepository(users);
    let deliveredUrl = "";
    let attempts = 0;
    const email = {
      isConfigured: () => true,
      sendActivation: async (input: { activationUrl: string }) => {
        attempts++;
        deliveredUrl = input.activationUrl;
        if (attempts === 1) throw new Error("provider timeout");
      },
    };
    configureActivationPasswordHasher(hasher.hash);
    const useCases = new AccountActivationUseCases(users, tokens, email, "https://hogaria.test");

    await expect(useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" })).resolves.toMatchObject({ sent: false, status: "queued", email: client.email.value });
    expect(attempts).toBe(1);
    const deliveredToken = new URLSearchParams(deliveredUrl.split("?")[1]).get("token")!;
    await expect(useCases.activate(deliveredToken, "ClaveSegura2026")).resolves.toBeUndefined();
  });

  it("allows a new one-time link after the previous invitation expires", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-expiry@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("expired@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, createdAt: new Date() }, "");
    const tokens = new InMemoryActivationTokenRepository(users);
    let deliveries = 0;
    const email = { isConfigured: () => true, sendActivation: async () => { deliveries += 1; } };
    const useCases = new AccountActivationUseCases(users, tokens, email, "https://hogaria.test", 20);

    await useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" });
    await new Promise(resolve => setTimeout(resolve, 30));
    await expect(useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" })).resolves.toBeDefined();
    expect(deliveries).toBe(2);
  });

  it("serializes concurrent invitations and sends exactly one email", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-race@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("race@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, createdAt: new Date() }, "");
    let deliveries = 0;
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), { isConfigured: () => true, sendActivation: async () => { deliveries += 1; } }, "https://hogaria.test");

    const results = await Promise.all([
      useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" }),
      useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" }),
    ]);

    expect(deliveries).toBe(1);
    expect(results.map(result => result.sent).sort()).toEqual([false, true]);
  });

  it("moves an archived account to pending activation when reactivation is delivered", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-reactivate@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("archived@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, accountStatus: "archived", createdAt: new Date() }, "");
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), { isConfigured: () => true, sendActivation: async () => undefined }, "https://hogaria.test");

    await useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" });
    await expect(users.findById(client.id)).resolves.toMatchObject({ activo: false, accountStatus: "pending_activation" });
  });

  it("keeps the winning link and pending state during concurrent reactivation", async () => {
    configureActivationPasswordHasher(hasher.hash);
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-archived-race@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("archived-race@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, accountStatus: "archived", createdAt: new Date() }, "");
    let deliveredUrl = "";
    let deliveries = 0;
    const useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), { isConfigured: () => true, sendActivation: async ({ activationUrl }) => { deliveries += 1; deliveredUrl = activationUrl; } }, "https://hogaria.test");

    const results = await Promise.all([
      useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" }),
      useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" }),
    ]);

    expect(deliveries).toBe(1);
    expect(results.map(result => result.sent).sort()).toEqual([false, true]);
    await expect(users.findById(client.id)).resolves.toMatchObject({ activo: false, accountStatus: "pending_activation" });
    const token = new URLSearchParams(deliveredUrl.split("?")[1]).get("token")!;
    await expect(useCases.activate(token, "ClaveSegura2026")).resolves.toBeUndefined();
  });

  it("never overwrites an activation completed immediately after email delivery", async () => {
    configureActivationPasswordHasher(hasher.hash);
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("admin-fast@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash:admin");
    const client = await users.save({ id: 0, email: Email.of("fast@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, accountStatus: "archived", createdAt: new Date() }, "");
    let useCases!: AccountActivationUseCases;
    useCases = new AccountActivationUseCases(users, new InMemoryActivationTokenRepository(users), {
      isConfigured: () => true,
      sendActivation: async ({ activationUrl }) => {
        const token = new URLSearchParams(activationUrl.split("?")[1]).get("token")!;
        await useCases.activate(token, "ClaveSegura2026");
      },
    }, "https://hogaria.test");

    await useCases.invite(admin.id, client.id, { ip: "127.0.0.1", userAgent: "vitest" });
    await expect(users.findById(client.id)).resolves.toMatchObject({ activo: true, accountStatus: "active" });
  });

  it("keeps the winner of two interleaved promotions and consumes every sibling link", async () => {
    const users = new InMemoryUserRepository(hasher);
    const client = await users.save({ id: 0, email: Email.of("concurrent@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: false, createdAt: new Date() }, "");
    const tokens = new InMemoryActivationTokenRepository(users);
    await tokens.stage({ userId: client.id, tokenHash: "first", expiresAt: new Date(Date.now() + 60_000), usedAt: null });
    await tokens.stage({ userId: client.id, tokenHash: "second", expiresAt: new Date(Date.now() + 60_000), usedAt: null });

    await tokens.promote(client.id, "second");
    await tokens.promote(client.id, "first");
    expect(await tokens.findValid("first", new Date())).toBeNull();
    expect(await tokens.findValid("second", new Date())).not.toBeNull();

    await tokens.stage({ userId: client.id, tokenHash: "sibling", expiresAt: new Date(Date.now() + 60_000), usedAt: null });
    await tokens.complete("second", "hash:new");
    expect(await tokens.findValid("sibling", new Date())).toBeNull();
  });
});
