import { describe, expect, it, vi } from "vitest";
import { VercelBlobFileStorage } from "./vercelBlobFileStorage.js";

describe("VercelBlobFileStorage", () => {
  it("aborta una carga que supera el tiempo máximo", async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    const sdk = {
      put: vi.fn((_key, _body, options) => {
        requestSignal = options.abortSignal;
        return new Promise(() => undefined);
      }),
      delete: vi.fn(),
      get: vi.fn(),
    };
    const storage = new VercelBlobFileStorage("token", 1_000, sdk as never);

    const upload = storage.put({ key: "projects/7/file.pdf", scope: "projects", ownerId: 7, filename: "file.pdf", contentType: "application/pdf", bytes: new Uint8Array([1]) });
    const rejection = expect(upload).rejects.toMatchObject({ message: expect.stringContaining("tardado demasiado") });
    await vi.advanceTimersByTimeAsync(1_001);

    await rejection;
    expect(requestSignal?.aborted).toBe(true);
    vi.useRealTimers();
  });

  it("aplica el timeout también durante la lectura del stream privado", async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({ start() { /* Deliberately never closes. */ } });
    const sdk = {
      put: vi.fn(),
      delete: vi.fn(),
      get: vi.fn().mockResolvedValue({ statusCode: 200, stream }),
    };
    const storage = new VercelBlobFileStorage("token", 1_000, sdk as never);

    const download = storage.get("projects/7/file.pdf");
    const rejection = expect(download).rejects.toMatchObject({ message: expect.stringContaining("tardado demasiado") });
    await vi.advanceTimersByTimeAsync(1_001);

    await rejection;
    vi.useRealTimers();
  });
});
