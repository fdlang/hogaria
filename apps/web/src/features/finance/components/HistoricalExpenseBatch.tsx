import { useId, useState } from "react";
import { expenseImportIssues, historicalCashMatchAmount, historicalExpenseDraftAmounts, possibleExpenseMatch, type ExpenseImportRow } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { Button, Input, Select } from "@/shared/ui";
import { formatMoney } from "@/shared/lib/formatters";
import type { CashMovementDTO, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";

const normalize = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").toLowerCase();
const reviewPageSize = 50;
const entriesPerPage = 10;
const reviewStatus = { pending: "Pendientes", created: "En borradores", linked: "Vinculados" } as const;
type ReviewStatus = keyof typeof reviewStatus;

export function HistoricalExpenseBatch({ api, projectId, projectName, rows, blocked, sourceIssues, onSaved, onBack, setLocked }: {
  api: FinanceApi; projectId: number; projectName: string; rows: ExpenseImportRow[]; blocked: ReadonlySet<number>;
  sourceIssues: ReadonlyMap<number, string>;
  onSaved: (row: number) => void; onBack: () => void; setLocked: (value: boolean) => void;
}) {
  const [references, setReferences] = useState<Record<number, string>>({});
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [results, setResults] = useState<Record<number, string>>({});
  const [linked, setLinked] = useState<Record<number, string>>({});
  const [types, setTypes] = useState<Record<number, string>>({});
  const [movementIds, setMovementIds] = useState<Record<number, string>>({});
  const [partyOverrides, setPartyOverrides] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [taxes, setTaxes] = useState<Record<number, string>>({});
  const [categories, setCategories] = useState<Record<number, string>>({});
  const [batchError, setBatchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<ReviewStatus>("pending");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number | null>(null);
  const panelId = useId();
  const needsCashMatches = rows.some(row => historicalCashMatchAmount(row) !== null);
  const review = useResource(async signal => {
    const [partyPage, documentPage, history, firstCaptures] = await Promise.all([
      api.parties({ page: 1, limit: reviewPageSize, status: "active" }, signal),
      api.obligations({ projectId, page: 1, limit: reviewPageSize, direction: "payable" }, signal),
      api.historicalImports(projectId, signal),
      api.expenseCaptures(projectId, signal),
    ]);
    const parties = [...partyPage.items];
    const documents = [...documentPage.items];
    for (let page = 2; page <= partyPage.pages; page++) parties.push(...(await api.parties({ page, limit: reviewPageSize, status: "active" }, signal)).items);
    for (let page = 2; page <= documentPage.pages; page++) documents.push(...(await api.obligations({ projectId, page, limit: reviewPageSize, direction: "payable" }, signal)).items);
    const movements: CashMovementDTO[] = [];
    if (needsCashMatches) {
      const first = await api.movements({ page: 1, limit: reviewPageSize, direction: "inflow", status: "confirmed" }, signal);
      movements.push(...first.items);
      for (let page = 2; page <= first.pages; page++) movements.push(...(await api.movements({ page, limit: reviewPageSize, direction: "inflow", status: "confirmed" }, signal)).items);
    }
    const captures = [...firstCaptures.items];
    for (let page = 2; page <= firstCaptures.pages; page++) captures.push(...(await api.expenseCaptures(projectId, signal, page)).items);
    return { parties, documents, history, movements, captures };
  }, [api, projectId, needsCashMatches]);
  const historyByOrigin = new Map(review.data?.history.map(item => [item.originId, item]));
  const entries = rows.map(row => {
    const parties = review.data?.parties.filter(party => party.kind !== "client" && normalize(party.name) === normalize(row.party)) ?? [];
    const party = partyOverrides[row.row] === undefined ? (parties.length === 1 ? parties[0] : undefined) :
      review.data?.parties.find(item => item.id === partyOverrides[row.row]);
    const reference = references[row.row]?.trim() ?? "";
    const documents = review.data?.documents.filter(doc => doc.status !== "voided" &&
      ((reference && normalize(doc.sourceId) === normalize(reference)) ||
        (doc.grossCents === row.expense && (doc.partyId === party?.id || normalize(doc.partyName) === normalize(row.party))))) ?? [];
    const tax = taxes[row.row] === undefined ? row.tax : eurosToCents(taxes[row.row] ?? "");
    const amounts = historicalExpenseDraftAmounts(row, tax);
    const issues = expenseImportIssues(row);
    const staged = row.originId ? historyByOrigin.get(row.originId) : undefined;
    const { row: _row, originId: _origin, ...original } = row;
    const details = { ...original, issue: sourceIssues.get(row.row) ?? "" };
    const differentSource = staged && Object.entries(details).some(([field, value]) => staged.details[field as keyof typeof details] !== value);
    const historical = differentSource ? undefined : staged;
    if (differentSource) issues.push("El contenido difiere del apunte registrado. Usa el archivo original para reanudar.");
    if (!row.originId) issues.push("Identificador de exportación sin formato de origen");
    const sourceIssue = sourceIssues.get(row.row);
    if (sourceIssue) issues.push(sourceIssue);
    if (row.income > 0) issues.push("Cotejar el cobro con su contrato y movimiento");
    if (!party && row.expense > 0) issues.push(parties.length ? "Hay varias contrapartes con este nombre" : "Falta una contraparte equivalente");
    if (amounts && row.reportedNet !== null && row.reportedNet !== amounts.baseCents) issues.push("La base del Excel requiere revisión");
    if (blocked.has(row.row)) issues.push("Revisar la coincidencia o el registro anterior");
    const captures = review.data?.captures.filter(item => item.status !== "rejected" && possibleExpenseMatch(row, item)) ?? [];
    if (captures.length) issues.push("Posible justificante existente. Comprueba el archivo antes de continuar.");
    const note = notes[row.row]?.trim() ?? "";
    const category = categories[row.row]?.trim() ?? row.category;
    const requiresNote = issues.length > 0 || tax !== row.tax;
    const canEnterReference = Boolean(party && amounts && row.originId && historical?.status === "pending");
    const sameReference = documents.some(doc => doc.partyId === party?.id && reference && normalize(doc.sourceId) === normalize(reference));
    const documentCotejoComplete = !documents.length || Boolean(reference && !sameReference && note.length >= 3);
    if (documents.length) issues.push("Posible documento existente");
    return { row, party, amounts, reference, documents, issues, historical, canEnterReference, captures,
      note, category, requiresNote, ready: canEnterReference && documentCotejoComplete && Boolean(category && (!requiresNote || note.length >= 3)) };
  });
  const candidates = entries.filter(entry => entry.ready && entry.reference && selected.has(entry.row.row) &&
    entry.historical?.status === "pending");
  const keyOf = (entry: typeof entries[number]) => JSON.stringify([entry.party?.id, normalize(entry.reference)]);
  const unique = new Set(candidates.map(keyOf)).size === candidates.length;
  const counts = { pending: 0, created: 0, linked: 0 };
  for (const entry of entries) counts[entry.historical?.status ?? "pending"]++;
  const search = normalize(query);
  const matching = entries.filter(({ row, historical, party }) =>
    (historical?.status ?? "pending") === filter &&
    normalize([row.row, row.description, row.party, row.category, party?.name].join(" ")).includes(search));
  const totalPages = Math.max(1, Math.ceil(matching.length / entriesPerPage));
  const currentPage = Math.min(page, totalPages);
  const visible = matching.slice((currentPage - 1) * entriesPerPage, currentPage * entriesPerPage);
  const totals = matching.reduce((sum, { row }) => ({
    income: sum.income + row.income, expense: sum.expense + row.expense,
  }), { income: 0, expense: 0 });
  const saveLink = async (row: ExpenseImportRow, partyId: string, target: { obligationId: string } | { movementId: string }) => {
    if (saving || !row.originId) return;
    setSaving(true); setLocked(true); setBatchError(null);
    try {
      const common = { projectId, originId: row.originId, partyId, reviewNote: notes[row.row] ?? "" };
      await api.reviewHistoricalImport("movementId" in target ? { ...common, ...target, action: "link_movement" } : { ...common, ...target, action: "link" });
      await review.refresh();
    } catch (error) { setBatchError((error as Error).message); }
    finally { setSaving(false); setLocked(false); }
  };
  const exportReview = () => {
    const csvCell = (value: string | number) => {
      const text = String(value);
      return `"${(typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
    };
    const csv = [
      ["Fila", "Obra en origen", "Obra en Hogaria", "Fecha", "Contraparte", "Concepto", "Ingreso céntimos", "Gasto céntimos", "Referencia revisada", "Documento en Hogaria", "Revisión", "Origen", "Movimiento en Hogaria", "Motivo"],
      ...entries.map(({ row, issues, reference, historical }) => [row.row, row.project, projectId, row.date ?? "", row.party,
        row.description, row.income, row.expense, reference, historical?.obligationId ?? "",
        historical?.status === "linked" ? "Vínculo revisado" :
          historical?.status === "created" ? "Guardado en Documentos" : results[row.row] || issues.join(" · ") || "Cotejar y seleccionar",
        row.originId ?? "", historical?.movementId ?? "", historical?.reviewNote ?? ""]),
    ].map(line => line.map(csvCell).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = `revision-contabilidad-obra-${projectId}.csv`; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const save = async () => {
    if (!candidates.length || !unique || saving || review.loading || review.error) return;
    setSaving(true); setLocked(true);
    let failed = false;
    try {
      for (const entry of candidates) {
        const { row, party, amounts, reference } = entry;
        if (!party || !amounts) continue;
        try {
          if (!row.originId) continue;
          const result = await api.reviewHistoricalImport({ projectId, originId: row.originId, partyId: party.id, action: "create",
            sourceType: types[row.row] ?? "expense_receipt", reference, category: entry.category, taxCents: amounts.taxCents, reviewNote: entry.note || undefined });
            if (result.status === "created") {
              onSaved(row.row);
              setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
            }
        } catch (error) {
          failed = true;
          setResults(current => ({ ...current, [row.row]: (error as { message?: string })?.message ?? "No se pudo guardar. Puedes reintentar." }));
        }
      }
      if (candidates.length && !failed) {
        setFilter("created"); setQuery(""); setPage(1); setExpanded(null);
      }
    } finally { await review.refresh(); setSaving(false); setLocked(false); }
  };
  return <>
    <h3>Revisar apuntes de {projectName}</h3>
    <p role="status">Lote guardado. Abre un apunte para cotejar su soporte o buscar una coincidencia.</p>
    {batchError && <p role="alert">{batchError}</p>}
    {review.loading && <p role="status">Cotejando contrapartes y documentos…</p>}
    {review.error && <p role="alert">{review.error} <Button small variant="ghost" onClick={() => void review.refresh()}>Reintentar cotejo</Button></p>}
    {!review.loading && !review.error && review.data && <>
      <div className="finance-import-filters">
        <Select label="Estado de los apuntes" value={filter} onChange={event => {
          setFilter(event.target.value as ReviewStatus); setPage(1); setExpanded(null);
        }}>
          {(Object.keys(reviewStatus) as ReviewStatus[]).map(status =>
            <option key={status} value={status}>{reviewStatus[status]} ({counts[status]})</option>)}
        </Select>
        <Input label="Buscar apuntes" type="search" value={query} placeholder="Concepto, contraparte o fila"
          onChange={event => { setQuery(event.target.value); setPage(1); setExpanded(null); }} />
      </div>
      {matching.length > 0 && <p className="finance-import-totals">
        Ingresos {formatMoney(totals.income / 100)} · Gastos netos {formatMoney(totals.expense / 100)}
      </p>}
      <ul className="finance-import-rows">
        {visible.map(({ row, party, reference, documents, issues, historical, canEnterReference, ready, note, category, requiresNote, captures }) => {
          const cashAmount = historicalCashMatchAmount(row);
          const cashOptions = review.data?.movements.filter(item => item.amountCents === cashAmount &&
            (!row.date || item.occurredOn === row.date)) ?? [];
          const chosenCash = cashOptions.find(item => item.id === movementIds[row.row]);
          const status = historical?.status === "created" ? "Guardado en Documentos" :
            historical?.status === "linked" ? (historical.movementId ? "Cobro vinculado" : "Documento vinculado") :
              results[row.row] ? "Error de guardado" : selected.has(row.row) ? "Seleccionado" :
                issues.length ? `${issues.length} ${issues.length === 1 ? "aviso" : "avisos"}` : "Pendiente";
          const rowPanel = `${panelId}-${row.row}`;
          const isExpanded = expanded === row.row;
          return <li key={row.row} className="finance-import-row">
            <button type="button" className="finance-import-row__summary" aria-label={`Revisar apunte ${row.row}`}
              aria-expanded={isExpanded} aria-controls={rowPanel} disabled={saving}
              onClick={() => setExpanded(current => current === row.row ? null : row.row)}>
              <span>
                <strong>{row.description || row.party || "Sin concepto"}</strong>
                <small>{[row.date ?? "Sin fecha", party?.name ?? row.party, `Fila ${row.row}`].filter(Boolean).join(" · ")}</small>
              </span>
              <span className="finance-import-row__amount">
                <strong>{formatMoney((row.income || row.expense) / 100)}</strong>
                <small>{status}</small>
              </span>
              <span className="finance-import-row__chevron" aria-hidden="true" />
            </button>
            <div className="finance-import-row__detail" id={rowPanel} hidden={!isExpanded}>
            {isExpanded && (historical?.status === "created" || historical?.status === "linked" ? <p>{status}</p> : <>
            {issues.length > 0 && <p>{issues.join(" · ")}</p>}
            {captures.length > 0 && <p>{captures.map(item => item.fileName).join(" · ")}</p>}
            {historical?.status === "pending" && cashAmount !== null && (cashOptions.length ? <>
              <Select label={`Cobro de Caja real para la fila ${row.row}`} value={chosenCash?.id ?? ""} disabled={saving}
                onChange={event => setMovementIds(current => ({ ...current, [row.row]: event.target.value }))}>
                <option value="">Selecciona el cobro cotejado</option>
                {cashOptions.map(item => <option key={item.id} value={item.id}>{item.occurredOn} · {item.partyName} · {item.reference ?? "Sin referencia"}</option>)}
              </Select>
              {chosenCash && <>
                <Input label={`Motivo del cotejo fila ${row.row}`} value={notes[row.row] ?? ""} maxLength={1000} disabled={saving}
                  onChange={event => setNotes(current => ({ ...current, [row.row]: event.target.value }))} />
                <Button small variant="ghost" disabled={saving || note.length < 3}
                  onClick={() => void saveLink(row, chosenCash.partyId, { movementId: chosenCash.id })}>Confirmar vínculo con Caja real</Button>
              </>}
            </> : <p>Sin cobro confirmado que coincida en importe y fecha.</p>)}
            {historical?.status === "pending" && row.expense > 0 && row.income === 0 && <>
              <div className="finance-form__grid">
                <Select label={`Contraparte de fila ${row.row}`} value={party?.id ?? ""} disabled={saving} onChange={event => {
                  setPartyOverrides(current => ({ ...current, [row.row]: event.target.value }));
                  setLinked(current => ({ ...current, [row.row]: "" }));
                  setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
                }}>
                  <option value="">Selecciona la contraparte</option>
                  {review.data?.parties.filter(item => item.kind !== "client").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
                <Input label={`IVA cotejado (€) fila ${row.row}`} inputMode="decimal" disabled={saving}
                  value={taxes[row.row] ?? (row.tax === null ? "" : (row.tax / 100).toFixed(2))}
                  onChange={event => {
                    setTaxes(current => ({ ...current, [row.row]: event.target.value }));
                    setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
                  }} />
                <Input label={`Categoría cotejada de fila ${row.row}`} value={category} maxLength={120} disabled={saving} onChange={event => {
                  setCategories(current => ({ ...current, [row.row]: event.target.value }));
                  setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
                }} />
              </div>
              {(requiresNote || documents.length > 0) && <Input label={`Motivo del cotejo fila ${row.row}`} value={notes[row.row] ?? ""}
                maxLength={1000} disabled={saving} onChange={event => {
                  setNotes(current => ({ ...current, [row.row]: event.target.value }));
                  setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
                }} />}
            </>}
            {documents.length > 0 && <label>Documento existente para la fila {row.row}
              <select value={linked[row.row] ?? ""} disabled={saving} onChange={event => {
                const id = event.target.value;
                setLinked(current => ({ ...current, [row.row]: id }));
              }}>
                <option value="">Pendiente de cotejo</option>
                {documents.filter(doc => doc.partyId === party?.id && doc.grossCents === row.expense).map(doc =>
                  <option key={doc.id} value={doc.id}>{doc.sourceId} · {doc.status === "draft" ? "Borrador" : "Contabilizado"}</option>)}
              </select>
            </label>}
            {historical?.status === "pending" && party && linked[row.row] && <Button small variant="ghost" disabled={saving || note.length < 3}
              onClick={() => void saveLink(row, party.id, { obligationId: linked[row.row]! })}>Confirmar vínculo fila {row.row}</Button>}
            {documents.filter(doc => doc.partyId !== party?.id || doc.grossCents !== row.expense).map(doc =>
              <small className="finance-cell-note" key={doc.id}>{doc.sourceId} · Revisar contraparte o importe</small>)}
            {canEnterReference && <Input label={`Referencia original de fila ${row.row}`} value={reference} maxLength={160} disabled={saving}
              onChange={event => {
                setReferences(current => ({ ...current, [row.row]: event.target.value }));
                setLinked(current => ({ ...current, [row.row]: "" }));
                setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
              }} />}
            {ready && reference && <label><input type="checkbox" checked={selected.has(row.row)} disabled={saving}
              onChange={event => setSelected(current => {
                const next = new Set(current);
                if (event.target.checked) next.add(row.row); else next.delete(row.row);
                return next;
              })} /> He cotejado el soporte de la fila {row.row}</label>}
            {canEnterReference && historical?.status === "pending" && <Select label={`Tipo de documento fila ${row.row}`}
              value={types[row.row] ?? "expense_receipt"} disabled={saving}
              onChange={event => {
                setTypes(current => ({ ...current, [row.row]: event.target.value }));
                setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
              }}>
              <option value="expense_receipt">Justificante de gasto</option>
              <option value="supplier_invoice">Factura de proveedor</option>
              {party?.kind === "professional" && <option value="work_entry">Parte de trabajo externo</option>}
            </Select>}
            {results[row.row] && <p role="alert">{results[row.row]}</p>}
          </>)}</div>
        </li>;
        })}
      </ul>
      {!visible.length && <p>No hay apuntes para esta selección.</p>}
      {totalPages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de revisión">
        <Button small variant="ghost" disabled={currentPage === 1} onClick={() => { setPage(currentPage - 1); setExpanded(null); }}>Anterior</Button>
        <span>Página {currentPage} de {totalPages}</span>
        <Button small variant="ghost" disabled={currentPage === totalPages} onClick={() => { setPage(currentPage + 1); setExpanded(null); }}>Siguiente</Button>
      </nav>}
    </>}
      {!unique && <p role="alert">Hay referencias repetidas para la misma contraparte. Revisa si corresponden al mismo documento.</p>}
    <footer className="finance-form__actions finance-import-actions">
      <Button variant="ghost" disabled={saving} onClick={onBack}>Volver al resultado</Button>
      <Button variant="ghost" disabled={saving || !review.data} onClick={exportReview}>Descargar revisión del lote</Button>
      {candidates.length > 0 && <Button loading={saving} disabled={!unique || review.loading || Boolean(review.error)}
        onClick={() => void save()}>{candidates.length === 1 ? "Guardar 1 borrador" : `Guardar ${candidates.length} borradores`}</Button>}
    </footer>
  </>;
}
