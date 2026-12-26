import { ABUSE_LIMITS, EXPENSE_UPLOAD_MIME_TYPES, privateUploadSizeError } from "@reformapro/domain";
import { ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "@reformapro/domain/errors";
import type { IEventEmitter } from "@reformapro/domain/events";
import type { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { createHash, randomUUID } from "node:crypto";
import type { ClientContext } from "./auth.use-cases.js";
import { assertFileSignature, type IBlobCleanupQueue, type ProjectFile } from "./file.use-cases.js";
import type { ICooldownGate } from "./solicitud.use-cases.js";

type UploadMetadata = { name: string; mime: string; size: number };
type UploadActor = { actorId: number; projectId: number };
type DirectExpenseStorage = {
  issueUploadToken(key: string, mime: string, size: number, expiresAt: number): Promise<string>;
  get(key: string, maximumBytes: number): Promise<Uint8Array>;
};

const SESSION_MS = 10 * 60_000;
const allowedTypes = new Set<string>(EXPENSE_UPLOAD_MIME_TYPES);
const uploadKeyPattern = /^expense-uploads\/(\d+)\/(\d+)\/(\d{13})\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function validateMetadata(input: UploadMetadata) {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 255) throw new ValidationError("Nombre de archivo obligatorio");
  if (!allowedTypes.has(input.mime)) throw new ValidationError("Formato de justificante no compatible");
  const sizeError = privateUploadSizeError(input.size, "expense");
  if (sizeError) throw new ValidationError(sizeError);
}

export class ExpenseUploadUseCases {
  constructor(
    private readonly users: Pick<IUserRepository, "findById">,
    private readonly projects: Pick<IProjectRepository, "findById">,
    private readonly files: {
      findByStorageKey(key: string): Promise<ProjectFile | null>;
      saveDirectExpense(file: Omit<ProjectFile, "id">): Promise<{ file: ProjectFile; created: boolean }>;
    },
    private readonly storage: DirectExpenseStorage,
    private readonly cleanup: Pick<IBlobCleanupQueue, "stage" | "remove">,
    private readonly gate: ICooldownGate,
    private readonly events: IEventEmitter,
    private readonly now = Date.now,
  ) {}

  private async authorize({ actorId, projectId }: UploadActor) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo || actor.rol !== "admin") throw new ForbiddenError();
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ValidationError("La obra archivada es de solo lectura");
    return actor;
  }

  async start(input: UploadActor & UploadMetadata) {
    await this.authorize(input);
    validateMetadata(input);
    const { limit, windowMs } = ABUSE_LIMITS.expenseUpload;
    if (!await this.gate.check(`expense-upload:${input.actorId}`, limit, windowMs)) throw new RateLimitError();
    const expiresAt = this.now() + SESSION_MS;
    const key = `expense-uploads/${input.projectId}/${input.actorId}/${expiresAt}/${randomUUID()}`;
    // The existing queue considers staged objects after 30 minutes, past the upload window.
    await this.cleanup.stage(key);
    return { key, token: await this.storage.issueUploadToken(key, input.mime, input.size, expiresAt) };
  }

  async finish(input: UploadActor & UploadMetadata & { key: string; ctx: ClientContext }) {
    const actor = await this.authorize(input);
    validateMetadata(input);
    const match = typeof input.key === "string" ? uploadKeyPattern.exec(input.key) : null;
    if (!match || match[1] !== String(input.projectId) || match[2] !== String(actor.id)) throw new ForbiddenError();
    const existing = await this.files.findByStorageKey(input.key);
    if (existing) {
      if (existing.deleting) throw new NotFoundError("Archivo");
      return existing;
    }
    if (Number(match[3]) <= this.now()) throw new ValidationError("La autorización de carga ha caducado. Vuelve a seleccionar el archivo.");
    const bytes = await this.storage.get(input.key, input.size);
    if (bytes.byteLength !== input.size) throw new ValidationError("El tamaño declarado no coincide con el archivo");
    await assertFileSignature(bytes, input.mime);
    const result = await this.files.saveDirectExpense({
      projectId: input.projectId,
      uploadedBy: actor.id,
      nombre: input.name.trim(),
      tipo: input.mime,
      tamaño: input.size,
      storageKey: input.key,
      sensitive: true,
      classification: "reservado",
      contentSha256: createHash("sha256").update(bytes).digest("hex"),
      uploadedAt: new Date(this.now()),
    });
    await this.cleanup.remove(input.key).catch(() => undefined);
    if (result.created) {
      await this.events.emit({
        type: "FileUploaded", eventId: randomUUID(), occurredAt: result.file.uploadedAt,
        actorId: actor.id, actorName: actor.nombre, ip: input.ctx.ip, userAgent: input.ctx.userAgent,
        fileId: result.file.id, projectId: input.projectId, sensitive: true,
      });
    }
    return result.file;
  }
}
