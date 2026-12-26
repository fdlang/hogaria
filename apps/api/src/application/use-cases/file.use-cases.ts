/**
 * File use cases — project documents and images.
 *
 * Production notes:
 *   - Private binary storage is accessed through IFileStorage;
 *     this use case validates content, persists metadata and enforces access.
 *   - File signatures are checked here, before storage.
 *   - Sensitive files (contracts, invoices) are role-gated at read time.
 */

import { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { privateUploadSizeError } from "@reformapro/domain";
import { IEventEmitter } from "@reformapro/domain/events";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@reformapro/domain/errors";
import { PermissionPolicy, Profesion } from "@reformapro/domain/services";
import type { UserRole } from "@reformapro/domain/entities";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream, type PDFObject } from "pdf-lib";
import { ClientContext } from "./auth.use-cases.js";
import { createHash } from "node:crypto";

export interface ProjectFile {
  id: number;
  projectId: number;
  uploadedBy: number;
  nombre: string;
  tipo: string;        // mime
  tamaño: number;      // bytes
  storageKey: string;  // S3 key
  sensitive: boolean;
  classification?: "publico" | "tecnico" | "contrato" | "factura" | "reservado";
  contentSha256?: string;
  deleting?: boolean;
  uploadedAt: Date;
}

export interface IFileRepository {
  save(f: Omit<ProjectFile, "id">): Promise<ProjectFile>;
  findById(id: number): Promise<ProjectFile | null>;
  findByProject(projectId: number): Promise<ProjectFile[]>;
  findByStorageKey(storageKey: string): Promise<ProjectFile | null>;
  findDeleting(limit: number): Promise<ProjectFile[]>;
  isFinanciallyLinked?(id: number): Promise<boolean>;
  markDeleting(id: number): Promise<void>;
  delete(id: number): Promise<void>;
}

export interface IBlobCleanupQueue {
  stage(storageKey: string): Promise<void>;
  find(limit: number): Promise<Array<{ storageKey: string }>>;
  remove(storageKey: string): Promise<void>;
  fail(storageKey: string, reason: string): Promise<void>;
}

export async function compensateFailedUpload(storage: IFileStorage, key: string, cause: unknown, queue: IBlobCleanupQueue): Promise<never> {
  let cleanupError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await storage.delete(key);
      await queue.remove(key);
      throw cause;
    }
    catch (error) {
      if (error === cause) throw error;
      cleanupError = error;
    }
  }
  throw new AggregateError([cause, cleanupError], "No se pudo guardar el archivo ni completar la limpieza del almacenamiento");
}

