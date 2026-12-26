/**
 * Audit / Solicitudes / Files HTTP controllers.
 * Grouped to keep the per-file overhead low — each is small.
 */

import { QueryAuditLogUseCase } from "../../application/use-cases/audit.use-cases.js";
import { ListSolicitudesUseCase, Solicitud, SubmitSolicitudUseCase, UpdateSolicitudStatusUseCase } from "../../application/use-cases/solicitud.use-cases.js";
import { DownloadFileUseCase, UploadFileUseCase, DeleteFileUseCase, ListFilesUseCase, ProjectFile } from "../../application/use-cases/file.use-cases.js";
import type { ExpenseUploadUseCases } from "../../application/use-cases/expense-upload.use-cases.js";
import { AuditEntry } from "@reformapro/domain/entities";
import { ValidationError } from "@reformapro/domain/errors";
import { toHttpError } from "./errorMiddleware.js";
import { HttpRequest, HttpResponse } from "./authController.js";
import { ProfessionalDocumentUseCases, type ProfessionalDocument } from "../../application/use-cases/professional-document.use-cases.js";
import { positiveId, validDate } from "./requestValidation.js";
import { offsetPageResponse, parseOffsetPagination, parsePagination, wantsPagination } from "./pagination.js";

// ─────────────────────────────────────────────────────────────
// Audit
// ─────────────────────────────────────────────────────────────
function toAuditDTO(e: AuditEntry) {
  return {
    id: e.id, action: e.action,
    userId: e.userId, userName: e.userName,
    details: e.details,
    timestamp: e.timestamp.toISOString(),
    ip: e.ip, userAgent: e.userAgent,
  };
}

export function auditController(deps: { query: QueryAuditLogUseCase }) {
  return {
    // GET /audit?page=0&limit=50&action=...&userId=...&from=...&to=...
    async query(req: HttpRequest & { actorId: number; query: Record<string, string> }): Promise<HttpResponse> {
      try {
        const pagination = parseOffsetPagination(req.query, { defaultLimit: 50, maxLimit: 200 });
        const result = await deps.query.execute({
          actorId: req.actorId,
          page:   pagination.index,
          limit:  pagination.limit,
          action: req.query.action ?? null,
          userId: req.query.userId ? positiveId(req.query.userId, "userId") : null,
          from:   validDate(req.query.from, "from"),
          to:     validDate(req.query.to, "to"),
        });
        return {
          status: 200,
          body: offsetPageResponse({
            items: result.items.map(toAuditDTO),
            total: result.total, page: result.page, limit: result.limit, pages: result.pages,
          }, pagination),
        };
      } catch (e) { return toHttpError(e); }
    },
  };
}

// ─────────────────────────────────────────────────────────────
// Solicitudes (public, rate-limited)
// ─────────────────────────────────────────────────────────────
function toSolicitudDTO(s: Solicitud) {
  return { ...s, fecha: s.fecha.toISOString() };
}

export function solicitudController(deps: { submit: SubmitSolicitudUseCase; list: ListSolicitudesUseCase; updateStatus: UpdateSolicitudStatusUseCase }) {
  const ctxOf = (req: HttpRequest) => ({ ip: req.ip, userAgent: req.headers["user-agent"] ?? "unknown" });

  return {
    // POST /solicitudes — public, rate-limited
    async submit(req: HttpRequest): Promise<HttpResponse> {
      try {
        const body = req.body as { nombre: string; email: string; telefono?: string; tipo: string; descripcion: string };
        const result = await deps.submit.execute({ ...body, ctx: ctxOf(req) });
        return { status: 201, body: result };
      } catch (e) { return toHttpError(e); }
    },

    // GET /solicitudes â€” admin only
    async list(req: HttpRequest & { actorId: number; query: { page?: string; limit?: string } }): Promise<HttpResponse> {
      try {
        if (wantsPagination(req.query)) {
          const page = await deps.list.executePage(req.actorId, parsePagination(req.query));
          return { status: 200, body: { ...page, items: page.items.map(toSolicitudDTO) } };
        }
        const solicitudes = await deps.list.execute(req.actorId);
        return { status: 200, body: solicitudes.map(toSolicitudDTO) };
      } catch (e) { return toHttpError(e); }
    },

    // POST /solicitudes/:id/contact — admin only
    async contact(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try {
        const solicitud = await deps.updateStatus.execute({ actorId: req.actorId, solicitudId: positiveId(req.params.id), estado: "contactado" });
        return { status: 200, body: toSolicitudDTO(solicitud) };
      } catch (e) { return toHttpError(e); }
    },

    // POST /solicitudes/:id/reject — admin only
    async reject(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try {
        const body = req.body as { reason?: string };
        const cmd = { actorId: req.actorId, solicitudId: positiveId(req.params.id), estado: "rechazado" as const, ...(body.reason ? { motivo: body.reason } : {}) };
        const solicitud = await deps.updateStatus.execute(cmd);
        return { status: 200, body: toSolicitudDTO(solicitud) };
      } catch (e) { return toHttpError(e); }
    },
  };
}

// ─────────────────────────────────────────────────────────────
// Files
// ─────────────────────────────────────────────────────────────
export function toFileDTO(f: ProjectFile) {
  return {
    id: f.id, projectId: f.projectId, uploadedBy: f.uploadedBy,
    nombre: f.nombre, tipo: f.tipo, tamaño: f.tamaño,
    sensitive: f.sensitive,
    classification: f.classification ?? "reservado",
    uploadedAt: f.uploadedAt.toISOString(),
  };
}

