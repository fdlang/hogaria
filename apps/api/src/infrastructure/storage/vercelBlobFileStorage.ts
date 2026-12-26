import { del, get, put } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import { ValidationError } from "@reformapro/domain/errors";
import type { IFileStorage } from "../../application/use-cases/file.use-cases.js";

type BlobSdk = { put: typeof put; delete: typeof del; get: typeof get };

const configuredTimeout = (value = process.env.BLOB_OPERATION_TIMEOUT_MS): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1_000 && parsed <= 60_000 ? parsed : 15_000;
};

/** Private object storage for project documents. Blob URLs are never exposed in DTOs. */
export class VercelBlobFileStorage implements IFileStorage {
  constructor(
    private readonly token = process.env.BLOB_READ_WRITE_TOKEN,
    private readonly timeoutMs = configuredTimeout(),
    private readonly sdk: BlobSdk = { put, delete: del, get },
  ) {}

  private async withTimeout<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ValidationError("El almacenamiento de documentos ha tardado demasiado. Inténtalo de nuevo."));
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([operation(controller.signal), timeout]);
    } catch (error) {
      if (controller.signal.aborted) throw new ValidationError("El almacenamiento de documentos ha tardado demasiado. Inténtalo de nuevo.");
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async put(input: { key: string; scope: "projects" | "professionals"; ownerId: number; filename: string; contentType: string; bytes: Uint8Array }): Promise<{ key: string }> {
    const token = this.token;
    if (!token) throw new ValidationError("El almacenamiento de documentos no está configurado");
    const result = await this.withTimeout(signal => this.sdk.put(input.key, Buffer.from(input.bytes), {
      access: "private",
      addRandomSuffix: false,
      contentType: input.contentType,
      token,
      abortSignal: signal,
    }));
    return { key: result.pathname };
  }

  async delete(key: string): Promise<void> {
    const token = this.token;
    if (!token) throw new ValidationError("El almacenamiento de documentos no está configurado");
    await this.withTimeout(signal => this.sdk.delete(key, { token, abortSignal: signal }));
  }

  async issueUploadToken(key: string, mime: string, size: number, expiresAt: number): Promise<string> {
    const token = this.token;
    if (!token) throw new ValidationError("El almacenamiento de documentos no está configurado");
    return generateClientTokenFromReadWriteToken({
      token, pathname: key, allowedContentTypes: [mime], maximumSizeInBytes: size,
      validUntil: expiresAt, allowOverwrite: false, addRandomSuffix: false,
    });
  }

  async open(key: string): Promise<ReadableStream<Uint8Array>> {
    const token = this.token;
    if (!token) throw new ValidationError("El almacenamiento de documentos no está configurado");
    const result = await this.withTimeout(signal => this.sdk.get(key, { access: "private", token, abortSignal: signal }));
    if (!result || result.statusCode !== 200 || !result.stream) throw new ValidationError("No se pudo recuperar el documento");
    return result.stream;
  }

  async get(key: string, maximumBytes?: number): Promise<Uint8Array> {
    const token = this.token;
    if (!token) throw new ValidationError("El almacenamiento de documentos no está configurado");
    return this.withTimeout(async signal => {
      const result = await this.sdk.get(key, { access: "private", token, abortSignal: signal });
      if (!result || result.statusCode !== 200 || !result.stream) throw new ValidationError("No se pudo recuperar el documento");
      if (maximumBytes !== undefined && result.blob.size !== maximumBytes) {
        await result.stream.cancel();
        throw new ValidationError("El tamaño declarado no coincide con el archivo");
      }
      return new Uint8Array(await new Response(result.stream).arrayBuffer());
    });
  }
}
