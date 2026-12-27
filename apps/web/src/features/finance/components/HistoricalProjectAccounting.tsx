import { useState } from "react";
import { historicalCashDraft, historicalCashMatchAmount, historicalProjectKey, readHistoricalProjectParts, readHistoricalProjectScope } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { formatDate, formatMoney } from "@/shared/lib/formatters";
import { Badge, Button, Input, Modal, Select } from "@/shared/ui";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import type { FinanceApi } from "../api/finance.api";
import { HistoricalExpenseBatch } from "./HistoricalExpenseBatch";
import "../finance.css";
import "./historical-project-accounting.css";

const pageSize = 15;
const amount = (cents: number) => formatMoney(cents / 100);

interface Props { api: FinanceApi; project: ProjectDTO; onUpdated: (project: ProjectDTO) => void; refreshVersion?: number }

export function HistoricalProjectAccounting({ api, project, onUpdated, refreshVersion = 0 }: Props) {
  const [open, setOpen] = useState(Boolean(project.historical));
  return <details className="project-detail__section historical-accounting" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span>Contabilidad importada</span><span className="historical-accounting__summary-action" aria-hidden="true" /></summary>
    {open && <HistoricalEntries key={project.id} api={api} project={project} onUpdated={onUpdated} refreshVersion={refreshVersion} />}
  </details>;
}

function HistoricalEntries({ api, project, onUpdated, refreshVersion }: Props) {
  const { id: projectId, nombre: projectName, archivedAt: archived } = project;
  const history = useResource(signal => api.historicalImports(projectId, signal), [api, projectId, refreshVersion]);
  const [page, setPage] = useState(1);
  const [review, setReview] = useState(false);
  const [locked, setLocked] = useState(false);
  if (history.loading) return <p role="status">Cargando apuntes guardados…</p>;
  if (history.error) return <p role="alert">{history.error} <Button small variant="ghost" onClick={() => void history.refresh()}>Reintentar</Button></p>;
  const entries = history.data ?? [];
  const names = new Map<string, string>();
  for (const entry of entries) if (entry.details.project) names.set(historicalProjectKey(entry.details.project), entry.details.project);
  if (project.historical && !names.has(historicalProjectKey(projectName))) names.set(historicalProjectKey(projectName), projectName);
  const sources = [...names.values()];

  const income = entries.reduce((sum, item) => sum + item.details.income, 0);
  const expense = entries.reduce((sum, item) => sum + item.details.expense, 0);
  const pending = entries.filter(item => item.status === "pending").length;
  const confirmed = entries.filter(item => item.movementStatus === "confirmed" && !item.movementNeedsReview);
  const confirmedBalance = confirmed.reduce((sum, item) => {
    const movement = historicalCashDraft(item.details);
    return sum + (movement
      ? movement.amountCents * (movement.direction === "inflow" ? 1 : -1)
      : historicalCashMatchAmount(item.details) ?? 0);
  }, 0);
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  const currentPage = Math.min(page, pages);
  const statusLabel = { pending: "Pendiente de revisión", created: "Documento creado", linked: "Vinculado" };
  const closeReview = () => { setReview(false); void history.refresh(); };
  return <div className="historical-accounting__body">
    {!entries.length ? <p>Esta obra aún no tiene apuntes importados.</p> : <>
    <div className="historical-accounting__head">
      <div>
        <p>{entries.length === 1 ? "1 apunte guardado" : `${entries.length} apuntes guardados`} · {pending} por revisar</p>
        <small>Importes del archivo de origen. Consulta los movimientos confirmados en Caja real.</small>
      </div>
      {!archived && <Button small onClick={() => setReview(true)}>Revisar apuntes guardados</Button>}
    </div>
    <dl className="historical-accounting__totals">
      <div><dt>Ingresos del CSV</dt><dd>{amount(income)}</dd></div>
      <div><dt>Gastos netos del CSV</dt><dd>{amount(expense)}</dd></div>
      {confirmed.length > 0 && <div><dt>Saldo de movimientos confirmados vinculados</dt><dd>{amount(confirmedBalance)}</dd></div>}
    </dl>
    {review && <Modal open onClose={locked ? undefined : closeReview} unclosable={locked} width={880} title="Revisar contabilidad importada" className="finance-import-modal">
      <HistoricalExpenseBatch api={api} projectId={projectId} projectName={projectName}
        projectClientId={project.clienteId ?? null} historicalProject={Boolean(project.historical)}
        rows={entries.map(({ originId, row, details: { issue: _issue, ...details } }) => ({ originId, row, ...details }))}
        sourceIssues={new Map()} blocked={new Set()} useSavedIssues onBack={closeReview} onLeaveForCash={closeReview} backLabel="Cerrar revisión" onSaved={() => {}} setLocked={setLocked} />
    </Modal>}
    <ul className="historical-accounting__entries">
      {entries.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(entry => {
        const { description, category, party, contract, date, income, expense } = entry.details;
        return <li key={entry.originId}>
          <div>
            <strong>{description || party || "Apunte sin descripción"}</strong>
            <small>{[...new Set([category, party, contract].filter(Boolean)), date ? formatDate(date) : "Sin fecha"].join(" · ")}</small>
          </div>
          <div className="historical-accounting__entry-value">
            {[income ? `Ingreso ${amount(income)}` : "", expense ? `${expense < 0 ? "Ajuste de gasto" : "Gasto"} ${amount(expense)}` : ""].filter(Boolean).map(value => <strong key={value}>{value}</strong>)}
            <Badge color={entry.status === "pending" || entry.movementNeedsReview ? "#8f542f" : "#47715c"}>
              {entry.movementNeedsReview ? "En Caja real · Obra pendiente de conciliar" : entry.movementStatus === "draft" ? "Borrador en Caja real" :
                entry.movementStatus === "reversed" ? "Movimiento revertido" :
                  entry.movementStatus === "confirmed" ? "Confirmado en Caja real" : statusLabel[entry.status]}
            </Badge>
          </div>
        </li>;
      })}
    </ul>
    {pages > 1 && <div className="historical-accounting__pages">
      <Button small variant="ghost" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Anterior</Button>
      <span> Página {currentPage} de {pages} </span>
      <Button small variant="ghost" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Siguiente</Button>
    </div>}
    </>}
    {(project.historicalAccounting || (!archived && sources.length > 0)) &&
      <HistoricalProjectSheets api={api} project={project} sources={sources} onUpdated={onUpdated} />}
  </div>;
}

