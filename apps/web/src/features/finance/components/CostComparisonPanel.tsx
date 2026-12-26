import { useResource } from "@/shared/hooks/useResource";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, EmptyState } from "@/shared/ui";
import type { FinanceApi } from "../api/finance.api";

const money = (cents: number) => formatMoney(cents / 100);

export function CostComparisonPanel({ api, projectId, refreshVersion }: {
  api: FinanceApi; projectId: number; refreshVersion: number;
}) {
  const comparison = useResource(signal => api.costComparison(projectId, signal), [api, projectId, refreshVersion]);

  return <section className="finance-cost-comparison" aria-labelledby="finance-cost-comparison-title" aria-busy={comparison.loading}>
    <h2 id="finance-cost-comparison-title">Comparativa de costes por categoría</h2>
    <p>Importes sin IVA. El presupuesto corresponde a la versión aprobada vigente. Los compromisos aprobados pueden incluir importes ya contabilizados.</p>
    {comparison.error && <div role="alert" className="finance-error"><p>{comparison.error}</p><Button small variant="ghost" onClick={() => void comparison.refresh()}>Reintentar</Button></div>}
    {comparison.loading && <p role="status">Cargando comparativa…</p>}
    {!comparison.loading && !comparison.error && comparison.data?.length === 0 && <EmptyState title="Aún no hay costes que comparar" hint="Aquí verás el presupuesto aprobado, los compromisos y los gastos contabilizados de esta obra." />}
    {!comparison.loading && !comparison.error && !!comparison.data?.length && <>
      <div className="finance-cost-comparison__table" role="region" aria-label="Importes por categoría" tabIndex={0}>
        <table>
          <thead><tr>{["Categoría", "Presupuestado", "Comprometido", "Contabilizado", "Desviación"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{comparison.data.map(row => <tr key={row.category ?? ""}>
            <th scope="row">{row.category ?? "Sin categoría asignable"}</th>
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
