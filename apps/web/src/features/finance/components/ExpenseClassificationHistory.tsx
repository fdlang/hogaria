import { useState } from "react";
import { useResource } from "@/shared/hooks/useResource";
import { Badge, Button, Modal } from "@/shared/ui";
import { EXPENSE_CATEGORY_LABELS, type ExpenseCategory, type ExpenseReviewLine } from "@reformapro/domain";
import { formatMoney } from "@/shared/lib/formatters";
import type { ExpenseCaptureDTO, FinanceApi } from "../api/finance.api";

const dateTime = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid", dateStyle: "medium", timeStyle: "short",
});

function SavedConcepts({ title, lines }: { title: string; lines: ExpenseReviewLine[] }) {
  return <details>
    <summary>{title}</summary>
    {lines.length === 0 ? <p>Sin conceptos guardados.</p> : <ul>{lines.map((line, index) => {
      const category = Object.hasOwn(EXPENSE_CATEGORY_LABELS, line.category)
        ? EXPENSE_CATEGORY_LABELS[line.category as ExpenseCategory] : line.category;
      return <li key={index}><p><strong>{line.description}</strong> · {category}</p>
        <p>Importe con IVA {formatMoney(line.grossCents / 100)}
          {line.taxCents === undefined ? " · IVA por concepto sin desglose" :
            ` · Base ${formatMoney((line.grossCents - line.taxCents) / 100)} · IVA ${formatMoney(line.taxCents / 100)}`}</p>
      </li>;
    })}</ul>}
  </details>;
}

export function ExpenseClassificationHistory({ api, item, onClose }: {
  api: FinanceApi; item: ExpenseCaptureDTO; onClose: () => void;
}) {
  const [cursors, setCursors] = useState<Array<number | null>>([null]);
  const before = cursors.at(-1) ?? null;
  const history = useResource(signal => api.expenseClassificationHistory(item.projectId, item.id, before, signal),
    [api, item.projectId, item.id, before]);
  const next = history.data?.nextBefore ?? null;
  return <Modal open onClose={onClose} title="Historial de clasificación">
    <div className="finance-form">
      <p><strong>{item.fileName}</strong></p>
      {history.loading && <p role="status">Cargando historial…</p>}
      {history.error && <div role="alert"><p>{history.error}</p><Button small variant="ghost" onClick={() => void history.refresh()}>Reintentar</Button></div>}
      {!history.loading && !history.error && history.data && <>
        {history.data.items.length === 0 ? <p>Todavía no hay correcciones registradas.</p> :
          <ul className="finance-capture-list">{history.data.items.map(event => <li key={event.revision}>
            <div className="finance-classification-event">
              <Badge color="#71685e">Revisión {event.revision}</Badge>
              <p>{event.actorName || `Usuario #${event.actorId}`} · <time dateTime={event.changedAt}>{dateTime.format(new Date(event.changedAt))}</time></p>
              <p>{event.reason}</p>
              <SavedConcepts title="Conceptos de esta revisión" lines={event.lines} />
            </div>
          </li>)}</ul>}
        {history.data.originalLines && <SavedConcepts title="Desglose original confirmado" lines={history.data.originalLines} />}
      </>}
      {(cursors.length > 1 || next !== null) && <nav className="private-pagination finance-pagination" aria-label="Páginas del historial">
        <Button small variant="ghost" disabled={history.loading || cursors.length < 2}
          onClick={() => setCursors(current => current.slice(0, -1))}>Más recientes</Button>
        <span>Página {cursors.length}</span>
        <Button small variant="ghost" disabled={history.loading || Boolean(history.error) || next === null}
          onClick={() => { if (next !== null) setCursors(current => [...current, next]); }}>Más antiguas</Button>
      </nav>}
    </div>
  </Modal>;
}