function HistoricalProjectSheets({ api, project, sources, onUpdated }: Props & { sources: string[] }) {
  const { scope, parts } = project.historicalAccounting ?? {};
  const [source, setSource] = useState(sources.length === 1 ? sources[0]! : "");
  const [kind, setKind] = useState<"scope" | "parts">(scope ? "parts" : "scope");
  const [selection, setSelection] = useState<{ csv: string; name: string; summary: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showParts, setShowParts] = useState(false);
  const readFile = async (file?: File) => {
    setError(""); setSelection(null);
    if (!file || !source) return;
    setBusy(true);
    try {
      if (!/\.csv$/i.test(file.name) || file.size > 350_000) throw new Error("Selecciona un CSV de hasta 350 kB.");
      const csv = await file.text();
      const summary = kind === "scope" ? readHistoricalProjectScope(csv, source).scope :
        `${readHistoricalProjectParts(csv, source).length} partidas presupuestadas`;
      setSelection({ csv, name: file.name, summary });
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!selection || !source || busy) return;
    setBusy(true); setError("");
    try {
      onUpdated(await api.importHistoricalProjectSheet(project.id, source, kind, selection.csv));
      setSelection(null);
      setKind(kind === "scope" ? "parts" : "scope");
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  return <section className="historical-accounting__sheets">
    <h3>Alcance y partidas históricas</h3>
    {scope && <dl className="finance-review">
      <div><dt>Trabajo contratado</dt><dd>{scope.scope}</dd></div>
      <div><dt>Presupuesto según el CSV</dt><dd>{amount(scope.budgetCents)}</dd></div>
      {scope.status && <div><dt>Estado según el CSV</dt><dd>{scope.status}</dd></div>}
      {scope.notes && <div><dt>Notas de origen</dt><dd>{scope.notes}</dd></div>}
    </dl>}
    {parts?.length && <details onToggle={event => setShowParts(event.currentTarget.open)}>
      <summary>Ver {parts.length} partidas presupuestadas</summary>
      {showParts && <ul className="historical-accounting__entries">{parts.map(part => <li key={part.sourceRow}>
        <strong>{part.description}</strong>
        <div>{[part.contract, part.category].filter(Boolean).join(" · ")}</div>
        <div>Base original {amount(part.originalBaseCents)} · IVA original {amount(part.originalTaxCents)}</div>
        <div>Total original {amount(part.originalTotalCents)} · Total final con IVA {amount(part.finalTotalCents)}</div>
      </li>)}</ul>}
    </details>}
    {!project.archivedAt && sources.length > 0 && (!scope || !parts) && <details className="historical-accounting__upload">
      <summary>Importar alcance o partidas</summary>
      <div className="finance-form">
        <Select label="Obra de origen" value={source} disabled={busy} onChange={event => { setSource(event.target.value); setSelection(null); setError(""); }}>
          <option value="">Selecciona la obra</option>
          {sources.map(name => <option key={name} value={name}>{name}</option>)}
        </Select>
        <Select label="Tipo de hoja" value={kind} disabled={busy} onChange={event => { setKind(event.target.value === "parts" ? "parts" : "scope"); setSelection(null); setError(""); }}>
          <option value="scope" disabled={Boolean(scope)}>Alcance de obra (04_Obras.csv)</option>
          <option value="parts" disabled={Boolean(parts)}>Presupuesto por partida</option>
        </Select>
        <Input key={`${source}:${kind}:${Boolean(selection)}`} label="Hoja CSV" type="file" accept=".csv,text/csv" disabled={busy || !source} onChange={event => void readFile(event.target.files?.[0])} />
        {selection && <p role="status">{selection.name} · {selection.summary}</p>}
        {error && <p role="alert">{error}</p>}
        <Button small disabled={!selection} loading={busy} onClick={() => void save()}>Guardar datos históricos</Button>
      </div>
    </details>}
  </section>;
}
