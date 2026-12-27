import { Fragment, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";
import { calculateProjectCashForecast, canAssignToBankAccount, canEditCostPlanEntry, canRecordDocumentPayment, cashDueStatus } from "@reformapro/domain";
import type { ProjectsApi, ProjectDTO } from "@/features/projects/api/projects.api";
import type { SalesApi } from "@/features/sales/api/sales.api";
import type { FilesApi } from "@/features/files/api/files.api";
import { EstimateDocuments } from "@/features/sales/components/EstimateContent";
import type { UsersApi } from "@/features/users/api/users.api";
import { useResource } from "@/shared/hooks/useResource";
import { formatDate, formatMoney } from "@/shared/lib/formatters";
import { Badge, Button, EmptyState, Input, Modal, Select, Spinner } from "@/shared/ui";
import { DataTable, type ColumnDef } from "@/shared/ui/data-table";
import { PageHeader } from "@/shared/ui/page-header";
import { StatCard } from "@/shared/ui/stat-card";
import { useNotifications } from "@/shared/ui/notifications";
import { useConfirm } from "@/shared/ui/confirm";
import { useNavigation } from "@/app/Router";
import type { CashMovementDTO, CostPlanEntryDTO, CostPlanKind, CostPlanStatus, FinanceApi, FinancePage, FinancialAttachmentKind, FinancialObligationDTO, FinancialPartyDTO, ObligationStatus, MovementStatus, PartyKind } from "../api/finance.api";
import "../finance.css";
import { financeLocation, financeLocationState, financeProjectOptions, resolveFinanceProject, type FinanceTab } from "../finance-project-selection";
import { AllocationFormModal, AllocationHistoryModal, CorrectionReasonModal, EditPartyModal, ExistingMovementPicker, MovementFormModal, ObligationFormModal, PartyFormModal } from "./FinanceForms";
import { CostPlanEntryFormModal } from "./CostPlanForms";
import { FinancialAttachmentModal, type AttachmentTarget } from "./FinancialAttachmentModal";
import { ExpenseCapturePanel } from "./ExpenseCapturePanel";
import { CostComparisonPanel } from "./CostComparisonPanel";
import { DueDateModal } from "./DueDateModal";
import { DocumentPaymentModal } from "./DocumentPaymentModal";
import { CashBoxPanel } from "./CashBoxPanel";
import { BankAccountsPanel, BankAssignmentModal } from "./BankAccountsPanel";
import { TreasuryTransfersPanel } from "./TreasuryTransfersPanel";
import { TreasuryBalanceChecksPanel } from "./TreasuryBalanceChecksPanel";
import { CashCharts } from "./CashCharts";
import { ExpenseImportPreviewModal } from "./ExpenseImportPreviewModal";
import { HistoricalProjectAccounting } from "./HistoricalProjectAccounting";

const projectTabs: ReadonlyArray<readonly [FinanceTab, string]> = [["summary", "Resumen"], ["forecast", "Previsión de caja"], ["cost-plan", "Plan de costes"], ["obligations", "Documentos"]];
const globalTabs: ReadonlyArray<readonly [FinanceTab, string]> = [["movements", "Caja real"], ["parties", "Contrapartes"]];
const cents = (value: number) => formatMoney(value / 100);
const obligationStatus: Record<ObligationStatus, { label: string; color: string }> = {
  draft: { label: "Borrador", color: "#71685e" }, posted: { label: "Contabilizada", color: "#47715c" }, voided: { label: "Anulada", color: "#a5463e" },
};
const movementStatus: Record<MovementStatus, { label: string; color: string }> = {
  draft: { label: "Borrador", color: "#71685e" }, confirmed: { label: "Confirmado", color: "#47715c" }, reversed: { label: "Revertido", color: "#a5463e" },
};
const costPlanStatus: Record<CostPlanStatus, { label: string; color: string }> = {
  draft: { label: "Borrador", color: "#71685e" }, approved: { label: "Aprobada", color: "#47715c" }, cancelled: { label: "Cancelada", color: "#a5463e" },
};
const partyKind: Record<PartyKind, string> = { client: "Cliente", supplier: "Proveedor", professional: "Profesional", other: "Otro" };
const sourceLabel: Record<string, string> = { estimate: "Presupuesto", change_order: "Orden de cambio", supplier_invoice: "Factura de proveedor", expense_receipt: "Justificante de gasto", work_entry: "Parte de trabajo", opening_balance: "Saldo inicial", service_receivable: "Servicio por cobrar" };

export function FinanceDashboard({ api, projectsApi, usersApi, salesApi, filesApi }: { api: FinanceApi; projectsApi: ProjectsApi; usersApi: UsersApi; salesApi: SalesApi; filesApi: FilesApi }) {
  const { currentPath, navigate } = useNavigation();
  const locationState = financeLocationState(currentPath);
  const [projectSearch, setProjectSearch] = useState("");
  const [projectPage, setProjectPage] = useState(1);
  const deferredProjectSearch = useDeferredValue(projectSearch);
  const projects = useResource(
    signal => projectsApi.page({ page: projectPage, limit: 20, search: deferredProjectSearch, status: "all" }, signal),
    [projectsApi, projectPage, deferredProjectSearch],
  );
  const { push } = useNotifications();
  const projectId = locationState.projectId;
  const selectedProject = useResource(
    signal => projectId === null ? Promise.resolve(null) : projectsApi.get(projectId, signal),
    [projectsApi, projectId],
  );
  const [estimatePreviewId, setEstimatePreviewId] = useState<number | null>(null);
  const tab = locationState.tab;
  const globalView = tab === "movements" || tab === "parties";
  const setProjectId = (nextProjectId: number | null) => navigate(financeLocation(nextProjectId, tab));
  const setTab = (nextTab: FinanceTab) => navigate(financeLocation(projectId, nextTab));
  const [partyForm, setPartyForm] = useState(false); const [obligationForm, setObligationForm] = useState<number | null>(null); const [movementForm, setMovementForm] = useState(false);
  const [editingParty, setEditingParty] = useState<FinancialPartyDTO | null>(null);
  const [importPreview, setImportPreview] = useState(false);
  const [costPlanForm, setCostPlanForm] = useState<{ projectId: number; kind: CostPlanKind } | null>(null);
  const [attachmentTarget, setAttachmentTarget] = useState<AttachmentTarget | null>(null);
  const [allocationMovement, setAllocationMovement] = useState<CashMovementDTO | null>(null); const [refreshVersion, setRefreshVersion] = useState(0);
  const [pendingAllocation, setPendingAllocation] = useState<CashMovementDTO | null>(null);
  const [matchingDocument, setMatchingDocument] = useState<FinancialObligationDTO | null>(null);
  const [allocationDocument, setAllocationDocument] = useState<FinancialObligationDTO>();
  const pendingParty = useResource(signal => pendingAllocation ? api.party(pendingAllocation.partyId, signal) : Promise.resolve(null), [api, pendingAllocation]);
  const [createForMovement, setCreateForMovement] = useState(false);
  const [historyMovement, setHistoryMovement] = useState<CashMovementDTO | null>(null);
  const [paymentDocument, setPaymentDocument] = useState<FinancialObligationDTO | null>(null);
  const [correction, setCorrection] = useState<{ kind: "obligation"; item: FinancialObligationDTO } | { kind: "movement"; item: CashMovementDTO } | null>(null);
  const project = resolveFinanceProject(projectId, selectedProject.data, projects.data?.items ?? []);
  const linkExpensePayment = async (id: string) => {
    if (!project || project.archivedAt) return;
    try {
      const { items } = await api.obligations({ projectId: project.id, obligationId: id, page: 1, limit: 1 });
      const document = items.find(item => item.id === id && item.projectId === project.id);
      if (!document || !canRecordDocumentPayment(document, document.allocatedCents)) {
        push("El documento ya no tiene un pago pendiente.", "info");
        return;
      }
      setMatchingDocument(document);
    } catch (cause) {
      push((cause as Error).message || "No se pudo consultar el documento del gasto.", "error");
    }
  };
  useEffect(() => {
    setObligationForm(current => current === projectId ? current : null);
    setCostPlanForm(current => current?.projectId === projectId ? current : null);
  }, [projectId]);
  const projectOptions = useMemo(() => financeProjectOptions(project, projects.data?.items ?? []), [project, projects.data]);
  const projectLoading = projects.loading || (projectId !== null && !project && selectedProject.loading);
  const projectEmptyTitle = projectId !== null ? "No se pudo cargar la obra seleccionada" : "Selecciona una obra";
  const refreshFinance = () => {
    if (!globalView) {
      void projects.refresh();
      if (projectId !== null) void selectedProject.refresh();
    }
    setRefreshVersion(value => value + 1);
  };

  return (
    <section className="finance-page private-page">
      <PageHeader title="Control económico" subtitle="Ingresos, costes y tesorería" actions={<><Button small variant="ghost" onClick={() => setPartyForm(true)}>Nueva contraparte</Button><Button small variant="ghost" onClick={() => setMovementForm(true)}>Nuevo cobro o pago</Button>{!globalView && <Button small onClick={() => project && setObligationForm(project.id)} disabled={!project || Boolean(project.archivedAt)}>Nuevo documento de obra</Button>}<Button small variant="ghost" onClick={refreshFinance} disabled={!globalView && projectLoading}>↻ Actualizar</Button></>} />
      {!globalView && <>
      <div className="finance-project-picker">
        <Input label="Buscar obra" placeholder="Nombre o dirección" value={projectSearch} onChange={event => { setProjectSearch(event.target.value); setProjectPage(1); }} />
        <Select label="Obra seleccionada" value={projectId ?? ""} onChange={event => setProjectId(event.target.value ? Number(event.target.value) : null)} disabled={projects.loading || projectOptions.length === 0}>
          <option value="">{projectOptions.length === 0 ? "Sin obras disponibles" : "Selecciona una obra"}</option>
          {projectOptions.map(item => <option key={item.id} value={item.id}>{[item.nombre, item.direccion].filter(Boolean).join(" · ")}</option>)}
        </Select>
        {projects.data && projects.data.pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de obras">
          <Button small variant="ghost" disabled={projectPage <= 1 || projects.loading} onClick={() => setProjectPage(value => value - 1)}>Anterior</Button>
          <span>Página {projects.data.page} de {projects.data.pages}</span>
          <Button small variant="ghost" disabled={projectPage >= projects.data.pages || projects.loading} onClick={() => setProjectPage(value => value + 1)}>Siguiente</Button>
        </nav>}
        {project && <div className="finance-project-picker__selection">
          <p><strong>{project.nombre}</strong><span>{project.historical ? "Obra histórica" : project.estado.replace("_", " ")} · {project.archivedAt ? "Archivada" : "Activa"}</span></p>
          {project.estimateId !== undefined && <Button small variant="ghost" onClick={() => project.estimateId !== undefined && setEstimatePreviewId(project.estimateId)}>Ver presupuesto contractual</Button>}
        </div>}
      </div>
      {projects.error && <div role="alert" className="finance-error"><p>{projects.error}</p><Button small variant="ghost" onClick={() => void projects.refresh()}>Reintentar</Button></div>}
      {selectedProject.error && projectId !== null && !project && <div role="alert" className="finance-error"><p>No se pudo cargar la obra seleccionada: {selectedProject.error}</p><Button small variant="ghost" onClick={() => void selectedProject.refresh()}>Reintentar</Button></div>}
      </>}
      <nav className="finance-tabs" aria-label="Secciones del control económico">
        <div className="finance-tabs__group"><span>Por obra</span>{projectTabs.map(([id, label]) =>
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
        <div className="finance-tabs__group finance-tabs__group--global"><span>General</span>{globalTabs.map(([id, label]) =>
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
      </nav>
      <p className="finance-scope-notice" role="status">{globalView ? "Vista general de la empresa" : project ? `Vista de obra: ${project.nombre}.` : "Selecciona una obra para consultar o registrar información vinculada a ella."}</p>
      {tab === "obligations" && pendingAllocation && <div className="finance-row-actions">
        <p>{pendingAllocation.direction === "inflow" ? "Cobro de" : "Pago a"} {pendingAllocation.partyName} · {cents(pendingAllocation.amountCents - pendingAllocation.allocatedCents)} por conciliar</p>
        <Button small variant="ghost" onClick={() => { setTab("movements"); setAllocationMovement(pendingAllocation); setPendingAllocation(null); }}>Retomar conciliación</Button>
        {project && !project.archivedAt && pendingParty.data?.id === pendingAllocation.partyId && !pendingParty.data.archivedAt &&
          (pendingAllocation.direction === "inflow"
            ? pendingParty.data.historicalProjectId === project.id || (project.clienteId !== undefined && pendingParty.data.userId === project.clienteId)
            : pendingParty.data.kind !== "client") && <Button small onClick={() => setCreateForMovement(true)}>Crear documento para este movimiento</Button>}
        {pendingParty.error && <Button small variant="ghost" onClick={() => void pendingParty.refresh()}>Reintentar carga de contraparte</Button>}
      </div>}
      {tab === "movements" && <div className="finance-row-actions">
        <Button small variant="ghost" onClick={() => setImportPreview(true)}>Importar contabilidad</Button>
        <Button small variant="ghost" onClick={() => setTab("summary")}>
          {projectId === null ? "Elegir obra para reanudar la revisión" : "Volver al resumen de la obra"}
        </Button>
      </div>}
      <div className="finance-panel">
        {tab === "summary" && (project ? <Fragment key={project.id}>
          {(project.historical || project.historicalAccounting) && <HistoricalProjectAccounting
            api={api} project={project} refreshVersion={refreshVersion} onUpdated={updated => selectedProject.setData(updated)} />}
          <SummaryPanel api={api} project={project} refreshVersion={refreshVersion} onRegularized={() => setRefreshVersion(value => value + 1)} />
        </Fragment> : projectLoading ? <Loading /> : <EmptyState title={projectEmptyTitle} hint="El resumen económico se calcula a partir de sus documentos y movimientos confirmados." />)}
        {tab === "forecast" && (project ? <CashForecastPanel key={project.id} api={api} project={project} refreshVersion={refreshVersion} onRegularize={() => setTab("summary")} onCash={() => setTab("movements")} onPay={setPaymentDocument} onLink={setMatchingDocument} /> : projectLoading ? <Loading /> : <EmptyState title={projectEmptyTitle} hint="Elige una obra para consultar sus cobros y pagos previstos." />)}
        {tab === "cost-plan" && (project ? <Fragment key={project.id}>
          <CostPlanPanel api={api} filesApi={filesApi} project={project} refreshVersion={refreshVersion} onCreate={kind => setCostPlanForm({ projectId: project.id, kind })} onFiles={setAttachmentTarget} onCostsChanged={() => setRefreshVersion(value => value + 1)} onLinkPayment={id => void linkExpensePayment(id)} />
          <CostComparisonPanel api={api} projectId={project.id} refreshVersion={refreshVersion} />
        </Fragment> : projectLoading ? <Loading /> : <EmptyState title={projectEmptyTitle} />)}
        {tab === "obligations" && (project ? <ObligationsPanel key={`${project.id}:${locationState.obligationId ?? ""}`} api={api} projectId={project.id} obligationId={locationState.obligationId} onShowAll={() => setTab("obligations")} refreshVersion={refreshVersion} onVoid={item => setCorrection({ kind: "obligation", item })} onFiles={setAttachmentTarget} onPay={project.archivedAt ? undefined : setPaymentDocument} onLink={project.archivedAt ? undefined : setMatchingDocument} /> : projectLoading ? <Loading /> : <EmptyState title={projectEmptyTitle} />)}
        {tab === "movements" && <MovementsPanel key={locationState.movementId ?? "all"} api={api} movementId={locationState.movementId}
          onShowAll={() => setTab("movements")} refreshVersion={refreshVersion} onReconcile={setAllocationMovement} onHistory={setHistoryMovement} onReverse={item => setCorrection({ kind: "movement", item })} />}
        {tab === "parties" && <PartiesPanel api={api} refreshVersion={refreshVersion} onEdit={setEditingParty} />}
      </div>
      {partyForm && <PartyFormModal api={api} usersApi={usersApi} onClose={() => setPartyForm(false)} onCreated={party => { setPartyForm(false); setRefreshVersion(value => value + 1); setTab("parties"); push(`Contraparte ${party.name} creada.`, "success"); }} />}
      {importPreview && <ExpenseImportPreviewModal api={api} projectsApi={projectsApi} onClose={() => setImportPreview(false)}
        onProjectCreated={() => void projects.refresh()}
        onCashRegistered={() => setRefreshVersion(value => value + 1)}
        onDraftSaved={() => { setRefreshVersion(value => value + 1); push("Documento guardado como borrador.", "success"); }} />}
      {editingParty && <EditPartyModal api={api} party={editingParty} kindLabel={partyKind[editingParty.kind]} onClose={() => setEditingParty(null)}
        onSaved={party => { setEditingParty(null); setRefreshVersion(value => value + 1); push(`Contraparte ${party.name} actualizada.`, "success"); }} />}
      {project && !project.archivedAt && obligationForm === project.id && <ObligationFormModal api={api} project={project} onClose={() => setObligationForm(null)} onCreated={() => { setObligationForm(null); setRefreshVersion(value => value + 1); setTab("obligations"); push("Documento guardado como borrador.", "success"); }} />}
      {createForMovement && pendingAllocation && pendingParty.data?.id === pendingAllocation.partyId && project &&
        <ObligationFormModal api={api} project={project} fixedParty={pendingParty.data} movementDirection={pendingAllocation.direction}
          onClose={() => setCreateForMovement(false)} onCreated={id => {
            setCreateForMovement(false);
            setRefreshVersion(value => value + 1);
            navigate(financeLocation(project.id, "obligations", id));
            push("Borrador guardado.", "success");
            void api.obligations({ projectId: project.id, obligationId: id, page: 1, limit: 1 }).then(({ items }) => {
              const document = items.find(item => item.id === id && item.partyId === pendingAllocation.partyId);
              if (!document || document.status === "voided" || document.grossCents <= document.allocatedCents) {
                push("El documento no tiene saldo disponible para conciliar.", "error");
                return;
              }
              setAllocationDocument(document);
              setAllocationMovement(pendingAllocation);
              setPendingAllocation(null);
            }).catch(() => push("Usa Vincular movimiento existente en el documento para continuar.", "error"));
          }} />}
      {movementForm && <MovementFormModal api={api} onClose={() => setMovementForm(false)} onCreated={() => { setMovementForm(false); setRefreshVersion(value => value + 1); setTab("movements"); push("Movimiento guardado como borrador.", "success"); }} />}
      {paymentDocument && project?.id === paymentDocument.projectId && <DocumentPaymentModal key={paymentDocument.id} api={api} item={paymentDocument} projectName={project.nombre}
        onClose={() => { setPaymentDocument(null); setRefreshVersion(value => value + 1); }}
        onSaved={() => { setPaymentDocument(null); setRefreshVersion(value => value + 1); push("Pago registrado y conciliado. Disponible en Caja real.", "success"); }} />}
      {project && !project.archivedAt && costPlanForm?.projectId === project.id && <CostPlanEntryFormModal api={api} project={project} initialKind={costPlanForm.kind} onClose={() => setCostPlanForm(null)} onCreated={() => { setCostPlanForm(null); setRefreshVersion(value => value + 1); setTab("cost-plan"); push("Previsión de costes guardada como borrador.", "success"); }} />}
      {attachmentTarget && project && <FinancialAttachmentModal api={api} filesApi={filesApi} project={project} target={attachmentTarget} onClose={() => setAttachmentTarget(null)} />}
      {matchingDocument && <ExistingMovementPicker api={api} document={matchingDocument} onClose={() => setMatchingDocument(null)}
        onSelect={movement => { setAllocationDocument(matchingDocument); setMatchingDocument(null); setAllocationMovement(movement); }} />}
      {allocationMovement && <AllocationFormModal api={api} movement={allocationMovement} initialDocument={allocationDocument} projectName={id => (project?.id === id ? project.nombre : projects.data?.items.find(item => item.id === id)?.nombre) ?? `Obra #${id}`}
        onOpenDocuments={() => { setPendingAllocation(allocationMovement); setAllocationMovement(null); setAllocationDocument(undefined); setTab("obligations"); }}
        onClose={() => { setAllocationMovement(null); setAllocationDocument(undefined); }} onCreated={() => { setAllocationMovement(null); setAllocationDocument(undefined); setRefreshVersion(value => value + 1); push("Movimiento conciliado con el documento.", "success"); }} />}
      {historyMovement && <AllocationHistoryModal api={api} movement={historyMovement} projectName={id => (project?.id === id ? project.nombre : projects.data?.items.find(item => item.id === id)?.nombre) ?? `Obra #${id}`}
        onOpenDocument={item => { setHistoryMovement(null); navigate(financeLocation(item.projectId, "obligations", item.obligationId)); }}
        onClose={() => setHistoryMovement(null)} onUpdated={() => { setHistoryMovement(null); setRefreshVersion(value => value + 1); push("Conciliación revertida; el importe vuelve a estar pendiente.", "success"); }} />}
      {correction?.kind === "obligation" && <CorrectionReasonModal title="Anular documento" description="El documento seguirá visible como anulado y no podrá recuperarse. Solo puede anularse si no mantiene conciliaciones activas." actionLabel="Anular documento" onClose={() => setCorrection(null)} onSubmit={async reason => { await api.voidObligation(correction.item.id, correction.item.revision, reason); setCorrection(null); setRefreshVersion(value => value + 1); push("Documento anulado con trazabilidad.", "success"); }} />}
      {correction?.kind === "movement" && <CorrectionReasonModal title="Revertir movimiento" description="El movimiento seguirá visible como revertido. Solo puede revertirse cuando todas sus conciliaciones hayan sido compensadas." actionLabel="Revertir movimiento" onClose={() => setCorrection(null)} onSubmit={async reason => { await api.reverseMovement(correction.item.id, correction.item.revision, reason); setCorrection(null); setRefreshVersion(value => value + 1); push("Movimiento revertido con trazabilidad.", "success"); }} />}
      {estimatePreviewId && <ProjectEstimateModal api={salesApi} estimateId={estimatePreviewId} onClose={() => setEstimatePreviewId(null)} />}
    </section>
  );
}

function ProjectEstimateModal({ api, estimateId, onClose }: { api: SalesApi; estimateId: number; onClose: () => void }) {
  const estimate = useResource(signal => api.estimate(estimateId, signal), [api, estimateId]);
  return <Modal open onClose={onClose} title="Presupuesto contractual de la obra" width={940} className="finance-estimate-modal">
    {estimate.loading && <Loading />}
    {estimate.error && <ErrorState message={estimate.error} retry={estimate.refresh} />}
    {estimate.data && <EstimateDocuments api={api} item={estimate.data} />}
  </Modal>;
}

function SummaryPanel({ api, project, refreshVersion, onRegularized }: { api: FinanceApi; project: ProjectDTO; refreshVersion: number; onRegularized: () => void }) {
  const summary = useResource(signal => api.projectSummary(project.id, signal), [api, project.id, refreshVersion]);
  const hasContract = Boolean(project.estimateId);
  const coverage = useResource(signal => hasContract ? api.contractCoverage(project.id, signal) : Promise.resolve(null),
    [api, project.id, hasContract, refreshVersion]);
  const [regularizing, setRegularizing] = useState(false);
  const confirm = useConfirm();
  const { push } = useNotifications();
  if (summary.loading) return <Loading />;
  if (summary.error) return <ErrorState message={summary.error} retry={summary.refresh} />;
  if (!summary.data) return <EmptyState title="Sin resumen disponible" />;
  const value = summary.data;
  return <>
    {project.historical && <div className="finance-section-heading"><div>
      <h2 className="finance-section-title">Registros de Hogaria</h2>
      <p className="finance-section-description">Documentos contabilizados y movimientos conciliados con la obra.</p>
    </div></div>}
    {hasContract && coverage.loading && <p className="finance-disclaimer" role="status">Comprobando la cobertura del contrato…</p>}
    {hasContract && coverage.error && <div className="finance-contract-gap finance-contract-gap--blocked" role="alert"><div><strong>No se pudo verificar el contrato histórico</strong><p>El resumen contable sigue disponible. Reintenta la comprobación antes de incorporar documentos históricos.</p></div><Button small variant="ghost" onClick={() => void coverage.refresh()}>Reintentar comprobación</Button></div>}
    {hasContract && coverage.data?.status === "incomplete" && <div className="finance-contract-gap" role="alert">
      <div><strong>Contrato histórico pendiente de incorporar</strong><p>Faltan {coverage.data.missingCount} documento(s) aceptado(s). La caja seguirá intacta: solo se crearán los derechos de cobro o créditos contractuales verificados.</p></div>
      <Button small loading={regularizing} onClick={async () => {
        const accepted = await confirm({ title: "Incorporar contrato histórico", message: <>Se verificarán la firma y los importes de <strong>{coverage.data!.missingCount} documento(s)</strong>. No se registrará ningún cobro ni pago.</>, confirmLabel: "Incorporar contrato" });
        if (!accepted) return;
        setRegularizing(true);
        try { await api.regularizeContract(project.id, coverage.data!.projectRevision); push("Contrato incorporado al control económico.", "success"); onRegularized(); }
        catch (cause) { push((cause as { message?: string }).message ?? "No se pudo incorporar el contrato.", "error"); }
        finally { setRegularizing(false); }
      }}>Incorporar contrato</Button>
    </div>}
    {hasContract && coverage.data?.status === "blocked" && <div className="finance-contract-gap finance-contract-gap--blocked" role="alert"><div><strong>Revisión manual necesaria</strong><p>{coverage.data.blockingReason}</p></div></div>}
    <div className="finance-stat-grid">
      <StatCard label="Ingresos contratados sin IVA" value={cents(value.contractedRevenueCents)} hint="Contrato y cambios aprobados" />
      <StatCard label="Pendiente de cobro con IVA" value={cents(value.receivableCents)} hint={value.customerCreditCents ? `Anticipo a favor: ${cents(value.customerCreditCents)}` : "Sin anticipos a favor"} accent="#a36a42" />
      {value.customerCreditCents > 0 && <StatCard label="Saldo a favor del cliente" value={cents(value.customerCreditCents)} hint="Reducciones aprobadas o cobros en exceso pendientes de compensar o devolver" accent="#a5463e" />}
      <StatCard label="Presupuesto de costes sin IVA" value={value.costBudgetCents === null ? "Sin aprobar" : cents(value.costBudgetCents)} hint="Base para la proyección" accent="#75685a" />
      <StatCard label="Coste comprometido sin IVA" value={cents(value.committedCostCents)} hint="Ofertas y pedidos aprobados" accent="#75685a" />
      <StatCard label="Coste registrado sin IVA" value={cents(value.incurredCostCents)} hint="Documentos de coste contabilizados" accent="#75685a" />
      <StatCard label="Margen proyectado sin IVA" value={value.projectedMarginCents === null ? "No disponible" : cents(value.projectedMarginCents)} hint={value.projectedMarginCents === null ? "Aprueba un presupuesto de costes" : "Antes de estructura e impuestos directos"} accent={value.projectedMarginCents === null || value.projectedMarginCents >= 0 ? "#47715c" : "#a5463e"} />
      <StatCard label="Pendiente de pago con IVA" value={cents(value.payableCents)} hint={value.supplierPrepaymentCents ? `Anticipo a proveedor: ${cents(value.supplierPrepaymentCents)}` : "Sin anticipos a proveedores"} accent="#8b674f" />
      <StatCard label="Caja imputada a esta obra" value={cents(value.currentCashPositionCents)} hint="Cobros menos pagos conciliados" accent={value.currentCashPositionCents >= 0 ? "#47715c" : "#a5463e"} />
    </div>
    <p className="finance-disclaimer">Control interno sujeto a validación contable y fiscal. Los importes se calculan desde registros confirmados; no sustituyen la contabilidad oficial.</p>
  </>;
}

function CashForecastPanel({ api, project, refreshVersion, onRegularize, onCash, onPay, onLink }: {
  api: FinanceApi; project: ProjectDTO; refreshVersion: number;
  onRegularize: () => void; onCash: () => void; onPay: (item: FinancialObligationDTO) => void; onLink: (item: FinancialObligationDTO) => void;
}) {
  const detailLimit = 50;
  const [receivablePage, setReceivablePage] = useState(1);
  const [payablePage, setPayablePage] = useState(1);
  const [editing, setEditing] = useState<FinancialObligationDTO | null>(null);
  const [calendarVersion, setCalendarVersion] = useState(0);
  const summary = useResource(signal => api.projectSummary(project.id, signal), [api, project.id, refreshVersion]);
  const receivables = useResource(signal => api.obligations({ page: receivablePage, limit: detailLimit, projectId: project.id, direction: "receivable", pendingOnly: true }, signal), [api, project.id, refreshVersion, calendarVersion, receivablePage]);
  const payables = useResource(signal => api.obligations({ page: payablePage, limit: detailLimit, projectId: project.id, direction: "payable", pendingOnly: true }, signal), [api, project.id, refreshVersion, calendarVersion, payablePage]);
  const lastPayablePage = payables.data?.pages;
  useEffect(() => {
    if (!payables.loading && !payables.error && lastPayablePage !== undefined && payablePage > lastPayablePage) {
      setPayablePage(Math.max(1, lastPayablePage));
    }
  }, [payables.loading, payables.error, lastPayablePage, payablePage]);
  if (summary.loading) return <Loading />;
  if (summary.error) return <ErrorState message={summary.error} retry={summary.refresh} />;
  if (!summary.data) return <EmptyState title="Sin previsión disponible" />;

  const forecast = calculateProjectCashForecast({
    ...summary.data,
    payableCents: summary.data.payableCents + summary.data.customerCreditCents,
  });
  const expectedContractBaseCents = Math.round((project.financialSummary?.baseAmount ?? project.presupuesto ?? 0) * 100);
  const unregisteredContractCents = Math.max(0, expectedContractBaseCents - summary.data.contractedRevenueCents);
  const pending = (items: FinancialObligationDTO[] | undefined) => (items ?? []).filter(item => item.grossCents > item.allocatedCents);
  const expectedReceivables = pending(receivables.data?.items);
  const expectedPayables = pending(payables.data?.items);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const columns: ColumnDef<FinancialObligationDTO>[] = [
    { key: "document", header: "Documento", render: row => <><strong>{sourceLabel[row.sourceType] ?? row.sourceType}</strong><small className="finance-cell-note">{row.sourceId}</small></> },
    { key: "party", header: "Contraparte", render: row => row.partyName },
    { key: "outstanding", header: "Pendiente", align: "right", render: row => <strong>{cents(row.grossCents - row.allocatedCents)}</strong> },
    { key: "dueDate", header: "Vencimiento", render: row => {
      const state = cashDueStatus(row.dueOn ?? null, today);
      return row.dueOn ? <><time dateTime={row.dueOn}>{row.dueOn.split("-").reverse().join("/")}</time>
        {state === "overdue" && <small className="finance-cell-note">Vencido</small>}
        {state === "today" && <small className="finance-cell-note">Vence hoy</small>}</> : "Sin vencimiento";
    } },
  ];
  const editAction = project.archivedAt ? undefined : (row: FinancialObligationDTO) =>
    <Button small variant="ghost" aria-label={`Editar vencimiento de ${row.sourceId}`} onClick={() => setEditing(row)}>Editar fecha</Button>;

  return <section>
    <div className="finance-section-heading">
      <div><h2 className="finance-section-title">Previsión de caja</h2><p className="finance-section-description">Separa el dinero ya cobrado o pagado de los importes que todavía se esperan. No altera la caja real.</p></div>
      <Button small variant="ghost" onClick={onCash}>Ver caja real</Button>
    </div>
    <div className="finance-stat-grid finance-forecast-stats">
      <StatCard label="Caja real de la obra" value={cents(forecast.currentCashPositionCents)} hint="Cobros menos pagos conciliados" accent={forecast.currentCashPositionCents >= 0 ? "#47715c" : "#a5463e"} />
      <StatCard label="Cobros previstos" value={cents(forecast.expectedInflowsCents)} hint="Documentos pendientes de clientes" accent="#a36a42" />
      <StatCard label="Pagos previstos" value={cents(forecast.expectedOutflowsCents)} hint="Proveedores y saldos a favor de clientes" accent="#8b674f" />
      <StatCard label="Caja proyectada" value={cents(forecast.projectedCashPositionCents)} hint="Caja real + cobros previstos − pagos previstos" accent={forecast.projectedCashPositionCents >= 0 ? "#47715c" : "#a5463e"} />
    </div>
    {unregisteredContractCents > 1 && <div className="finance-integrity-warning" role="alert"><div><strong>Contrato histórico pendiente de regularizar</strong><p>La obra contiene {cents(unregisteredContractCents)} sin IVA que todavía no figuran como derecho de cobro. No se incluyen en la previsión para evitar duplicidades.</p></div><Button small variant="ghost" onClick={onRegularize}>Revisar e incorporar</Button></div>}
    <div className="finance-forecast-grid">
      <article><div className="finance-forecast-heading"><div><h3>Cobros pendientes</h3><p>Presupuestos y ampliaciones ya aceptados.</p></div><strong>{cents(forecast.expectedInflowsCents)}</strong></div>
        <DataTable data={expectedReceivables} columns={columns} rowKey={row => row.id} loading={receivables.loading} error={receivables.error}
          actions={project.archivedAt ? undefined : row => <div className="finance-row-actions"><Button small onClick={() => onLink(row)}>Vincular cobro existente</Button>{editAction?.(row)}</div>} emptyMessage="No hay cobros pendientes para esta obra" />
        {receivables.error && <Button small variant="ghost" onClick={() => void receivables.refresh()}>Reintentar cobros</Button>}
        <Pagination value={receivables.data} page={receivablePage} setPage={setReceivablePage} loading={receivables.loading} />
      </article>
      <article><div className="finance-forecast-heading"><div><h3>Pagos pendientes</h3><p>Facturas, gastos y créditos de clientes aún no liquidados. Registra el pago en la fila del documento.</p></div><strong>{cents(forecast.expectedOutflowsCents)}</strong></div>
        <DataTable data={expectedPayables} columns={columns} rowKey={row => row.id} loading={payables.loading} error={payables.error}
          actions={project.archivedAt ? undefined : row => <div className="finance-row-actions">
            <Button small onClick={() => onLink(row)}>Vincular pago existente</Button>
            {canRecordDocumentPayment(row, row.allocatedCents) && <Button small variant="ghost" aria-label={`Registrar pago de ${row.sourceId}`} onClick={() => onPay(row)}>Registrar pago nuevo</Button>}
            {editAction?.(row)}
          </div>} emptyMessage="No hay pagos pendientes para esta obra" />
        {payables.error && <Button small variant="ghost" onClick={() => void payables.refresh()}>Reintentar pagos</Button>}
        <Pagination value={payables.data} page={payablePage} setPage={setPayablePage} loading={payables.loading} />
      </article>
    </div>
    <p className="finance-disclaimer">El calendario ordena los saldos pendientes por fecha acordada. Los documentos sin vencimiento aparecen al final.</p>
    {editing && <DueDateModal api={api} item={editing} onClose={() => {
      setEditing(null); setCalendarVersion(value => value + 1);
    }} onSaved={() => {
      setEditing(null); setCalendarVersion(value => value + 1);
    }} />}
  </section>;
}

function CostPlanPanel({ api, filesApi, project, refreshVersion, onCreate, onFiles, onCostsChanged, onLinkPayment }: { api: FinanceApi; filesApi: FilesApi; project: ProjectDTO; refreshVersion: number; onCreate: (kind: CostPlanKind) => void; onFiles: (target: AttachmentTarget) => void; onCostsChanged: () => void; onLinkPayment: (id: string) => void }) {
  const [editing, setEditing] = useState<CostPlanEntryDTO | null>(null);
  const [page, setPage] = useState(1); const [search, setSearch] = useState(""); const [kind, setKind] = useState<CostPlanKind | "">(""); const [status, setStatus] = useState<CostPlanStatus | "">("");
  const [pendingId, setPendingId] = useState<string | null>(null); const [correction, setCorrection] = useState<{ type: "entry" | "version"; item: CostPlanEntryDTO } | null>(null);
  const deferred = useDeferredValue(search); const confirm = useConfirm(); const { push } = useNotifications();
  const resource = useResource(signal => api.costPlanEntries({ page, limit: 20, projectId: project.id, search: deferred, kind, status }, signal), [api, page, project.id, deferred, kind, status, refreshVersion]);
  const draftBudget = useResource(signal => api.costPlanEntries({ page: 1, limit: 1, projectId: project.id, kind: "budget", status: "draft", versionStatus: "draft" }, signal), [api, project.id, refreshVersion]);
  const approvedBudget = useResource(signal => api.costPlanEntries({ page: 1, limit: 1, projectId: project.id, kind: "budget", status: "approved", versionStatus: "approved" }, signal), [api, project.id, refreshVersion]);
  const draftVersion = draftBudget.data?.items[0] ?? null; const approvedVersion = approvedBudget.data?.items[0] ?? null;
  useEffect(() => { setPage(1); setSearch(""); setKind(""); setStatus(""); setEditing(null); }, [project.id]);
  const columns: ColumnDef<CostPlanEntryDTO>[] = [
    { key: "description", header: "Previsión", render: row => <><strong>{row.description}</strong><small className="finance-cell-note">{row.category}{row.plannedStartOn || row.plannedEndOn ? ` · ${row.plannedStartOn ?? "sin inicio"} — ${row.plannedEndOn ?? "sin fin"}` : ""}</small></> },
    { key: "kind", header: "Tipo", render: row => row.kind === "budget" ? <>Presupuesto<small className="finance-cell-note">Versión {row.planVersionNumber}</small></> : <>Compromiso<small className="finance-cell-note">{row.partyName}</small></> },
    { key: "amount", header: "Base sin IVA", align: "right", render: row => <>{cents(row.amountCents)}<small className="finance-cell-note">{(row.quantityMilli / 1000).toLocaleString("es-ES", { maximumFractionDigits: 3 })} {row.measurementUnit} × {cents(row.unitPriceCents)} · IVA {row.vatRateBasisPoints === null ? "sin informar" : `${row.vatRateBasisPoints / 100} %`}</small></> },
    { key: "status", header: "Estado", render: row => <Badge color={costPlanStatus[row.status].color}>{costPlanStatus[row.status].label}</Badge> },
  ];
  const approveVersion = async () => {
    if (!draftVersion?.planVersionId || draftVersion.planVersionRevision === null) return;
    const accepted = await confirm({ title: `Aprobar presupuesto v${draftVersion.planVersionNumber}`, message: <>Se aprobarán conjuntamente las <strong>{draftBudget.data?.total ?? 0} líneas</strong> de esta versión. La versión activa anterior, si existe, quedará sustituida.</>, confirmLabel: "Aprobar versión" });
    if (!accepted) return; setPendingId(draftVersion.planVersionId);
    try { await api.approveCostPlanVersion(draftVersion.planVersionId, draftVersion.planVersionRevision); push("Versión del presupuesto de costes aprobada.", "success"); onCostsChanged(); }
    catch (cause) { push((cause as { message?: string }).message ?? "No se pudo aprobar la versión.", "error"); }
    finally { setPendingId(null); }
  };
  const discard = async (row: CostPlanEntryDTO) => {
    const accepted = await confirm({ title: "Eliminar previsión en borrador", message: <>Se eliminará <strong>{row.description}</strong>. Los registros ya aprobados no se ven afectados.</>, confirmLabel: "Eliminar", variant: "danger" });
    if (!accepted) return; setPendingId(row.id);
    try { await api.discardCostPlanEntry(row.id, row.revision); push("Previsión en borrador eliminada.", "success"); onCostsChanged(); }
    catch (cause) { push((cause as { message?: string }).message ?? "No se pudo eliminar la previsión.", "error"); }
    finally { setPendingId(null); }
  };
  const approveCommitment = async (row: CostPlanEntryDTO) => {
    const accepted = await confirm({ title: "Aprobar compromiso", message: <>El compromiso con <strong>{row.partyName}</strong> por <strong>{cents(row.amountCents)}</strong> se incorporará al coste comprometido de la obra.</>, confirmLabel: "Aprobar compromiso" });
    if (!accepted) return; setPendingId(row.id);
    try { await api.approveCostPlanEntry(row.id, row.revision); push("Compromiso aprobado.", "success"); onCostsChanged(); }
    catch (cause) { push((cause as { message?: string }).message ?? "No se pudo aprobar el compromiso.", "error"); }
    finally { setPendingId(null); }
  };
  const rowActions = (row: CostPlanEntryDTO) => <div className="finance-row-actions">
    {!project.archivedAt && canEditCostPlanEntry(row) && <Button small variant="ghost" disabled={pendingId !== null}
      aria-label={`Editar ${row.description}`} onClick={() => setEditing(row)}>Editar</Button>}
    {row.kind === "commitment" && <Button small variant="ghost" onClick={() => onFiles({ targetType: "cost_plan_entry", targetId: row.id, label: row.description, kinds: ["offer", "purchase_order"] })}>Archivos</Button>}
    {row.status === "draft" && <Button small variant="ghost" loading={pendingId === row.id} disabled={pendingId !== null} onClick={() => void discard(row)}>Eliminar</Button>}
    {row.kind === "commitment" && row.status === "draft" && <Button small disabled={pendingId !== null || Boolean(project.archivedAt)} onClick={() => void approveCommitment(row)}>Aprobar</Button>}
    {row.kind === "commitment" && row.status === "approved" && <Button small variant="ghost" disabled={pendingId !== null} onClick={() => setCorrection({ type: "entry", item: row })}>Cancelar</Button>}
  </div>;
  return <section>
    <ExpenseCapturePanel key={project.id} api={api} filesApi={filesApi} project={project} onExpensePosted={onCostsChanged} onLinkPayment={onLinkPayment} />
    <div className="finance-section-heading"><div><h2 className="finance-section-title">Plan de costes</h2><p className="finance-section-description">Presupuesto interno objetivo y compromisos asumidos con proveedores o profesionales.</p></div><div className="finance-row-actions"><Button small variant="ghost" disabled={Boolean(project.archivedAt)} onClick={() => onCreate("commitment")}>Nuevo compromiso</Button><Button small disabled={Boolean(project.archivedAt)} onClick={() => onCreate("budget")}>Añadir al presupuesto</Button></div></div>
    {project.archivedAt && <p className="finance-form__notice">Esta obra está archivada. Puedes consultar su histórico financiero y efectuar correcciones trazables, pero no crear ni aprobar nuevas previsiones.</p>}
    <div className="finance-version-grid">
      <article><span>Versión en preparación</span>{draftBudget.loading ? <><strong>Cargando…</strong><small>Consultando la versión de trabajo.</small></> : draftBudget.error ? <><strong>No disponible</strong><small>{draftBudget.error}</small><Button small variant="ghost" onClick={() => void draftBudget.refresh()}>Reintentar</Button></> : draftVersion ? <><strong>Presupuesto v{draftVersion.planVersionNumber}</strong><small>{draftBudget.data?.total} líneas en borrador</small><Button small loading={pendingId === draftVersion.planVersionId} disabled={pendingId !== null || Boolean(project.archivedAt)} onClick={() => void approveVersion()}>Aprobar versión completa</Button></> : <><strong>Sin borrador</strong><small>Añade una línea para iniciar una nueva versión.</small></>}</article>
      <article><span>Presupuesto activo</span>{approvedBudget.loading ? <><strong>Cargando…</strong><small>Consultando el presupuesto aprobado.</small></> : approvedBudget.error ? <><strong>No disponible</strong><small>{approvedBudget.error}</small><Button small variant="ghost" onClick={() => void approvedBudget.refresh()}>Reintentar</Button></> : approvedVersion ? <><strong>Versión {approvedVersion.planVersionNumber}</strong><small>Aprobada y usada en la proyección</small><Button small variant="ghost" disabled={pendingId !== null} onClick={() => setCorrection({ type: "version", item: approvedVersion })}>Cancelar versión</Button></> : <><strong>Sin aprobar</strong><small>El margen proyectado aún no está disponible.</small></>}</article>
    </div>
    <div className="private-filter-bar finance-filters"><Input aria-label="Buscar en el plan de costes" placeholder="Buscar por descripción, categoría o contraparte…" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} /><div className="finance-filters__options"><Select aria-label="Tipo de previsión" value={kind} onChange={event => { setKind(event.target.value as typeof kind); setPage(1); }}><option value="">Todos los tipos</option><option value="budget">Presupuesto</option><option value="commitment">Compromisos</option></Select><Select aria-label="Estado de la previsión" value={status} onChange={event => { setStatus(event.target.value as typeof status); setPage(1); }}><option value="">Todos los estados</option><option value="draft">Borrador</option><option value="approved">Aprobada</option><option value="cancelled">Cancelada</option></Select></div></div>
    <DataTable data={resource.data?.items ?? []} columns={columns} rowKey={row => row.id} loading={resource.loading} error={resource.error} emptyMessage="No hay previsiones que coincidan con los filtros" actions={rowActions} />
    <Pagination value={resource.data} page={page} setPage={setPage} loading={resource.loading} />
    {editing && editing.projectId === project.id && <CostPlanEntryFormModal key={editing.id} api={api} project={project}
      initialKind={editing.kind} entry={editing} onClose={() => { setEditing(null); void resource.refresh(); }}
      onCreated={() => { setEditing(null); onCostsChanged(); push("Borrador de costes actualizado.", "success"); }} />}
    {correction && <CorrectionReasonModal title={correction.type === "version" ? "Cancelar presupuesto activo" : "Cancelar compromiso"} description={correction.type === "version" ? "La versión completa dejará de utilizarse en la proyección, pero conservará su histórico." : "El compromiso dejará de computar como coste comprometido y conservará su trazabilidad."} actionLabel="Cancelar" onClose={() => setCorrection(null)} onSubmit={async reason => { const selected = correction; const row = selected.item; setPendingId(row.id); try { if (selected.type === "version") { if (!row.planVersionId || row.planVersionRevision === null) throw new Error("La versión ya no está disponible; actualiza el plan de costes."); await api.cancelCostPlanVersion(row.planVersionId, row.planVersionRevision, reason); } else await api.cancelCostPlanEntry(row.id, row.revision, reason); setCorrection(null); onCostsChanged(); push(selected.type === "version" ? "Versión del presupuesto cancelada." : "Compromiso cancelado.", "success"); } finally { setPendingId(null); } }} />}
  </section>;
}

function ObligationsPanel({ api, projectId, obligationId, onShowAll, refreshVersion, onVoid, onFiles, onPay, onLink }: { api: FinanceApi; projectId: number; obligationId?: string; onShowAll: () => void; refreshVersion: number; onVoid: (item: FinancialObligationDTO) => void; onFiles: (target: AttachmentTarget) => void; onPay?: (item: FinancialObligationDTO) => void; onLink?: (item: FinancialObligationDTO) => void }) {
  const [page, setPage] = useState(1); const [search, setSearch] = useState(""); const [status, setStatus] = useState<ObligationStatus | "">("");
  const [postingId, setPostingId] = useState<string | null>(null); const [discardingId, setDiscardingId] = useState<string | null>(null); const confirm = useConfirm(); const { push } = useNotifications();
  const deferred = useDeferredValue(search);
  const resource = useResource(signal => api.obligations({ page, limit: 20, projectId, obligationId, search: deferred, status }, signal), [api, page, projectId, obligationId, deferred, status, refreshVersion]);
  const columns: ColumnDef<FinancialObligationDTO>[] = [
    { key: "source", header: "Documento", render: row => <><strong>{sourceLabel[row.sourceType] ?? row.sourceType}</strong><small className="finance-cell-note">{row.sourceId}</small></> },
    { key: "party", header: "Contraparte", render: row => row.partyName },
    { key: "total", header: "Total", align: "right", render: row => cents(row.grossCents) },
    { key: "allocated", header: "Conciliado", align: "right", render: row => <>{cents(row.allocatedCents)}{row.status === "posted" && <small className="finance-cell-note">
      {row.direction === "payable" && row.grossCents === row.allocatedCents ? "Pagado" : `Pendiente ${cents(Math.max(0, row.grossCents - row.allocatedCents))}`}
    </small>}</> },
    { key: "status", header: "Estado", render: row => <Badge color={obligationStatus[row.status].color}>{obligationStatus[row.status].label}</Badge> },
  ];
  const rowActions = (row: FinancialObligationDTO) => <div className="finance-row-actions">
    {onLink && row.status !== "voided" && row.grossCents > row.allocatedCents &&
      <Button small onClick={() => onLink(row)}>{row.direction === "receivable" ? "Vincular cobro existente" : "Vincular pago existente"}</Button>}
    {onPay && canRecordDocumentPayment(row, row.allocatedCents) && <Button small variant="ghost" aria-label={`Registrar pago de ${row.sourceId}`} onClick={() => onPay(row)}>Registrar pago nuevo</Button>}
    {(row.sourceType === "supplier_invoice" || row.sourceType === "expense_receipt") && <Button small variant="ghost" onClick={() => onFiles({ targetType: "obligation", targetId: row.id, label: row.sourceId, kinds: [row.sourceType as FinancialAttachmentKind] })}>Archivos</Button>}
    {row.status === "draft" && <>{!row.historicalOriginId && <Button small variant="ghost" loading={discardingId === row.id} disabled={postingId !== null || discardingId !== null} onClick={async () => { const accepted = await confirm({ title: "Eliminar borrador", message: <>Se eliminará el borrador <strong>{row.sourceId}</strong>. Esta acción no afecta al registro contable porque todavía no se ha contabilizado.</>, confirmLabel: "Eliminar", variant: "danger" }); if (!accepted) return; setDiscardingId(row.id); try { await api.discardObligation(row.id, row.revision); push("Borrador eliminado.", "success"); await resource.refresh(); } catch (cause) { push((cause as { message?: string }).message ?? "No se pudo eliminar.", "error"); } finally { setDiscardingId(null); } }}>Eliminar</Button>}<Button small loading={postingId === row.id} disabled={postingId !== null || discardingId !== null} onClick={async () => { const accepted = await confirm({ title: "Contabilizar documento", message: <>El documento de <strong>{row.partyName}</strong> por <strong>{cents(row.grossCents)}</strong> quedará inmutable. Las correcciones posteriores requerirán anulación.</>, confirmLabel: "Contabilizar" }); if (!accepted) return; setPostingId(row.id); try { await api.postObligation(row.id, row.revision); push("Documento contabilizado.", "success"); await resource.refresh(); } catch (cause) { push((cause as { message?: string }).message ?? "No se pudo contabilizar.", "error"); } finally { setPostingId(null); } }}>Contabilizar</Button></>}
    {row.status === "posted" && row.allocatedCents === 0 && <Button small variant="ghost" onClick={() => onVoid(row)}>Anular</Button>}
  </div>;
  return <ListPanel title="Documentos de la obra" description={obligationId ? "Consulta el documento seleccionado y su saldo." : "Derechos de cobro y obligaciones de pago vinculados a la obra seleccionada."}
    search={search} setSearch={obligationId ? undefined : value => { setSearch(value); setPage(1); }}
    filter={obligationId ? <Button small variant="ghost" onClick={onShowAll}>Ver todos los documentos</Button> : <Select aria-label="Estado del documento" value={status} onChange={event => { setStatus(event.target.value as typeof status); setPage(1); }}><option value="">Todos los estados</option><option value="draft">Borrador</option><option value="posted">Contabilizada</option><option value="voided">Anulada</option></Select>}>
    <DataTable data={resource.data?.items ?? []} columns={columns} rowKey={row => row.id} loading={resource.loading} error={resource.error} emptyMessage={obligationId ? "El documento vinculado no está disponible en esta obra" : "No hay documentos financieros para esta obra"} actions={rowActions} />
    {resource.error && <Button small variant="ghost" onClick={() => void resource.refresh()}>Reintentar documentos</Button>}
    <Pagination value={resource.data} page={page} setPage={setPage} loading={resource.loading} />
  </ListPanel>;
}

function MovementsPanel({ api, movementId, onShowAll, refreshVersion, onReconcile, onHistory, onReverse }: { api: FinanceApi; movementId?: string; onShowAll: () => void; refreshVersion: number; onReconcile: (movement: CashMovementDTO) => void; onHistory: (movement: CashMovementDTO) => void; onReverse: (movement: CashMovementDTO) => void }) {
  const [page, setPage] = useState(1); const [search, setSearch] = useState(""); const [status, setStatus] = useState<MovementStatus | "">(""); const [pending, setPending] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null); const [discardingId, setDiscardingId] = useState<string | null>(null); const confirm = useConfirm(); const { push } = useNotifications();
  const deferred = useDeferredValue(search);
  const resource = useResource(signal => api.movements({ page, limit: 20, movementId, search: deferred, status, unallocatedOnly: pending || undefined }, signal), [api, page, movementId, deferred, status, pending, refreshVersion]);
  const totals = useResource(signal => api.companyCashTotals(signal), [api, refreshVersion]);
  const cashBox = useResource(signal => api.cashBox(signal), [api, refreshVersion]);
  const bankAccounts = useResource(signal => api.bankAccounts(signal), [api, refreshVersion]);
  const [bankMovement, setBankMovement] = useState<CashMovementDTO | null>(null);
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [chartRevision, setChartRevision] = useState(0);
  const assignToCashBox = async (item: CashMovementDTO) => {
    const assigned = !item.cashBoxAssigned;
    setAssigningId(item.id);
    try {
      await api.assignCashBoxMovement(item, assigned);
      push(assigned ? "Movimiento asignado a la caja de efectivo." : "Movimiento retirado de la caja de efectivo.", "success");
    } catch (cause) {
      push((cause as { message?: string }).message ?? "No se pudo actualizar la asignación.", "error");
    } finally {
      await Promise.all([resource.refresh(), cashBox.refresh()]);
      setChartRevision(value => value + 1);
      setAssigningId(null);
    }
  };
  const confirmMovement = async (row: CashMovementDTO) => {
    const accepted = await confirm({ title: "Confirmar movimiento", message: <>El {row.direction === "inflow" ? "cobro" : "pago"} de <strong>{row.partyName}</strong> por <strong>{cents(row.amountCents)}</strong> quedará inmutable. Después podrás conciliarlo con sus documentos.</>, confirmLabel: "Confirmar" });
    if (!accepted) return;
    setConfirmingId(row.id);
    try {
      await api.confirmMovement(row.id, row.revision);
      push("Movimiento confirmado.", "success");
      await Promise.all([resource.refresh(), totals.refresh(), cashBox.refresh(), bankAccounts.refresh()]);
      setChartRevision(value => value + 1);
    } catch (cause) {
      push((cause as { message?: string }).message ?? "No se pudo confirmar.", "error");
    } finally { setConfirmingId(null); }
  };
  const lastPage = resource.data?.pages;
  const recoveringPage = !resource.loading && !resource.error && resource.data?.page === page && lastPage !== undefined && page > lastPage;
  useEffect(() => {
    if (recoveringPage) setPage(lastPage);
  }, [recoveringPage, lastPage]);
  const hasFilters = Boolean(search.trim() || status || pending);
  const clearFilters = () => {
    setPage(1);
    setSearch("");
    setStatus("");
    setPending(false);
  };
  const columns: ColumnDef<CashMovementDTO>[] = [
    { key: "movement", header: "Movimiento", render: row => <><strong>{row.direction === "inflow" ? "Cobro" : "Pago"} · {formatDate(row.occurredOn)}</strong><small className="finance-cell-note">{row.reference ?? "Sin referencia"}</small>
      {row.status === "confirmed" && row.allocatedCents < row.amountCents && <Button small onClick={() => onReconcile(row)}>Conciliar</Button>}</> },
    { key: "party", header: "Contraparte", render: row => row.partyName },
    { key: "amount", header: "Importe", align: "right", render: row => cents(row.amountCents) },
    { key: "allocated", header: "Conciliación", align: "right", render: row => {
      if (row.status !== "confirmed") return "—";
      const remaining = row.amountCents - row.allocatedCents;
      if (remaining === 0) return "Conciliación completa";
      return <>{row.allocatedCents > 0 && <span>{cents(row.allocatedCents)} conciliados</span>}
        <small className="finance-cell-note">Pendiente {cents(remaining)}</small></>;
    } },
    { key: "status", header: "Estado", render: row => <Badge color={movementStatus[row.status].color}>{movementStatus[row.status].label}</Badge> },
    { key: "treasury-account", header: "Cuenta", render: row => {
      if (row.method !== "cash") {
        if (row.status !== "confirmed" || !bankAccounts.data || bankAccounts.error) return "—";
        const account = bankAccounts.data.find(item => item.id === row.bankAccountId);
        const eligible = bankAccounts.data.some(item => canAssignToBankAccount(row, item.openingOn));
        return <><small className="finance-cell-note">{account?.name ?? "Sin cuenta bancaria"}</small>
          {eligible && <Button small variant="ghost" aria-label={`Asignar cuenta bancaria: ${row.reference ?? row.partyName}`}
            onClick={() => setBankMovement(row)}>{account ? "Cambiar cuenta" : "Asignar cuenta"}</Button>}</>;
      }
      if (!cashBox.data || cashBox.error || row.method !== "cash" || row.status !== "confirmed") return "—";
      if (row.occurredOn < cashBox.data.openingOn) return "Anterior a la apertura";
      return <><small className="finance-cell-note">{row.cashBoxAssigned ? "Caja de efectivo" : "Efectivo sin asignar"}</small>
        <Button small variant="ghost" loading={assigningId === row.id} disabled={assigningId !== null}
          aria-label={`${row.cashBoxAssigned ? "Quitar de efectivo" : "Asignar a efectivo"}: ${row.reference ?? row.partyName}`}
          onClick={() => void assignToCashBox(row)}>{row.cashBoxAssigned ? "Quitar de efectivo" : "Asignar a efectivo"}</Button></>;
    } },
  ];
  return <ListPanel title="Caja real de la empresa" description="Totales de toda la empresa. Los filtros se aplican al listado de movimientos." summary={<>
    {totals.loading && !totals.data ? <p role="status">Cargando totales de caja…</p> : totals.error
      ? <div className="finance-error" role="alert"><p>{totals.error}</p><Button small variant="ghost" onClick={() => void totals.refresh()}>Reintentar totales</Button></div>
      : totals.data && <section className="finance-stat-grid finance-cash-totals" aria-label="Totales de caja">
        <StatCard label="Cobros confirmados" value={cents(totals.data.confirmedReceiptsCents)} accent="#47715c" />
        <StatCard label="Pagos confirmados" value={cents(totals.data.confirmedPaymentsCents)} accent="#8b674f" />
        <StatCard label="Flujo neto registrado" value={cents(totals.data.netCashCents)} hint="Cobros menos pagos confirmados" accent={totals.data.netCashCents >= 0 ? "#47715c" : "#a5463e"} />
      </section>}
    {bankMovement && bankAccounts.data && <BankAssignmentModal api={api} item={bankMovement} accounts={bankAccounts.data}
      onClose={() => { setBankMovement(null); void resource.refresh(); }}
      onUpdated={() => { setBankMovement(null); void resource.refresh(); void bankAccounts.refresh(); setChartRevision(value => value + 1); push("Cuenta bancaria actualizada.", "success"); }} />}
  </>} search={search} setSearch={movementId ? undefined : value => { setSearch(value); setPage(1); }} filter={movementId ? <Button small variant="ghost" onClick={onShowAll}>Ver todos los movimientos</Button> : <>
    <Select aria-label="Estado del movimiento" value={status} disabled={pending} onChange={event => { setStatus(event.target.value as typeof status); setPage(1); }}>
      <option value="">Todos los estados</option><option value="draft">Borrador</option><option value="confirmed">Confirmado</option><option value="reversed">Revertido</option>
    </Select>
    <label className="finance-check"><input type="checkbox" checked={pending} onChange={event => {
      const checked = event.target.checked;
      setPending(checked);
      setStatus(checked ? "confirmed" : "");
      setPage(1);
    }} /> Solo pendientes de conciliar</label>
    {hasFilters && <Button small variant="ghost" onClick={clearFilters}>Quitar filtros</Button>}
  </>}>
    {resource.error ? <ErrorState message={resource.error} retry={resource.refresh} /> :
    <DataTable data={resource.data?.items ?? []} columns={columns} rowKey={row => row.id} loading={resource.loading} error={resource.error} emptyMessage={hasFilters ? "No hay movimientos que coincidan con los filtros" : "Aún no hay cobros ni pagos registrados"} actions={row => row.status === "draft" ? <div className="finance-row-actions"><Button small variant="ghost" loading={discardingId === row.id} disabled={confirmingId !== null || discardingId !== null} onClick={async () => { const accepted = await confirm({ title: "Eliminar borrador", message: <>Se eliminará el borrador de <strong>{row.partyName}</strong> por <strong>{cents(row.amountCents)}</strong>. No afectará a la caja porque todavía no está confirmado.</>, confirmLabel: "Eliminar", variant: "danger" }); if (!accepted) return; setDiscardingId(row.id); try { await api.discardMovement(row.id, row.revision); push("Borrador eliminado.", "success"); await resource.refresh(); } catch (cause) { push((cause as { message?: string }).message ?? "No se pudo eliminar.", "error"); } finally { setDiscardingId(null); } }}>Eliminar</Button><Button small loading={confirmingId === row.id} disabled={confirmingId !== null || discardingId !== null} onClick={() => void confirmMovement(row)}>Confirmar</Button></div> : row.status === "confirmed" ? <div className="finance-row-actions"><Button small variant="ghost" onClick={() => onHistory(row)}>Histórico</Button>{row.allocatedCents === 0 && <Button small variant="ghost" onClick={() => onReverse(row)}>Revertir</Button>}</div> : row.status === "reversed" ? <Button small variant="ghost" onClick={() => onHistory(row)}>Histórico</Button> : undefined} />}
    <Pagination value={resource.data} page={page} setPage={setPage} loading={resource.loading} />
    <CashCharts api={api} accounts={bankAccounts.error ? [] : bankAccounts.data ?? []} box={cashBox.error ? null : cashBox.data}
      refreshVersion={refreshVersion + chartRevision} />
    <CashBoxPanel api={api} resource={cashBox} />
    <BankAccountsPanel api={api} resource={bankAccounts} />
    <TreasuryTransfersPanel api={api} accounts={bankAccounts.error ? [] : bankAccounts.data ?? []}
      cashBox={cashBox.error ? null : cashBox.data} refreshVersion={refreshVersion}
      onUpdated={() => { void cashBox.refresh(); void bankAccounts.refresh(); }} />
    <TreasuryBalanceChecksPanel api={api} accounts={bankAccounts.error ? [] : bankAccounts.data ?? []}
      cashBox={cashBox.error ? null : cashBox.data} refreshVersion={refreshVersion}
      onRefreshAccounts={async () => { await Promise.all([cashBox.refresh(), bankAccounts.refresh()]); setChartRevision(value => value + 1); }} />
  </ListPanel>;
}

function PartiesPanel({ api, refreshVersion, onEdit }: { api: FinanceApi; refreshVersion: number; onEdit: (party: FinancialPartyDTO) => void }) {
  const [page, setPage] = useState(1); const [search, setSearch] = useState(""); const [kind, setKind] = useState<PartyKind | "">("");
  const deferred = useDeferredValue(search);
  const resource = useResource(signal => api.parties({ page, limit: 20, search: deferred, kind, status: "active" }, signal), [api, page, deferred, kind, refreshVersion]);
  useEffect(() => {
    if (!resource.loading && !resource.error && resource.data?.page === page && page > resource.data.pages) {
      setPage(resource.data.pages);
    }
  }, [page, resource.data, resource.error, resource.loading]);
  const columns: ColumnDef<FinancialPartyDTO>[] = [
    { key: "name", header: "Nombre", render: row => <strong>{row.name}</strong> },
    { key: "kind", header: "Tipo", render: row => partyKind[row.kind] },
    { key: "linked", header: "Vinculación", render: row => row.userId ? `Usuario ${row.userId}` :
      row.historicalProjectId ? "Cliente de obra histórica · Sin cuenta" : "Registro externo" },
    { key: "status", header: "Estado", render: row => <Badge color="#47715c">Activa</Badge> },
  ];
  return <ListPanel title="Contrapartes financieras" description="Clientes, profesionales y proveedores disponibles para registrar documentos o movimientos." search={search} setSearch={value => { setSearch(value); setPage(1); }} filter={<Select aria-label="Tipo de contraparte" value={kind} onChange={event => { setKind(event.target.value as typeof kind); setPage(1); }}><option value="">Todos los tipos</option><option value="client">Clientes</option><option value="supplier">Proveedores</option><option value="professional">Profesionales</option><option value="other">Otros</option></Select>}>
    <DataTable data={resource.data?.items ?? []} columns={columns} rowKey={row => row.id} loading={resource.loading} error={resource.error} emptyMessage="No hay contrapartes que coincidan con los filtros"
      actions={row => <Button small variant="ghost" aria-label={`Editar contraparte ${row.name}`} onClick={() => onEdit(row)}>Editar</Button>} />
    <Pagination value={resource.data} page={page} setPage={setPage} loading={resource.loading} />
  </ListPanel>;
}

function ListPanel({ title, description, summary, search, setSearch, filter, children }: { title: string; description: string; summary?: ReactNode; search: string; setSearch?: (value: string) => void; filter: ReactNode; children: ReactNode }) {
  return <section><h2 className="finance-section-title">{title}</h2><p className="finance-section-description">{description}</p>{summary}<div className="private-filter-bar finance-filters">{setSearch && <Input aria-label={`Buscar en ${title}`} placeholder="Buscar por referencia o contraparte…" value={search} onChange={event => setSearch(event.target.value)} />}<div className="finance-filters__options">{filter}</div></div>{children}</section>;
}
function Pagination<T>({ value, page, setPage, loading }: { value: FinancePage<T> | null; page: number; setPage: (page: number) => void; loading: boolean }) {
  if (!value || value.pages <= 1) return null;
  return <nav className="private-pagination finance-pagination" aria-label="Páginas"><Button small variant="ghost" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Anterior</Button><span>Página {value.page} de {value.pages}</span><Button small variant="ghost" disabled={page >= value.pages || loading} onClick={() => setPage(page + 1)}>Siguiente</Button></nav>;
}
function Loading() { return <div className="finance-loading"><Spinner size={28} /></div>; }
function ErrorState({ message, retry }: { message: string; retry: () => Promise<void> }) { return <div className="finance-error" role="alert"><p>{message}</p><Button small variant="ghost" onClick={() => void retry()}>Reintentar</Button></div>; }
