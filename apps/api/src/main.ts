/**
 * API server — minimal HTTP bootstrap.
 *
 * Intentionally thin. In production replace with NestJS / Fastify / Express:
 *   - the controllers already return HttpResponse shapes (status + body)
 *   - the error middleware is framework-agnostic
 *   - the use cases don't know anything about HTTP
 *
 * This implementation uses Node's built-in `http` module so the project runs
 * without any framework dependency, and serves as a concrete example of how
 * the pieces compose.
 */

import http from "node:http";
import { requestContext, type RequestContext } from "./request-context.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { URL } from "node:url";
import { trustedClientIp } from "./interfaces/http/trusted-client-ip.js";
import { buildApp } from "./bootstrap.js";
import { authController, requireAuth, HttpRequest, HttpResponse } from "./interfaces/http/authController.js";
import { userController }    from "./interfaces/http/userController.js";
import { projectController } from "./interfaces/http/projectController.js";
import { auditController, solicitudController, fileController, professionalDocumentController } from "./interfaces/http/otherControllers.js";
import { salesController } from "./interfaces/http/salesController.js";
import { catalogController } from "./interfaces/http/catalogController.js";
import { workController } from "./interfaces/http/workController.js";
import { estimateDocumentController } from "./interfaces/http/estimateDocumentController.js";
import { toHttpError } from "./interfaces/http/errorMiddleware.js";
import { ValidationError } from "@reformapro/domain/errors";
import { notificationRetryController } from "./interfaces/http/notificationRetryController.js";
import { userNotificationController } from "./interfaces/http/userNotificationController.js";
import { authenticateBeforeBody } from "./interfaces/http/requestPipeline.js";
import { isApiMaintenanceModeEnabled, maintenanceResponse } from "./interfaces/http/maintenance.js";
import { projectFinanceController } from "./interfaces/http/projectFinanceController.js";
import { expenseCaptureController } from "./interfaces/http/expenseCaptureController.js";
import { professionalProfileController } from "./interfaces/http/professionalProfileController.js";
import { scheduleNotificationFastPath, type NotificationBackgroundScheduler } from "./interfaces/http/notificationFastPath.js";
import { resolveRequestId } from "./interfaces/http/request-id.js";

const PORT = Number(process.env.PORT ?? 3001);
const isProduction = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map(origin => origin.trim()).filter(Boolean);

// ── Composition root ─────────────────────────────────────────
// ── Router ────────────────────────────────────────────────────
type Req     = HttpRequest & { actorId?: number; params: Record<string, string>; query: Record<string, string> };
type Handler = (req: Req) => Promise<HttpResponse>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
  protected?: boolean | undefined;
}

