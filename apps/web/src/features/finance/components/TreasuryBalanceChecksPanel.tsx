import { useState } from "react";
import { treasuryBalanceCheckIssue, treasuryBalanceDifference, type TreasuryBalanceCheck, type TreasuryBalanceCheckInput } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Badge, Button, Input, Modal, Select, Textarea } from "@/shared/ui";
import { DataTable, type ColumnDef } from "@/shared/ui/data-table";
import type { BankAccountDTO, CashBoxDTO, FinanceApi } from "../api/finance.api";
import { eurosToCents } from "../finance-form";

type Account = { id: string | null; name: string; balanceCents: number };
const amountLabel = (cents: number) => formatMoney(cents / 100);
const madridDateTime = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" });

export function TreasuryBalanceChecksPanel({ api, accounts, cashBox, refreshVersion, onRefreshAccounts }: {
  api: FinanceApi; accounts: BankAccountDTO[]; cashBox: CashBoxDTO | null;
  refreshVersion: number; onRefreshAccounts: () => Promise<void>;
}) {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const history = useResource(signal => api.treasuryBalanceChecks(page, signal), [api, page, refreshVersion]);
  const options: Account[] = accounts;
  const available: Account[] = cashBox ? [{ id: null, name: "Caja de efectivo", balanceCents: cashBox.balanceCents }, ...options] : options;
  const columns: ColumnDef<TreasuryBalanceCheck & { differenceCents: number }>[] = [
    { key: "date", header: "Comprobación", render: row => <><time dateTime={row.checkedAt}>{madridDateTime.format(new Date(row.checkedAt))}</time>
      <small className="finance-cell-note">Usuario #{row.checkedBy}</small></> },
    { key: "account", header: "Cuenta", render: row => row.bankAccountId === null ? "Caja de efectivo" :
      accounts.find(account => account.id === row.bankAccountId)?.name ?? "Cuenta bancaria" },
    { key: "recorded", header: "En Hogaria", align: "right", render: row => amountLabel(row.recordedCents) },
    { key: "verified", header: "Comprobado", align: "right", render: row => amountLabel(row.verifiedCents) },
    { key: "difference", header: "Diferencia", align: "right", render: row => row.differenceCents === 0
      ? <Badge color="#47715c">Cuadra</Badge> : <strong>{amountLabel(row.differenceCents)}</strong> },
    { key: "note", header: "Nota", render: row => row.note ?? "—" },
  ];
  return <section className="finance-cash-box" aria-labelledby="treasury-balance-checks-title">
    <div className="finance-section-heading">
      <div><h3 id="treasury-balance-checks-title">Comprobaciones de saldo</h3>
        <p>Compara el saldo actual de Hogaria con el efectivo contado o el saldo que muestra el banco.</p></div>
      <Button small disabled={available.length === 0} onClick={() => setOpen(true)}>Comprobar saldo</Button>
    </div>
    <DataTable data={history.data?.items ?? []} rowKey={row => row.id} columns={columns} loading={history.loading}
      error={history.error} emptyMessage="Todavía no hay comprobaciones de saldo" />
    {history.error && <Button small variant="ghost" onClick={() => void history.refresh()}>Reintentar historial</Button>}
    {history.data && history.data.pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de comprobaciones">
      <Button small variant="ghost" disabled={page <= 1 || history.loading} onClick={() => setPage(page - 1)}>Anterior</Button>
      <span>Página {page} de {history.data.pages}</span>
      <Button small variant="ghost" disabled={page >= history.data.pages || history.loading} onClick={() => setPage(page + 1)}>Siguiente</Button>
    </nav>}
    {open && <BalanceCheckModal api={api} accounts={available} onRefreshAccounts={onRefreshAccounts}
      onClose={() => setOpen(false)} onSaved={() => {
        setOpen(false);
        if (page === 1) void history.refresh();
        else setPage(1);
      }} />}
  </section>;
}

function BalanceCheckModal({ api, accounts, onClose, onSaved, onRefreshAccounts }: {
  api: FinanceApi; accounts: Account[]; onClose: () => void; onSaved: () => void; onRefreshAccounts: () => Promise<void>;
}) {
  const [id] = useState(() => globalThis.crypto.randomUUID());
  const [selected, setSelected] = useState("");
  const [verified, setVerified] = useState("");
  const [note, setNote] = useState("");
  const [snapshot, setSnapshot] = useState<TreasuryBalanceCheckInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const close = useGuardedClose(onClose, Boolean(verified || note || snapshot), "la comprobación");
  const account = accounts.find(row => (row.id ?? "cash") === selected);
  const value = verified.trim();
  const negative = value.startsWith("-");
  const cents = eurosToCents(negative ? value.slice(1) : value);
  const proposed = account && cents !== null ? {
    id, bankAccountId: account.id, recordedCents: account.balanceCents,
    verifiedCents: negative ? -cents : cents, note: note.trim() || null,
  } : null;
  const input = snapshot ?? proposed;
  const recorded = snapshot?.recordedCents ?? account?.balanceCents;
  const issue = input && treasuryBalanceCheckIssue(input);
  const difference = input && issue !== "invalid_balance" ? treasuryBalanceDifference(input.recordedCents, input.verifiedCents) : null;
  return <Modal open title="Comprobar saldo" onClose={busy ? undefined : close} unclosable={busy}>
    <form className="finance-form" onSubmit={async event => {
      event.preventDefault();
      if (!input || issue || busy || stale) return;
      setBusy(true);
      setError("");
      try { await api.recordTreasuryBalanceCheck(input); onSaved(); }
      catch (cause) {
        const failure = cause as { status?: number; message?: string };
        const uncertain = !failure.status || failure.status >= 500;
        setSnapshot(uncertain ? input : null);
        setStale(failure.status === 409);
        setError(uncertain ? "No se pudo verificar el registro. Reintenta con los mismos datos." : failure.message || "No se pudo guardar la comprobación.");
      } finally { setBusy(false); }
    }}>
      <p>La comprobación guarda una copia de los importes y su diferencia. Puedes revisar cualquier descuadre en el historial.</p>
      <Select label="Cuenta que vas a comprobar" value={selected} disabled={busy || Boolean(snapshot) || stale} required onChange={event => {
        setSelected(event.target.value);
        setVerified("");
        setNote("");
      }}>
        <option value="">Selecciona una cuenta</option>
        {accounts.map(row => <option key={row.id ?? "cash"} value={row.id ?? "cash"}>{row.name}</option>)}
      </Select>
      {recorded !== undefined && <p>Saldo en Hogaria <strong>{amountLabel(recorded)}</strong></p>}
      <Input label={selected === "cash" ? "Efectivo contado (€)" : "Saldo según el banco (€)"} value={verified}
        inputMode={selected === "cash" ? "decimal" : "text"} disabled={!account || busy || Boolean(snapshot) || stale}
        onChange={event => setVerified(event.target.value)} />
      {difference !== null && <p role="status">{difference === 0 ? "Los saldos cuadran." : `Diferencia (comprobado menos registrado) ${amountLabel(difference)}`}</p>}
      {issue === "negative_cash" && <p>El efectivo contado debe ser igual o mayor que cero.</p>}
      {issue === "invalid_balance" && <p>El importe supera el rango admitido.</p>}
      <Textarea label={difference !== null && difference !== 0 ? "Motivo o revisión pendiente" : "Nota (opcional)"}
        maxLength={500} rows={3} value={note} disabled={!account || busy || Boolean(snapshot) || stale} onChange={event => setNote(event.target.value)} />
      {error && <p role="alert">{error}</p>}
      {stale && <Button type="button" variant="ghost" loading={busy} disabled={busy} onClick={async () => {
        setBusy(true);
        await onRefreshAccounts();
        setBusy(false);
        setStale(false);
        setError("");
      }}>Consultar saldo actualizado</Button>}
      <div className="finance-form__actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cerrar</Button>
        <Button type="submit" disabled={!input || Boolean(issue) || busy || stale} loading={busy && !stale}>
          {snapshot ? "Reintentar registro" : "Guardar comprobación"}
        </Button>
      </div>
    </form>
  </Modal>;
}
