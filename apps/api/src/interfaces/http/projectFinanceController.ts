import type { ProjectFinanceUseCases } from "../../application/use-cases/project-finance.use-cases.js";
import type { HttpRequest, HttpResponse } from "./authController.js";
import { toHttpError } from "./errorMiddleware.js";
import { toProjectDTO } from "./projectController.js";
import { positiveId } from "./requestValidation.js";
import { ValidationError } from "@reformapro/domain/errors";

type Request = HttpRequest & { actorId: number; params: Record<string, string>; query: Record<string, string> };

function body(request: Request): Record<string, unknown> {
  if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new ValidationError("Objeto JSON obligatorio");
  return request.body as Record<string, unknown>;
}
function query(request: Request, parseUnallocated = false): Record<string, unknown> {
  const value: Record<string, unknown> = { ...request.query };
  if (parseUnallocated && request.query.unallocatedOnly !== undefined) {
    if (!['true', 'false'].includes(request.query.unallocatedOnly)) throw new ValidationError("Indicador inválido", "unallocatedOnly");
    value.unallocatedOnly = request.query.unallocatedOnly === 'true';
  }
  return value;
}

export function projectFinanceController(finance: ProjectFinanceUseCases) {
  const command = (status: number, execute: (request: Request) => Promise<unknown>) => async (request: Request): Promise<HttpResponse> => {
    try { return { status, headers: { "Cache-Control": "no-store" }, body: await execute(request) }; }
    catch (error) { return toHttpError(error); }
  };
  return {
    listParties: command(200, request => finance.listParties(request.actorId, query(request))),
    createParty: command(201, request => finance.createParty(request.actorId, body(request))),
    updateParty: command(200, request => finance.updateParty(request.actorId, request.params.id!, body(request))),
    listCostPlanEntries: command(200, request => finance.listCostPlanEntries(request.actorId, query(request))),
    createCostPlanEntry: command(201, request => finance.createCostPlanEntry(request.actorId, body(request))),
    updateDraftCostPlanEntry: command(204, request => finance.updateDraftCostPlanEntry(request.actorId, request.params.id!, body(request))),
    approveCostPlanVersion: command(200, request => finance.approveCostPlanVersion(request.actorId, request.params.id!, body(request).expectedRevision as number)),
    cancelCostPlanVersion: command(200, request => { const value = body(request); return finance.cancelCostPlanVersion(request.actorId, request.params.id!, value.expectedRevision as number, value.reason); }),
    approveCostPlanEntry: command(200, request => finance.approveCostPlanEntry(request.actorId, request.params.id!, body(request).expectedRevision as number)),
    cancelCostPlanEntry: command(200, request => { const value = body(request); return finance.cancelCostPlanEntry(request.actorId, request.params.id!, value.expectedRevision as number, value.reason); }),
    discardCostPlanEntry: command(204, request => finance.discardCostPlanEntry(request.actorId, request.params.id!, positiveId(request.query.expectedRevision, "expectedRevision"))),
    listFinancialAttachments: command(200, request => finance.listFinancialAttachments(request.actorId, positiveId(request.query.projectId, "projectId"))),
    addFinancialAttachment: command(201, request => finance.addFinancialAttachment(request.actorId, body(request))),
    removeFinancialAttachment: command(200, request => finance.removeFinancialAttachment(request.actorId, request.params.id!, body(request))),
    listObligations: command(200, request => finance.listObligations(request.actorId, query(request))),
    recordDueDate: command(204, request => finance.recordDueDate(request.actorId, request.params.id!, body(request))),
    recordDocumentPayment: command(201, request => finance.recordDocumentPayment(request.actorId, request.params.id!, body(request))),
    createObligation: command(201, request => finance.createObligation(request.actorId, body(request))),
    listHistoricalImports: command(200, request => finance.listHistoricalImports(request.actorId, positiveId(request.query.projectId, "projectId"))),
    listHistoricalCashMatches: command(200, request => finance.listHistoricalCashMatches(request.actorId, positiveId(request.query.projectId, "projectId"), request.query.originId)),
    listHistoricalCashCandidates: command(200, request => finance.listHistoricalCashCandidates(request.actorId, positiveId(request.query.projectId, "projectId"), request.query.originId, request.query.partyId, request.query.occurredOn)),
    createHistoricalImportProject: command(200, async request => toProjectDTO(await finance.createHistoricalImportProject(request.actorId, body(request).source))),
    importHistoricalProjectSheet: command(200, async request => toProjectDTO(await finance.importHistoricalProjectSheet(request.actorId, body(request)))),
    stageHistoricalImports: command(200, request => finance.stageHistoricalImports(request.actorId, body(request))),
    reviewHistoricalImport: command(200, request => finance.reviewHistoricalImport(request.actorId, body(request))),
    createHistoricalClient: command(200, request => finance.createHistoricalClient(request.actorId, body(request))),
    postObligation: command(200, request => finance.postObligation(request.actorId, request.params.id!, body(request).expectedRevision as number)),
    voidObligation: command(200, request => { const value = body(request); return finance.voidObligation(request.actorId, request.params.id!, value.expectedRevision as number, value.reason); }),
    discardObligation: command(204, request => finance.discardObligation(request.actorId, request.params.id!, positiveId(request.query.expectedRevision, "expectedRevision"))),
    createMovement: command(201, request => finance.createMovement(request.actorId, body(request))),
    listMovements: command(200, request => finance.listMovements(request.actorId, query(request, true))),
    companyCashTotals: command(200, request => finance.companyCashTotals(request.actorId)),
    cashBox: command(200, async request => ({ box: await finance.cashBox(request.actorId) })),
    openCashBox: command(204, request => finance.openCashBox(request.actorId, body(request))),
    assignCashBoxMovement: command(204, request => finance.assignCashBoxMovement(request.actorId, request.params.id!, body(request))),
    listBankAccounts: command(200, request => finance.listBankAccounts(request.actorId)),
    listTreasuryTransfers: command(200, request => finance.listTreasuryTransfers(request.actorId, query(request))),
    listTreasuryBalanceChecks: command(200, request => finance.listTreasuryBalanceChecks(request.actorId, query(request))),
    recordTreasuryBalanceCheck: command(204, request => finance.recordTreasuryBalanceCheck(request.actorId, body(request))),
    recordTreasuryTransfer: command(204, request => finance.recordTreasuryTransfer(request.actorId, body(request))),
    reverseTreasuryTransfer: command(204, request => finance.reverseTreasuryTransfer(request.actorId, request.params.id!, body(request))),
    openBankAccount: command(204, request => finance.openBankAccount(request.actorId, body(request))),
    assignBankMovement: command(204, request => finance.assignBankMovement(request.actorId, request.params.id!, body(request))),
    listAllocations: command(200, request => finance.listAllocations(request.actorId, query(request))),
    confirmMovement: command(200, request => finance.confirmMovement(request.actorId, request.params.id!, body(request).expectedRevision as number)),
    reverseMovement: command(200, request => { const value = body(request); return finance.reverseMovement(request.actorId, request.params.id!, value.expectedRevision as number, value.reason); }),
    discardMovement: command(204, request => finance.discardMovement(request.actorId, request.params.id!, positiveId(request.query.expectedRevision, "expectedRevision"))),
    allocate: command(201, request => finance.allocate(request.actorId, body(request))),
    postAndAllocate: command(201, request => finance.allocate(request.actorId, body(request), true)),
    getParty: command(200, request => finance.getParty(request.actorId, request.params.id!)),
    reverseAllocation: command(201, request => finance.reverseAllocation(request.actorId, request.params.id!, body(request).reason)),
    summary: command(200, request => finance.summary(request.actorId, positiveId(request.params.id, "projectId"))),
    costComparison: command(200, request => finance.costComparison(request.actorId, positiveId(request.params.id, "projectId"))),
    contractCoverage: command(200, request => finance.contractCoverage(request.actorId, positiveId(request.params.id, "projectId"))),
    regularizeContract: command(200, request => finance.regularizeContract(request.actorId, positiveId(request.params.id, "projectId"), body(request))),
  };
}
