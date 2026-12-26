import { useState } from "react";
import { useResource } from "@/shared/hooks/useResource";
import { Button, Select } from "@/shared/ui";
import { formatDateTime } from "@/shared/lib/formatters";
import type { BankAccountDTO, CashBoxDTO, FinanceApi } from "../api/finance.api";
import { FinanceBarChart } from "./FinanceBarChart";

export function CashCharts({ api, accounts, box, refreshVersion }: {
  api: FinanceApi; accounts: BankAccountDTO[]; box: CashBoxDTO | null; refreshVersion: number;
}) {
  const [account, setAccount] = useState("");
  const facts = useResource(async signal => {
    const [first, firstChecks] = await Promise.all([api.movements({ page: 1, limit: 100, status: "confirmed" }, signal),
      accounts.length || box ? api.treasuryBalanceChecks(1, signal) : Promise.resolve({ items: [], pages: 0 })]);
    const movements = [...first.items];
    for (let page = 2; page <= first.pages; page++) movements.push(...(await api.movements({ page, limit: 100, status: "confirmed" }, signal)).items);
    const checks = [...firstChecks.items];
    const needed = new Set(accounts.map(item => item.id));
    if (box) needed.add("cash");
    for (let page = 2; page <= firstChecks.pages && [...needed].some(id => !checks.some(item => (item.bankAccountId ?? "cash") === id)); page++) {
      checks.push(...(await api.treasuryBalanceChecks(page, signal)).items);
    }
    return { movements, checks };
  }, [api, refreshVersion, accounts.map(item => item.id).join(","), Boolean(box)]);
  const balances = [
    ...(box ? [{ id: "cash", label: "Caja de efectivo", cents: box.balanceCents }] : []),
    ...accounts.map(item => ({ id: item.id, label: item.name, cents: item.balanceCents })),
  ];
  const currentAccount = balances.some(item => item.id === account) ? account : "";
  const months = new Map<string, [number, number]>();
  const seen = new Set<string>();
  for (const movement of facts.data?.movements ?? []) {
    if (seen.has(movement.id) || movement.status !== "confirmed") continue;
    seen.add(movement.id);
    if (currentAccount === "cash" && !movement.cashBoxAssigned) continue;
    if (currentAccount && currentAccount !== "cash" && currentAccount !== movement.bankAccountId) continue;
    const month = movement.occurredOn.slice(0, 7);
    const amounts = months.get(month) ?? [0, 0];
    amounts[movement.direction === "inflow" ? 0 : 1] += movement.amountCents;
    months.set(month, amounts);
  }
  const groups = [...months].sort(([a], [b]) => a.localeCompare(b)).slice(-12).map(([month, values]) => ({
    label: new Intl.DateTimeFormat("es-ES", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`)), values,
  }));
  return <section aria-label="Gráficas de caja real">
    {balances.length > 0 && <FinanceBarChart title="Saldos por cuenta" series={["Saldo registrado"]} groups={balances.map(item => {
      const last = facts.error ? undefined : facts.data?.checks.find(check => (check.bankAccountId ?? "cash") === item.id);
      return { label: item.label, values: [item.cents], caption: last ? `Última comprobación: ${formatDateTime(last.checkedAt)}` :
        facts.error ? "Comprobación no disponible" : facts.loading ? "Buscando última comprobación…" : "Sin comprobación registrada" };
    })} />}
    <Select label="Cuenta en la gráfica de movimientos" value={currentAccount} onChange={event => setAccount(event.target.value)}>
      <option value="">Toda la empresa</option>
      {balances.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </Select>
    {facts.error ? <p role="alert">{facts.error} <Button small variant="ghost" onClick={() => void facts.refresh()}>Reintentar gráficas</Button></p> :
      facts.loading ? <p role="status">Cargando movimientos para la gráfica…</p> :
      groups.length ? <FinanceBarChart title="Cobros y pagos confirmados por mes" series={["Cobros", "Pagos"]} groups={groups} /> :
      <p>Sin movimientos confirmados para esta selección.</p>}
  </section>;
}