function route(method: string, path: string, handler: Handler, opts: { protected?: boolean } = {}): Route {
  const keys: string[] = [];
  const pattern = new RegExp("^" + path.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  return { method, pattern, keys, handler, protected: opts.protected };
}

interface Runtime {
  routes: Route[];
  authMiddleware: ReturnType<typeof requireAuth>;
  flushNotifications: () => Promise<void>;
  flushAccountAccess: () => Promise<void>;
}

export type BackgroundScheduler = NotificationBackgroundScheduler;
const runInBackground: BackgroundScheduler = task => { void task.catch(() => console.error("BACKGROUND_TASK_FAILED")); };

let runtimePromise: Promise<Runtime> | null = null;

function getRuntime(): Promise<Runtime> {
  if (runtimePromise) return runtimePromise;

  runtimePromise = buildApp().then(app => {
    const auth = authController({ loginUseCase: app.useCases.login, users: app.users, tokens: app.tokens });
    const users = userController({
      create: app.useCases.createUser, update: app.useCases.updateUser,
      delete: app.useCases.deleteUser, list: app.useCases.listUsers,
      activation: app.useCases.activation,
    });
    const projects = projectController({
      users: app.users,
      update: app.useCases.updateProject,
      list: app.useCases.listProjects,
      get: app.useCases.getProject,
      assign: app.useCases.assignProjectProfessional,
      unassign: app.useCases.unassignProjectProfessional,
      archive: app.useCases.archiveProject,
      synchronizeMilestones: app.useCases.synchronizeProjectMilestones,
    });
    const audit = auditController({ query: app.useCases.queryAuditLog });
    const solicitudes = solicitudController({ submit: app.useCases.submitSolicitud, list: app.useCases.listSolicitudes, updateStatus: app.useCases.updateSolicitudStatus });
    const files = fileController({
      upload: app.useCases.uploadFile, delete: app.useCases.deleteFile, list: app.useCases.listFiles,
      download: app.useCases.downloadFile,
      expenseUpload: app.useCases.expenseUpload,
    });
    const professionalDocuments = professionalDocumentController(app.useCases.professionalDocuments);
    const professionalProfiles = professionalProfileController(app.useCases.professionalProfiles);
    const sales = salesController({ opportunities: app.useCases.opportunities, estimates: app.useCases.estimates, changes: app.useCases.changes });
    const catalog = catalogController({ catalog: app.useCases.catalog });
    const work = workController(app.useCases.work);
    const documents = estimateDocumentController(app.useCases.estimateDocuments);
    const userNotifications = userNotificationController(app.useCases.userNotifications);
    const projectFinance = projectFinanceController(app.useCases.projectFinance);
    const expenseCaptures = expenseCaptureController(app.useCases.expenseCaptures);

    return {
      authMiddleware: requireAuth(app.tokens, app.users),
      flushNotifications: async()=>{await app.useCases.userNotifications.processPending(10);},
      flushAccountAccess: async()=>{await app.useCases.activation.retry(20);},
      routes: [
  route("GET", "/work/current", work.current, { protected: true }),
  route("GET", "/work/audit", work.audit, { protected: true }),
  route("GET", "/work/entries", work.list, { protected: true }),
  route("POST", "/work/start", work.start, { protected: true }),
  route("POST", "/work/parts", work.part, { protected: true }),
  route("POST", "/work/entries/:id/actions", work.action, { protected: true }),
  route("GET", "/work/entries/:id/history", work.history, { protected: true }),
  route("GET", "/work/professionals/:id/rates", work.rates, { protected: true }),
  route("POST", "/work/professionals/:id/rates", work.configure, { protected: true }),
  route("GET", "/work/projects/:id/summary", work.summary, { protected: true }),
  route("POST", "/work/projects/:id/budget", work.budget, { protected: true }),
  // Auth (public)
  route("POST", "/auth/login",  async req => auth.login(req)),
  route("GET",  "/auth/me",     async req => auth.me(req)),
  route("POST", "/auth/logout", async req => auth.logout(req as never), { protected: true }),
  route("POST", "/auth/activate", async req => users.activate(req)),
  route("POST", "/auth/password-reset", async req => users.requestPasswordReset(req)),

  // Commercial pipeline: opportunity -> versioned estimate -> project.
  route("GET", "/estimates/:id/pdf", documents.pdf, { protected:true }),
  route("GET", "/internal/notifications/retry", notificationRetryController({retry:async()=>{
      const access=await app.useCases.activation.retry();
      if(process.env.CLIENT_NOTIFICATIONS_ENABLED!=="true")return {processed:access.processed,configured:access.configured};
      const legacy=await app.useCases.notifications.retry();
      const current=await app.useCases.userNotifications.retry();
      return {processed:access.processed+legacy.processed+current.events+current.emails,configured:access.configured||legacy.configured||current.configured};
    }},
    () => ({secret:process.env.CRON_SECRET,retrySecret:process.env.NOTIFICATION_RETRY_SECRET,enabled:process.env.CLIENT_NOTIFICATIONS_ENABLED==="true"||Boolean(process.env.RESEND_API_KEY&&process.env.EMAIL_FROM&&process.env.APP_URL)}),
    app.useCases.retryPendingDeletions)),
  route("GET", "/notifications", req => userNotifications.list(req as never), { protected:true }),
  route("GET", "/notifications/unread-count", req => userNotifications.unread(req as never), { protected:true }),
  route("POST", "/notifications/read-all", req => userNotifications.readAll(req as never), { protected:true }),
  route("POST", "/notifications/:id/read", req => userNotifications.read(req as never), { protected:true }),
  route("GET",   "/catalog",             req => catalog.list(req as never), { protected: true }),
  route("GET",   "/catalog/categories",  req => catalog.categories(req as never), { protected: true }),
  route("POST",  "/catalog",             req => catalog.create(req as never), { protected: true }),
  route("PATCH", "/catalog/:id",         req => catalog.update(req as never), { protected: true }),
  route("DELETE","/catalog/:id",         req => catalog.archive(req as never), { protected: true }),
  route("GET",   "/opportunities",       req => sales.listOpportunities(req as never), { protected: true }),
  route("GET",   "/opportunities/:id",   req => sales.getOpportunity(req as never), { protected: true }),
  route("POST", "/projects/:projectId/change-orders/:id/transition", req => sales.transitionChange(req as never), { protected: true }),
  route("PATCH", "/projects/:projectId/change-orders/:id", req => sales.editChange(req as never), { protected: true }),
  route("POST", "/solicitudes/:id/opportunity", req => sales.convertSolicitud(req as never), { protected: true }),
  route("POST",  "/opportunities",       req => sales.createOpportunity(req as never), { protected: true }),
  route("PATCH", "/opportunities/:id",   req => sales.updateOpportunity(req as never), { protected: true }),
  route("GET",   "/estimates",           req => sales.listEstimates(req as never),     { protected: true }),
  route("GET",   "/estimates/:id/draft", req => sales.draft(req as never), { protected: true }),
  route("GET",   "/estimates/:id/history", req => sales.history(req as never), { protected: true }),
  route("POST",  "/estimates",           req => sales.createEstimate(req as never),    { protected: true }),
  route("POST",  "/estimate-drafts",     req => sales.createEstimateDraft(req as never), { protected: true }),
  route("POST",  "/estimates/:id/duplicate", req => sales.duplicateEstimate(req as never), { protected: true }),
  route("GET",   "/estimates/:id",       req => sales.getEstimate(req as never),       { protected: true }),
  route("PATCH", "/estimates/:id",       req => sales.updateEstimate(req as never),    { protected: true }),
  route("POST",  "/estimates/:id/send",  req => sales.sendEstimate(req as never),      { protected: true }),
  route("POST",  "/estimates/:id/sign",  req => sales.signEstimate(req as never),      { protected: true }),
  route("POST",  "/estimates/:id/reject",req => sales.rejectEstimate(req as never),    { protected: true }),
  route("POST",  "/estimates/:id/cancel",req => sales.cancelEstimate(req as never),   { protected: true }),
  route("DELETE","/estimates/:id",       req => sales.deleteEstimateDraft(req as never), { protected: true }),
  route("POST",  "/estimates/:id/revise",req => sales.reviseEstimate(req as never),    { protected: true }),
  route("POST",  "/estimates/:id/accept",req => sales.acceptEstimate(req as never),    { protected: true }),
  route("GET",   "/projects/:projectId/change-orders", req => sales.listChanges(req as never), { protected: true }),
  route("POST",  "/projects/:projectId/change-orders", req => sales.createChange(req as never), { protected: true }),

  // Internal financial control. Use cases enforce active administrator access.
  route("GET", "/finance/parties", req => projectFinance.listParties(req as never), { protected: true }),
  route("POST", "/finance/parties", req => projectFinance.createParty(req as never), { protected: true }),
  route("PATCH", "/finance/parties/:id", req => projectFinance.updateParty(req as never), { protected: true }),
  route("GET", "/finance/cost-plan-entries", req => projectFinance.listCostPlanEntries(req as never), { protected: true }),
  route("POST", "/finance/cost-plan-entries", req => projectFinance.createCostPlanEntry(req as never), { protected: true }),
  route("PATCH", "/finance/cost-plan-entries/:id", req => projectFinance.updateDraftCostPlanEntry(req as never), { protected: true }),
  route("POST", "/finance/cost-plan-versions/:id/approve", req => projectFinance.approveCostPlanVersion(req as never), { protected: true }),
  route("POST", "/finance/cost-plan-versions/:id/cancel", req => projectFinance.cancelCostPlanVersion(req as never), { protected: true }),
  route("POST", "/finance/cost-plan-entries/:id/approve", req => projectFinance.approveCostPlanEntry(req as never), { protected: true }),
  route("POST", "/finance/cost-plan-entries/:id/cancel", req => projectFinance.cancelCostPlanEntry(req as never), { protected: true }),
  route("DELETE", "/finance/cost-plan-entries/:id", req => projectFinance.discardCostPlanEntry(req as never), { protected: true }),
  route("GET", "/finance/attachments", req => projectFinance.listFinancialAttachments(req as never), { protected: true }),
  route("POST", "/finance/attachments", req => projectFinance.addFinancialAttachment(req as never), { protected: true }),
  route("POST", "/finance/attachments/:id/remove", req => projectFinance.removeFinancialAttachment(req as never), { protected: true }),
  route("GET", "/finance/obligations", req => projectFinance.listObligations(req as never), { protected: true }),
  route("POST", "/finance/obligations/:id/due-date", req => projectFinance.recordDueDate(req as never), { protected: true }),
  route("POST", "/finance/obligations/:id/payments", req => projectFinance.recordDocumentPayment(req as never), { protected: true }),
  route("POST", "/finance/obligations", req => projectFinance.createObligation(req as never), { protected: true }),
  route("GET", "/finance/historical-import", req => projectFinance.listHistoricalImports(req as never), { protected: true }),
  route("GET", "/finance/historical-import/cash-matches", req => projectFinance.listHistoricalCashMatches(req as never), { protected: true }),
  route("GET", "/finance/historical-import/cash-candidates", req => projectFinance.listHistoricalCashCandidates(req as never), { protected: true }),
  route("POST", "/finance/historical-import", req => projectFinance.stageHistoricalImports(req as never), { protected: true }),
  route("POST", "/finance/historical-import/project", req => projectFinance.createHistoricalImportProject(req as never), { protected: true }),
  route("POST", "/finance/historical-import/project/sheet", req => projectFinance.importHistoricalProjectSheet(req as never), { protected: true }),
  route("POST", "/finance/historical-import/review", req => projectFinance.reviewHistoricalImport(req as never), { protected: true }),
  route("POST", "/finance/historical-import/client", req => projectFinance.createHistoricalClient(req as never), { protected: true }),
  route("POST", "/finance/obligations/:id/post", req => projectFinance.postObligation(req as never), { protected: true }),
  route("POST", "/finance/obligations/:id/void", req => projectFinance.voidObligation(req as never), { protected: true }),
  route("DELETE", "/finance/obligations/:id", req => projectFinance.discardObligation(req as never), { protected: true }),
  route("POST", "/finance/movements", req => projectFinance.createMovement(req as never), { protected: true }),
  route("GET", "/finance/movements", req => projectFinance.listMovements(req as never), { protected: true }),
  route("GET", "/finance/movements/totals", req => projectFinance.companyCashTotals(req as never), { protected: true }),
  route("GET", "/finance/cash-box", req => projectFinance.cashBox(req as never), { protected: true }),
  route("POST", "/finance/cash-box/open", req => projectFinance.openCashBox(req as never), { protected: true }),
  route("POST", "/finance/movements/:id/cash-box", req => projectFinance.assignCashBoxMovement(req as never), { protected: true }),
  route("GET", "/finance/bank-accounts", req => projectFinance.listBankAccounts(req as never), { protected: true }),
  route("GET", "/finance/treasury-transfers", req => projectFinance.listTreasuryTransfers(req as never), { protected: true }),
  route("GET", "/finance/treasury-balance-checks", req => projectFinance.listTreasuryBalanceChecks(req as never), { protected: true }),
  route("POST", "/finance/treasury-balance-checks", req => projectFinance.recordTreasuryBalanceCheck(req as never), { protected: true }),
  route("POST", "/finance/treasury-transfers", req => projectFinance.recordTreasuryTransfer(req as never), { protected: true }),
  route("POST", "/finance/treasury-transfers/:id/reverse", req => projectFinance.reverseTreasuryTransfer(req as never), { protected: true }),
  route("POST", "/finance/bank-accounts", req => projectFinance.openBankAccount(req as never), { protected: true }),
  route("POST", "/finance/movements/:id/bank-account", req => projectFinance.assignBankMovement(req as never), { protected: true }),
  route("POST", "/finance/movements/:id/confirm", req => projectFinance.confirmMovement(req as never), { protected: true }),
  route("POST", "/finance/movements/:id/reverse", req => projectFinance.reverseMovement(req as never), { protected: true }),
  route("DELETE", "/finance/movements/:id", req => projectFinance.discardMovement(req as never), { protected: true }),
  route("GET", "/finance/allocations", req => projectFinance.listAllocations(req as never), { protected: true }),
  route("POST", "/finance/allocations", req => projectFinance.allocate(req as never), { protected: true }),
  route("POST", "/finance/allocations/post-document", req => projectFinance.postAndAllocate(req as never), { protected: true }),
  route("GET", "/finance/parties/:id", req => projectFinance.getParty(req as never), { protected: true }),
  route("POST", "/finance/allocations/:id/reverse", req => projectFinance.reverseAllocation(req as never), { protected: true }),
  route("GET", "/finance/projects/:id/summary", req => projectFinance.summary(req as never), { protected: true }),
  route("GET", "/finance/projects/:id/cost-comparison", req => projectFinance.costComparison(req as never), { protected: true }),
  route("GET", "/finance/projects/:id/contract-coverage", req => projectFinance.contractCoverage(req as never), { protected: true }),
  route("POST", "/finance/projects/:id/contract-regularization", req => projectFinance.regularizeContract(req as never), { protected: true }),
  route("GET", "/finance/expense-captures", req => expenseCaptures.list(req as never), { protected: true }),
  route("POST", "/finance/expense-captures", req => expenseCaptures.create(req as never), { protected: true }),
  route("POST", "/finance/projects/:projectId/expense-captures/:id/review", req => expenseCaptures.saveReview(req as never), { protected: true }),
  route("POST", "/finance/projects/:projectId/expense-captures/:id/reclassify", req => expenseCaptures.reclassify(req as never), { protected: true }),
  route("GET", "/finance/projects/:projectId/expense-captures/:id/classification-history", req => expenseCaptures.classificationHistory(req as never), { protected: true }),
  route("POST", "/finance/projects/:projectId/expense-captures/:id/confirm", req => expenseCaptures.confirm(req as never), { protected: true }),
  route("GET", "/finance/expense-captures/analysis-availability", req => expenseCaptures.analysisAvailability(req as never), { protected: true }),
  route("GET", "/finance/expense-categories", req => expenseCaptures.categories(req as never), { protected: true }),
  route("POST", "/finance/projects/:projectId/expense-captures/:id/suggestion", req => expenseCaptures.suggest(req as never), { protected: true }),

  // Users
  route("GET",    "/users",        req => users.list(req   as never), { protected: true }),
  route("POST",   "/users",        req => users.create(req as never), { protected: true }),
  route("PATCH",  "/users/:id",    req => users.update(req as never), { protected: true }),
  route("POST",   "/users/:id/reactivate", req => users.reactivate(req as never), { protected: true }),
  route("POST",   "/users/:id/reset-access", req => users.resetAccess(req as never), { protected: true }),
  route("DELETE", "/users/:id",    req => users.delete(req as never), { protected: true }),
  route("GET", "/professionals/:id/documents", req => professionalDocuments.list(req as never), { protected: true }),
  route("GET", "/professional-profiles", req => professionalProfiles.list(req as never), { protected: true }),
  route("POST", "/professional-profiles", req => professionalProfiles.create(req as never), { protected: true }),
  route("POST", "/projects/:id/professional-profiles/:profileId", req => professionalProfiles.assign(req as never), { protected: true }),
  route("DELETE", "/projects/:id/professional-profiles/:profileId", req => professionalProfiles.unassign(req as never), { protected: true }),
  route("POST", "/professionals/:id/documents", req => professionalDocuments.upload(req as never), { protected: true }),
  route("GET", "/professional-documents/:id/download", req => professionalDocuments.download(req as never), { protected: true }),
  route("DELETE", "/professional-documents/:id", req => professionalDocuments.delete(req as never), { protected: true }),

  // Projects
  route("GET",    "/projects",          req => projects.list(req   as never), { protected: true }),
  route("GET",    "/projects/:id",      req => projects.get(req    as never), { protected: true }),
  route("PATCH",  "/projects/:id",      req => projects.update(req as never), { protected: true }),
  route("POST",   "/projects/:id/archive", req => projects.archive(req as never), { protected: true }),
  route("POST",   "/projects/:id/milestones/synchronize", req => projects.synchronizeMilestones(req as never), { protected: true }),
  route("POST",   "/projects/:id/professionals", req => projects.assign(req as never), { protected: true }),
  route("DELETE", "/projects/:id/professionals/:userId", req => projects.unassign(req as never), { protected: true }),

  // Audit
  route("GET", "/audit", req => audit.query(req as never), { protected: true }),

  // Solicitudes (POST is public)
  route("POST", "/solicitudes", req => solicitudes.submit(req as never)),
  route("GET", "/solicitudes", req => solicitudes.list(req as never), { protected: true }),
  route("POST", "/solicitudes/:id/contact", req => solicitudes.contact(req as never), { protected: true }),
  route("POST", "/solicitudes/:id/reject", req => solicitudes.reject(req as never), { protected: true }),

  // Files
  route("GET",    "/projects/:projectId/files", req => files.list(req   as never), { protected: true }),
  route("POST",   "/projects/:projectId/files", req => files.upload(req as never), { protected: true }),
  route("POST", "/projects/:projectId/expense-upload/start", req => files.startExpenseUpload(req as never), { protected: true }),
  route("POST", "/projects/:projectId/expense-upload/finish", req => files.finishExpenseUpload(req as never), { protected: true }),
  route("DELETE", "/files/:id",                 req => files.delete(req as never), { protected: true }),
  route("GET",    "/files/:id/download",        req => files.download(req as never), { protected: true }),
      ],
    };
  }).catch(error => {
    // A rejected initialisation must not poison future serverless invocations.
    runtimePromise = null;
    throw error;
  });

  return runtimePromise;
}

/**
 * Drains one account-access email after the public response has been sent.
 * The durable outbox and scheduled retry remain the fallback if this task or
 * the email provider is temporarily unavailable.
 */
export async function dispatchPendingAccountAccess(): Promise<void> {
  const runtime = await getRuntime();
  await runtime.flushAccountAccess();
}

// ── HTTP server ────────────────────────────────────────────────
export async function apiHandler(req: IncomingMessage, res: ServerResponse, scheduleBackground: BackgroundScheduler = runInBackground): Promise<void> {
  const requestId = resolveRequestId(req.headers["x-request-id"]);
  req.headers["x-request-id"] = requestId;
  res.setHeader("X-Request-Id", requestId);
  const context: RequestContext = {
    actorId: 0,
    ip: getClientIP(req),
    userAgent: String(req.headers["user-agent"] ?? "unknown"),
    requestId,
  };
  return requestContext.run(context, () => handleApiRequest(req, res, scheduleBackground, context));
}

async function handleApiRequest(req: IncomingMessage, res: ServerResponse, scheduleBackground: BackgroundScheduler, context: RequestContext): Promise<void> {
  try {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const requestHost = typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"] : req.headers.host;
    const originHost = origin?.replace(/^https?:\/\//, "").split("/")[0];
    const isSameOrigin = origin ? originHost === requestHost : true;
    if (origin && !isSameOrigin && !allowedOrigins.includes(origin)) {
      if (isProduction) {
        res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ code: "FORBIDDEN", message: "Origen no permitido" }));
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", "*");
    } else if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Request-Id");
    res.setHeader("Access-Control-Expose-Headers", "X-Request-Id");
    if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }

    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    // Vercel forwards requests through /api/:path*. Local development may call
    // the API directly, so normalize both forms before route matching.
    const pathname = url.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
    if (isApiMaintenanceModeEnabled(process.env.MAINTENANCE_MODE) && pathname !== "/internal/notifications/retry") {
      res.writeHead(maintenanceResponse.status, maintenanceResponse.headers).end(JSON.stringify(maintenanceResponse.body));
      return;
    }
    const { routes, authMiddleware, flushNotifications } = await getRuntime();
    const match = routes.find(r => r.method === req.method && r.pattern.test(pathname));

    if (!match) { res.writeHead(404).end(JSON.stringify({ code: "NOT_FOUND", message: "Ruta no encontrada" })); return; }

    // Parse path params
    const m = pathname.match(match.pattern)!;
    const params: Record<string, string> = {};
    match.keys.forEach((k, i) => { params[k] = m[i + 1]!; });

    // Parse query
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => { query[k] = v; });

    const httpReq: Req = {
      body: {}, headers: req.headers as Record<string, string>, ip: getClientIP(req),
      params, query,
    };

    const authFailure = await authenticateBeforeBody(httpReq, Boolean(match.protected), authMiddleware, () => parseJsonBody(req));
    if (authFailure) {
      res.writeHead(authFailure.status, { "Content-Type": "application/json" }).end(JSON.stringify(authFailure.body));
      return;
    }
    context.actorId = httpReq.actorId ?? 0;

    if (match.protected || pathname.startsWith("/auth/")) res.setHeader("Cache-Control", "private, no-store");

    const result = await match.handler(httpReq);
    scheduleNotificationFastPath({ method: req.method, pathname, status: result.status, flush: flushNotifications, schedule: scheduleBackground });
    const headers = result.headers ?? {};
    if (result.body instanceof ReadableStream) {
      res.writeHead(result.status, headers);
      await pipeline(Readable.fromWeb(result.body as import("node:stream/web").ReadableStream<Uint8Array>), res, { signal: AbortSignal.timeout(60_000) });
      return;
    }
    if (result.body instanceof Uint8Array) {
      res.writeHead(result.status, headers).end(result.body as unknown as string);
      return;
    }
    res.writeHead(result.status, { "Content-Type": "application/json", ...headers }).end(
      result.body === null ? "" : JSON.stringify(result.body)
    );
  } catch (err) {
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    const { status, body } = toHttpError(err);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  }
}

// A standalone listener is useful locally. Vercel imports apiHandler directly,
// so no persistent process is started in serverless production.
if (!process.env.VERCEL) {
  http.createServer(apiHandler).listen(PORT, () => {
    console.log(`[api] listening on http://localhost:${PORT}`);
  });
}

// ── Helpers ────────────────────────────────────────────────────
function parseJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (req.method === "GET" || req.method === "DELETE") { resolve({}); return; }
    const chunks: Buffer[] = [];
    let tooLarge = false;
    let receivedBytes = 0;
    req.on("data", (chunk: Buffer) => {
      receivedBytes += chunk.byteLength;
      // Drain oversized requests without retaining their contents in memory.
      if (receivedBytes > 4_400_000) { tooLarge = true; return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) { reject(new ValidationError("La solicitud supera el límite permitido")); return; }
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(new ValidationError("JSON inválido")); }
    });
    req.on("error", reject);
  });
}

const getClientIP = (req: IncomingMessage): string => trustedClientIp(req);
