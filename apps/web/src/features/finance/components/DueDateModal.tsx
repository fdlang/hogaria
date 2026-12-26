import { useState } from "react";
import { Button, Input, Modal } from "@/shared/ui";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import type { ApiError } from "@/shared/lib/api-client";
import type { FinanceApi, FinancialObligationDTO } from "../api/finance.api";

export function DueDateModal({ api, item, onClose, onSaved }: {
  api: FinanceApi; item: FinancialObligationDTO; onClose: () => void; onSaved: () => void;
}) {
  const [date, setDate] = useState(item.dueOn ?? "");
  const [current, setCurrent] = useState(item);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const dirty = date !== (current.dueOn ?? "");
  const close = useGuardedClose(onClose, dirty, "el vencimiento");
  const reload = async () => {
    setBusy(true);
    setError("");
    try {
      const { items } = await api.obligations({
        projectId: item.projectId, obligationId: item.id, pendingOnly: true, page: 1, limit: 1,
      });
      const latest = items.find(row => row.id === item.id && row.projectId === item.projectId && row.status === "posted" && row.grossCents > row.allocatedCents);
      if (!latest || latest.dueDateRevision === undefined) {
        setUnavailable(true);
        setError("El documento ya no está disponible para editar su vencimiento. Cierra el formulario para actualizar la previsión.");
        return;
      }
      setCurrent(latest);
      setConflict(false);
      setReloaded(true);
    } catch (cause) {
      setError((cause as ApiError).message || "No se pudo consultar la fecha vigente.");
    } finally {
      setBusy(false);
    }
  };
  return <Modal open title="Editar vencimiento" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (busy || !dirty || conflict || unavailable) return;
      setBusy(true);
      setError("");
      try {
        await api.recordDueDate(current, date || null);
        onSaved();
      } catch (cause) {
        const failure = cause as ApiError;
        if (failure.status === 409) {
          setConflict(true);
          setReloaded(false);
        }
        setError(failure.message || "No se pudo guardar el vencimiento.");
      } finally {
        setBusy(false);
      }
    }}>
      <p><strong>{current.sourceId}</strong> · {current.partyName} · {formatMoney((current.grossCents - current.allocatedCents) / 100)} pendientes</p>
      {reloaded && <p role="status">Fecha vigente: {current.dueOn ? current.dueOn.split("-").reverse().join("/") : "Sin vencimiento"}. Revisa la fecha introducida antes de guardar.</p>}
      <Input type="date" label="Fecha de vencimiento" value={date} onChange={event => setDate(event.target.value)} disabled={busy || unavailable} />
      {date && <Button type="button" small variant="ghost" disabled={busy || unavailable} onClick={() => setDate("")}>Quitar fecha</Button>}
      <p>Indica la fecha acordada para el saldo del documento. Si queda vacía, aparecerá como «Sin vencimiento».</p>
      {error && <p role="alert">{error}</p>}
      {conflict && !unavailable && <Button type="button" variant="ghost" loading={busy} disabled={busy} onClick={() => void reload()}>Consultar fecha vigente</Button>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
        <Button type="submit" disabled={!dirty || busy || conflict || unavailable} loading={busy && !conflict}>Guardar vencimiento</Button>
      </div>
    </form>
  </Modal>;
}
