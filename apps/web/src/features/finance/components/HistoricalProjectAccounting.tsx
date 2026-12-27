import { useState } from "react";
import { useResource } from "@/shared/hooks/useResource";
import { formatDate, formatMoney } from "@/shared/lib/formatters";
import { Button } from "@/shared/ui";
import type { FinanceApi } from "../api/finance.api";

const pageSize = 15;
const amount = (cents: number) => formatMoney(cents / 100);

export function HistoricalProjectAccounting({ api, projectId }: { api: FinanceApi; projectId: number }) {
  const [open, setOpen] = useState(false);
  return <details className="project-detail__section" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Contabilidad importada</summary>
    {open && <HistoricalEntries key={projectId} api={api} projectId={projectId} />}
  </details>;
}

function HistoricalEntries({ api, projectId }: { api: FinanceApi; projectId: number }) {
  const history = useResource(signal => api.historicalImports(projectId, signal), [api, projectId]);
  const [page, setPage] = useState(1);
  if (history.loading) return <p role="status">Cargando apuntes guardados…</p>;
  if (history.error) return <p role="alert">{history.error} <Button small variant="ghost" onClick={() => void history.refresh()}>Reintentar</Button></p>;
  const entries = history.data ?? [];
  if (!entries.length) return <p>Esta obra aún no tiene apuntes importados.</p>;

  const income = entries.reduce((sum, item) => sum + item.details.income, 0);
  const expense = entries.reduce((sum, item) => sum + item.details.expense, 0);
  const pending = entries.filter(item => item.status === "pending").length;
  const pages = Math.ceil(entries.length / pageSize);
  const currentPage = Math.min(page, pages);
  const statusLabel = { pending: "Pendiente de revisión", created: "Documento creado", linked: "Vinculado" };
  return <>
    <p>{entries.length === 1 ? "1 apunte guardado" : `${entries.length} apuntes guardados`} · {pending} por revisar</p>
    <p>Ingresos del CSV {amount(income)} · Gastos netos del CSV {amount(expense)}</p>
    <p>Estos importes corresponden al archivo de origen. Los movimientos confirmados se consultan en Caja real.</p>
    <ul>
      {entries.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(entry => {
        const { description, category, party, contract, date, income, expense } = entry.details;
        return <li key={entry.originId}>
          <strong>{description || party || "Apunte sin descripción"}</strong>
          <div>{[category, party, contract, date ? formatDate(date) : "Sin fecha"].filter(Boolean).join(" · ")}</div>
          <div>{[income ? `Ingreso ${amount(income)}` : "", expense ? `Gasto ${amount(expense)}` : "", statusLabel[entry.status]].filter(Boolean).join(" · ")}</div>
        </li>;
      })}
    </ul>
    {pages > 1 && <div>
      <Button small variant="ghost" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Anterior</Button>
      <span> Página {currentPage} de {pages} </span>
      <Button small variant="ghost" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Siguiente</Button>
    </div>}
  </>;
}
