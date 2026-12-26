import { describe, expect, it, vi } from "vitest";
import { getPayloadFromClientToken } from "@vercel/blob/client";
import { VercelBlobFileStorage } from "./vercelBlobFileStorage.js";

describe("VercelBlobFileStorage", () => {
  it("emits a Blob token limited to the exact path, MIME, size and expiry", async () => {
    const storage = new VercelBlobFileStorage("vercel_blob_rw_test_fake-for-unit-tests");
    const pathname = "expense-uploads/7/1/test";
    const validUntil = Date.now() + 60_000;
    const token = await storage.issueUploadToken(pathname, "image/jpeg", 5_000_000, validUntil);
    expect(getPayloadFromClientToken(token)).toMatchObject({
      pathname, allowedContentTypes: ["image/jpeg"], maximumSizeInBytes: 5_000_000,
      validUntil, allowOverwrite: false, addRandomSuffix: false,
    });
  });

  it("opens a private 5 MB blob as a stream for download", async () => {
    const bytes = new Uint8Array(5_000_000);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes); controller.close(); },
    });
    const sdk = { get: vi.fn().mockResolvedValue({ statusCode: 200, stream }) };
    const storage = new VercelBlobFileStorage("token", 1_000, sdk as never);
    const download = await storage.open("expense-uploads/7/1/test");
    expect(download).toBe(stream);
    expect(sdk.get).toHaveBeenCalledWith("expense-uploads/7/1/test", expect.objectContaining({ access: "private" }));
    expect((await new Response(download).arrayBuffer()).byteLength).toBe(5_000_000);
  });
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