export interface IFileStorage {
  put(input: { key: string; scope: "projects" | "professionals"; ownerId: number; filename: string; contentType: string; bytes: Uint8Array }): Promise<{ key: string }>;
  delete(key: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  open?(key: string): Promise<ReadableStream<Uint8Array>>;
}

export function createStorageKey(scope: "projects" | "professionals", ownerId: number, filename: string): string {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${scope}/${ownerId}/${crypto.randomUUID()}-${safeFilename}`;
}

const ALLOWED_MIMES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "application/pdf",
]);

export class UploadFileUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly files: IFileRepository,
    private readonly storage: IFileStorage,
    private readonly events: IEventEmitter,
    private readonly cleanupQueue: IBlobCleanupQueue,
  ) {}

  async execute(cmd: {
    actorId: number; projectId: number;
    nombre: string; tipo: string; tamaño: number;
    sensitive: boolean; contenidoBase64: string; classification?: string; ctx: ClientContext;
  }): Promise<ProjectFile> {
    const actor   = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) {
      if (actor.rol === "admin") throw new ValidationError("La obra archivada es de solo lectura");
      throw new NotFoundError("Proyecto");
    }
    if(typeof cmd.sensitive!=="boolean")throw new ValidationError("Indica la privacidad del documento");
    let classification=cmd.classification??(cmd.sensitive?"reservado":"publico");
    if(!["publico","tecnico","contrato","factura","reservado"].includes(classification))throw new ValidationError("Clasificación de documento no válida");

    // Authorization:
    //   - Admin: always
    //   - Cliente: must own the project
    //   - Profesional: must be assigned AND their profession must allow technical documents
    if (actor.rol === "cliente" && project.clienteId !== actor.id) throw new ForbiddenError();
    if (actor.rol === "cliente") {
      if (cmd.sensitive || classification !== "publico") throw new ForbiddenError("Los clientes solo pueden compartir documentos públicos de su obra");
    }
    if (actor.rol === "profesional") {
      const assignment = project.profesionalesAsignados.find(a => a.userId === actor.id);
      if (!assignment) throw new ForbiddenError();
      if (!PermissionPolicy.PROFESSIONAL_ACCESS[assignment.profesion as Profesion]?.uploadTechnicalDocuments) {
        throw new ForbiddenError("Tu profesión no permite subir archivos");
      }
      // Profesionales NEVER upload sensitive files (contracts/invoices/plans)
      if (cmd.sensitive) throw new ForbiddenError("Los profesionales no pueden subir archivos sensibles");
      // Worker uploads are operational evidence, never customer-facing financial
      // or contractual documents. The server assigns the classification instead
      // of trusting the browser-provided value.
      classification = "tecnico";
    }
    if (actor.rol === "admin") {
      const sensitiveClassification = ["contrato","factura","reservado"].includes(classification);
      if (sensitiveClassification !== cmd.sensitive) throw new ValidationError("La clasificación y privacidad no coinciden");
    }

    // Metadata alone is never accepted: persist exactly the bytes selected in the browser.
    const bytes = await validateUploadedFile(cmd.contenidoBase64, cmd.nombre, cmd.tipo, cmd.tamaño);
    const contentSha256 = createHash("sha256").update(bytes).digest("hex");
    const storageKey = createStorageKey("projects", cmd.projectId, cmd.nombre.trim());
    await this.cleanupQueue.stage(storageKey);
    let stored: { key: string };
    try {
      stored = await this.storage.put({ key: storageKey, scope: "projects", ownerId: cmd.projectId, filename: cmd.nombre.trim(), contentType: cmd.tipo, bytes });
    } catch (error) {
      await Promise.resolve(this.cleanupQueue.fail(storageKey, error instanceof Error ? error.message : "Error de carga")).catch(() => undefined);
      throw error;
    }
    let saved: ProjectFile;
    try {
      saved = await this.files.save({
      projectId: cmd.projectId,
      uploadedBy: actor.id,
      nombre: cmd.nombre.trim(),
      tipo: cmd.tipo,
      tamaño: bytes.byteLength,
      storageKey: stored.key,
      sensitive: cmd.sensitive,
      classification: classification as ProjectFile["classification"] & string,
      contentSha256,
      uploadedAt: new Date(),
      });
    } catch (error) {
      return compensateFailedUpload(this.storage, stored.key, error, this.cleanupQueue);
    }
    await Promise.resolve(this.cleanupQueue.remove(stored.key)).catch(() => undefined);

    await this.events.emit({
      type: "FileUploaded", eventId: crypto.randomUUID(), occurredAt: new Date(),
      actorId: actor.id, actorName: actor.nombre,
      ip: cmd.ctx.ip, userAgent: cmd.ctx.userAgent,
      fileId: saved.id, projectId: cmd.projectId, sensitive: cmd.sensitive,
    });
    return saved;
  }
}

export class DeleteFileUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly files: IFileRepository,
    private readonly storage: IFileStorage,
  ) {}

  async execute(cmd: { actorId: number; fileId: number }): Promise<void> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const file  = await this.files.findById(cmd.fileId);
    if (!file) throw new NotFoundError("Archivo");

    // Only admin can delete sensitive files; users can delete their own uploads
    const project = await this.projects.findById(file.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (!PermissionPolicy.can(actor, "project.read", { project })) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada y su documentación forma parte del histórico");
    if (this.files.isFinanciallyLinked && await this.files.isFinanciallyLinked(file.id)) throw new ConflictError("El archivo forma parte del histórico económico y no puede eliminarse");
    if (file.sensitive && actor.rol !== "admin") throw new ForbiddenError();
    if (!file.sensitive && actor.rol !== "admin" && file.uploadedBy !== actor.id) throw new ForbiddenError();

    await this.files.markDeleting(file.id);
    await this.storage.delete(file.storageKey);
    await this.files.delete(file.id);
  }
}

export class ListFilesUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly files: IFileRepository,
  ) {}
  async execute(cmd: { actorId: number; projectId: number }): Promise<ProjectFile[]> {
    const actor   = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");

    // Enforce project read permission first
    if (!PermissionPolicy.can(actor, "project.read", { project })) throw new NotFoundError("Proyecto");

    const all = await this.files.findByProject(cmd.projectId);

    return all.filter(file => !file.deleting && canReadFile(file, actor.rol));
  }
}

export class DownloadFileUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly files: IFileRepository,
    private readonly storage: IFileStorage,
  ) {}
  private async authorize(cmd: { actorId: number; fileId: number }) {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const file = await this.files.findById(cmd.fileId);
    if (!file || file.deleting) throw new NotFoundError("Archivo");
    const project = await this.projects.findById(file.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (!PermissionPolicy.can(actor, "project.read", { project })) throw new NotFoundError("Archivo");
    if (!canReadFile(file,actor.rol)) throw new NotFoundError("Archivo");
    return file;
  }

  async execute(cmd: { actorId: number; fileId: number }) {
    const file = await this.authorize(cmd);
    return { file, bytes: await this.storage.get(file.storageKey) };
  }

  async open(cmd: { actorId: number; fileId: number }) {
    const file = await this.authorize(cmd);
    const body = this.storage.open ? await this.storage.open(file.storageKey) : await this.storage.get(file.storageKey);
    return { file, body };
  }
}

function canReadFile(file:ProjectFile,role:UserRole):boolean {
  if(role==="admin")return true;
  // Historical records without an explicit classification fail closed. An
  // administrator must classify them before sharing them with another role.
  const classification=file.classification??"reservado";
  if(role==="profesional")return classification==="publico"||classification==="tecnico";
  if(role==="cliente")return classification!=="reservado";
  return false;
}
function decodeBase64(value: string): Uint8Array {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new ValidationError("Contenido de archivo inválido", "contenidoBase64");
  }
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function startsWith(bytes: Uint8Array, signature: number[]) {
  return bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte);
}

const ACTIVE_PDF_NAMES = new Set([
  "JavaScript", "JS", "OpenAction", "AA", "Launch", "EmbeddedFile", "EmbeddedFiles",
  "RichMedia", "SubmitForm", "ImportData", "FileAttachment", "GoToE", "Rendition", "Movie", "Sound",
]);

async function assertPassivePdf(bytes: Uint8Array) {
  let document: PDFDocument;
  try {
    document = await PDFDocument.load(bytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
  } catch {
    throw new ValidationError("El PDF está dañado, cifrado o no se puede inspeccionar", "contenidoBase64");
  }

  const visited = new Set<PDFObject>();
  const inspect = (object: PDFObject | undefined): void => {
    if (!object || visited.has(object)) return;
    visited.add(object);
    if (object instanceof PDFRef) {
      inspect(document.context.lookup(object));
      return;
    }
    if (object instanceof PDFName) {
      if (ACTIVE_PDF_NAMES.has(object.decodeText())) throw new ValidationError("El PDF contiene contenido activo no permitido", "contenidoBase64");
      return;
    }
    if (object instanceof PDFStream) {
      inspect(object.dict);
      return;
    }
    if (object instanceof PDFDict) {
      for (const [key, value] of object.entries()) {
        inspect(key);
        inspect(value);
      }
      return;
    }
    if (object instanceof PDFArray) {
      for (let index = 0; index < object.size(); index += 1) inspect(object.get(index));
    }
  };
  inspect(document.catalog);
  for (const [, object] of document.context.enumerateIndirectObjects()) inspect(object);
}

/** MIME is client-controlled, so verify the bytes before storage. */
export async function assertFileSignature(bytes: Uint8Array, mime: string) {
  const valid = (() => {
    switch (mime) {
      case "image/jpeg": return startsWith(bytes, [0xff, 0xd8, 0xff]);
      case "image/png": return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      case "image/gif": return startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
      case "image/webp": return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
      case "application/pdf": return startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
      default: return false;
    }
  })();
  if (!valid) throw new ValidationError("El contenido no coincide con el tipo de archivo declarado", "contenidoBase64");
  if (mime === "application/pdf") await assertPassivePdf(bytes);
}

export async function validateUploadedFile(contentBase64: string, filename: string, mime: string, declaredSize: number): Promise<Uint8Array> {
  if (typeof filename !== "string" || !filename.trim() || filename.length > 255) throw new ValidationError("Nombre de archivo obligatorio");
  const declaredSizeError = privateUploadSizeError(declaredSize);
  if (declaredSizeError) throw new ValidationError(declaredSizeError, "tamaño");
  if (!ALLOWED_MIMES.has(mime)) throw new ValidationError(`Tipo de archivo no permitido: ${mime}`);
  const bytes = decodeBase64(contentBase64);
  const actualSizeError = privateUploadSizeError(bytes.byteLength);
  if (actualSizeError) throw new ValidationError(actualSizeError, "contenidoBase64");
  if (bytes.byteLength !== declaredSize) throw new ValidationError("El tamaño declarado no coincide con el archivo");
  await assertFileSignature(bytes, mime);
  return bytes;
}
