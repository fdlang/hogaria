import { useState } from "react";
import { canAssignToBankAccount } from "@reformapro/domain";
import type { ResourceHandle } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal, Select } from "@/shared/ui";
import type { BankAccountDTO, CashMovementDTO, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";

const money = (cents: number) => formatMoney(cents / 100);

export function BankAccountsPanel({ api, resource }: { api: FinanceApi; resource: ResourceHandle<BankAccountDTO[]> }) {
  const [opening, setOpening] = useState(false);
  return <section className="finance-cash-box" aria-labelledby="bank-accounts-title">
    <div className="finance-section-heading">
      <div><h3 id="bank-accounts-title">Cuentas bancarias</h3>
        <p>Saldo según el importe de apertura y los movimientos que hayas asignado.</p>
      </div>
      {!resource.error && !resource.loading && <Button small onClick={() => setOpening(true)}>Añadir cuenta bancaria</Button>}
    </div>
    {resource.loading && !resource.data && <p role="status">Cargando cuentas bancarias…</p>}
    {resource.error ? <div role="alert" className="finance-error"><p>{resource.error}</p>
      <Button small variant="ghost" onClick={() => void resource.refresh()}>Reintentar cuentas</Button></div>
      : resource.data?.length === 0 ? <p>Añade una cuenta con el saldo que figure en su extracto.</p>
      : resource.data && <ul className="finance-bank-accounts">{resource.data.map(account => <li className="private-stat-card" key={account.id}>
        <h4>{account.name}</h4>
        <dl>
          <div><dt>Apertura · {account.openingOn.split("-").reverse().join("/")}</dt><dd>{money(account.openingCents)}</dd></div>
          <div><dt>Entradas</dt><dd>{money(account.receiptsCents)}</dd></div>
          <div><dt>Salidas</dt><dd>{money(account.paymentsCents)}</dd></div>
          <div><dt>Saldo registrado</dt><dd><strong>{money(account.balanceCents)}</strong></dd></div>
        </dl>
      </li>)}</ul>}
    {opening && <BankOpeningModal api={api} onClose={() => setOpening(false)}
      onSaved={() => { setOpening(false); void resource.refresh(); }} />}
  </section>;
}

function BankOpeningModal({ api, onClose, onSaved }: { api: FinanceApi; onClose: () => void; onSaved: () => void }) {
  const [id] = useState(() => globalThis.crypto.randomUUID());
  const [today] = useState(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(new Date()));
  const [name, setName] = useState("");
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const normalized = amount.trim();
  const magnitude = eurosToCents(normalized.startsWith("-") ? normalized.slice(1) : normalized);
  const openingCents = magnitude === null ? null : normalized.startsWith("-") ? -magnitude : magnitude;
  const valid = name.trim() && date && date <= today && openingCents !== null && checked;
  const close = useGuardedClose(onClose, Boolean(name || amount || date !== today || checked), "la apertura bancaria");
  return <Modal open title="Añadir cuenta bancaria" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (busy || !valid || openingCents === null) return;
      setBusy(true);
      setError("");
      try { await api.openBankAccount({ id, name: name.trim(), openingOn: date, openingCents }); onSaved(); }
      catch (cause) { setError((cause as { message?: string }).message || "No se pudo crear la cuenta."); }
      finally { setBusy(false); }
    }}>
      <p>Usa un nombre como «Banco principal». El saldo debe corresponder al inicio de la fecha elegida, antes de los movimientos de ese día.</p>
      <Input label="Nombre de la cuenta" value={name} maxLength={100} required disabled={busy} onChange={event => { setName(event.target.value); setChecked(false); }} />
      <Input type="date" label="Fecha de apertura" value={date} max={today} required disabled={busy} onChange={event => { setDate(event.target.value); setChecked(false); }} />
      <Input label="Saldo según extracto (€)" value={amount} inputMode="text" required disabled={busy} onChange={event => { setAmount(event.target.value); setChecked(false); }} />
      <label className="finance-check"><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} /> He comprobado la fecha y el saldo en el extracto.</label>
      {error && <p role="alert">{error}</p>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
        <Button type="submit" loading={busy} disabled={busy || !valid}>Crear cuenta</Button>
      </div>
    </form>
  </Modal>;
}

export function BankAssignmentModal({ item, accounts, api, onClose, onUpdated }: {
  item: CashMovementDTO; accounts: BankAccountDTO[]; api: FinanceApi; onClose: () => void; onUpdated: () => void;
}) {
  const [accountId, setAccountId] = useState(item.bankAccountId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dirty = accountId !== (item.bankAccountId ?? "");
  const close = useGuardedClose(onClose, dirty, "la cuenta del movimiento");
  const eligible = accounts.filter(account => canAssignToBankAccount(item, account.openingOn));
  return <Modal open title="Cuenta bancaria del movimiento" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (!dirty || busy) return;
      setBusy(true);
      setError("");
      try { await api.assignBankMovement(item, accountId || null); onUpdated(); }
      catch (cause) { setError((cause as { message?: string }).message || "No se pudo guardar la asignación."); }
      finally { setBusy(false); }
    }}>
      <p>{item.reference || item.partyName} · {money(item.amountCents)}</p>
      <Select label="Cuenta bancaria" value={accountId} disabled={busy} onChange={event => setAccountId(event.target.value)}>
        <option value="">Sin asignar</option>
        {eligible.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
      </Select>
      {error && <p role="alert">{error}</p>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
        <Button type="submit" loading={busy} disabled={busy || !dirty}>Guardar asignación</Button>
      </div>
    </form>
  </Modal>;
}
