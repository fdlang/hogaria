import { useEffect, useState } from "react";
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS as categoryLabels, normalizeExpenseCategory, reconcileExpenseReview, type ExpenseCategory } from "@reformapro/domain";
import { EXPENSE_UPLOAD_LIMIT_LABEL, formatUploadBytes, privateUploadSizeError } from "@reformapro/domain";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import type { FilesApi } from "@/features/files/api/files.api";
import { useResource } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { Badge, Button, Modal } from "@/shared/ui";
import { useNotifications } from "@/shared/ui/notifications";
import { useConfirm } from "@/shared/ui/confirm";
import { formatMoney } from "@/shared/lib/formatters";
import { useNavigation } from "@/app/Router";
import type { ExpenseCaptureDTO, ExpenseCaptureStatus, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";
import { financeLocation } from "../finance-project-selection";
import { ExpenseClassificationHistory } from "./ExpenseClassificationHistory";

const status: Record<ExpenseCaptureStatus, { label: string; color: string }> = {
  pending_analysis: { label: "Pendiente de revisión", color: "#8b674f" },
  processing: { label: "Analizando", color: "#a36a42" },
  review_required: { label: "Desglose guardado", color: "#a36a42" },
  approved: { label: "Confirmado", color: "#47715c" },
  rejected: { label: "Descartado", color: "#71685e" },
  failed: { label: "No se pudo analizar", color: "#a5463e" },
};

export function ExpenseCapturePanel({ api, filesApi, project, onExpensePosted, onLinkPayment }: { api: FinanceApi; filesApi: FilesApi; project: ProjectDTO; onExpensePosted: () => void; onLinkPayment: (documentId: string) => void }) {
  const { navigate } = useNavigation();
  const [open, setOpen] = useState(false); const [file, setFile] = useState<File | null>(null); const [saving, setSaving] = useState(false);
  const [uploadedId, setUploadedId] = useState<number | null>(null);
  const [uploadedKey, setUploadedKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [review, setReview] = useState<ExpenseCaptureDTO | null>(null);
  const [history, setHistory] = useState<ExpenseCaptureDTO | null>(null);
  const [reclassifying, setReclassifying] = useState(false);
  const [posting, setPosting] = useState<ExpenseCaptureDTO | null>(null);
  const [version, setVersion] = useState(0); const { push } = useNotifications();
  const captures = useResource(signal => api.expenseCaptures(project.id, signal, page), [api, project.id, version, page]);
  const fileSizeError = file ? privateUploadSizeError(file.size, "expense") : null;
  const submit = async () => {
    if (!file || fileSizeError) return;
    setSaving(true);
    try {
      const fileId = uploadedId ?? (await filesApi.uploadExpense(project.id, file, uploadedKey, setUploadedKey)).id;
      setUploadedId(fileId);
      const capture = await api.createExpenseCapture(project.id, fileId);
      setOpen(false); setFile(null); setUploadedId(null); setUploadedKey(null); setPage(1); setVersion(value => value + 1);
      push(capture.fileId === fileId ? "Justificante guardado para revisión." : "Este justificante ya está en la bandeja.", "success");
    } catch (cause) { push((cause as { message?: string }).message ?? "No se pudo guardar el justificante.", "error"); }
    finally { setSaving(false); }
  };
  return <section className="finance-capture-panel">
    <div className="finance-section-heading"><div><h3>Justificantes de gasto</h3><p>Adjunta tickets y facturas de esta obra y prepara su desglose.</p></div><Button small disabled={Boolean(project.archivedAt)} onClick={() => setOpen(true)}>Subir justificante</Button></div>
    {captures.loading && <p role="status">Cargando justificantes…</p>}
    {captures.error && <p role="alert" className="finance-form__notice">{captures.error} <Button small variant="ghost" onClick={() => void captures.refresh()}>Reintentar</Button></p>}
    {!captures.loading && !captures.error && captures.data?.items.length === 0 && <p className="finance-capture-panel__empty">Todavía no hay tickets ni facturas pendientes.</p>}
    {captures.data && captures.data.items.length > 0 && <ul className="finance-capture-list">{captures.data.items.map(item => <li key={item.id}>
      <span><strong>{item.fileName}</strong><Badge color={status[item.status].color}>{status[item.status].label}</Badge></span>
      <div className="finance-row-actions">
        {item.status === "approved" && item.obligationId && <>
          {!project.archivedAt && <Button small variant="ghost" onClick={() => onLinkPayment(item.obligationId!)}>Vincular pago existente</Button>}
          <Button small variant="ghost"
            onClick={() => navigate(financeLocation(project.id, "obligations", item.obligationId ?? undefined))}>Ver documento y pagos</Button>
        </>}
        <Button small variant="ghost" onClick={() => { setReclassifying(false); setReview(item); }}>Ver justificante</Button>
        {(item.classificationRevision ?? 0) > 0 && <Button small variant="ghost" onClick={() => setHistory(item)}>Ver historial</Button>}
        {!project.archivedAt && item.status === "approved" && item.canReclassify && <Button small variant="ghost" onClick={() => { setReclassifying(true); setReview(item); }}>
          {item.reviewLines.every(line => line.taxCents !== undefined) ? "Corregir desglose" : "Completar desglose"}
        </Button>}
        {!project.archivedAt && item.status === "review_required" && item.reviewLines.length > 0 &&
          <Button small onClick={() => setPosting(item)}>Registrar gasto</Button>}
      </div>
    </li>)}</ul>}
    {captures.data && captures.data.pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de justificantes">
      <Button small variant="ghost" disabled={page <= 1 || captures.loading} onClick={() => setPage(page - 1)}>Anterior</Button>
      <span>Página {page} de {captures.data.pages}</span>
      <Button small variant="ghost" disabled={page >= captures.data.pages || captures.loading} onClick={() => setPage(page + 1)}>Siguiente</Button>
    </nav>}
    {review && <ExpenseReviewModal item={review} filesApi={filesApi} api={api} archived={Boolean(project.archivedAt)} reclassifying={reclassifying}
      onClose={() => setReview(null)} onSaved={() => {
        setReview(null); void captures.refresh();
        if (reclassifying) onExpensePosted();
        push(reclassifying ? "Clasificación actualizada." : "Desglose guardado para revisión contable.", "success");
      }} />}
    {history && <ExpenseClassificationHistory key={history.id} api={api} item={history} onClose={() => setHistory(null)} />}
    {posting && <ConfirmExpenseModal item={posting} api={api} onClose={() => setPosting(null)}
      onPosted={(documentId, linkPayment) => {
        setPosting(null); void captures.refresh(); onExpensePosted();
        push("Gasto registrado en los documentos de la obra.", "success");
        if (linkPayment) onLinkPayment(documentId);
      }} />}
    {open && <Modal open onClose={() => !saving && setOpen(false)} title="Digitalizar ticket o factura" width={560}>
      <div className="finance-form"><p className="finance-form__intro">Selecciona una imagen nítida o un PDF. El original quedará reservado y solo será visible para administración.</p>
        <label className="finance-upload-field"><span>Archivo privado (hasta {EXPENSE_UPLOAD_LIMIT_LABEL})</span><input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={saving} aria-invalid={Boolean(fileSizeError)} onChange={event => { setFile(event.target.files?.[0] ?? null); setUploadedId(null); setUploadedKey(null); }} /></label>
        {fileSizeError ? <p role="alert" className="finance-form__notice">{fileSizeError}</p> : file && <p role="status">Tamaño del archivo seleccionado: {formatUploadBytes(file.size)}.</p>}
        <div className="finance-form__actions"><Button variant="ghost" disabled={saving} onClick={() => setOpen(false)}>Cancelar</Button><Button loading={saving} disabled={!file || Boolean(fileSizeError) || saving} onClick={() => void submit()}>Guardar justificante</Button></div>
      </div>
    </Modal>}
  </section>;
}

function ConfirmExpenseModal({ item, api, onClose, onPosted }: {
  item: ExpenseCaptureDTO; api: FinanceApi; onClose: () => void; onPosted: (documentId: string, linkPayment: boolean) => void;
}) {
  const [search, setSearch] = useState(item.supplierName ?? "");
  const [partyId, setPartyId] = useState("");
  const [reference, setReference] = useState(item.documentNumber ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = useConfirm();
  const parties = useResource(signal => api.parties({ page: 1, limit: 20, search: search.trim(), status: "active" }, signal), [api, search]);
  const eligible = parties.data?.items.filter(party => party.kind !== "client") ?? [];
  return <Modal open onClose={() => { if (!busy) onClose(); }} title="Registrar gasto de la obra" width={560}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      const linkPayment = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "link";
      if (busy || !eligible.some(party => party.id === partyId) || !reference.trim()) return;
      setBusy(true); setError("");
      try {
        const accepted = await confirm({ title: "Confirmar gasto", message: linkPayment
          ? "El documento se incorporará al coste real de la obra. Después podrás elegir el pago que ya figura en Caja real."
          : "El documento se incorporará al coste real de la obra. El pago se registra por separado.", confirmLabel: "Registrar gasto" });
        if (!accepted) return;
        const id = await api.confirmExpense(item.projectId, item.id, { expectedRevision: item.revision, partyId, reference: reference.trim() });
        onPosted(id, linkPayment);
      } catch (cause) { setError((cause as Error).message); }
      finally { setBusy(false); }
    }}>
      <p><strong>{formatMoney((item.grossCents ?? 0) / 100)}</strong> · {item.fileName}</p>
      <fieldset disabled={busy} className="finance-expense-fields">
        <label>Buscar contraparte<input value={search} onChange={event => { setSearch(event.target.value); setPartyId(""); }} /></label>
        <label>Contraparte financiera<select required value={partyId} onChange={event => setPartyId(event.target.value)} disabled={parties.loading}>
          <option value="">{parties.loading ? "Buscando…" : "Selecciona un proveedor o profesional"}</option>
          {eligible.map(party => <option key={party.id} value={party.id}>{party.name}</option>)}
        </select></label>
        {parties.error && <p role="alert">{parties.error} <Button type="button" small variant="ghost" onClick={() => void parties.refresh()}>Reintentar</Button></p>}
        {!parties.loading && !parties.error && !eligible.length && <p>Prueba con otro nombre o crea la contraparte en Control económico.</p>}
        {parties.data && parties.data.pages > 1 && <p>Afina la búsqueda para encontrar la contraparte.</p>}
        <label>Referencia del ticket o factura<input required maxLength={160} value={reference} onChange={event => setReference(event.target.value)} /></label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="finance-form__actions">
        <Button type="submit" variant="ghost" disabled={busy || parties.loading || !partyId || !reference.trim()}>Registrar gasto</Button>
        <Button type="submit" value="link" loading={busy} disabled={busy || parties.loading || !partyId || !reference.trim()}>Registrar gasto y buscar pago</Button>
      </div>
    </form>
  </Modal>;
}

const euros = (cents: number | null) => cents === null ? "" : (cents / 100).toFixed(2);
const emptyLine = () => ({ description: "", category: "materials", amount: "", tax: "", creatingCategory: false });
const newCategoryOption = "";

function ExpenseReviewModal({ item, filesApi, api, archived, reclassifying, onClose, onSaved }: {
  item: ExpenseCaptureDTO; filesApi: FilesApi; api: FinanceApi; archived: boolean; reclassifying: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [initial] = useState(() => ({
    supplier: item.supplierName ?? "",
    kind: item.documentKind ?? (item.status === "pending_analysis" ? "expense_receipt" : ""),
    base: euros(item.baseCents),
    tax: euros(item.taxCents),
    lines: item.reviewLines.length ? item.reviewLines.map(line => ({
      description: line.description, category: line.category, amount: euros(line.grossCents), tax: euros(line.taxCents ?? null), creatingCategory: false,
    })) : [emptyLine()],
    detailTax: reclassifying || item.reviewLines.some(line => line.taxCents !== undefined),
  }));
  const [supplier, setSupplier] = useState(initial.supplier);
  const [kind, setKind] = useState(initial.kind);
  const [base, setBase] = useState(initial.base);
  const [tax, setTax] = useState(initial.tax);
  const [lines, setLines] = useState(initial.lines);
  const [detailTax, setDetailTax] = useState(initial.detailTax);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState("");
  const [recognizedText, setRecognizedText] = useState("");
  const [suggested, setSuggested] = useState<"local" | "openai" | null>(null);
  const [detectedTotal, setDetectedTotal] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<Blob | null>(null);
  const readOnly = archived || (!reclassifying && !["pending_analysis", "review_required"].includes(item.status));
  const dirty = !readOnly && (supplier !== initial.supplier || kind !== initial.kind || base !== initial.base ||
    tax !== initial.tax || detailTax !== initial.detailTax || reason.trim() !== "" ||
    JSON.stringify(lines) !== JSON.stringify(initial.lines));
  const requestClose = useGuardedClose(onClose, dirty, "la revisión del justificante");
  const isImage = ["image/jpeg", "image/png", "image/webp"].includes(item.mimeType);
  const analysis = useResource(signal => readOnly || reclassifying ? Promise.resolve(false) : api.expenseAnalysisAvailable(signal), [api, readOnly, reclassifying]);
  const directory = useResource(signal => readOnly ? Promise.resolve([] as string[]) : api.expenseCategories(signal), [api, readOnly]);
  const categories = [...new Set([...EXPENSE_CATEGORIES, ...(directory.data ?? []), ...item.reviewLines.map(line => line.category)])];
  const confirm = useConfirm();
  const analyze = async (source: "local" | "openai") => {
    if (analyzing || saving) return;
    setAnalyzing(true); setError(""); setRecognizedText("");
    setAnalysisProgress(source === "local" ? "Preparando lectura local…" : "Preparando análisis con OpenAI…");
    try {
      if ((dirty || lines.some(line => line.tax.trim())) && !await confirm({ title: "Volver a leer el justificante", message: "La lectura puede reemplazar los conceptos y los importes que has introducido. Continúa si quieres volver a revisarlos.", confirmLabel: "Volver a leer" })) return;
      if (source === "openai" && !await confirm({ title: "Leer justificante con OpenAI", message: "Se enviará el archivo original a la API de OpenAI. La propuesta rellenará este formulario. Revisa cada importe antes de guardar.", confirmLabel: "Enviar y analizar" })) return;
      const readLocal = async () => {
        const { readExpenseImage } = await import("../expense-ocr");
        const image = previewImage ?? await filesApi.download(item.fileId);
        const result = await readExpenseImage(image, setAnalysisProgress);
        setRecognizedText(result?.text ?? "");
        return result?.proposal;
      };
      const proposal = source === "local" ? await readLocal() : await api.suggestExpense(item.projectId, item.id, item.revision);
      if (!proposal || (!proposal.supplierName && proposal.grossCents === null && proposal.baseCents === null &&
        proposal.taxCents === null && !proposal.lines.length)) {
        setError("La lectura no encontró datos suficientes. Puedes introducirlos manualmente.");
        return;
      }
      if (proposal.supplierName !== null) setSupplier(proposal.supplierName);
      if (proposal.documentKind !== null) setKind(proposal.documentKind);
      if (proposal.baseCents !== null) setBase(euros(proposal.baseCents));
      if (proposal.taxCents !== null) setTax(euros(proposal.taxCents));
      if (proposal.lines.length) setLines(proposal.lines.map(line => ({
        description: line.description, category: line.category, amount: euros(line.grossCents), tax: "", creatingCategory: false,
      })));
      setDetectedTotal(proposal.grossCents); setSuggested(source);
    } catch (cause) {
      const message = (cause as { message?: unknown } | null)?.message;
      setError(typeof message === "string" ? message : "No se pudo leer el justificante. Puedes completar el desglose manualmente.");
    }
    finally { setAnalyzing(false); }
  };
  useEffect(() => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(item.mimeType)) return;
    let active = true;
    let objectUrl: string | undefined;
    void filesApi.download(item.fileId).then(blob => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setPreviewImage(blob);
      setPreviewUrl(objectUrl);
    }).catch(() => { if (active) setError("No se pudo mostrar la imagen. Puedes reintentar con «Descargar original»."); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [filesApi, item.fileId, item.mimeType]);
  const updateLine = (index: number, patch: Partial<ReturnType<typeof emptyLine>>) =>
    setLines(current => current.map((line, position) => position === index ? { ...line, ...patch } : line));
  const download = async () => {
    try {
      const url = URL.createObjectURL(await filesApi.download(item.fileId));
      const link = document.createElement("a");
      link.href = url; link.download = item.fileName; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError((cause as Error).message); }
  };
  return <Modal open onClose={saving || analyzing ? undefined : requestClose} unclosable={saving || analyzing}
    title={reclassifying ? "Completar desglose del gasto confirmado" : "Revisar justificante"} width={720}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (saving || analyzing || readOnly) return;
      const baseCents = eurosToCents(base);
      const taxCents = eurosToCents(tax);
      const amounts = lines.map(line => eurosToCents(line.amount));
      const newNames = lines.map(line => normalizeExpenseCategory(line.category));
      if (newNames.some(name => name === null)) {
        setError("Introduce un nombre válido para cada categoría nueva.");
        return;
      }
      if (baseCents === null || taxCents === null || amounts.some(amount => amount === null)) {
        setError("Introduce los importes en euros con hasta dos decimales.");
        return;
      }
      setSaving(true); setError("");
      try {
        if (!detailTax && (lines.some(line => line.tax.trim()) || item.reviewLines.some(line => line.taxCents !== undefined)) &&
          !await confirm({ title: "Quitar el desglose de IVA", message: "Se conservarán los totales del justificante. Si contiene varias categorías, su base quedará sin categoría asignable.", confirmLabel: "Quitar desglose" })) return;
        const reviewLines = lines.map((line, index) => {
          const tax = detailTax ? eurosToCents(line.tax) : null;
          if (detailTax && tax === null) throw new Error(`Concepto ${index + 1}: indica su importe de IVA, incluido 0 cuando corresponda.`);
          return {
            description: line.description, category: line.category, grossCents: amounts[index]!,
            ...(tax === null ? {} : { taxCents: tax }),
          };
        });
        reconcileExpenseReview(reviewLines, baseCents, taxCents);
        const existingNames = new Set([...categories, ...Object.values(categoryLabels)].map(name => name.toLocaleLowerCase("es")));
        const additions = [...new Set(newNames.filter(name => name !== null && !existingNames.has(name.toLocaleLowerCase("es"))))];
        if (additions.length && !await confirm({ title: "Crear categorías de gasto", message: `Se añadirán al guardar el desglose: ${additions.join(", ")}.`, confirmLabel: "Crear y guardar" })) return;
        if (detectedTotal !== null && baseCents + taxCents !== detectedTotal) {
          const accepted = await confirm({ title: "Revisar diferencia de importes", message: "El total indicado difiere del detectado en el justificante. Compruébalo con el original antes de guardar.", confirmLabel: "Guardar importe comprobado" });
          if (!accepted) return;
        }
        if (reclassifying) await api.reclassifyExpense(item, reason, reviewLines);
        else await api.saveExpenseReview(item.projectId, item.id, { expectedRevision: item.revision, supplierName: supplier,
          documentKind: kind, baseCents, taxCents, lines: reviewLines });
        onSaved();
      } catch (cause) { setError((cause as Error).message); }
      finally { setSaving(false); }
    }}>
      <Button type="button" variant="ghost" onClick={() => void download()}>Descargar original</Button>
      {!readOnly && !reclassifying && isImage && <Button type="button" variant="ghost" disabled={saving || analyzing} onClick={() => void analyze("local")}>Leer en este dispositivo</Button>}
      {analysis.data && <Button type="button" variant="ghost" disabled={saving || analyzing} onClick={() => void analyze("openai")}>Leer con OpenAI</Button>}
      {!readOnly && !isImage && !analysis.data && <p>La lectura local admite fotos JPG, PNG y WebP. Puedes consultar el PDF e introducir el desglose manualmente.</p>}
      {analyzing && <p role="status">{analysisProgress}</p>}
      {suggested && <p role="status">{suggested === "local" ? "Propuesta de lectura local." : "Propuesta de OpenAI."} Comprueba los campos con el original.{detectedTotal !== null && ` Total detectado: ${formatMoney(detectedTotal / 100)}.`}</p>}
      {suggested && lines.some(line => !line.amount.trim()) && <p>Completa los importes vacíos con el justificante original.</p>}
      {recognizedText && <details className="finance-expense-fields">
        <summary>Ver texto reconocido</summary>
        <textarea readOnly aria-label="Texto reconocido del justificante" rows={8} value={recognizedText} />
      </details>}
      {previewUrl && <img className="finance-expense-preview" src={previewUrl} alt="Justificante original" />}
      <fieldset disabled={readOnly || saving || analyzing} className="finance-expense-fields">
        <label>Proveedor o profesional<input required readOnly={reclassifying} maxLength={160} value={supplier} onChange={event => setSupplier(event.target.value)} /></label>
        <label>Tipo de documento<select required disabled={reclassifying} value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
          <option value="">Selecciona el tipo</option>
          <option value="expense_receipt">Ticket o justificante</option><option value="supplier_invoice">Factura</option>
        </select></label>
        <label>Base (€)<input required readOnly={reclassifying} inputMode="decimal" value={base} onChange={event => setBase(event.target.value)} /></label>
        <label>IVA (€)<input required readOnly={reclassifying} inputMode="decimal" value={tax} onChange={event => setTax(event.target.value)} /></label>
        {reclassifying && <p>Revisa los conceptos contra el original. El desglose debe cuadrar con los totales contabilizados.</p>}
        {!readOnly && !reclassifying && <label><span><input type="checkbox" checked={detailTax} onChange={event => setDetailTax(event.target.checked)} /> Desglosar base e IVA por concepto</span></label>}
        {!readOnly && detailTax && <p>Introduce el IVA de cada concepto según el original. La base se calcula a partir del importe con IVA.</p>}
        {lines.map((line, index) => {
          const gross = eurosToCents(line.amount);
          const vat = eurosToCents(line.tax);
          return <fieldset key={index} className="finance-expense-fields">
          <legend>Concepto {index + 1}</legend>
          <label>Descripción<input required maxLength={240} value={line.description} onChange={event => updateLine(index, { description: event.target.value })} /></label>
          <label>Categoría<select value={line.creatingCategory ? newCategoryOption : line.category}
            onChange={event => updateLine(index, { category: event.target.value, creatingCategory: event.target.value === newCategoryOption })}>
            {categories.map(value => <option key={value} value={value}>{Object.hasOwn(categoryLabels, value) ? categoryLabels[value as ExpenseCategory] : value}</option>)}
            {!readOnly && <option value={newCategoryOption}>+ Crear categoría</option>}
          </select></label>
          {!readOnly && line.creatingCategory && <label>Nombre de la nueva categoría
            <input required maxLength={80} value={line.category} onChange={event => updateLine(index, { category: event.target.value })} />
          </label>}
          <label>Importe con IVA (€)<input required inputMode="decimal" value={line.amount} onChange={event => updateLine(index, { amount: event.target.value })} /></label>
          {detailTax && <>
            <label>IVA del concepto (€)<input inputMode="decimal" value={line.tax} onChange={event => updateLine(index, { tax: event.target.value })} /></label>
            <p>Base sin IVA {gross !== null && vat !== null && vat <= gross ? formatMoney((gross - vat) / 100) : "—"}</p>
          </>}
          {!readOnly && lines.length > 1 && <Button type="button" small variant="ghost" onClick={() => setLines(current => current.filter((_, position) => position !== index))}>Quitar concepto</Button>}
        </fieldset>; })}
        {!readOnly && <Button type="button" variant="ghost" disabled={lines.length >= 100} onClick={() => setLines(current => [...current, emptyLine()])}>Añadir concepto</Button>}
        {reclassifying && <label>Motivo de la corrección<textarea required minLength={5} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {!readOnly && <Button type="submit" loading={saving} disabled={saving || analyzing}>Guardar desglose</Button>}
    </form>
  </Modal>;
}
