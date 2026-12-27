import { useRef, useState } from "react";
import { expenseImportIssues, historicalExpenseDraftAmounts, possibleExpenseMatch, type ExpenseImportRow } from "@reformapro/domain";
import { Button, Input, Modal, Select } from "@/shared/ui";
import { DataTable, type ColumnDef } from "@/shared/ui/data-table";
import { formatMoney } from "@/shared/lib/formatters";
import { useResource } from "@/shared/hooks/useResource";
import type { ProjectsApi } from "@/features/projects/api/projects.api";
import type { FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";
import { HistoricalExpenseBatch } from "./HistoricalExpenseBatch";
import type { readExpenseWorkbook } from "../expense-import-xlsx";

const money = (cents: number) => formatMoney(cents / 100);
const pageSize = 25;

export function ExpenseImportPreviewModal({ api, projectsApi, onClose, onDraftSaved }: {
  api: FinanceApi; projectsApi: ProjectsApi; onClose: () => void; onDraftSaved: () => void;
}) {
  const [book, setBook] = useState<(ReturnType<typeof readExpenseWorkbook> & { sourceIssues?: ReadonlyMap<number, string> }) | null>(null);
  const [name, setName] = useState("");
  const [project, setProject] = useState("");
  const [contract, setContract] = useState("");
  const [section, setSection] = useState<"movements" | "purchases">("movements");
  const [target, setTarget] = useState<number | null>(null);
  const [draftRow, setDraftRow] = useState<ExpenseImportRow | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [batch, setBatch] = useState(false);
  const [savedRows, setSavedRows] = useState<Set<number>>(() => new Set());
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [control, setControl] = useState<{ count?: number; error?: string; checking?: boolean } | null>(null);
  const version = useRef(0);
  const controlVersion = useRef(0);
  const projectsInApp = useResource(async signal => {
    if (!book) return [];
    const first = await projectsApi.page({ page: 1, limit: 100, status: "all" }, signal);
    const items = [...first.items];
    for (let page = 2; page <= first.pages; page++) items.push(...(await projectsApi.page({ page, limit: 100, status: "all" }, signal)).items);
    return items;
  }, [projectsApi, Boolean(book)]);
  const captures = useResource(async signal => {
    if (target === null) return { target, items: [] };
    const first = await api.expenseCaptures(target, signal);
    const items = [...first.items];
    for (let page = 2; page <= first.pages; page++) items.push(...(await api.expenseCaptures(target, signal, page)).items);
    return { target, items };
  }, [api, target]);

  const load = async (file?: File) => {
    const request = ++version.current;
    controlVersion.current++;
    setControl(null);
    setSavedRows(new Set());
    setBook(null); setError(null); setProject(""); setContract(""); setTarget(null); setSection("movements"); setPage(1); setOnlyIssues(false); setName(file?.name ?? "");
    setBusy(Boolean(file));
    if (!file) return;
    try {
      if (!/\.(xlsx|csv)$/i.test(file.name)) throw new Error("Selecciona un archivo .xlsx o .csv.");
      if (file.size > 10 * 1024 * 1024) throw new Error("El archivo supera el límite de 10 MiB.");
      const result = /\.csv$/i.test(file.name)
        ? (await import("../expense-import-csv")).readExpenseCsv(await file.text())
        : (await import("../expense-import-xlsx")).readExpenseWorkbook(new Uint8Array(await file.arrayBuffer()));
      if (request === version.current) setBook(result);
    } catch (cause) {
      if (request === version.current) setError(cause instanceof Error ? cause.message : "No se pudo leer el Excel.");
    } finally {
      if (request === version.current) setBusy(false);
    }
  };
  const verifyControl = async (file?: File) => {
    const request = ++controlVersion.current;
    if (!file || !book) { setControl(null); return; }
    setControl({ checking: true });
    try {
      if (file.size > 1024 * 1024) throw new Error("El archivo de control supera el límite de 1 MiB.");
      const { verifyExpenseControlCsv } = await import("../expense-import-csv");
      const count = verifyExpenseControlCsv(await file.text(), book.rows);
      if (request === controlVersion.current) setControl({ count });
    } catch (cause) {
      if (request === controlVersion.current) setControl({ error: (cause as Error).message });
    }
  };

  const rows = book?.rows ?? [];
  const targetProject = projectsInApp.data?.find(item => item.id === target);
  const matches = (row: ExpenseImportRow) => target !== null && project && row.project === project &&
    captures.data?.target === target && !captures.loading && !captures.error
    ? captures.data.items.filter(capture => capture.status !== "rejected" && possibleExpenseMatch(row, capture))
    : [];
  const duplicateKey = (row: ExpenseImportRow) => row.date && JSON.stringify([
    row.date, row.project.toLowerCase(), row.party.toLowerCase(), row.description.toLowerCase(), row.income, row.expense,
  ]);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = duplicateKey(row);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const review = (row: ExpenseImportRow) => {
    const key = duplicateKey(row);
    const notices = expenseImportIssues(row);
    const sourceIssue = book?.sourceIssues?.get(row.row);
    if (sourceIssue) notices.push(sourceIssue);
    if (key && (counts.get(key) ?? 0) > 1) notices.push("Coincidencia con otra fila del archivo");
    if (matches(row).length) notices.push("Posible coincidencia con justificante de Hogaria");
    return notices;
  };
  const projects = [...new Set(rows.map(row => row.project).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  const projectRows = rows.filter(row => !project || row.project === project);
  const contracts = [...new Set(projectRows.map(row => row.contract).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  const scope = projectRows.filter(row => !contract || row.contract === contract);
  const issues = scope.filter(row => review(row).length);
  const filtered = onlyIssues ? issues : scope;
  const purchaseRows = (book?.purchases ?? []).filter(row => !project || row.project === project);
  const pages = Math.max(1, Math.ceil((section === "purchases" ? purchaseRows.length : filtered.length) / pageSize));
  const columns: ColumnDef<ExpenseImportRow>[] = [
    { key: "origin", header: "Fila", render: row => <>{row.row}{row.reference && <small className="finance-cell-note">Ref. {row.reference}</small>}</> },
    { key: "date", header: "Fecha", render: row => row.date ?? "Sin fecha" },
    { key: "description", header: "Apunte", render: row => <>
      <strong>{row.description || "Sin concepto"}</strong>
      <small className="finance-cell-note">{[row.project, row.party, row.category].filter(Boolean).join(" · ")}</small>
      {(row.tax !== null || row.salesTax !== null || row.reportedNet !== null || row.notes || row.contract || row.code || row.issuer) && <details>
        <summary>Detalle de la fila {row.row}</summary>
        <dl>
          {row.contract && <><dt>Contrato en el Excel</dt><dd>{row.contract}</dd></>}
          {row.code && <><dt>Código</dt><dd>{row.code}</dd></>}
          {row.issuer && <><dt>Emisor</dt><dd>{row.issuer}</dd></>}
          {row.tax !== null && <><dt>IVA soportado según Excel</dt><dd>{money(row.tax)}</dd></>}
          {row.salesTax !== null && <><dt>IVA repercutido según Excel</dt><dd>{money(row.salesTax)}</dd></>}
          {row.reportedNet !== null && <><dt>Gasto sin IVA según Excel</dt><dd>{money(row.reportedNet)}</dd></>}
          {row.notes && <><dt>Observaciones</dt><dd>{row.notes}</dd></>}
        </dl>
      </details>}
    </> },
    { key: "income", header: "Ingreso", render: row => row.income ? money(row.income) : "—" },
    { key: "expense", header: "Gasto", render: row => row.expense ? money(row.expense) : "—" },
    { key: "issues", header: "Revisión", render: row => <>
      {review(row).join(" · ") || "Cotejar con el soporte"}
      {matches(row).map(item => <small className="finance-cell-note" key={item.id}>
        {item.fileName}{item.documentNumber ? ` · ${item.documentNumber}` : ""}{item.status === "approved" ? " · Confirmado" : " · Sin confirmar"}
      </small>)}
      {savedRows.has(row.row) ? <small className="finance-cell-note">Borrador disponible en Documentos</small> :
        targetProject && !targetProject.archivedAt && project && captures.data?.target === target &&
        !captures.loading && !captures.error && !matches(row).length && !book?.sourceIssues && (counts.get(duplicateKey(row) || "") ?? 0) < 2 && historicalExpenseDraftAmounts(row, 0) &&
        <Button type="button" small variant="ghost" onClick={() => setDraftRow(row)}>Preparar borrador fila {row.row}</Button>}
    </> },
  ];

  const purchaseColumns: ColumnDef<NonNullable<NonNullable<typeof book>["purchases"]>[number]>[] = [
    { key: "row", header: "Fila", render: row => row.row },
    { key: "description", header: "Compra", render: row => <><strong>{row.description}</strong>
      <small className="finance-cell-note">{[row.party, row.date ?? row.originalDate, row.project, row.zone, row.reference].filter(Boolean).join(" · ")}</small>
      <details><summary>Detalle de compra {row.row}</summary><dl>
        {Object.entries({ Factura: row.invoice, Área: row.area, Código: row.code, Medida: row.size,
          Cantidad: row.quantity, Unidad: row.unit, "Precio unit. según Excel": row.unitPrice, "Dto. según Excel": row.discount,
          Partida: row.item, Sector: row.sector, Observaciones: row.notes, "Hoja de origen": row.source })
          .filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl></details></> },
    { key: "base", header: "Base", render: row => row.base === null ? "—" : money(row.base) },
    { key: "tax", header: "IVA", render: row => row.tax === null ? "—" : money(row.tax) },
    { key: "gross", header: "Total", render: row => row.gross === null ? "—" : money(row.gross) },
    { key: "movement", header: "Cotejo", render: row => {
      if (!row.date || !row.project || row.gross === null) return "Por cotejar";
      const candidates = rows.filter(movement => movement.project === row.project && movement.date === row.date &&
        possibleExpenseMatch(movement, { supplierName: row.party, grossCents: row.gross, taxCents: row.tax, issuedOn: row.date }));
      if (!candidates.length) return "Por cotejar";
      return <>{candidates.map(candidate => <small className="finance-cell-note" key={candidate.row}>
        Movimientos · fila {candidate.row}{matches(candidate).length ? " · Posible justificante en Hogaria" : ""}
      </small>)}</>;
    } },
  ];

  return <Modal open onClose={savingDraft ? undefined : () => { version.current++; onClose(); }}
    unclosable={savingDraft} title="Revisar contabilidad histórica" width={1120}>
    <div className="finance-form">
      {batch && targetProject ? <HistoricalExpenseBatch api={api} projectId={targetProject.id} rows={scope} sourceIssues={book?.sourceIssues}
        blocked={new Set(scope.filter(row => savedRows.has(row.row) || matches(row).length || (counts.get(duplicateKey(row) || "") ?? 0) > 1).map(row => row.row))}
        onBack={() => setBatch(false)} setLocked={setSavingDraft} onSaved={row => {
          setSavedRows(current => new Set(current).add(row));
          onDraftSaved();
        }} /> : draftRow && targetProject ? <HistoricalExpenseDraftForm api={api} row={draftRow} projectId={targetProject.id} projectName={targetProject.nombre}
        saving={savingDraft} setSaving={setSavingDraft}
        onBack={() => setDraftRow(null)} onSaved={() => {
          setSavedRows(current => new Set(current).add(draftRow.row));
          setDraftRow(null);
          onDraftSaved();
        }} /> : <>
      <p className="finance-form__intro">Abre el Excel original o el CSV de movimientos (01_movimientos.csv) y selecciona la obra equivalente para cotejar justificantes y preparar borradores de gasto.</p>
      <Input label="Archivo de contabilidad" type="file" accept=".xlsx,.csv" onChange={event => void load(event.target.files?.[0])} />
      {busy && <p role="status">Leyendo archivo…</p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      {book && <>
        <p role="status"><strong>{name}</strong> · {rows.length} apuntes con importe{book.zeroRows ? ` · ${book.zeroRows} filas a cero omitidas` : ""}</p>
        {book.sourceIssues && <>
          <Input label="CSV de control por obra (opcional)" type="file" accept=".csv" onChange={event => void verifyControl(event.target.files?.[0])} />
          {control?.checking && <p role="status">Comprobando los totales…</p>}
          {control?.error && <p role="alert">{control.error}</p>}
          {control?.count && <p role="status">Los apuntes e importes cuadran en {control.count} obras.</p>}
        </>}
        <Select label="Obra en el archivo" value={project} onChange={event => { setProject(event.target.value); setContract(""); setTarget(null); setPage(1); }}>
          <option value="">Todas las obras</option>
          {projects.map(value => <option key={value} value={value}>{value}</option>)}
        </Select>
        {book.purchases && <div>
          <Button type="button" small variant="ghost" aria-pressed={section === "movements"} onClick={() => { setSection("movements"); setPage(1); }}>Movimientos</Button>
          <Button type="button" small variant="ghost" aria-pressed={section === "purchases"} onClick={() => { setSection("purchases"); setPage(1); }}>Compras detalle</Button>
        </div>}
        {section === "purchases" ? <>
          <p>{purchaseRows.length} líneas de compra. Los importes se consultan como detalle documental del Excel.</p>
          <DataTable columns={purchaseColumns} data={purchaseRows.slice((page - 1) * pageSize, page * pageSize)} rowKey={row => row.row} emptyMessage="No hay compras para esta obra" />
        </> : <>
        {project && <>
          <Select label="Obra de Hogaria para cotejar justificantes" value={target ?? ""} disabled={projectsInApp.loading || Boolean(projectsInApp.error)}
            onChange={event => { setTarget(Number(event.target.value) || null); setPage(1); }}>
            <option value="">Selecciona la obra equivalente</option>
            {projectsInApp.data?.map(item => <option key={item.id} value={item.id}>{item.nombre} · {item.direccion}</option>)}
          </Select>
          {projectsInApp.error && <p role="alert">{projectsInApp.error} <Button small variant="ghost" onClick={() => void projectsInApp.refresh()}>Reintentar obras</Button></p>}
          {target !== null && (captures.loading ? <p role="status">Cotejando justificantes…</p> : captures.error ?
            <p role="alert">{captures.error} <Button small variant="ghost" onClick={() => void captures.refresh()}>Reintentar cotejo</Button></p> :
            <p role="status">{scope.filter(row => matches(row).length).length} apuntes con posibles coincidencias en justificantes. Revisa el original antes de decidir.</p>)}
          {targetProject && !targetProject.archivedAt && captures.data?.target === target && !captures.loading && !captures.error &&
            <div><Button small variant="ghost" disabled={Boolean(control?.checking || control?.error)} onClick={() => setBatch(true)}>Revisar lote de la obra</Button></div>}
        </>}
        {contracts.length > 0 && <Select label="Contrato en el archivo" value={contract} onChange={event => { setContract(event.target.value); setPage(1); }}>
          <option value="">Todos los contratos</option>
          {contracts.map(value => <option key={value} value={value}>{value}</option>)}
        </Select>}
        <p>{scope.length} apuntes · Ingresos {money(scope.reduce((sum, row) => sum + row.income, 0))} · Gastos netos {money(scope.reduce((sum, row) => sum + row.expense, 0))}</p>
        <label><input type="checkbox" checked={onlyIssues} onChange={event => { setOnlyIssues(event.target.checked); setPage(1); }} /> Mostrar solo avisos de revisión ({issues.length})</label>
        <DataTable columns={columns} data={filtered.slice((page - 1) * pageSize, page * pageSize)} rowKey={row => row.row} emptyMessage="No hay apuntes para este filtro" />
        </>}
        {pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de apuntes">
          <Button small variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Anterior</Button>
          <span>Página {page} de {pages}</span>
          <Button small variant="ghost" disabled={page === pages} onClick={() => setPage(page + 1)}>Siguiente</Button>
        </nav>}
      </>}
      </>}
    </div>
  </Modal>;
}

function HistoricalExpenseDraftForm({ api, row, projectId, projectName, saving, setSaving, onBack, onSaved }: {
  api: FinanceApi; row: ExpenseImportRow; projectId: number; projectName: string; onBack: () => void; onSaved: () => void;
  saving: boolean; setSaving: (saving: boolean) => void;
}) {
  const [search, setSearch] = useState(row.party);
  const [partyId, setPartyId] = useState("");
  const [reference, setReference] = useState("");
  const [documentKind, setDocumentKind] = useState("expense_receipt");
  const [tax, setTax] = useState(row.tax === null ? "" : (row.tax / 100).toFixed(2).replace(".", ","));
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amounts = historicalExpenseDraftAmounts(row, eurosToCents(tax));
  const parties = useResource(signal => api.parties({ search, status: "active", page: 1, limit: 50 }, signal), [api, search]);
  const save = async () => {
    if (!amounts || !partyId || !reference.trim() || !checked || saving) return;
    setSaving(true); setError(null);
    try {
      const saved = await api.createObligation({ projectId, partyId, direction: "payable", sourceType: documentKind,
        sourceId: reference.trim(), ...amounts });
      if (saved.status !== "draft") {
        setError("Esta referencia ya existe en Documentos. Revisa el registro antes de continuar.");
        return;
      }
      onSaved();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? "No se pudo guardar el borrador.");
    } finally { setSaving(false); }
  };
  return <>
    <h3>Preparar borrador de gasto</h3>
    <p>{projectName} · Movimientos, fila {row.row} · {row.date} · {row.description}</p>
    <p>Total {money(row.expense)}{amounts && ` · Base ${money(amounts.baseCents)} · IVA ${money(amounts.taxCents)}`}</p>
    <Input label="Buscar contraparte del gasto" value={search} disabled={saving} onChange={event => { setSearch(event.target.value); setPartyId(""); setChecked(false); }} />
    <Select label="Contraparte del gasto" value={partyId} disabled={saving || parties.loading || Boolean(parties.error)}
      onChange={event => { setPartyId(event.target.value); setDocumentKind("expense_receipt"); setChecked(false); }}>
      <option value="">Selecciona la contraparte existente</option>
      {parties.data?.items.filter(item => item.kind !== "client").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </Select>
    <Select label="Tipo de documento del gasto" value={documentKind} disabled={saving}
      onChange={event => { setDocumentKind(event.target.value); setChecked(false); }}>
      <option value="expense_receipt">Justificante de gasto</option>
      <option value="supplier_invoice">Factura de proveedor</option>
      {parties.data?.items.some(item => item.id === partyId && item.kind === "professional") && <option value="work_entry">Parte de trabajo externo</option>}
    </Select>
    <Input label="Cuota de IVA del documento (€)" inputMode="decimal" value={tax} disabled={saving}
      onChange={event => { setTax(event.target.value); setChecked(false); }} />
    {row.tax === null && <p>El Excel no informa de la cuota en esta fila. Indica el importe que figura en el soporte.</p>}
    {amounts && row.reportedNet !== null && row.reportedNet !== amounts.baseCents &&
      <p>La base del soporte difiere del gasto sin IVA anotado en el Excel ({money(row.reportedNet)}). Comprueba el desglose antes de guardar.</p>}
    {parties.error && <p role="alert">{parties.error} <Button small variant="ghost" onClick={() => void parties.refresh()}>Reintentar</Button></p>}
    <Input label="Referencia del justificante original" value={reference} maxLength={160} disabled={saving}
      onChange={event => { setReference(event.target.value); setChecked(false); }} />
    <label><input type="checkbox" checked={checked} disabled={saving} onChange={event => setChecked(event.target.checked)} /> He cotejado el justificante y comprobado que el gasto no está registrado.</label>
    {error && <p role="alert" className="finance-form__error">{error}</p>}
    <footer className="finance-form__actions">
      <Button variant="ghost" disabled={saving} onClick={onBack}>Volver</Button>
      <Button loading={saving} disabled={saving || !amounts || !partyId || !reference.trim() || !checked} onClick={() => void save()}>Guardar borrador de gasto</Button>
    </footer>
  </>;
}
