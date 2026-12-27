import { useState } from "react";
import { canRecordDocumentPayment, type CashMethod } from "@reformapro/domain";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal, Select } from "@/shared/ui";
import type { ApiError } from "@/shared/lib/api-client";
import type { FinanceApi, FinancialObligationDTO } from "../api/finance.api";
import { eurosToCents } from "../finance-form";
import { cashMethods } from "./FinanceForms";

export function DocumentPaymentModal({ api, item, projectName, onClose, onSaved }: {
  api: FinanceApi; item: FinancialObligationDTO; projectName: string; onClose: () => void; onSaved: () => void;
}) {
  const [current, setCurrent] = useState(item);
  const [today] = useState(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(new Date()));
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState(((item.grossCents - item.allocatedCents) / 100).toFixed(2));
  const [method, setMethod] = useState<CashMethod | "">("");
  const [reference, setReference] = useState("");
  const [key] = useState(() => globalThis.crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const balance = current.grossCents - current.allocatedCents;
  const amountCents = eurosToCents(amount);
  const validAmount = amountCents !== null && amountCents > 0 && amountCents <= balance;
  const dirty = retry || date !== today || amount !== (balance / 100).toFixed(2) || method !== "" || reference.trim() !== "";
  const close = useGuardedClose(onClose, dirty, "el pago");
  const reload = async () => {
    setBusy(true);
    setError("");
    try {
      const { items } = await api.obligations({ projectId: item.projectId, obligationId: item.id, page: 1, limit: 1 });
      const latest = items.find(row => row.id === item.id && row.projectId === item.projectId);
      if (!latest || !canRecordDocumentPayment(latest, latest.allocatedCents)) {
        setUnavailable(true);
        setError("Este documento ya no admite pagos. Cierra el formulario para actualizar el listado.");
        return;
      }
      setCurrent(latest);
      setConflict(false);
    } catch (cause) {
      setError((cause as ApiError).message || "No se pudo consultar el saldo.");
    } finally { setBusy(false); }
  };
  return <Modal open title="Registrar pago" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (busy || conflict || unavailable || !validAmount || !method || !date || date > today) return;
      setBusy(true);
      setError("");
      try {
        await api.recordDocumentPayment(item.id, {
          projectId: item.projectId, occurredOn: date, amountCents, method,
          ...(reference.trim() ? { reference: reference.trim() } : {}), idempotencyKey: key,
        });
        onSaved();
      } catch (cause) {
        const failure = cause as ApiError;
        const uncertain = failure.status === 0 || !failure.status || failure.status >= 500;
        setRetry(uncertain);
        setConflict(failure.status === 409 || failure.status === 404);
        setError(uncertain
          ? "No se pudo verificar el resultado. Reintenta el mismo pago para comprobarlo sin duplicar el movimiento."
          : failure.message || "No se pudo registrar el pago.");
      } finally { setBusy(false); }
    }}>
      <p className="finance-form__intro">Este formulario crea un movimiento nuevo en Caja real y lo concilia con este documento. Si ya anotaste el pago en Caja real, vuelve a elegir «Vincular pago existente».</p>
      <dl className="finance-review">
        <div><dt>Obra</dt><dd>{projectName}</dd></div>
        <div><dt>Contraparte</dt><dd>{current.partyName}</dd></div>
        <div><dt>Documento</dt><dd>{current.sourceId}</dd></div>
        <div><dt>Saldo pendiente</dt><dd><strong>{formatMoney(balance / 100)}</strong></dd></div>
      </dl>
      <fieldset disabled={busy || retry || conflict || unavailable} className="finance-form__grid">
        <Input type="date" label="Fecha del pago" value={date} max={today} required onChange={event => setDate(event.target.value)} />
        <Input label="Importe pagado (€)" inputMode="decimal" value={amount} required onChange={event => setAmount(event.target.value)} />
        <Select label="Medio de pago" value={method} required onChange={event => setMethod(event.target.value as CashMethod | "")}>
          <option value="">Selecciona el medio</option>
          {cashMethods.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Select>
        <Input label="Referencia (opcional)" value={reference} maxLength={200} onChange={event => setReference(event.target.value)} />
      </fieldset>
      {!unavailable && !validAmount && <p>Introduce un importe mayor que cero y dentro del saldo pendiente.</p>}
      {!unavailable && validAmount && <p>{amountCents === balance ? "El documento quedará pagado." : `Quedarán ${formatMoney((balance - amountCents) / 100)} pendientes de pago.`}</p>}
      {error && <p role="alert">{error}</p>}
      {conflict && !unavailable && <Button type="button" variant="ghost" loading={busy} disabled={busy} onClick={() => void reload()}>Consultar saldo vigente</Button>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cerrar</Button>
        <Button type="submit" disabled={busy || conflict || unavailable || !method || !date || date > today || !validAmount} loading={busy && !conflict}>{retry ? "Reintentar registro" : "Confirmar pago realizado"}</Button>
      </div>
    </form>
  </Modal>;
}
