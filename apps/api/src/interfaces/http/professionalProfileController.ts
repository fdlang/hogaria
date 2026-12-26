import { ValidationError } from "@reformapro/domain/errors";
import type { ProfessionalProfileUseCases } from "../../application/use-cases/professional-profile.use-cases.js";
import type { HttpRequest, HttpResponse } from "./authController.js";
import { toHttpError } from "./errorMiddleware.js";
import { toProjectDTO } from "./projectController.js";
import { positiveId } from "./requestValidation.js";

type Request = HttpRequest & { actorId: number; params: Record<string, string> };

export function professionalProfileController(profiles: ProfessionalProfileUseCases) {
  const command = (status: number, execute: (request: Request) => Promise<unknown>) => async (request: Request): Promise<HttpResponse> => {
    try { return { status, headers: { "Cache-Control": "no-store" }, body: await execute(request) }; }
    catch (error) { return toHttpError(error); }
  };
  const assignment = (assigned: boolean) => command(200, async request => toProjectDTO(await profiles.setAssignment(
    request.actorId, positiveId(request.params.id, "projectId"), positiveId(request.params.profileId, "profileId"), assigned,
  )));
  return {
    list: command(200, request => profiles.list(request.actorId)),
    create: command(201, request => {
      if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Datos de ficha inválidos");
      return profiles.create(request.actorId, request.body as Record<string, unknown>);
    }),
    assign: assignment(true),
    unassign: assignment(false),
  };
}
