import { useId, useRef, useState } from "react";
import { expenseImportIssues, historicalProjectKey, type ExpenseImportRow } from "@reformapro/domain";
import { Button, Input, Modal, Select } from "@/shared/ui";
import { formatMoney } from "@/shared/lib/formatters";
import { useResource } from "@/shared/hooks/useResource";
import { isRecord } from "@/shared/lib/contracts";
import type { ProjectsApi } from "@/features/projects/api/projects.api";
import type { FinanceApi } from "../api/finance.api";
import { HistoricalExpenseBatch } from "./HistoricalExpenseBatch";
import type { readExpenseCsv } from "../expense-import-csv";

const money = (cents: number) => formatMoney(cents / 100);
const uploadSize = 10 * 1024 * 1024;
type GroupResult = { projectId: number; saved: number; error?: string };

export function ExpenseImportPreviewModal({ api, projectsApi, onClose, onDraftSaved, onProjectCreated, onCashRegistered }: {
  api: FinanceApi; projectsApi: ProjectsApi; onClose: () => void; onDraftSaved: () => void; onProjectCreated: () => void; onCashRegistered: () => void;
}) {
  const [book, setBook] = useState<ReturnType<typeof readExpenseCsv> | null>(null);
  const [name, setName] = useState("");
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [results, setResults] = useState<Record<string, GroupResult>>({});
  const [step, setStep] = useState<"mapping" | "result" | "review">("mapping");
  const [reviewProject, setReviewProject] = useState("");
  const [saving, setSaving] = useState(false);
  const [importTotal, setImportTotal] = useState<number | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [creationError, setCreationError] = useState<{ source: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [control, setControl] = useState<{ count?: number; error?: string; checking?: boolean } | null>(null);
  const version = useRef(0);
  const controlVersion = useRef(0);
  const importing = useRef(false);
  const hintId = useId();
  const projectsInApp = useResource(async signal => {
    if (!book) return [];
    const first = await projectsApi.page({ page: 1, limit: 100, status: "all" }, signal);
    const items = [...first.items];
    for (let page = 2; page <= first.pages; page++) {
      items.push(...(await projectsApi.page({ page, limit: 100, status: "all" }, signal)).items);
    }
    return items.filter(project => !project.archivedAt);
  }, [projectsApi, Boolean(book)]);

  const load = async (file?: File) => {
    const request = ++version.current;
    controlVersion.current++;
    setControl(null); setBook(null); setError(null); setMapping({}); setResults({}); setCreationError(null);
    setName(file?.name ?? "");
    setBusy(Boolean(file));
    if (!file) return;
    try {
      if (!/\.csv$/i.test(file.name)) throw new Error("Selecciona un archivo .csv.");
      if (file.size > uploadSize) throw new Error("El archivo supera el límite de 10 MiB.");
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

  const grouped = new Map<string, ExpenseImportRow[]>();
  for (const row of book?.rows ?? []) {
    const group = grouped.get(row.project) ?? [];
    group.push(row);
    grouped.set(row.project, group);
  }
  const groups = [...grouped].sort(([a], [b]) => a.localeCompare(b, "es")).map(([source, rows]) => {
    const result = Object.hasOwn(results, source) ? results[source] : undefined;
    const matches = source ? projectsInApp.data?.filter(project => historicalProjectKey(project.nombre) === historicalProjectKey(source)) : undefined;
    const suggestedId = matches?.length === 1 ? matches[0]?.id : undefined;
    const projectId = result?.projectId ?? (Object.hasOwn(mapping, source) ? mapping[source] : suggestedId);
    const target = projectsInApp.data?.find(project => project.id === projectId);
    return {
      source, rows, result, target, canCreate: Boolean(source) && matches?.length === 0,
      invalid: rows.filter(row => !row.originId).length,
      income: rows.reduce((sum, row) => sum + row.income, 0),
      expense: rows.reduce((sum, row) => sum + row.expense, 0),
      issues: rows.filter(row => !row.originId || book?.sourceIssues.has(row.row) || expenseImportIssues(row).length).length,
    };
  });
  const selectedGroups = groups.filter(group => group.target && !group.invalid && group.result?.saved !== group.rows.length);
  const toImport = selectedGroups.reduce((sum, group) => sum + group.rows.length - (group.result?.saved ?? 0), 0);
  const saved = groups.reduce((sum, group) => sum + (group.result?.saved ?? 0), 0);
  const review = groups.find(group => group.source === reviewProject);
  const reviewRows = review?.rows ?? [];
  const duplicates = new Map<string, number[]>();
  for (const row of reviewRows) {
    if (!row.date) continue;
    const key = JSON.stringify([row.date, row.party.toLowerCase(), row.description.toLowerCase(), row.income, row.expense]);
    const current = duplicates.get(key) ?? [];
    current.push(row.row);
    duplicates.set(key, current);
  }
  const blocked = new Set([...duplicates.values()].filter(items => items.length > 1).flat());
  const locked = saving || creating !== null;

  const importBlock = projectsInApp.loading ? "Cargando obras de Hogaria…" :
    projectsInApp.error ? "Reintenta cargar las obras de Hogaria." :
    control?.checking ? "Comprobando el CSV de control…" :
    control?.error ? "Corrige o retira el CSV de control." :
    !toImport ? "Asigna o crea al menos una obra para importar sus apuntes." : null;

  const createProject = async (source: string) => {
    if (locked) return;
    setCreating(source);
    setCreationError(null);
    try {
      const project = await api.createHistoricalImportProject(source);
      projectsInApp.setData(items => items?.some(item => item.id === project.id) ? items : [project, ...(items ?? [])]);
      setMapping(current => ({ ...current, [source]: project.id }));
      onProjectCreated();
    } catch (cause) {
      setCreationError({ source, message: cause instanceof Error ? cause.message : "No se pudo crear la obra." });
    } finally {
      setCreating(null);
    }
  };

  const importMapped = async () => {
    if (!book || importBlock || importing.current || locked) return;
    importing.current = true;
    setImportTotal(saved + toImport);
    setSaving(true);
    let completed = true;
    try {
      for (const { source, rows, target, result } of selectedGroups) {
        if (!target) continue;
        let confirmed = result?.saved ?? 0;
        const previousCount = confirmed;
        setResults(current => ({ ...current, [source]: { projectId: target.id, saved: previousCount } }));
        try {
          const inputs = rows.map(({ row, originId, ...details }) => {
            if (!originId) throw new Error("Corrige los identificadores de origen del CSV.");
            return { row, originId, details: { ...details, issue: book.sourceIssues.get(row) ?? "" } };
          });
          for (let index = confirmed; index < inputs.length; index += 40) {
            const chunk = inputs.slice(index, index + 40);
            const response = await api.stageHistoricalImports(target.id, chunk);
            const received = new Set(response.filter(item => item.projectId === target.id).map(item => item.originId));
            if (!chunk.every(item => received.has(item.originId))) throw new Error("Hogaria no confirmó todos los apuntes. Puedes reintentar.");
            confirmed += chunk.length;
            const count = confirmed;
            setResults(current => ({ ...current, [source]: { projectId: target.id, saved: count } }));
          }
        } catch (cause) {
          completed = false;
          const message = isRecord(cause) && typeof cause.message === "string" && cause.message
            ? cause.message : "No se pudo guardar esta obra.";
          setResults(current => ({ ...current, [source]: { projectId: target.id, saved: confirmed, error: message } }));
        }
      }
      if (completed && groups.length === 1 && selectedGroups[0]) {
        setReviewProject(selectedGroups[0].source);
        setStep("review");
      } else {
        setStep("result");
      }
    } finally {
      importing.current = false;
      setImportTotal(null);
      setSaving(false);
    }
  };

  return <Modal open onClose={locked ? undefined : () => { version.current++; controlVersion.current++; onClose(); }}
    unclosable={locked} title="Importar contabilidad" width={880} className="finance-import-modal">
    <div className="finance-form">
      {step === "review" && review?.target && book ? <HistoricalExpenseBatch api={api} projectId={review.target.id}
        projectClientId={review.target.clienteId ?? null} historicalProject={Boolean(review.target.historical)}
        projectName={review.source || review.target.nombre} rows={reviewRows.slice(0, review.result?.saved ?? 0)} sourceIssues={book.sourceIssues}
        blocked={blocked} onBack={() => setStep("result")} onLeaveForCash={onClose} setLocked={setSaving} onSaved={onDraftSaved} onCashRegistered={onCashRegistered} /> :
      step === "result" && book ? <>
        <h3>Resultado de la importación</h3>
        <p role="status">{saved} de {book.rows.length} apuntes guardados para revisión. Caja real no cambia.</p>
        <ul className="finance-import-rows">
          {groups.map(group => <li className="finance-import-mapping-row" key={group.source}>
            <div><strong>{group.source || "Sin obra en el CSV"}</strong>
              <small>{group.result?.saved ?? 0} de {group.rows.length} guardados{group.target && ` · ${group.target.nombre}`}</small>
              {group.result?.error && <p role="alert">{group.result.error}</p>}
            </div>
            {Boolean(group.result?.saved) && <Button small variant="ghost" aria-label={`Revisar ${group.source || "apuntes sin obra"}`}
              onClick={() => { setReviewProject(group.source); setStep("review"); }}>Revisar apuntes</Button>}
          </li>)}
        </ul>
        <footer className="finance-form__actions finance-import-actions">
          {saved < book.rows.length && <Button variant="ghost" onClick={() => setStep("mapping")}>Volver a asignar obras</Button>}
          <Button onClick={onClose}>Cerrar</Button>
        </footer>
      </> : <>
        <p className="finance-form__intro">Selecciona el CSV de movimientos. Vincula cada grupo a una obra existente o crea su ficha histórica para importar y revisar los apuntes.</p>
        <Input label="Archivo de contabilidad" type="file" accept=".csv,text/csv" disabled={locked} onChange={event => void load(event.target.files?.[0])} />
        {busy && <p role="status">Leyendo CSV…</p>}
        {error && <p role="alert" className="finance-form__error">{error}</p>}
        {book && <>
          <p role="status"><strong>{name}</strong> · {book.rows.length} apuntes con importe{book.zeroRows ? ` · ${book.zeroRows} filas a cero omitidas` : ""}</p>
          <details className="finance-import-control">
            <summary>Comprobar totales con el CSV de control</summary>
            <Input label="CSV de control por obra (opcional)" type="file" accept=".csv,text/csv" disabled={locked} onChange={event => void verifyControl(event.target.files?.[0])} />
            {control?.checking && <p role="status">Comprobando los totales…</p>}
            {control?.error && <p role="alert">{control.error}</p>}
            {control?.count && <p role="status">Los apuntes e importes cuadran en {control.count} obras.</p>}
          </details>
          <h3>Asignar obras</h3>
          {projectsInApp.error && <p role="alert">{projectsInApp.error} <Button small variant="ghost" onClick={() => void projectsInApp.refresh()}>Reintentar obras</Button></p>}
          <ul className="finance-import-rows">
            {groups.map(group => <li key={group.source} className="finance-import-mapping-row">
              <div><strong>{group.source || "Sin obra en el CSV"}</strong>
                <small>{group.rows.length} apuntes · {group.issues} con avisos</small>
                <small>Ingresos {money(group.income)} · Gastos netos {money(group.expense)}</small>
                {group.invalid > 0 && <p role="alert">{group.invalid} apuntes con identificador de origen inválido. Corrige el CSV para importar esta obra.</p>}
                {group.result?.error && <p role="alert">{group.result.error}</p>}
                {creationError?.source === group.source && <p role="alert">{creationError.message}</p>}
              </div>
              <div>
                <Select label={`Obra en Hogaria para ${group.source || "apuntes sin obra"}`} value={group.target?.id ?? ""}
                  disabled={locked || projectsInApp.loading || Boolean(projectsInApp.error) || Boolean(group.result?.saved) || group.invalid > 0}
                  onChange={event => {
                    setMapping(current => ({ ...current, [group.source]: Number(event.target.value) }));
                    setResults(current => {
                      if (current[group.source]?.saved) return current;
                      const next = { ...current };
                      delete next[group.source];
                      return next;
                    });
                  }}>
                  <option value="">Dejar pendiente de asignar</option>
                  {projectsInApp.data?.map(item => <option key={item.id} value={item.id}>{item.nombre}{item.historical ? " · Obra histórica" : item.direccion ? ` · ${item.direccion}` : ""}</option>)}
                </Select>
                {!group.target && group.canCreate && !group.invalid && !projectsInApp.loading && !projectsInApp.error &&
                  <Button small variant="ghost" aria-label={`Crear obra histórica para ${group.source}`} disabled={locked}
                    loading={creating === group.source} onClick={() => void createProject(group.source)}>Crear obra histórica</Button>}
              </div>
            </li>)}
          </ul>
          <footer className="finance-form__actions finance-import-actions">
            <p id={hintId} role={importTotal !== null ? "status" : undefined}>
              {importTotal !== null ? `Importando… ${saved} de ${importTotal} apuntes guardados.` :
                importBlock ?? `${toImport} apuntes para revisión · ${book.rows.length - saved - toImport} pendientes de importar`}
            </p>
            {saved > 0 && <Button variant="ghost" disabled={locked} onClick={() => setStep("result")}>Ver resultado</Button>}
            <Button type="button" aria-describedby={hintId} loading={saving} disabled={Boolean(importBlock) || creating !== null} onClick={() => void importMapped()}>
              {toImport === 1 ? "Importar 1 apunte" : toImport ? `Importar ${toImport} apuntes` : "Importar apuntes"}
            </Button>
          </footer>
        </>}
      </>}
    </div>
  </Modal>;
}
