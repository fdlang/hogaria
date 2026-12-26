import { useState } from "react";
import { projectCostAlert } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, EmptyState, Select } from "@/shared/ui";
import type { FinanceApi } from "../api/finance.api";
import { FinanceBarChart } from "./FinanceBarChart";

const money = (cents: number) => formatMoney(cents / 100);
const alertLabels = {
  over_budget: "Sobre el presupuesto",
  unbudgeted: "Gasto sin partida aprobada",
  unclassified: "Revisar clasificación",
};

export function CostComparisonPanel({ api, projectId, refreshVersion }: {
  api: FinanceApi; projectId: number; refreshVersion: number;
}) {
  const comparison = useResource(signal => api.costComparison(projectId, signal), [api, projectId, refreshVersion]);
  const [category, setCategory] = useState("");
  const data = comparison.data ?? [];
  const hasApprovedBudget = data.some(row => row.budgetCents !== null);
  const rows = data.map(row => ({ row, alert: projectCostAlert(row, hasApprovedBudget) }));
  const overBudget = rows.filter(({ alert }) => alert === "over_budget").length;
  const categoryKey = (name: string | null) => JSON.stringify(name);
  const currentCategory = rows.some(({ row }) => categoryKey(row.category) === category) ? category : "";
  const visibleRows = rows.filter(({ row }) => !currentCategory || categoryKey(row.category) === currentCategory);

  return <section className="finance-cost-comparison" aria-labelledby="finance-cost-comparison-title" aria-busy={comparison.loading}>
    <h2 id="finance-cost-comparison-title">Comparativa de costes por categoría</h2>
    <p>Importes sin IVA. El presupuesto corresponde a la versión aprobada vigente. Los compromisos aprobados pueden incluir importes ya contabilizados.</p>
    {comparison.error && <div role="alert" className="finance-error"><p>{comparison.error}</p><Button small variant="ghost" onClick={() => void comparison.refresh()}>Reintentar</Button></div>}
    {comparison.loading && <p role="status">Cargando comparativa…</p>}
    {!comparison.loading && !comparison.error && comparison.data?.length === 0 && <EmptyState title="Aún no hay costes que comparar" hint="Aquí verás el presupuesto aprobado, los compromisos y los gastos contabilizados de esta obra." />}
    {!comparison.loading && !comparison.error && !!comparison.data?.length && <>
      {!hasApprovedBudget && <p>La obra aún no tiene un presupuesto de costes aprobado para calcular desviaciones.</p>}
      {overBudget > 0 && <p className="finance-cost-comparison__alert" role="status">
        {overBudget === 1 ? "1 categoría supera su presupuesto aprobado." : `${overBudget} categorías superan su presupuesto aprobado.`}
      </p>}
      <Select label="Categoría en la comparativa" value={currentCategory} onChange={event => setCategory(event.target.value)}>
        <option value="">Todas las categorías</option>
        {rows.map(({ row }) => <option key={categoryKey(row.category)} value={categoryKey(row.category)}>{row.category ?? "Sin categoría asignable"}</option>)}
      </Select>
      <FinanceBarChart title="Presupuesto, compromisos y coste contabilizado" series={["Presupuesto", "Comprometido", "Contabilizado"]}
        groups={visibleRows.map(({ row }) => ({ label: row.category ?? "Sin categoría asignable",
          values: [row.budgetCents, row.committedCents, row.actualCents] }))} />
      <div className="finance-cost-comparison__table" role="region" aria-label="Importes por categoría" tabIndex={0}>
        <table>
          <thead><tr>{["Categoría", "Presupuestado", "Comprometido", "Contabilizado", "Desviación"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{visibleRows.map(({ row, alert }) => <tr key={row.category ?? ""}>
            <th scope="row">{row.category ?? "Sin categoría asignable"}
              {alert && <span className="finance-cost-comparison__flag">{alertLabels[alert]}</span>}
            </th>
            <td>{row.budgetCents === null ? "Sin presupuesto" : money(row.budgetCents)}</td>
            <td>{money(row.committedCents)}</td>
            <td>{money(row.actualCents)}</td>
            <td>{row.deviationCents === null ? "No disponible" : `${row.deviationCents > 0 ? "+" : ""}${money(row.deviationCents)}`}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p>La desviación es el coste contabilizado menos el presupuesto. Los justificantes con varias categorías se distribuyen según el desglose revisado. Si falta el desglose, su base figura como «Sin categoría asignable».</p>
    </>}
  </section>;
}
