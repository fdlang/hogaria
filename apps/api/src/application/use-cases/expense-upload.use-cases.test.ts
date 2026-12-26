import { describe, expect, it, vi } from "vitest";
import { EXPENSE_UPLOAD_MAX_BYTES } from "@reformapro/domain";
import { ExpenseUploadUseCases } from "./expense-upload.use-cases.js";
import type { ProjectFile } from "./file.use-cases.js";

const now = 1_798_300_000_000;
const metadata = { actorId: 7, projectId: 2, name: "ticket.jpg", mime: "image/jpeg", size: EXPENSE_UPLOAD_MAX_BYTES };
const ctx = { ip: "127.0.0.1", userAgent: "test" };

function setup() {
  const signedFile = new Uint8Array(EXPENSE_UPLOAD_MAX_BYTES);
  signedFile.set([0xff, 0xd8, 0xff]);
  const users = { findById: vi.fn(async (id: number) => ({ id, rol: id === 8 ? "cliente" : "admin", activo: true, nombre: "Test" }) as never) };
  const projects = { findById: vi.fn(async () => ({ archivedAt: null }) as never) };
  let saved: ProjectFile | null = null;
  const files = {
    findByStorageKey: vi.fn(async () => saved),
    saveDirectExpense: vi.fn(async (data: Omit<ProjectFile, "id">) => {
      if (saved) return { file: saved, created: false };
      saved = { ...data, id: 12 };
      return { file: saved, created: true };
    }),
  };
  const storage = { issueUploadToken: vi.fn(async () => "scoped-token"), get: vi.fn(async () => signedFile) };
  const cleanup = { stage: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) };
  const gate = { check: vi.fn(async () => true) };
  const events = { emit: vi.fn(async () => undefined) };
  let currentTime = now;
  const service = new ExpenseUploadUseCases(users, projects, files, storage, cleanup, gate, events, () => currentTime);
  return { service, projects, files, storage, cleanup, gate, events, setTime: (value: number) => { currentTime = value; } };
}

describe("private expense uploads", () => {
  it("stages cleanup before authorizing a 5 MB blob and accepts repeated confirmation once", async () => {
    const { service, storage, cleanup, files, events } = setup();
    const { key } = await service.start(metadata);
    expect(cleanup.stage).toHaveBeenCalledWith(key);
    expect(cleanup.stage.mock.invocationCallOrder[0]).toBeLessThan(storage.issueUploadToken.mock.invocationCallOrder[0]!);
    expect(storage.issueUploadToken).toHaveBeenCalledWith(key, metadata.mime, EXPENSE_UPLOAD_MAX_BYTES, now + 600_000);
    const results = await Promise.all([service.finish({ ...metadata, ctx, key }), service.finish({ ...metadata, ctx, key })]);
    expect(results[0]).toMatchObject({ id: 12, sensitive: true, classification: "reservado", tamaño: EXPENSE_UPLOAD_MAX_BYTES, contentSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(results[1]).toEqual(results[0]);
    await expect(service.finish({ ...metadata, ctx, key })).resolves.toEqual(results[0]);
    expect(files.saveDirectExpense).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized or unauthorized uploads and checks ownership and expiry again at confirmation", async () => {
    const { service, storage, cleanup, setTime } = setup();
    await expect(service.start({ ...metadata, size: EXPENSE_UPLOAD_MAX_BYTES + 1 })).rejects.toThrow("5.000.001");
    await expect(service.start({ ...metadata, actorId: 8 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(cleanup.stage).not.toHaveBeenCalled();
    const { key } = await service.start(metadata);
    await expect(service.finish({ ...metadata, actorId: 9, key, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.finish({ ...metadata, projectId: 3, key, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    setTime(now + 600_000);
    await expect(service.finish({ ...metadata, key, ctx })).rejects.toThrow("caducado");
    expect(storage.get).not.toHaveBeenCalled();
  });

  it("keeps unavailable or invalid blobs staged and refuses an archived project", async () => {
    const { service, storage, files, cleanup, projects } = setup();
    const { key } = await service.start({ ...metadata, size: 3 });
    const input = { ...metadata, key, ctx, size: 3 };
    storage.get.mockResolvedValueOnce(new Uint8Array(2)).mockResolvedValueOnce(new Uint8Array(3));
    await expect(service.finish(input)).rejects.toThrow("tamaño declarado");
    await expect(service.finish(input)).rejects.toThrow("contenido no coincide");
    projects.findById.mockResolvedValueOnce({ archivedAt: new Date() } as never);
    await expect(service.finish(input)).rejects.toThrow("archivada");
    expect(files.saveDirectExpense).not.toHaveBeenCalled();
    expect(cleanup.remove).not.toHaveBeenCalled();
  });
});
