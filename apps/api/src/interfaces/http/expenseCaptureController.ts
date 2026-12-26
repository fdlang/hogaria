import type { ExpenseCaptureUseCases } from "../../application/use-cases/expense-capture.use-cases.js";
import type { HttpRequest, HttpResponse } from "./authController.js";
import { toHttpError } from "./errorMiddleware.js";
import { ValidationError } from "@reformapro/domain/errors";
import { positiveId } from "./requestValidation.js";

type Request = HttpRequest & { actorId: number; query: Record<string, string>; params: Record<string, string> };

export function expenseCaptureController(useCases: ExpenseCaptureUseCases) {
  return {
    classificationHistory: async (request: Request): Promise<HttpResponse> => {
      try {
        const result = await useCases.classificationHistory(request.actorId, positiveId(request.params.projectId), request.params.id!, request.query.before);
        return { status: 200, headers: { "Cache-Control": "no-store" }, body: result };
      } catch (error) { return toHttpError(error); }
    },
    reclassify: async (request: Request): Promise<HttpResponse> => {
      try {
        if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Objeto JSON obligatorio");
        await useCases.reclassify(request.actorId, positiveId(request.params.projectId), request.params.id!, request.body as Record<string, unknown>);
        return { status: 204, headers: { "Cache-Control": "no-store" }, body: null };
      } catch (error) { return toHttpError(error); }
    },
    categories: async (request: Request): Promise<HttpResponse> => {
      try {
        return { status: 200, headers: { "Cache-Control": "no-store" }, body: await useCases.categories(request.actorId) };
      } catch (error) { return toHttpError(error); }
    },
    analysisAvailability: async (request: Request): Promise<HttpResponse> => {
      try {
        return { status: 200, headers: { "Cache-Control": "no-store" }, body: await useCases.analysisAvailability(request.actorId) };
      } catch (error) { return toHttpError(error); }
    },
    suggest: async (request: Request): Promise<HttpResponse> => {
      try {
        if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Objeto JSON obligatorio");
        const result = await useCases.suggest(request.actorId, positiveId(request.params.projectId), request.params.id!, request.body as Record<string, unknown>);
        return { status: 200, headers: { "Cache-Control": "no-store" }, body: result };
      } catch (error) { return toHttpError(error); }
    },
    confirm: async (request: Request): Promise<HttpResponse> => {
      try {
        if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Objeto JSON obligatorio");
        const result = await useCases.confirm(request.actorId, positiveId(request.params.projectId), request.params.id!, request.body as Record<string, unknown>);
        return { status: 200, headers: { "Cache-Control": "no-store" }, body: result };
      } catch (error) { return toHttpError(error); }
    },
    saveReview: async (request: Request): Promise<HttpResponse> => {
      try {
        if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Objeto JSON obligatorio");
        await useCases.saveReview(request.actorId, positiveId(request.params.projectId), request.params.id!, request.body as Record<string, unknown>);
        return { status: 204, headers: { "Cache-Control": "no-store" }, body: null };
      } catch (error) { return toHttpError(error); }
    },
    list: async (request: Request): Promise<HttpResponse> => {
      try { return { status: 200, headers: { "Cache-Control": "no-store" }, body: await useCases.list(request.actorId, request.query) }; }
      catch (error) { return toHttpError(error); }
    },
    create: async (request: Request): Promise<HttpResponse> => {
      try {
        if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Objeto JSON obligatorio");
        return { status: 201, headers: { "Cache-Control": "no-store" }, body: await useCases.create(request.actorId, request.body as Record<string, unknown>) };
      } catch (error) { return toHttpError(error); }
    },
  };
}
