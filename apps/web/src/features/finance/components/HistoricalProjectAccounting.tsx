import { useState } from "react";
import { historicalProjectKey, readHistoricalProjectParts, readHistoricalProjectScope } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { formatDate, formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal, Select } from "@/shared/ui";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import type { FinanceApi } from "../api/finance.api";
import { HistoricalExpenseBatch } from "./HistoricalExpenseBatch";
import "../finance.css";

const pageSize = 15;
const amount = (cents: number) => formatMoney(cents / 100);

interface Props { api: FinanceApi; project: ProjectDTO; onUpdated: (project: ProjectDTO) => void }

export function HistoricalProjectAccounting({ api, project, onUpdated }: Props) {
  const [open, setOpen] = useState(false);
  return <details className="project-detail__section" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Contabilidad importada</summary>
    {open && <HistoricalEntries key={project.id} api={api} project={project} onUpdated={onUpdated} />}
  </details>;
}

function HistoricalEntries({ api, project, onUpdated }: Props) {
  const { id: projectId, nombre: projectName, archivedAt: archived } = project;
  const history = useResource(signal => api.historicalImports(projectId, signal), [api, projectId]);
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
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  const currentPage = Math.min(page, pages);
  const statusLabel = { pending: "Pendiente de revisión", created: "Documento creado", linked: "Vinculado" };
  const closeReview = () => { setReview(false); void history.refresh(); };
  return <>
    {(project.historicalAccounting || (!archived && sources.length > 0)) &&
      <HistoricalProjectSheets api={api} project={project} sources={sources} onUpdated={onUpdated} />}
    {!entries.length ? <p>Esta obra aún no tiene apuntes importados.</p> : <>
    <p>{entries.length === 1 ? "1 apunte guardado" : `${entries.length} apuntes guardados`} · {pending} por revisar</p>
    <p>Ingresos del CSV {amount(income)} · Gastos netos del CSV {amount(expense)}</p>
    <p>Estos importes corresponden al archivo de origen. Los movimientos confirmados se consultan en Caja real.</p>
    {!archived && <Button small variant="ghost" onClick={() => setReview(true)}>Revisar apuntes guardados</Button>}
    {review && <Modal open onClose={locked ? undefined : closeReview} unclosable={locked} width={880} title="Revisar contabilidad importada" className="finance-import-modal">
      <HistoricalExpenseBatch api={api} projectId={projectId} projectName={projectName}
        rows={entries.map(({ originId, row, details: { issue: _issue, ...details } }) => ({ originId, row, ...details }))}
        sourceIssues={new Map()} blocked={new Set()} useSavedIssues onBack={closeReview} backLabel="Cerrar revisión" onSaved={() => {}} setLocked={setLocked} />
    </Modal>}
    <ul>
      {entries.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(entry => {
        const { description, category, party, contract, date, income, expense } = entry.details;
        return <li key={entry.originId}>
          <strong>{description || party || "Apunte sin descripción"}</strong>
          <div>{[category, party, contract, date ? formatDate(date) : "Sin fecha"].filter(Boolean).join(" · ")}</div>
          <div>{[income ? `Ingreso ${amount(income)}` : "", expense ? `Gasto ${amount(expense)}` : "",
            entry.movementNeedsReview ? "Conciliación pendiente de revisar" : entry.movementStatus === "draft" ? "Borrador en Caja real" :
              entry.movementStatus === "reversed" ? "Movimiento revertido" : statusLabel[entry.status]].filter(Boolean).join(" · ")}</div>
        </li>;
      })}
    </ul>
    {pages > 1 && <div>
      <Button small variant="ghost" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Anterior</Button>
      <span> Página {currentPage} de {pages} </span>
      <Button small variant="ghost" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Siguiente</Button>
    </div>}
    </>}
  </>;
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
  return <section>
    <h3>Alcance y partidas históricas</h3>
    {scope && <dl className="finance-review">
      <div><dt>Trabajo contratado</dt><dd>{scope.scope}</dd></div>
      <div><dt>Presupuesto según el CSV</dt><dd>{amount(scope.budgetCents)}</dd></div>
      {scope.status && <div><dt>Estado según el CSV</dt><dd>{scope.status}</dd></div>}
      {scope.notes && <div><dt>Notas de origen</dt><dd>{scope.notes}</dd></div>}
    </dl>}
    {parts?.length && <details onToggle={event => setShowParts(event.currentTarget.open)}>
      <summary>Ver {parts.length} partidas presupuestadas</summary>
      {showParts && <ul>{parts.map(part => <li key={part.sourceRow}>
        <strong>{part.description}</strong>
        <div>{[part.contract, part.category].filter(Boolean).join(" · ")}</div>
        <div>Base original {amount(part.originalBaseCents)} · IVA original {amount(part.originalTaxCents)}</div>
        <div>Total original {amount(part.originalTotalCents)} · Total final con IVA {amount(part.finalTotalCents)}</div>
      </li>)}</ul>}
    </details>}
    {!project.archivedAt && sources.length > 0 && (!scope || !parts) && <details>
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
