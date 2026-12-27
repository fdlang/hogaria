import { useState } from "react";
import { expenseImportIssues, historicalCashMatchAmount, historicalExpenseDraftAmounts, type ExpenseImportRow } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { Button, Input, Select } from "@/shared/ui";
import { formatMoney } from "@/shared/lib/formatters";
import type { CashMovementDTO, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";

const normalize = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").toLowerCase();

export function HistoricalExpenseBatch({ api, projectId, rows, blocked, sourceIssues, onSaved, onBack, setLocked }: {
  api: FinanceApi; projectId: number; rows: ExpenseImportRow[]; blocked: ReadonlySet<number>;
  sourceIssues?: ReadonlyMap<number, string>;
  onSaved: (row: number) => void; onBack: () => void; setLocked: (value: boolean) => void;
}) {
  const [references, setReferences] = useState<Record<number, string>>({});
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [results, setResults] = useState<Record<number, { message: string; done: boolean }>>({});
  const [linked, setLinked] = useState<Record<number, string>>({});
  const [types, setTypes] = useState<Record<number, string>>({});
  const [movementIds, setMovementIds] = useState<Record<number, string>>({});
  const [partyOverrides, setPartyOverrides] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [taxes, setTaxes] = useState<Record<number, string>>({});
  const [categories, setCategories] = useState<Record<number, string>>({});
  const [batchError, setBatchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const review = useResource(async signal => {
    const [partyPage, documentPage, history] = await Promise.all([
      api.parties({ page: 1, limit: 100, status: "active" }, signal),
      api.obligations({ projectId, page: 1, limit: 100, direction: "payable" }, signal),
      sourceIssues ? api.historicalImports(projectId, signal) : Promise.resolve([]),
    ]);
    const parties = [...partyPage.items];
    const documents = [...documentPage.items];
    for (let page = 2; page <= partyPage.pages; page++) parties.push(...(await api.parties({ page, limit: 100, status: "active" }, signal)).items);
    for (let page = 2; page <= documentPage.pages; page++) documents.push(...(await api.obligations({ projectId, page, limit: 100, direction: "payable" }, signal)).items);
    const movements: CashMovementDTO[] = [];
    if (sourceIssues && rows.some(row => historicalCashMatchAmount(row) !== null)) {
      const first = await api.movements({ page: 1, limit: 100, direction: "inflow", status: "confirmed" }, signal);
      movements.push(...first.items);
      for (let page = 2; page <= first.pages; page++) movements.push(...(await api.movements({ page, limit: 100, direction: "inflow", status: "confirmed" }, signal)).items);
    }
    return { parties, documents, history, movements };
  }, [api, projectId, Boolean(sourceIssues)]);
  const historyByOrigin = new Map(review.data?.history.map(item => [item.originId, item]));
  const entries = rows.map(row => {
    const parties = review.data?.parties.filter(party => party.kind !== "client" && normalize(party.name) === normalize(row.party)) ?? [];
    const party = partyOverrides[row.row] ? review.data?.parties.find(item => item.id === partyOverrides[row.row]) : (parties.length === 1 ? parties[0] : undefined);
    const reference = references[row.row]?.trim() ?? "";
    const documents = review.data?.documents.filter(doc => doc.status !== "voided" &&
      ((reference && normalize(doc.sourceId) === normalize(reference)) ||
        (doc.grossCents === row.expense && (doc.partyId === party?.id || normalize(doc.partyName) === normalize(row.party))))) ?? [];
    const tax = taxes[row.row] === undefined ? row.tax : eurosToCents(taxes[row.row] ?? "");
    const amounts = historicalExpenseDraftAmounts(row, tax);
    const issues = expenseImportIssues(row);
    const staged = row.originId ? historyByOrigin.get(row.originId) : undefined;
    const { row: _row, originId: _origin, ...original } = row;
    const details = { ...original, issue: sourceIssues?.get(row.row) ?? "" };
    const differentSource = staged && Object.entries(details).some(([field, value]) => staged.details[field as keyof typeof details] !== value);
    const historical = differentSource ? undefined : staged;
    if (differentSource) issues.push("El contenido difiere del apunte registrado. Usa el archivo original para reanudar.");
    if (sourceIssues && !row.originId) issues.push("Identificador de exportación sin formato de origen");
    const sourceIssue = sourceIssues?.get(row.row);
    if (sourceIssue) issues.push(sourceIssue);
    if (row.income > 0) issues.push("Cotejar el cobro con su contrato y movimiento");
    if (!party && row.expense > 0) issues.push(parties.length ? "Hay varias contrapartes con este nombre" : "Falta una contraparte equivalente");
    if (amounts && row.reportedNet !== null && row.reportedNet !== amounts.baseCents) issues.push("La base del Excel requiere revisión");
    if (blocked.has(row.row)) issues.push("Revisar la coincidencia o el registro anterior");
    const note = notes[row.row]?.trim() ?? "";
    const category = categories[row.row]?.trim() ?? row.category;
    const requiresNote = issues.length > 0 || tax !== row.tax;
    const canEnterReference = Boolean(party && amounts && (!sourceIssues ? !issues.length : row.originId && historical?.status === "pending"));
    const sameReference = documents.some(doc => reference && normalize(doc.sourceId) === normalize(reference));
    const documentCotejoComplete = !documents.length || Boolean(sourceIssues && reference && !sameReference && note.length >= 3);
    if (documents.length) issues.push("Posible documento existente");
    return { row, party, amounts, reference, documents, issues, historical, canEnterReference,
      note, category, requiresNote, ready: canEnterReference && documentCotejoComplete && (!sourceIssues || Boolean(category && (!requiresNote || note.length >= 3))) };
  });
  const candidates = entries.filter(entry => entry.ready && entry.reference && selected.has(entry.row.row) && !results[entry.row.row]?.done &&
    (!sourceIssues || entry.historical?.status === "pending"));
  const keyOf = (entry: typeof entries[number]) => JSON.stringify([entry.party?.id, normalize(entry.reference)]);
  const unique = new Set(candidates.map(keyOf)).size === candidates.length;
  const pending = entries.filter(entry => sourceIssues ? !entry.historical || entry.historical.status === "pending" :
    !linked[entry.row.row] && results[entry.row.row]?.message !== "Guardado en Documentos");
  const unregistered = rows.filter(row => row.originId && !historyByOrigin.has(row.originId)).length;
  const stage = async () => {
    if (saving || !sourceIssues || review.loading || review.error) return;
    setSaving(true); setLocked(true); setBatchError(null);
    try {
      const inputs = rows.flatMap(({ row, originId, ...details }) => originId && !historyByOrigin.has(originId)
        ? [{ row, originId, details: { ...details, issue: sourceIssues.get(row) ?? "" } }] : []);
      for (let index = 0; index < inputs.length; index += 20) await api.stageHistoricalImports(projectId, inputs.slice(index, index + 20));
    } catch (error) {
      setBatchError((error as Error).message);
    } finally { await review.refresh(); setSaving(false); setLocked(false); }
  };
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
        row.description, row.income, row.expense, reference, historical?.obligationId ?? (sourceIssues ? "" : linked[row.row] ?? ""),
        historical?.status === "linked" || (!sourceIssues && linked[row.row]) ? "Vínculo revisado" :
          historical?.status === "created" ? "Guardado en Documentos" : results[row.row]?.message || issues.join(" · ") || "Cotejar y seleccionar",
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
    try {
      for (const entry of candidates) {
        const { row, party, amounts, reference } = entry;
        if (!party || !amounts) continue;
        try {
          if (sourceIssues && row.originId) {
            const result = await api.reviewHistoricalImport({ projectId, originId: row.originId, partyId: party.id, action: "create",
              sourceType: types[row.row] ?? "expense_receipt", reference, category: entry.category, taxCents: amounts.taxCents, reviewNote: entry.note || undefined });
            if (result.status === "created") onSaved(row.row);
            continue;
          }
          const existing = await api.obligations({ projectId, partyId: party.id, page: 1, limit: 100, search: reference });
          if (existing.pages > 1 || existing.items.some(item => normalize(item.sourceId) === normalize(reference))) {
            setResults(current => ({ ...current, [row.row]: { done: true, message: "La referencia ya existe o requiere cotejo en Documentos." } }));
            continue;
          }
          const result = await api.createObligation({ projectId, partyId: party.id, direction: "payable", sourceType: "expense_receipt", sourceId: reference, ...amounts });
          setResults(current => ({ ...current, [row.row]: { done: true, message: result.status === "draft" ? "Guardado en Documentos" : "Referencia ya registrada" } }));
          onSaved(row.row);
        } catch (error) {
          setResults(current => ({ ...current, [row.row]: { done: false, message: (error as { message?: string })?.message ?? "No se pudo guardar. Puedes reintentar." } }));
        }
      }
    } finally { if (sourceIssues) await review.refresh(); setSaving(false); setLocked(false); }
  };
  return <>
    <h3>Revisar lote de la obra</h3>
    <p>Marca las filas cuyo soporte hayas cotejado e indica su referencia original. Las filas aceptadas se guardan en Documentos como borradores.</p>
    {!review.loading && !review.error && review.data && <p role="status">{pending.length} filas pendientes de revisión</p>}
    {sourceIssues && review.data && !review.error && <div>
      {(["created", "linked", "pending"] as const).map(status => {
        const group = entries.filter(entry => (entry.historical?.status ?? "pending") === status);
        const label = { created: "En borradores", linked: "Vinculados", pending: "Pendientes" }[status];
        const money = (field: "income" | "expense") => formatMoney(group.reduce((sum, { row }) => sum + row[field], 0) / 100);
        return <p key={status}>{label} · {group.length} · Ingresos {money("income")} · Gastos netos {money("expense")}</p>;
      })}
      {unregistered > 0 && <Button loading={saving} disabled={review.loading} onClick={() => void stage()}>Guardar {unregistered} apuntes para revisión</Button>}
    </div>}
    {batchError && <p role="alert">{batchError}</p>}
    {review.loading && <p role="status">Cotejando contrapartes y documentos…</p>}
    {review.error && <p role="alert">{review.error} <Button small variant="ghost" onClick={() => void review.refresh()}>Reintentar cotejo</Button></p>}
    {!review.loading && !review.error && review.data && <div className="finance-cost-comparison__table">
      <table><thead><tr>{["Fila", "Apunte", "Contraparte en Hogaria", "Cotejo y referencia"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{entries.map(({ row, party, reference, documents, issues, historical, canEnterReference, ready, note, category, requiresNote }) => {
          const cashAmount = historicalCashMatchAmount(row);
          const cashOptions = review.data?.movements.filter(item => item.amountCents === cashAmount &&
            (!row.date || item.occurredOn === row.date)) ?? [];
          const chosenCash = cashOptions.find(item => item.id === movementIds[row.row]);
          return <tr key={row.row}>
          <th scope="row">{row.row}</th>
          <td>{row.description || row.party}<small className="finance-cell-note">{formatMoney((row.income || row.expense) / 100)}</small></td>
          <td>{party?.name ?? "Por identificar"}</td>
          <td>{historical?.status === "created" ? <p>Guardado en Documentos</p> :
            historical?.status === "linked" ? <p>{historical.movementId ? "Vinculado a un cobro confirmado" : "Vinculado a un documento existente"}</p> :
            results[row.row]?.done ? <p>{results[row.row]?.message}</p> : <>
            {issues.length > 0 && <p>{issues.join(" · ")}</p>}
            {sourceIssues && historical?.status === "pending" && cashAmount !== null && (cashOptions.length ? <>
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
            {sourceIssues && historical?.status === "pending" && row.expense > 0 && row.income === 0 && <>
              <details><summary>Revisar datos de la fila {row.row}</summary>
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
              </details>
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
            {sourceIssues && historical?.status === "pending" && party && linked[row.row] && <Button small variant="ghost" disabled={saving || note.length < 3}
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
            {sourceIssues && canEnterReference && historical?.status === "pending" && <Select label={`Tipo de documento fila ${row.row}`}
              value={types[row.row] ?? "expense_receipt"} disabled={saving}
              onChange={event => {
                setTypes(current => ({ ...current, [row.row]: event.target.value }));
                setSelected(current => { const next = new Set(current); next.delete(row.row); return next; });
              }}>
              <option value="expense_receipt">Justificante de gasto</option>
              <option value="supplier_invoice">Factura de proveedor</option>
              {party?.kind === "professional" && <option value="work_entry">Parte de trabajo externo</option>}
            </Select>}
            {results[row.row] && <p role="alert">{results[row.row]?.message}</p>}
          </>}</td>
        </tr>;
        })}</tbody></table>
    </div>}
      {!unique && <p role="alert">Hay referencias repetidas para la misma contraparte. Revisa si corresponden al mismo documento.</p>}
    <footer className="finance-form__actions">
      <Button variant="ghost" disabled={saving} onClick={onBack}>Volver</Button>
      <Button variant="ghost" disabled={saving || !review.data} onClick={exportReview}>Descargar revisión del lote</Button>
      <Button loading={saving} disabled={!unique || !candidates.length || review.loading || Boolean(review.error)}
        onClick={() => void save()}>Guardar {candidates.length} borradores</Button>
    </footer>
  </>;
}
