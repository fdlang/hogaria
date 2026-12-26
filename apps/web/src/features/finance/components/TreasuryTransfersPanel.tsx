import { useState } from "react";
import { treasuryTransferIssue, type TreasuryTransfer, type TreasuryTransferInput } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Badge, Button, Input, Modal, Select } from "@/shared/ui";
import { DataTable, type ColumnDef } from "@/shared/ui/data-table";
import { useNotifications } from "@/shared/ui/notifications";
import type { BankAccountDTO, CashBoxDTO, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";
import { CorrectionReasonModal } from "./FinanceForms";

type AccountOption = { id: string | null; name: string; openingOn: string };
const optionValue = (id: string | null) => id ?? "cash";
const dateLabel = (date: string) => date.split("-").reverse().join("/");

export function TreasuryTransfersPanel({ api, accounts, cashBox, refreshVersion, onUpdated }: {
  api: FinanceApi; accounts: BankAccountDTO[]; cashBox: CashBoxDTO | null; refreshVersion: number; onUpdated: () => void;
}) {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [reverse, setReverse] = useState<TreasuryTransfer | null>(null);
  const { push } = useNotifications();
  const transfers = useResource(signal => api.treasuryTransfers(page, signal), [api, page, refreshVersion]);
  const options: AccountOption[] = accounts.map(({ id, name, openingOn }) => ({ id, name, openingOn }));
  if (cashBox) options.unshift({ id: null, name: "Caja de efectivo", openingOn: cashBox.openingOn });
  const name = (id: string | null) => id === null ? "Caja de efectivo" : accounts.find(account => account.id === id)?.name ?? "Cuenta bancaria";
  const refresh = () => { void transfers.refresh(); onUpdated(); };
  const columns: ColumnDef<TreasuryTransfer>[] = [
    { key: "date", header: "Fecha", render: row => <><time dateTime={row.occurredOn}>{dateLabel(row.occurredOn)}</time>
      {row.reference && <small className="finance-cell-note">{row.reference}</small>}</> },
    { key: "from", header: "Origen", render: row => name(row.sourceBankId) },
    { key: "to", header: "Destino", render: row => name(row.destinationBankId) },
    { key: "amount", header: "Importe", align: "right", render: row => formatMoney(row.amountCents / 100) },
    { key: "status", header: "Estado", render: row => row.reversal ? <><Badge color="#a5463e">Revertido</Badge>
      <small className="finance-cell-note">{row.reversal.reason}</small></> : <Badge color="#47715c">Registrado</Badge> },
  ];
  return <section className="finance-cash-box" aria-labelledby="treasury-transfers-title">
    <div className="finance-section-heading">
      <div><h3 id="treasury-transfers-title">Traspasos internos</h3>
        <p>{options.length < 2 ? "Abre dos cuentas o una cuenta y la caja de efectivo para registrar un traspaso." : "Registra dinero que ya se movió entre tus propias cuentas o la caja de efectivo."}</p>
      </div>
      <Button small disabled={options.length < 2} onClick={() => setOpen(true)}>Registrar traspaso</Button>
    </div>
    <DataTable data={transfers.data?.items ?? []} rowKey={row => row.id} columns={columns} loading={transfers.loading}
      error={transfers.error} emptyMessage="Todavía no hay traspasos registrados" actions={row => !row.reversal &&
        <Button small variant="ghost" onClick={() => setReverse(row)}>Revertir traspaso</Button>} />
    {transfers.error && <Button small variant="ghost" onClick={() => void transfers.refresh()}>Reintentar traspasos</Button>}
    {transfers.data && transfers.data.pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de traspasos">
      <Button small variant="ghost" disabled={page <= 1 || transfers.loading} onClick={() => setPage(page - 1)}>Anterior</Button>
      <span>Página {page} de {transfers.data.pages}</span>
      <Button small variant="ghost" disabled={page >= transfers.data.pages || transfers.loading} onClick={() => setPage(page + 1)}>Siguiente</Button>
    </nav>}
    {open && <TreasuryTransferModal api={api} options={options} onClose={() => setOpen(false)} onSaved={() => {
      setOpen(false);
      if (page === 1) refresh();
      else { setPage(1); onUpdated(); }
      push("Traspaso registrado en origen y destino.", "success");
    }} />}
    {reverse && <CorrectionReasonModal title="Revertir traspaso" actionLabel="Revertir registro"
      description="Los saldos de origen y destino se recalcularán. El traspaso y el motivo de la reversión seguirán en el historial."
      onClose={() => setReverse(null)} onSubmit={async reason => {
        await api.reverseTreasuryTransfer(reverse.id, reason);
        setReverse(null);
        refresh();
        push("Registro del traspaso revertido.", "success");
      }} />}
  </section>;
}

function TreasuryTransferModal({ api, options, onClose, onSaved }: { api: FinanceApi; options: AccountOption[]; onClose: () => void; onSaved: () => void }) {
  const [id] = useState(() => globalThis.crypto.randomUUID());
  const [today] = useState(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(new Date()));
  const [date, setDate] = useState(today);
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [error, setError] = useState("");
  const close = useGuardedClose(onClose, Boolean(source || destination || amount || reference || date !== today || checked), "el traspaso");
  const from = options.find(account => optionValue(account.id) === source);
  const to = options.find(account => optionValue(account.id) === destination);
  const payment: TreasuryTransferInput | null = from && to ? {
    id, sourceBankId: from.id, destinationBankId: to.id, occurredOn: date,
    amountCents: eurosToCents(amount) ?? 0, reference: reference.trim() || null,
  } : null;
  const issue = payment && from && to ? treasuryTransferIssue(payment, from.openingOn, to.openingOn, today) : null;
  const valid = payment && !issue && date && checked;
  return <Modal open title="Registrar traspaso interno" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (!valid || busy) return;
      setBusy(true);
      setError("");
      try { await api.recordTreasuryTransfer(payment); onSaved(); }
      catch (cause) {
        const failure = cause as { status?: number; message?: string };
        const uncertain = !failure.status || failure.status >= 500;
        setRetry(uncertain);
        setError(uncertain ? "No se pudo verificar el resultado. Reintenta con los mismos datos para evitar duplicados."
          : failure.message || "No se pudo registrar el traspaso.");
      } finally { setBusy(false); }
    }}>
      <p>Usa este registro para traspasos ya realizados entre cuentas propias. Si lo anotaste como cobro o pago, revisa esas anotaciones antes de registrarlo aquí.</p>
      <fieldset disabled={busy || retry} className="finance-form__grid">
        <Select label="Cuenta de origen" value={source} required onChange={event => {
          setSource(event.target.value);
          if (destination === event.target.value) setDestination("");
          setChecked(false);
        }}>
          <option value="">Selecciona el origen</option>
          {options.map(account => <option key={optionValue(account.id)} value={optionValue(account.id)}>{account.name}</option>)}
        </Select>
        <Select label="Cuenta de destino" value={destination} required onChange={event => { setDestination(event.target.value); setChecked(false); }}>
          <option value="">Selecciona el destino</option>
          {options.filter(account => optionValue(account.id) !== source).map(account =>
            <option key={optionValue(account.id)} value={optionValue(account.id)}>{account.name}</option>)}
        </Select>
        <Input type="date" label="Fecha del traspaso" value={date} max={today} required onChange={event => { setDate(event.target.value); setChecked(false); }} />
        <Input label="Importe del traspaso (€)" value={amount} inputMode="decimal" required onChange={event => { setAmount(event.target.value); setChecked(false); }} />
        <Input label="Referencia (opcional)" value={reference} maxLength={200} onChange={event => { setReference(event.target.value); setChecked(false); }} />
      </fieldset>
      {issue === "before_opening" && <p>La fecha debe ser igual o posterior a la apertura de ambas cuentas.</p>}
      {issue === "invalid_amount" && amount && <p>Introduce un importe mayor que cero con hasta dos decimales.</p>}
      <label className="finance-check"><input type="checkbox" checked={checked} disabled={busy || retry} onChange={event => setChecked(event.target.checked)} /> He comprobado que el traspaso ya se realizó.</label>
      {error && <p role="alert">{error}</p>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" onClick={close} disabled={busy}>Cerrar</Button>
        <Button type="submit" disabled={!valid || busy} loading={busy}>{retry ? "Reintentar registro" : "Confirmar traspaso"}</Button>
      </div>
    </form>
  </Modal>;
}
