import { useState } from "react";
import { Button, Input, Modal } from "@/shared/ui";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import type { FinanceApi, FinancialObligationDTO } from "../api/finance.api";

export function DueDateModal({ api, item, onClose, onSaved }: {
  api: FinanceApi; item: FinancialObligationDTO; onClose: () => void; onSaved: () => void;
}) {
  const [date, setDate] = useState(item.dueOn ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dirty = date !== (item.dueOn ?? "");
  const close = useGuardedClose(onClose, dirty, "el vencimiento");
  return <Modal open title="Editar vencimiento" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (busy || !dirty) return;
      setBusy(true);
      setError("");
      try {
        await api.recordDueDate(item, date || null);
        onSaved();
      } catch (cause) {
        setError((cause as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <p><strong>{item.sourceId}</strong> · {item.partyName} · {formatMoney((item.grossCents - item.allocatedCents) / 100)} pendientes</p>
      <Input type="date" label="Fecha de vencimiento" value={date} onChange={event => setDate(event.target.value)} disabled={busy} />
      {date && <Button type="button" small variant="ghost" disabled={busy} onClick={() => setDate("")}>Quitar fecha</Button>}
      <p>Indica la fecha acordada para el saldo del documento. Si queda vacía, aparecerá como «Sin vencimiento».</p>
      {error && <p role="alert">{error}</p>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
        <Button type="submit" disabled={!dirty || busy} loading={busy}>Guardar vencimiento</Button>
      </div>
    </form>
  </Modal>;
}
