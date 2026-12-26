import { useState } from "react";
import { expenseImportIssues, historicalExpenseDraftAmounts, type ExpenseImportRow } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { Button, Input } from "@/shared/ui";
import { formatMoney } from "@/shared/lib/formatters";
import type { FinanceApi } from "../api/finance.api";

const normalize = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").toLowerCase();

export function HistoricalExpenseBatch({ api, projectId, rows, blocked, onSaved, onBack, setLocked }: {
  api: FinanceApi; projectId: number; rows: ExpenseImportRow[]; blocked: ReadonlySet<number>;
  onSaved: (row: number) => void; onBack: () => void; setLocked: (value: boolean) => void;
}) {
  const [references, setReferences] = useState<Record<number, string>>({});
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [results, setResults] = useState<Record<number, { message: string; done: boolean }>>({});
  const [linked, setLinked] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  const review = useResource(async signal => {
    const [partyPage, documentPage] = await Promise.all([
      api.parties({ page: 1, limit: 100, status: "active" }, signal),
      api.obligations({ projectId, page: 1, limit: 100, direction: "payable" }, signal),
    ]);
    const parties = [...partyPage.items];
    const documents = [...documentPage.items];
    for (let page = 2; page <= partyPage.pages; page++) parties.push(...(await api.parties({ page, limit: 100, status: "active" }, signal)).items);
    for (let page = 2; page <= documentPage.pages; page++) documents.push(...(await api.obligations({ projectId, page, limit: 100, direction: "payable" }, signal)).items);
    return { parties, documents };
  }, [api, projectId]);
  const entries = rows.map(row => {
    const parties = review.data?.parties.filter(party => party.kind !== "client" && normalize(party.name) === normalize(row.party)) ?? [];
    const party = parties.length === 1 ? parties[0] : undefined;
    const reference = references[row.row]?.trim() ?? "";
    const documents = review.data?.documents.filter(doc => doc.status !== "voided" &&
      ((reference && normalize(doc.sourceId) === normalize(reference)) ||
        (doc.grossCents === row.expense && (doc.partyId === party?.id || normalize(doc.partyName) === normalize(row.party))))) ?? [];
    const amounts = historicalExpenseDraftAmounts(row);
    const issues = expenseImportIssues(row);
    if (row.income > 0) issues.push("Cotejar el cobro con su contrato y movimiento");
    if (!party && row.expense > 0) issues.push(parties.length ? "Hay varias contrapartes con este nombre" : "Falta una contraparte equivalente");
    if (amounts && row.reportedNet !== null && row.reportedNet !== amounts.baseCents) issues.push("La base del Excel requiere revisión");
    if (blocked.has(row.row)) issues.push("Revisar la coincidencia o el registro anterior");
    const canEnterReference = Boolean(party && amounts && !issues.length);
    if (documents.length) issues.push("Posible documento existente");
    return { row, party, amounts, reference, documents, issues, canEnterReference, ready: canEnterReference && !documents.length };
  });
  const candidates = entries.filter(entry => entry.ready && entry.reference && selected.has(entry.row.row) && !results[entry.row.row]?.done);
  const keyOf = (entry: typeof entries[number]) => normalize(entry.reference);
  const unique = new Set(candidates.map(keyOf)).size === candidates.length;
  const pending = entries.filter(entry => !linked[entry.row.row] && results[entry.row.row]?.message !== "Guardado en Documentos");
  const exportReview = () => {
    const csvCell = (value: string | number) => {
      const text = String(value);
      return `"${(typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
    };
    const csv = [
      ["Fila", "Obra en Excel", "Obra en Hogaria", "Fecha", "Contraparte", "Concepto", "Ingreso céntimos", "Gasto céntimos", "Referencia revisada", "Documento en Hogaria", "Revisión"],
      ...entries.map(({ row, issues, reference }) => [row.row, row.project, projectId, row.date ?? "", row.party,
        row.description, row.income, row.expense, reference, linked[row.row] ?? "",
        linked[row.row] ? "Vínculo revisado" : results[row.row]?.message || issues.join(" · ") || "Cotejar y seleccionar"]),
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
    } finally { setSaving(false); setLocked(false); }
  };
  return <>
    <h3>Revisar lote de la obra</h3>
    <p>Marca las filas cuyo soporte hayas cotejado e indica su referencia original. Las filas aceptadas se guardan en Documentos como borradores.</p>
    {!review.loading && !review.error && review.data && <p role="status">{pending.length} filas pendientes de revisión</p>}
    {review.loading && <p role="status">Cotejando contrapartes y documentos…</p>}
    {review.error && <p role="alert">{review.error} <Button small variant="ghost" onClick={() => void review.refresh()}>Reintentar cotejo</Button></p>}
    {!review.loading && !review.error && review.data && <div className="finance-cost-comparison__table">
      <table><thead><tr>{["Fila", "Apunte", "Contraparte en Hogaria", "Cotejo y referencia"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{entries.map(({ row, party, reference, documents, issues, canEnterReference, ready }) => <tr key={row.row}>
          <th scope="row">{row.row}</th>
          <td>{row.description || row.party}<small className="finance-cell-note">{formatMoney((row.income || row.expense) / 100)}</small></td>
          <td>{party?.name ?? "Por identificar"}</td>
          <td>{results[row.row]?.done ? <p>{results[row.row]?.message}</p> : <>
            {issues.length > 0 && <p>{issues.join(" · ")}</p>}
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
            {results[row.row] && <p role="alert">{results[row.row]?.message}</p>}
          </>}</td>
        </tr>)}</tbody></table>
    </div>}
    {!unique && <p role="alert">Hay referencias repetidas en la selección. Revisa si corresponden al mismo documento.</p>}
    <footer className="finance-form__actions">
      <Button variant="ghost" disabled={saving} onClick={onBack}>Volver</Button>
      <Button variant="ghost" disabled={saving || !review.data} onClick={exportReview}>Descargar revisión del lote</Button>
      <Button loading={saving} disabled={!unique || !candidates.length || review.loading || Boolean(review.error)}
        onClick={() => void save()}>Guardar {candidates.length} borradores</Button>
    </footer>
  </>;
}
