import { useId, useState } from "react";
import { expenseImportIssues, historicalCashDraft, historicalCashMatchAmount, historicalExpenseDraftAmounts, HISTORICAL_CASH_SUPPORT_MIN_LENGTH, isCashDateRealized, isHistoricalCashPartyEligible, possibleExpenseMatch, type ExpenseImportRow } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { Button, Input, Select } from "@/shared/ui";
import { formatMoney } from "@/shared/lib/formatters";
import type { FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";
import { financeLocation } from "../finance-project-selection";

const normalize = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").toLowerCase();
const reviewPageSize = 50;
const entriesPerPage = 10;
const cashMethods = { transfer: "Transferencia", cash: "Efectivo", card: "Tarjeta", direct_debit: "Domiciliación", other: "Otro" };
const entryKey = (row: ExpenseImportRow) => row.originId ?? String(row.row);
const reviewStatus = { pending: "Pendientes", created: "En borradores", linked: "Vinculados" } as const;
type ReviewStatus = keyof typeof reviewStatus;

export function HistoricalExpenseBatch({ api, projectId, projectName, projectClientId, historicalProject, rows, blocked, sourceIssues, onSaved, onBack, onLeaveForCash, setLocked, onCashRegistered, backLabel = "Volver al resultado", useSavedIssues = false }: {
  api: FinanceApi; projectId: number; projectName: string; rows: ExpenseImportRow[]; blocked: ReadonlySet<number>;
  projectClientId: number | null; historicalProject: boolean;
  sourceIssues: ReadonlyMap<number, string>;
  onSaved: (row: number) => void; onCashRegistered?: () => void; backLabel?: string; useSavedIssues?: boolean; onBack: () => void; onLeaveForCash: () => void; setLocked: (value: boolean) => void;
}) {
  const [references, setReferences] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [results, setResults] = useState<Record<string, string>>({});
  const [linked, setLinked] = useState<Record<string, string>>({});
  const [types, setTypes] = useState<Record<string, string>>({});
  const [movementIds, setMovementIds] = useState<Record<string, string>>({});
  const [partyOverrides, setPartyOverrides] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [taxes, setTaxes] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<Record<string, string>>({});
  const [batchError, setBatchError] = useState<string | null>(null);
  const [cashNotice, setCashNotice] = useState("");
  const [cashError, setCashError] = useState<{ key: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<ReviewStatus>("pending");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cashForm, setCashForm] = useState<{ key: string; partyId: string; date: string; method: string; evidence: boolean; note: string } | null>(null);
  const [newClientName, setNewClientName] = useState<string | null>(null);
  const [paymentBatch, setPaymentBatch] = useState<"prepare" | "confirm" | null>(null);
  const [paymentSelection, setPaymentSelection] = useState<Set<string>>(new Set());
  const [paymentMethod, setPaymentMethod] = useState("");
  const [paymentNote, setPaymentNote] = useState("");
  const [paymentEvidence, setPaymentEvidence] = useState(false);
  const [paymentDates, setPaymentDates] = useState<Record<string, string>>({});
  const [paymentFailures, setPaymentFailures] = useState<Array<{ row: number; message: string }>>([]);
  const panelId = useId();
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
    const captures = [...firstCaptures.items];
    for (let page = 2; page <= firstCaptures.pages; page++) captures.push(...(await api.expenseCaptures(projectId, signal, page)).items);
    return { parties, documents, history, captures };
  }, [api, projectId]);
  const historyByOrigin = new Map(review.data?.history.map(item => [item.originId, item]));
  const entries = rows.map(row => {
    const parties = review.data?.parties.filter(party => party.kind !== "client" && normalize(party.name) === normalize(row.party)) ?? [];
    const party = partyOverrides[entryKey(row)] === undefined ? (parties.length === 1 ? parties[0] : undefined) :
      review.data?.parties.find(item => item.id === partyOverrides[entryKey(row)]);
    const reference = references[entryKey(row)]?.trim() ?? "";
    const documents = review.data?.documents.filter(doc => doc.status !== "voided" &&
      ((reference && normalize(doc.sourceId) === normalize(reference)) ||
        (doc.grossCents === row.expense && (doc.partyId === party?.id || normalize(doc.partyName) === normalize(row.party))))) ?? [];
    const tax = taxes[entryKey(row)] === undefined ? row.tax : eurosToCents(taxes[entryKey(row)] ?? "");
    const amounts = historicalExpenseDraftAmounts(row, tax);
    const issues = expenseImportIssues(row);
    const staged = row.originId ? historyByOrigin.get(row.originId) : undefined;
    const { row: _row, originId: _origin, ...original } = row;
    const sourceIssue = useSavedIssues ? staged?.details.issue : sourceIssues.get(row.row);
    const details = { ...original, issue: sourceIssue ?? "" };
    const differentSource = staged && Object.entries(details).some(([field, value]) => staged.details[field as keyof typeof details] !== value);
    const historical = differentSource ? undefined : staged;
    if (differentSource) issues.push("El contenido difiere del apunte registrado. Usa el archivo original para reanudar.");
    if (!row.originId) issues.push("Identificador de exportación sin formato de origen");
    if (sourceIssue) issues.push(sourceIssue);
    if (row.income > 0) issues.push("Cotejar el cobro con su contrato y movimiento");
    if (!party && row.expense > 0) issues.push(parties.length ? "Hay varias contrapartes con este nombre" : "Falta una contraparte equivalente");
    if (amounts && row.reportedNet !== null && row.reportedNet !== amounts.baseCents) issues.push("La base del Excel requiere revisión");
    if (blocked.has(row.row)) issues.push("Revisar la coincidencia o el registro anterior");
    const captures = review.data?.captures.filter(item => item.status !== "rejected" && possibleExpenseMatch(row, item)) ?? [];
    if (captures.length) issues.push("Posible justificante existente. Comprueba el archivo antes de continuar.");
    const note = notes[entryKey(row)]?.trim() ?? "";
    const category = categories[entryKey(row)]?.trim() ?? row.category;
    const requiresNote = issues.length > 0 || tax !== row.tax;
    const canEnterReference = Boolean(party && amounts && row.originId && historical?.status === "pending");
    const sameReference = documents.some(doc => doc.partyId === party?.id && reference && normalize(doc.sourceId) === normalize(reference));
    const documentCotejoComplete = !documents.length || Boolean(reference && !sameReference && note.length >= 3);
    if (documents.length) issues.push("Posible documento existente");
    return { row, party, amounts, reference, documents, issues, historical, canEnterReference, captures,
      note, category, requiresNote, ready: canEnterReference && documentCotejoComplete && Boolean(category && (!requiresNote || note.length >= 3)) };
  });
  const candidates = entries.filter(entry => entry.ready && entry.reference && selected.has(entryKey(entry.row)) &&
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
  const activeEntry = visible.find(entry => entry.historical?.status === "pending" && entryKey(entry.row) === expanded);
  const cashOrigin = activeEntry && (historicalCashDraft(activeEntry.row) || historicalCashMatchAmount(activeEntry.row) !== null)
    ? activeEntry.row.originId : undefined;
  const cashMatches = useResource(async signal => {
    if (!cashOrigin) return null;
    try {
      return { projectId, originId: cashOrigin, items: await api.historicalCashMatches(projectId, cashOrigin, signal), error: null };
    } catch (error) {
      return { projectId, originId: cashOrigin, items: [], error: error instanceof Error ? error.message : "No se pudo consultar Caja real" };
    }
  }, [api, projectId, cashOrigin]);
  const candidateParty = cashForm?.key === expanded ? cashForm?.partyId : undefined;
  const candidateDate = cashForm?.key === expanded ? cashForm?.date : undefined;
  const duplicates = useResource(async signal => {
    if (!cashOrigin || !candidateParty || !/^\d{4}-\d{2}-\d{2}$/.test(candidateDate ?? "")) return null;
    const items = await api.historicalCashCandidates(projectId, cashOrigin, candidateParty, candidateDate!, signal);
    return { origin: cashOrigin, party: candidateParty, date: candidateDate, items };
  }, [api, projectId, cashOrigin, candidateParty, candidateDate]);
  const matchingDuplicates = duplicates.data?.origin === cashOrigin && duplicates.data?.party === candidateParty &&
    duplicates.data?.date === candidateDate ? duplicates.data?.items ?? [] : [];
  const totals = matching.reduce((sum, { row }) => ({
    income: sum.income + row.income, expense: sum.expense + row.expense,
  }), { income: 0, expense: 0 });
  const batchPayments = matching.filter(({ row, historical }) =>
    row.income === 0 && row.expense > 0 &&
    (paymentBatch === "confirm" ? historical?.movementStatus === "draft" :
      (historical?.status ?? "pending") === "pending"));
  const today = new Date();
  const paymentEntries = new Map(batchPayments.map(entry => {
    const { row, party, historical } = entry;
    const key = entryKey(row);
    const date = paymentDates[key] ?? row.date;
    const reason = !row.originId || !historical ? "Apunte sin guardar o con datos distintos del original" :
      paymentBatch === "confirm" ? null :
        blocked.has(row.row) ? "Posible duplicado en el CSV. Revisa esta fila por separado." :
          !date || !isCashDateRealized(date, today) ? "Falta una fecha de pago válida" :
            !party || !isHistoricalCashPartyEligible("outflow", party, projectId, projectClientId) ? "Falta una contraparte financiera" : null;
    return [key, { ...entry, date, reason }] as const;
  }));
  const selectedPayments = [...paymentEntries.values()].filter(({ row }) => paymentSelection.has(entryKey(row)));
  const readyPayments = selectedPayments.filter(item => !item.reason);
  const paymentTotal = selectedPayments.reduce((sum, { row }) => sum + row.expense, 0);
  const paymentBlock = review.loading || review.error ? "Espera a que se cargue la revisión." :
    !readyPayments.length ? "Selecciona al menos un pago listo." :
    paymentBatch === "prepare" && !paymentMethod ? "Selecciona el medio de pago." :
    paymentBatch === "prepare" && paymentNote.trim().length < HISTORICAL_CASH_SUPPORT_MIN_LENGTH ? "Indica la referencia o una descripción del soporte." :
    !paymentEvidence ? "Marca la casilla de comprobación del soporte." : null;
  const resetPaymentSelection = () => { setPaymentSelection(new Set()); setPaymentEvidence(false); };
  const openPaymentBatch = (mode: "prepare" | "confirm") => {
    setPaymentBatch(mode); setFilter(mode === "prepare" ? "pending" : "linked");
    setPage(1); setExpanded(null); resetPaymentSelection(); setPaymentFailures([]);
  };
  const submitPayments = async () => {
    if (!paymentBatch || paymentBlock || saving) return;
    setSaving(true); setLocked(true); setPaymentFailures([]); setCashNotice("");
    const updated: NonNullable<typeof review.data>["history"] = [];
    const failures: typeof paymentFailures = [];
    try {
      for (const { row, party, date } of readyPayments) {
        try {
          const common = { projectId, originId: row.originId!, confirmEvidence: true as const };
          const result = paymentBatch === "confirm"
            ? await api.reviewHistoricalImport({ ...common, action: "confirm_imported_movement" })
            : await api.reviewHistoricalImport({ ...common, action: "prepare_movement", partyId: party!.id,
              occurredOn: date!, method: paymentMethod, reviewNote: paymentNote.trim() });
          if (result.movementStatus !== (paymentBatch === "confirm" ? "confirmed" : "draft")) {
            throw new Error("El apunte cambió. Actualiza la revisión.");
          }
          updated.push(paymentBatch === "prepare" && party && date ? {
            ...result, draftMovement: { partyName: party.name, occurredOn: date, method: paymentMethod },
          } : result);
        } catch (error) {
          failures.push({ row: row.row, message: error instanceof Error ? error.message : "No se pudo completar el apunte." });
        }
      }
      if (review.data && updated.length) {
        const byOrigin = new Map(updated.map(item => [item.originId, item]));
        review.setData({ ...review.data, history: review.data.history.map(item => byOrigin.get(item.originId) ?? item) });
      }
      if (updated.length && paymentBatch === "confirm") onCashRegistered?.();
      if (updated.length) setCashNotice(paymentBatch === "confirm" ? `Pagos confirmados en Caja real: ${updated.length}.` : `Borradores de pago guardados: ${updated.length}.`);
      setPaymentFailures(failures);
      setPaymentSelection(current => new Set([...current].filter(key => !updated.some(item => item.originId === key))));
      setPaymentEvidence(false);
      if (paymentBatch === "prepare" && updated.length && !failures.length && readyPayments.length === selectedPayments.length) {
        setPaymentBatch("confirm"); setFilter("linked"); setQuery(""); setPage(1);
      }
    } finally { setSaving(false); setLocked(false); }
  };
  const saveLink = async (row: ExpenseImportRow, partyId: string, target: { obligationId: string } | { movementId: string }) => {
    if (saving || !row.originId) return;
    setSaving(true); setLocked(true); setBatchError(null);
    try {
      const common = { projectId, originId: row.originId, partyId, reviewNote: notes[entryKey(row)] ?? "" };
      await api.reviewHistoricalImport("movementId" in target ? { ...common, ...target, action: "link_movement" } : { ...common, ...target, action: "link" });
      await review.refresh();
    } catch (error) { setBatchError((error as Error).message); }
    finally { setSaving(false); setLocked(false); }
  };
  const registerCash = async (row: ExpenseImportRow, existingDraft = false) => {
    if (saving || !row.originId) return;
    const form = cashForm?.key === entryKey(row) && cashForm.evidence ? cashForm : null;
    if (!existingDraft && !form) return;
    setSaving(true); setLocked(true); setCashError(null); setCashNotice("");
    try {
      const common = { projectId, originId: row.originId, confirmEvidence: true as const };
      const saved = !existingDraft && form
        ? await api.reviewHistoricalImport({ ...common, partyId: form.partyId, action: "register_movement",
          occurredOn: form.date, method: form.method, reviewNote: form.note.trim() })
        : await api.reviewHistoricalImport({ ...common, action: "confirm_imported_movement" });
      if (saved.movementStatus !== "confirmed") throw new Error("Hogaria no confirmó el movimiento. Actualiza la revisión.");
      setCashNotice(`${formatMoney((row.income || row.expense) / 100)} registrados en Caja real.`);
      onCashRegistered?.();
      setCashForm(null);
      const current = review.data;
      if (current) review.setData({ ...current, history: current.history.map(item => item.originId === saved.originId ? saved : item) });
      setFilter("linked");
      setPage(1);
      setQuery("");
    } catch (error) { setCashError({ key: entryKey(row), message: (error as Error).message }); }
    finally { setSaving(false); setLocked(false); }
  };
  const createClient = async (row: ExpenseImportRow) => {
    const currentReview = review.data;
    if (!currentReview || saving || !row.originId || cashForm?.key !== entryKey(row) || !newClientName?.trim()) return;
    setSaving(true); setLocked(true); setBatchError(null);
    try {
      const party = await api.createHistoricalClient(projectId, row.originId, newClientName.trim());
      review.setData(data => {
        const latest = data ?? currentReview;
        return { ...latest, parties: [...latest.parties.filter(item => item.id !== party.id), party] };
      });
      setCashForm({ ...cashForm, partyId: party.id });
      setNewClientName(null);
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
          historical?.status === "created" ? "Guardado en Documentos" : results[entryKey(row)] || issues.join(" · ") || "Cotejar y seleccionar",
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
            sourceType: types[entryKey(row)] ?? "expense_receipt", reference, category: entry.category, taxCents: amounts.taxCents, reviewNote: entry.note || undefined });
            if (result.status === "created") {
              onSaved(row.row);
              setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
            }
        } catch (error) {
          failed = true;
          setResults(current => ({ ...current, [entryKey(row)]: (error as { message?: string })?.message ?? "No se pudo guardar. Puedes reintentar." }));
        }
      }
      if (candidates.length && !failed) {
        setFilter("created"); setQuery(""); setPage(1); setExpanded(null);
      }
    } finally { await review.refresh(); setSaving(false); setLocked(false); }
  };
  return <>
    <h3>Revisar apuntes de {projectName}</h3>
    <p>Abre un apunte para registrar un cobro o pago en Caja real, vincular uno existente o preparar un documento de gasto.</p>
    {cashNotice && <p role="status">{cashNotice}</p>}
    {batchError && <p role="alert">{batchError}</p>}
    {review.loading && <p role="status">Cotejando contrapartes y documentos…</p>}
    {review.error && <p role="alert">{review.error} <Button small variant="ghost" onClick={() => void review.refresh()}>Reintentar cotejo</Button></p>}
    {!review.loading && !review.error && review.data && <>
      <div className="finance-import-filters">
        <Select label="Estado de los apuntes" value={filter} disabled={saving} onChange={event => {
          setFilter(event.target.value as ReviewStatus); setPage(1); setExpanded(null); setPaymentBatch(null); resetPaymentSelection();
        }}>
          {(Object.keys(reviewStatus) as ReviewStatus[]).map(status =>
            <option key={status} value={status}>{reviewStatus[status]} ({counts[status]})</option>)}
        </Select>
        <Input label="Buscar apuntes" type="search" value={query} disabled={saving} placeholder="Concepto, contraparte o fila"
          onChange={event => { setQuery(event.target.value); setPage(1); setExpanded(null); resetPaymentSelection(); }} />
      </div>
      <div className="finance-row-actions">
        <Button small variant={paymentBatch === "prepare" ? "primary" : "ghost"} disabled={saving} onClick={() => openPaymentBatch("prepare")}>Preparar pagos por lote</Button>
        <Button small variant={paymentBatch === "confirm" ? "primary" : "ghost"} disabled={saving} onClick={() => openPaymentBatch("confirm")}>Confirmar borradores de pago</Button>
      </div>
      {paymentBatch && <div className="finance-form">
        <p>{paymentBatch === "prepare" ? "Selecciona gastos ya pagados con el mismo medio. Se guardarán como borradores." :
          "Comprueba los borradores. Al confirmar, los pagos se incorporarán a Caja real."}</p>
        <div className="finance-row-actions">
          <Button small variant="ghost" disabled={saving || !batchPayments.length}
            onClick={() => { setPaymentSelection(new Set(paymentEntries.keys())); setPaymentEvidence(false); }}>
            Seleccionar todos los pagos del filtro ({batchPayments.length})
          </Button>
          <Button small variant="ghost" disabled={saving || !paymentSelection.size} onClick={resetPaymentSelection}>Quitar selección</Button>
        </div>
        <p role="status">{selectedPayments.length} seleccionados · {formatMoney(paymentTotal / 100)} · {readyPayments.length} listos · {selectedPayments.length - readyPayments.length} por completar</p>
        {paymentBatch === "prepare" && <p>Los avisos de IVA y de documentos se revisan aparte. El lote registra el pago, con su fecha, contraparte y medio comprobados.</p>}
        {paymentBatch === "confirm" && selectedPayments.length > 0 && <details>
          <summary>Ver los pagos seleccionados</summary>
          <ul>{selectedPayments.map(({ row, historical }) => <li key={entryKey(row)}>
            {historical?.draftMovement?.partyName ?? row.party} · {historical?.draftMovement?.occurredOn ?? row.date} ·
            {" "}{cashMethods[historical?.draftMovement?.method as keyof typeof cashMethods] ?? historical?.draftMovement?.method} · {formatMoney(row.expense / 100)}
          </li>)}</ul>
        </details>}
        {paymentBatch === "prepare" && <>
          <Select label="Medio de pago del lote" value={paymentMethod} disabled={saving} onChange={event => { setPaymentMethod(event.target.value); setPaymentEvidence(false); }}>
            <option value="">Selecciona el medio comprobado</option>
            {Object.entries(cashMethods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
          <Input label="Soporte cotejado del lote" placeholder="Referencia del ticket o del extracto" value={paymentNote} maxLength={1000} disabled={saving}
            onChange={event => { setPaymentNote(event.target.value); setPaymentEvidence(false); }} />
        </>}
        <label><input type="checkbox" checked={paymentEvidence} disabled={saving || !readyPayments.length}
          onChange={event => setPaymentEvidence(event.target.checked)} /> He comprobado los pagos seleccionados y su soporte.</label>
      </div>}
      {paymentFailures.length > 0 && <div role="alert">
        <p>{paymentFailures.length} apuntes requieren revisión.</p>
        <ul>{paymentFailures.map(item => <li key={item.row}>Fila {item.row} · {item.message}</li>)}</ul>
      </div>}
      {filter === "pending" && entries.some(entry => entry.historical?.movementStatus === "draft") &&
        <Button small variant="ghost" disabled={saving} onClick={() => { setQuery(""); openPaymentBatch("confirm"); }}>
          Ver borradores pendientes de confirmar
        </Button>}
      {matching.length > 0 && <p className="finance-import-totals">
        Ingresos {formatMoney(totals.income / 100)} · Gastos netos {formatMoney(totals.expense / 100)}
      </p>}
      <ul className="finance-import-rows">
        {visible.map(({ row, party, reference, documents, issues, historical, canEnterReference, ready, note, category, requiresNote, captures }) => {
          const draftCash = historicalCashDraft(row);
          const needsCashMatches = Boolean(cashOrigin && cashOrigin === row.originId);
          const cashResult = needsCashMatches && cashMatches.data?.projectId === projectId &&
            cashMatches.data.originId === cashOrigin && !cashMatches.loading ? cashMatches.data : null;
          const cashOptions = cashResult?.items ?? [];
          const chosenCash = cashOptions.find(item => item.id === movementIds[entryKey(row)]);
          const cashInput = cashForm?.key === entryKey(row) ? cashForm : null;
          const eligibleCashParties = draftCash ? review.data?.parties.filter(item =>
            isHistoricalCashPartyEligible(draftCash.direction, item, projectId, projectClientId)) ?? [] : [];
          const status = historical?.status === "created" ? "Guardado en Documentos" :
            historical?.status === "linked" ? (historical.movementId ?
              historical.movementNeedsReview ? "En Caja real · Obra pendiente de conciliar" :
                historical.movementStatus === "draft" ? "Borrador en Caja real" :
                historical.movementStatus === "reversed" ? "Movimiento revertido" :
                  historical.movementStatus === "confirmed" ? "Confirmado en Caja real" : "Movimiento vinculado" : "Documento vinculado") :
              results[entryKey(row)] ? "Error de guardado" : selected.has(entryKey(row)) ? "Seleccionado" :
                issues.length ? `${issues.length} ${issues.length === 1 ? "aviso" : "avisos"}` : "Pendiente";
          const rowPanel = `${panelId}-${entryKey(row)}`;
          const isExpanded = expanded === entryKey(row);
          const batchEntry = paymentBatch ? paymentEntries.get(entryKey(row)) : undefined;
          return <li key={entryKey(row)} className="finance-import-row">
            {batchEntry && <label className="finance-import-payment-check"><input type="checkbox"
              checked={paymentSelection.has(entryKey(row))} disabled={saving}
              onChange={event => {
                const checked = event.target.checked;
                setPaymentSelection(current => {
                  const next = new Set(current);
                  if (checked) next.add(entryKey(row)); else next.delete(entryKey(row));
                  return next;
                });
                setPaymentEvidence(false);
              }} /> Seleccionar pago de la fila {row.row}</label>}
            {batchEntry?.reason && paymentSelection.has(entryKey(row)) && <div className="finance-import-row__detail">
              <p>{batchEntry.reason}</p>
              {paymentBatch === "prepare" && batchEntry.historical && !blocked.has(row.row) && <>
                <Input label={`Fecha de pago de la fila ${row.row}`} type="date" disabled={saving} value={batchEntry.date ?? ""}
                  onChange={event => {
                    setPaymentDates(current => ({ ...current, [entryKey(row)]: event.target.value }));
                    setPaymentEvidence(false);
                  }} />
                <Select label={`Contraparte del pago de la fila ${row.row}`} value={party?.id ?? ""} disabled={saving}
                  onChange={event => {
                    setPartyOverrides(current => ({ ...current, [entryKey(row)]: event.target.value }));
                    setPaymentEvidence(false);
                  }}>
                  <option value="">Selecciona la contraparte</option>
                  {review.data?.parties.filter(item => isHistoricalCashPartyEligible("outflow", item, projectId, projectClientId))
                    .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </>}
            </div>}
            <button type="button" className="finance-import-row__summary" aria-label={`Revisar apunte ${row.row}`}
              aria-expanded={isExpanded} aria-controls={rowPanel} disabled={saving}
              onClick={() => setExpanded(current => current === entryKey(row) ? null : entryKey(row))}>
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
            {isExpanded && cashError?.key === entryKey(row) && <p role="alert">{cashError.message}</p>}
            {isExpanded && (historical?.status === "created" || historical?.status === "linked" ? <>
              <p>{status}</p>
              {historical.movementNeedsReview && historical.movementId && <a onClick={onLeaveForCash} href={financeLocation(projectId, "movements", historical.movementId)}>Continuar conciliación en Caja real</a>}
              {historical.movementStatus === "draft" && historical.draftMovement && <>
                <p>{historical.draftMovement.partyName} · {historical.draftMovement.occurredOn} · {cashMethods[historical.draftMovement.method as keyof typeof cashMethods] ?? historical.draftMovement.method}</p>
                <p>Confirma el borrador tras cotejar estos datos con el soporte.</p>
                <Button small disabled={saving} onClick={() => void registerCash(row, true)}>Confirmar borrador en Caja real</Button>
              </>}
            </> : <>
            {issues.length > 0 && <p>{issues.join(" · ")}</p>}
            {historical?.status === "pending" && row.expense < 0 && !draftCash &&
              <p>Comprueba si el ajuste corresponde a una devolución efectivamente cobrada. Si ya figura en Caja real, puedes vincularla.</p>}
            {captures.length > 0 && <p>{captures.map(item => item.fileName).join(" · ")}</p>}
            {needsCashMatches && (!cashResult ? <p role="status">Buscando coincidencias en Caja real…</p> :
              cashResult.error ? <p role="alert">{cashResult.error} <Button small variant="ghost" onClick={() => void cashMatches.refresh()}>Reintentar búsqueda</Button></p> : cashOptions.length ? <>
              <p>Para vincular un movimiento existente, debe estar conciliado íntegramente con esta obra.</p>
              <Select label={`Movimiento de Caja real para la fila ${row.row}`} value={chosenCash?.id ?? ""} disabled={saving}
                onChange={event => setMovementIds(current => ({ ...current, [entryKey(row)]: event.target.value }))}>
                <option value="">Selecciona el movimiento cotejado</option>
                {cashOptions.map(item => <option key={item.id} value={item.id}>{item.occurredOn} · {item.partyName} · {item.reference ?? "Sin referencia"}</option>)}
              </Select>
              {chosenCash && <>
                <Input label={`Motivo del cotejo fila ${row.row}`} value={notes[entryKey(row)] ?? ""} maxLength={1000} disabled={saving}
                  onChange={event => setNotes(current => ({ ...current, [entryKey(row)]: event.target.value }))} />
                <Button small variant="ghost" disabled={saving || note.length < 3}
                  onClick={() => void saveLink(row, chosenCash.partyId, { movementId: chosenCash.id })}>Confirmar vínculo con Caja real</Button>
              </>}
            </> : <p>No se encontraron movimientos conciliados con esta obra que coincidan con el apunte.</p>)}
            {historical?.status === "pending" && draftCash && (cashInput ? <div className="finance-form">
              <p>Comprueba el soporte antes de registrar {formatMoney(draftCash.amountCents / 100)} en Caja real.</p>
              <Select label="Contraparte del movimiento" value={cashInput.partyId} disabled={saving || !eligibleCashParties.length}
                onChange={event => setCashForm({ ...cashInput, partyId: event.target.value })}>
                <option value="">Selecciona una contraparte</option>
                {eligibleCashParties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </Select>
              {draftCash.direction === "inflow" && historicalProject && projectClientId === null && <>
                {!eligibleCashParties.length && <p>Esta obra aún no tiene un cliente financiero.</p>}
                {newClientName === null ? <Button small variant="ghost" disabled={saving} onClick={() => setNewClientName(row.party)}>
                  Añadir cliente sin cuenta
                </Button> : <div className="finance-form__grid">
                  <Input label="Nombre del cliente" value={newClientName} maxLength={160} disabled={saving}
                    onChange={event => setNewClientName(event.target.value)} />
                  <div className="finance-row-actions">
                    <Button small variant="ghost" disabled={saving} onClick={() => setNewClientName(null)}>Cancelar alta</Button>
                    <Button small disabled={saving || !newClientName.trim()} onClick={() => void createClient(row)}>Guardar cliente</Button>
                  </div>
                </div>}
              </>}
              {draftCash.direction === "inflow" && !historicalProject && !eligibleCashParties.length &&
                <p>Da de alta al cliente de la obra como contraparte en Control económico.</p>}
              <Input label="Fecha real del movimiento" type="date" value={cashInput.date} disabled={saving}
                onChange={event => setCashForm({ ...cashInput, date: event.target.value })} />
              {duplicates.error && <p role="alert">{duplicates.error} <Button small variant="ghost" onClick={() => void duplicates.refresh()}>Reintentar búsqueda</Button></p>}
              {matchingDuplicates.length > 0 && <div>
                <p>Ya hay movimientos con esta contraparte, fecha e importe. Revisa el que corresponda antes de continuar.</p>
                <ul>{matchingDuplicates.map(item => <li key={item.id}>
                  <a onClick={onLeaveForCash} href={financeLocation(projectId, "movements", item.id)}>
                    {item.status === "draft" ? "Abrir borrador en Caja real" : "Abrir movimiento en Caja real"} · {item.reference ?? "Sin referencia"}
                  </a>
                </li>)}</ul>
              </div>}
              <Select label="Medio de pago" value={cashInput.method} disabled={saving}
                onChange={event => setCashForm({ ...cashInput, method: event.target.value })}>
                <option value="">Selecciona el medio</option><option value="transfer">Transferencia</option>
                <option value="cash">Efectivo</option><option value="card">Tarjeta</option><option value="direct_debit">Domiciliación</option>
                <option value="other">Otro</option>
              </Select>
              <Input label="Detalle del soporte cotejado" value={cashInput.note} maxLength={1000} disabled={saving}
                onChange={event => setCashForm({ ...cashInput, note: event.target.value })} />
              <label><input type="checkbox" checked={cashInput.evidence} disabled={saving}
                onChange={event => setCashForm({ ...cashInput, evidence: event.target.checked })} /> He comprobado el cobro o pago y su soporte.</label>
              <Button small disabled={saving || duplicates.loading || Boolean(duplicates.error) || matchingDuplicates.length > 0 || !cashInput.evidence || !cashInput.partyId || !cashInput.date || !cashInput.method || cashInput.note.trim().length < HISTORICAL_CASH_SUPPORT_MIN_LENGTH}
                onClick={() => void registerCash(row)}>{draftCash.direction === "inflow" ? "Registrar cobro en Caja real" : "Registrar pago en Caja real"}</Button>
            </div> : <Button small variant="ghost" disabled={saving}
              onClick={() => {
                const matches = eligibleCashParties.filter(item => item.id === party?.id || normalize(item.name) === normalize(row.party));
                setNewClientName(null);
                const suggested = matches.length === 1 ? matches[0]?.id :
                  projectClientId !== null && draftCash.direction === "inflow" ? eligibleCashParties[0]?.id : undefined;
                setCashForm({ key: entryKey(row), partyId: suggested ?? "", date: row.date ?? "", method: "", note: "", evidence: false });
              }}>
              {draftCash.direction === "inflow" ? "Preparar cobro" : "Preparar pago"}
            </Button>)}
            {historical?.status === "pending" && row.expense > 0 && row.income === 0 && !cashInput && <details>
              <summary>Revisar documento de gasto</summary>
              <div className="finance-form__grid">
                <Select label={`Contraparte de fila ${row.row}`} value={party?.id ?? ""} disabled={saving} onChange={event => {
                  setPartyOverrides(current => ({ ...current, [entryKey(row)]: event.target.value }));
                  setLinked(current => ({ ...current, [entryKey(row)]: "" }));
                  setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
                }}>
                  <option value="">Selecciona la contraparte</option>
                  {review.data?.parties.filter(item => item.kind !== "client").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
                <Input label={`IVA cotejado (€) fila ${row.row}`} inputMode="decimal" disabled={saving}
                  value={taxes[entryKey(row)] ?? (row.tax === null ? "" : (row.tax / 100).toFixed(2))}
                  onChange={event => {
                    setTaxes(current => ({ ...current, [entryKey(row)]: event.target.value }));
                    setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
                  }} />
                <Input label={`Categoría cotejada de fila ${row.row}`} value={category} maxLength={120} disabled={saving} onChange={event => {
                  setCategories(current => ({ ...current, [entryKey(row)]: event.target.value }));
                  setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
                }} />
              </div>
              {(requiresNote || documents.length > 0) && <Input label={`Motivo del cotejo fila ${row.row}`} value={notes[entryKey(row)] ?? ""}
                maxLength={1000} disabled={saving} onChange={event => {
                  setNotes(current => ({ ...current, [entryKey(row)]: event.target.value }));
                  setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
                }} />}
            {documents.length > 0 && <label>Documento existente para la fila {row.row}
              <select value={linked[entryKey(row)] ?? ""} disabled={saving} onChange={event => {
                const id = event.target.value;
                setLinked(current => ({ ...current, [entryKey(row)]: id }));
              }}>
                <option value="">Pendiente de cotejo</option>
                {documents.filter(doc => doc.partyId === party?.id && doc.grossCents === row.expense).map(doc =>
                  <option key={doc.id} value={doc.id}>{doc.sourceId} · {doc.status === "draft" ? "Borrador" : "Contabilizado"}</option>)}
              </select>
            </label>}
            {historical?.status === "pending" && party && linked[entryKey(row)] && <Button small variant="ghost" disabled={saving || note.length < 3}
              onClick={() => void saveLink(row, party.id, { obligationId: linked[entryKey(row)]! })}>Confirmar vínculo fila {row.row}</Button>}
            {documents.filter(doc => doc.partyId !== party?.id || doc.grossCents !== row.expense).map(doc =>
              <small className="finance-cell-note" key={doc.id}>{doc.sourceId} · Revisar contraparte o importe</small>)}
            {canEnterReference && <Input label={`Referencia original de fila ${row.row}`} value={reference} maxLength={160} disabled={saving}
              onChange={event => {
                setReferences(current => ({ ...current, [entryKey(row)]: event.target.value }));
                setLinked(current => ({ ...current, [entryKey(row)]: "" }));
                setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
              }} />}
            {ready && reference && <label><input type="checkbox" checked={selected.has(entryKey(row))} disabled={saving}
              onChange={event => setSelected(current => {
                const next = new Set(current);
                if (event.target.checked) next.add(entryKey(row)); else next.delete(entryKey(row));
                return next;
              })} /> He cotejado el soporte de la fila {row.row}</label>}
            {canEnterReference && historical?.status === "pending" && <Select label={`Tipo de documento fila ${row.row}`}
              value={types[entryKey(row)] ?? "expense_receipt"} disabled={saving}
              onChange={event => {
                setTypes(current => ({ ...current, [entryKey(row)]: event.target.value }));
                setSelected(current => { const next = new Set(current); next.delete(entryKey(row)); return next; });
              }}>
              <option value="expense_receipt">Justificante de gasto</option>
              <option value="supplier_invoice">Factura de proveedor</option>
              {party?.kind === "professional" && <option value="work_entry">Parte de trabajo externo</option>}
            </Select>}
            {results[entryKey(row)] && <p role="alert">{results[entryKey(row)]}</p>}
            </details>}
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
      <Button variant="ghost" disabled={saving} onClick={onBack}>{backLabel}</Button>
      <Button variant="ghost" disabled={saving || !review.data} onClick={exportReview}>Descargar revisión del lote</Button>
      {paymentBatch && paymentBlock && <p id={`${panelId}-payment-block`} role="status">{paymentBlock}</p>}
      {paymentBatch && <Button loading={saving} aria-describedby={paymentBlock ? `${panelId}-payment-block` : undefined}
        disabled={Boolean(paymentBlock)}
        onClick={() => void submitPayments()}>{paymentBatch === "prepare" ? "Guardar borradores de pago" : "Confirmar pagos seleccionados"}</Button>}
      {candidates.length > 0 && <Button loading={saving} disabled={!unique || review.loading || Boolean(review.error)}
        onClick={() => void save()}>{candidates.length === 1 ? "Guardar 1 borrador" : `Guardar ${candidates.length} borradores`}</Button>}
    </footer>
  </>;
}