export function fileController(deps: {
  upload: UploadFileUseCase;
  delete: DeleteFileUseCase;
  list:   ListFilesUseCase;
  download: DownloadFileUseCase;
  expenseUpload: ExpenseUploadUseCases;
}) {
  const ctxOf = (req: HttpRequest) => ({ ip: req.ip, userAgent: req.headers["user-agent"] ?? "unknown" });

  return {
    async startExpenseUpload(req: HttpRequest & { actorId: number; params: { projectId: string } }): Promise<HttpResponse> {
      try {
        const { name, mime, size } = (req.body ?? {}) as { name: string; mime: string; size: number };
        const body = await deps.expenseUpload.start({ actorId: req.actorId, projectId: positiveId(req.params.projectId), name, mime, size });
        return { status: 201, body };
      } catch (e) { return toHttpError(e); }
    },
    async finishExpenseUpload(req: HttpRequest & { actorId: number; params: { projectId: string } }): Promise<HttpResponse> {
      try {
        const { key, name, mime, size } = (req.body ?? {}) as { key: string; name: string; mime: string; size: number };
        const file = await deps.expenseUpload.finish({ actorId: req.actorId, projectId: positiveId(req.params.projectId), key, name, mime, size, ctx: ctxOf(req) });
        return { status: 200, body: toFileDTO(file) };
      } catch (e) { return toHttpError(e); }
    },
    // POST /projects/:projectId/files — authenticated binary upload.
    async upload(req: HttpRequest & { actorId: number; params: { projectId: string } }): Promise<HttpResponse> {
      try {
        const body = (req.body ?? {}) as { nombre: string; tipo: string; tamaño: number; sensitive: boolean; contenidoBase64: string; classification?: string };
        const file = await deps.upload.execute({
          actorId: req.actorId,
          projectId: positiveId(req.params.projectId, "projectId"),
          ctx: ctxOf(req),
          nombre: body.nombre, tipo: body.tipo, tamaño: body.tamaño,
          sensitive: body.sensitive, contenidoBase64: body.contenidoBase64,
          ...(body.classification === undefined ? {} : { classification: body.classification }),
        });
        return { status: 201, body: toFileDTO(file) };
      } catch (e) { return toHttpError(e); }
    },

    // DELETE /files/:id
    async delete(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try {
        await deps.delete.execute({ actorId: req.actorId, fileId: positiveId(req.params.id) });
        return { status: 204, body: null };
      } catch (e) { return toHttpError(e); }
    },

    // GET /projects/:projectId/files
    async list(req: HttpRequest & { actorId: number; params: { projectId: string } }): Promise<HttpResponse> {
      try {
        const files = await deps.list.execute({
          actorId: req.actorId,
          projectId: positiveId(req.params.projectId, "projectId"),
        });
        return { status: 200, body: files.map(toFileDTO) };
      } catch (e) { return toHttpError(e); }
    },

    // GET /files/:id/download — authorized binary response from private storage.
    async download(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try {
        const { file, body } = await deps.download.open({ actorId: req.actorId, fileId: positiveId(req.params.id) });
        const filename = file.nombre.replace(/[^\x20-\x7e]|[\\"]/g, "_");
        const utf8Name = Buffer.from(file.nombre, "utf8").toString("utf8");
        const encodedName = encodeURIComponent(utf8Name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16)}`);
        return {
          status: 200, body,
          headers: {
            "Content-Type": file.tipo,
            ...(body instanceof Uint8Array ? { "Content-Length": String(body.byteLength) } : {}),
            "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodedName}`,
            "Cache-Control": "private, no-store",
          },
        };
      } catch (e) { return toHttpError(e); }
    },
  };
}

function toProfessionalDocumentDTO(document: ProfessionalDocument) {
  return {
    id: document.id, professionalId: document.professionalId, uploadedBy: document.uploadedBy,
    nombre: document.nombre, tipo: document.tipo, tamano: document.tamano,
    uploadedAt: document.uploadedAt.toISOString(),
  };
}

export function professionalDocumentController(documents: ProfessionalDocumentUseCases) {
  const idOf = (value: string) => {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) throw new ValidationError("Identificador no válido");
    return id;
  };
  return {
    async list(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try { return { status: 200, body: (await documents.list(req.actorId, idOf(req.params.id))).map(toProfessionalDocumentDTO) }; }
      catch (error) { return toHttpError(error); }
    },
    async upload(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try {
        const body = (req.body ?? {}) as { nombre?: unknown; tipo?: unknown; tamano?: unknown; contenidoBase64?: unknown };
        if (typeof body.nombre !== "string" || typeof body.tipo !== "string" || typeof body.tamano !== "number" || typeof body.contenidoBase64 !== "string") throw new ValidationError("Documento no válido");
        const document = await documents.upload({ actorId: req.actorId, professionalId: idOf(req.params.id), nombre: body.nombre, tipo: body.tipo, tamano: body.tamano, contenidoBase64: body.contenidoBase64 });
        return { status: 201, body: toProfessionalDocumentDTO(document) };
      } catch (error) { return toHttpError(error); }
    },
    async download(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try {
        const { document, bytes } = await documents.download(req.actorId, idOf(req.params.id));
        const filename = document.nombre.replace(/[\\"\r\n]/g, "_");
        return { status: 200, body: bytes, headers: { "Content-Type": document.tipo, "Content-Length": String(bytes.byteLength), "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store" } };
      } catch (error) { return toHttpError(error); }
    },
    async delete(req: HttpRequest & { actorId: number; params: { id: string } }): Promise<HttpResponse> {
      try { await documents.delete(req.actorId, idOf(req.params.id)); return { status: 204, body: null }; }
      catch (error) { return toHttpError(error); }
    },
  };
}
