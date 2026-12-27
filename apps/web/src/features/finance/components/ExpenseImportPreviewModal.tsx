import { useRef, useState } from "react";
import { expenseImportIssues, possibleExpenseMatch, type ExpenseImportRow } from "@reformapro/domain";
import { Button, Input, Modal, Select } from "@/shared/ui";
import { DataTable, type ColumnDef } from "@/shared/ui/data-table";
import { formatMoney } from "@/shared/lib/formatters";
import { useResource } from "@/shared/hooks/useResource";
import type { ProjectsApi } from "@/features/projects/api/projects.api";
import type { FinanceApi } from "../api/finance.api";
import { HistoricalExpenseBatch } from "./HistoricalExpenseBatch";
import type { readExpenseCsv } from "../expense-import-csv";

const money = (cents: number) => formatMoney(cents / 100);
const pageSize = 25;

export function ExpenseImportPreviewModal({ api, projectsApi, onClose, onDraftSaved }: {
  api: FinanceApi; projectsApi: ProjectsApi; onClose: () => void; onDraftSaved: () => void;
}) {
  const [book, setBook] = useState<ReturnType<typeof readExpenseCsv> | null>(null);
  const [name, setName] = useState("");
  const [project, setProject] = useState("");
  const [contract, setContract] = useState("");
  const [target, setTarget] = useState<number | null>(null);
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
  const importing = useRef(false);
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
    setBook(null); setError(null); setProject(""); setContract(""); setTarget(null); setPage(1); setOnlyIssues(false); setName(file?.name ?? "");
    setBusy(Boolean(file));
    if (!file) return;
    try {
      if (!/\.csv$/i.test(file.name)) throw new Error("Selecciona un archivo .csv.");
      if (file.size > 10 * 1024 * 1024) throw new Error("El archivo supera el límite de 10 MiB.");
      const { readExpenseCsv } = await import("../expense-import-csv");
      const result = readExpenseCsv(await file.text());
      if (request === version.current) setBook(result);
    } catch (cause) {
      if (request === version.current) setError(cause instanceof Error ? cause.message : "No se pudo leer el CSV.");
    } finally {
      if (request === version.current) setBusy(false);
    }
  };
  const verifyControl = async (file?: File) => {
    const request = ++controlVersion.current;
    if (!file || !book) { setControl(null); return; }
    setControl({ checking: true });
    try {
      if (!/\.csv$/i.test(file.name)) throw new Error("Selecciona un archivo de control .csv.");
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
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const invalidOrigins = scope.filter(row => !row.originId).length;
  const importBlock = !project ? "Selecciona la obra del CSV." :
    projectsInApp.loading ? "Cargando obras de Hogaria…" :
    projectsInApp.error ? "Reintenta cargar las obras de Hogaria." :
    !targetProject ? "Selecciona la obra equivalente en Hogaria." :
    targetProject.archivedAt ? "Selecciona una obra activa de Hogaria." :
    control?.checking ? "Comprobando el CSV de control…" :
    control?.error ? "Corrige o retira el CSV de control." :
    !scope.length ? "No hay apuntes para el contrato seleccionado." :
    invalidOrigins ? `Hay ${invalidOrigins} apuntes con un identificador de origen inválido. Corrige el CSV y vuelve a cargarlo.` :
    null;

  const importScope = async () => {
    if (!book || !targetProject || importBlock || importing.current || savingDraft) return;
    importing.current = true;
    setSavingDraft(true);
    setError(null);
    let imported = 0;
    try {
      const inputs = scope.map(({ row, originId, ...details }) => {
        if (!originId) throw new Error("Corrige los identificadores de origen del CSV.");
        return { row, originId, details: { ...details, issue: book.sourceIssues.get(row) ?? "" } };
      });
      for (let index = 0; index < inputs.length; index += 20) {
        const group = inputs.slice(index, index + 20);
        await api.stageHistoricalImports(targetProject.id, group);
        imported += group.length;
      }
      setBatch(true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "No se pudo importar el CSV.";
      setError(imported ? `${imported} de ${scope.length} apuntes ya están guardados. Puedes reintentar el mismo lote. ${message}` : message);
    } finally {
      importing.current = false;
      setSavingDraft(false);
    }
  };
  const columns: ColumnDef<ExpenseImportRow>[] = [
    { key: "origin", header: "Fila", render: row => <>{row.row}{row.reference && <small className="finance-cell-note">Ref. {row.reference}</small>}</> },
    { key: "date", header: "Fecha", render: row => row.date ?? "Sin fecha" },
    { key: "description", header: "Apunte", render: row => <>
      <strong>{row.description || "Sin concepto"}</strong>
      <small className="finance-cell-note">{[row.project, row.party, row.category].filter(Boolean).join(" · ")}</small>
      {(row.tax !== null || row.salesTax !== null || row.reportedNet !== null || row.notes || row.contract || row.code || row.issuer) && <details>
        <summary>Detalle de la fila {row.row}</summary>
        <dl>
          {row.contract && <><dt>Contrato en el CSV</dt><dd>{row.contract}</dd></>}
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
      {savedRows.has(row.row) && <small className="finance-cell-note">Borrador disponible en Documentos</small>}
    </> },
  ];

  return <Modal open onClose={savingDraft ? undefined : () => { version.current++; onClose(); }}
    unclosable={savingDraft} title="Importar contabilidad" width={1120} className="finance-import-modal">
    <div className="finance-form">
      {batch && targetProject && book ? <HistoricalExpenseBatch api={api} projectId={targetProject.id} rows={scope} sourceIssues={book.sourceIssues}
        blocked={new Set(scope.filter(row => savedRows.has(row.row) || matches(row).length || (counts.get(duplicateKey(row) || "") ?? 0) > 1).map(row => row.row))}
        onBack={() => setBatch(false)} setLocked={setSavingDraft} onSaved={row => {
          setSavedRows(current => new Set(current).add(row));
          onDraftSaved();
        }} /> : <>
      <p className="finance-form__intro">Abre el CSV de movimientos (01_movimientos.csv) y selecciona la obra equivalente para cotejar justificantes y preparar borradores de gasto.</p>
      <Input label="Archivo de contabilidad" type="file" accept=".csv,text/csv" disabled={savingDraft} onChange={event => void load(event.target.files?.[0])} />
      {busy && <p role="status">Leyendo archivo…</p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      {book && <>
        <p role="status"><strong>{name}</strong> · {rows.length} apuntes con importe{book.zeroRows ? ` · ${book.zeroRows} filas a cero omitidas` : ""}</p>
        <Input label="CSV de control por obra (opcional)" type="file" accept=".csv" disabled={savingDraft} onChange={event => void verifyControl(event.target.files?.[0])} />
        {control?.checking && <p role="status">Comprobando los totales…</p>}
        {control?.error && <p role="alert">{control.error}</p>}
        {control?.count && <p role="status">Los apuntes e importes cuadran en {control.count} obras.</p>}
        <Select label="Obra en el archivo" value={project} disabled={savingDraft} onChange={event => { setProject(event.target.value); setContract(""); setTarget(null); setPage(1); }}>
          <option value="">Todas las obras</option>
          {projects.map(value => <option key={value} value={value}>{value}</option>)}
        </Select>
        {project && <>
          <Select label="Obra de Hogaria para cotejar justificantes" value={target ?? ""} disabled={savingDraft || projectsInApp.loading || Boolean(projectsInApp.error)}
            onChange={event => { setTarget(Number(event.target.value) || null); setPage(1); }}>
            <option value="">Selecciona la obra equivalente</option>
            {projectsInApp.data?.map(item => <option key={item.id} value={item.id}>{item.nombre} · {item.direccion}</option>)}
          </Select>
          {projectsInApp.error && <p role="alert">{projectsInApp.error} <Button small variant="ghost" onClick={() => void projectsInApp.refresh()}>Reintentar obras</Button></p>}
          {target !== null && (captures.loading ? <p role="status">Cotejando justificantes…</p> : captures.error ?
            <p role="alert">{captures.error} <Button small variant="ghost" onClick={() => void captures.refresh()}>Reintentar cotejo</Button></p> :
            <p role="status">{scope.filter(row => matches(row).length).length} apuntes con posibles coincidencias en justificantes. Revisa el original antes de decidir.</p>)}
        </>}
        {contracts.length > 0 && <Select label="Contrato en el archivo" value={contract} disabled={savingDraft} onChange={event => { setContract(event.target.value); setPage(1); }}>
          <option value="">Todos los contratos</option>
          {contracts.map(value => <option key={value} value={value}>{value}</option>)}
        </Select>}
        <p>{scope.length} apuntes · Ingresos {money(scope.reduce((sum, row) => sum + row.income, 0))} · Gastos netos {money(scope.reduce((sum, row) => sum + row.expense, 0))}</p>
        <label><input type="checkbox" checked={onlyIssues} onChange={event => { setOnlyIssues(event.target.checked); setPage(1); }} /> Mostrar solo avisos de revisión ({issues.length})</label>
        <DataTable columns={columns} data={filtered.slice((page - 1) * pageSize, page * pageSize)} rowKey={row => row.row} emptyMessage="No hay apuntes para este filtro" />
        {pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de apuntes">
          <Button small variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Anterior</Button>
          <span>Página {page} de {pages}</span>
          <Button small variant="ghost" disabled={page === pages} onClick={() => setPage(page + 1)}>Siguiente</Button>
        </nav>}
        <footer className="finance-form__actions finance-import-actions">
          <p id="finance-import-instructions">{importBlock ?? "Los apuntes se guardan para revisión. Caja real no cambia."}</p>
          <Button type="button" aria-describedby="finance-import-instructions" loading={savingDraft}
            disabled={Boolean(importBlock)} onClick={() => void importScope()}>
            {scope.length === 1 ? "Importar 1 apunte" : `Importar ${scope.length} apuntes`}
          </Button>
        </footer>
      </>}
      </>}
    </div>
  </Modal>;
}
