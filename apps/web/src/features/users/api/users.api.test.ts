import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "@/shared/lib/api-client";
import { UsersApi } from "./users.api";

const validPage = {
  items: [{ id: 1, email: "cliente@hogaria.test", nombre: "Cliente", rol: "cliente", profesion: null, telefono: null, activo: true, accountStatus: "active", createdAt: "2026-12-12T10:00:00.000Z" }],
  total: 1, page: 1, limit: 20, pages: 1,
};

describe("UsersApi", () => {
  it("validates paginated user responses", async () => {
    const http = { get: vi.fn().mockResolvedValue(validPage) } as unknown as ApiClient;
    await expect(new UsersApi(http).page({ page: 1 })).resolves.toEqual(validPage);
  });

  it("rejects malformed paginated user responses", async () => {
    const http = { get: vi.fn().mockResolvedValue({ ...validPage, items: [{ id: "1" }] }) } as unknown as ApiClient;
    await expect(new UsersApi(http).page({ page: 1 })).rejects.toMatchObject({ name: "ApiContractError", code: "INVALID_RESPONSE" });
  });

  it("forwards cancellation to user searches", async () => {
    const get = vi.fn().mockResolvedValue(validPage);
    const http = { get } as unknown as ApiClient;
    const signal = new AbortController().signal;

    await new UsersApi(http).page({ page: 1, search: "ana", role: "cliente", status: "active" }, signal);

    expect(get).toHaveBeenCalledWith(expect.stringContaining("search=ana"), signal);
  });

  it("validates create and update responses", async () => {
    const user = validPage.items[0];
    const http = {
      post: vi.fn().mockResolvedValue({ user, invitationSent: true }),
      patch: vi.fn().mockResolvedValue(user),
    } as unknown as ApiClient;
    const api = new UsersApi(http);

    await expect(api.create({ email: user.email, nombre: user.nombre, rol: "cliente" })).resolves.toEqual({ user, invitationSent: true });
    await expect(api.update(user.id, { nombre: "Cliente" })).resolves.toEqual(user);
  });
});
