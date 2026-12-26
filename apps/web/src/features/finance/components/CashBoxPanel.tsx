import { useState } from "react";
import type { ResourceHandle } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal } from "@/shared/ui";
import { StatCard } from "@/shared/ui/stat-card";
import type { CashBoxDTO, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";

export function CashBoxPanel({ api, resource }: { api: FinanceApi; resource: ResourceHandle<CashBoxDTO | null> }) {
  const [opening, setOpening] = useState(false);
  const box = resource.data;
  return <section className="finance-cash-box" aria-labelledby="cash-box-title">
    <div className="finance-section-heading">
      <div><h3 id="cash-box-title">Caja de efectivo</h3>
        <p>{box ? `${box.unassignedCount} movimientos en efectivo pendientes de asignar desde la apertura.` : "Registra el efectivo contado al inicio de una fecha para llevar el saldo de la caja física."}</p>
      </div>
      {!box && !resource.error && !resource.loading && <Button small onClick={() => setOpening(true)}>Abrir caja de efectivo</Button>}
    </div>
    {resource.loading && !box && <p role="status">Cargando caja de efectivo…</p>}
    {resource.error ? <div role="alert" className="finance-error"><p>{resource.error}</p><Button small variant="ghost" onClick={() => void resource.refresh()}>Reintentar caja de efectivo</Button></div>
      : box && <div className="finance-stat-grid">
        <StatCard label="Saldo de apertura" value={formatMoney(box.openingCents / 100)} hint={box.openingOn.split("-").reverse().join("/")} />
        <StatCard label="Entradas y salidas asignadas" value={`${formatMoney(box.receiptsCents / 100)} / ${formatMoney(box.paymentsCents / 100)}`} />
        <StatCard label="Saldo registrado de efectivo" value={formatMoney(box.balanceCents / 100)} accent={box.balanceCents < 0 ? "#a5463e" : "#47715c"} />
      </div>}
    {opening && <CashBoxOpeningModal api={api} onClose={() => setOpening(false)} onSaved={() => { setOpening(false); void resource.refresh(); }} />}
  </section>;
}

function CashBoxOpeningModal({ api, onClose, onSaved }: { api: FinanceApi; onClose: () => void; onSaved: () => void }) {
  const [today] = useState(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(new Date()));
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const openingCents = eurosToCents(amount);
  const close = useGuardedClose(onClose, amount !== "" || date !== today || acknowledged, "la apertura de caja");

  return <Modal open title="Abrir caja de efectivo" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (busy || !date || date > today || openingCents === null || !acknowledged) return;
      setBusy(true);
      setError("");
      try { await api.openCashBox(date, openingCents); onSaved(); }
      catch (cause) { setError((cause as { message?: string }).message || "No se pudo registrar la apertura."); }
      finally { setBusy(false); }
    }}>
      <p>Indica cuánto efectivo había al inicio de la fecha elegida, antes de los cobros y pagos de ese día. La apertura se guarda en el histórico de caja.</p>
      <Input type="date" label="Fecha de apertura" value={date} max={today} required disabled={busy} onChange={event => { setDate(event.target.value); setAcknowledged(false); }} />
      <Input label="Efectivo contado (€)" inputMode="decimal" value={amount} required disabled={busy} onChange={event => { setAmount(event.target.value); setAcknowledged(false); }} />
      <label className="finance-check"><input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} /> He comprobado la fecha y el saldo de apertura.</label>
      {error && <p role="alert">{error}</p>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" onClick={close} disabled={busy}>Cancelar</Button>
        <Button type="submit" loading={busy} disabled={busy || !date || date > today || openingCents === null || !acknowledged}>Confirmar apertura</Button>
      </div>
    </form>
  </Modal>;
}
