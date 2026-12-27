import { formatMoney } from "@/shared/lib/formatters";
import { Select } from "@/shared/ui";
import { FinanceBarChart } from "./FinanceBarChart";

const metrics = {
  budgetCents: "Presupuesto aprobado",
  committedCents: "Coste comprometido",
  actualCents: "Coste contabilizado",
};
export type CostMetric = keyof typeof metrics;
type Metric = CostMetric;
type CostRow = Record<Metric, number | null> & { category: string | null };
const colors = ["#9b5738", "#4b6c5a", "#536982", "#856842", "#795977", "#547878", "#994f54", "#596642"];
const share = new Intl.NumberFormat("es-ES", { style: "percent", maximumFractionDigits: 1 });
const money = (cents: number) => formatMoney(cents / 100);

export function CostDistributionChart({ rows, selected, onSelect }: {
  rows: CostRow[]; selected: CostMetric | null; onSelect: (metric: CostMetric) => void;
}) {
  const metric = selected ?? (rows.some(row => row.committedCents) ? "committedCents" :
    rows.some(row => row.actualCents) ? "actualCents" : "budgetCents");
  const values = rows.map(row => ({ key: JSON.stringify(row.category), label: row.category ?? "Sin categoría asignable", cents: row[metric] }));
  const hasNegative = values.some(({ cents }) => cents !== null && cents < 0);
  const slices = values.flatMap(({ key, label, cents }, index) => cents !== null && cents > 0
    ? [{ key, label, cents, color: colors[index % colors.length] }] : []);
  const total = slices.reduce((sum, slice) => sum + slice.cents, 0);
  let end = 0;
  const stops = slices.map(({ cents, color }) => {
    const start = end;
    end += cents;
    return `${color} ${start / total * 100}% ${end / total * 100}%`;
  });

  return <section className="finance-chart" aria-label="Distribución de costes de la obra">
    <h3>Distribución de costes de la obra</h3>
    <Select label="Importe en el gráfico" value={metric} onChange={event => {
      const value = event.target.value;
      if (value === "budgetCents" || value === "committedCents" || value === "actualCents") onSelect(value);
    }}>
      <option value="budgetCents">Presupuesto aprobado</option>
      <option value="committedCents">Coste comprometido</option>
      <option value="actualCents">Coste contabilizado</option>
    </Select>
    {hasNegative ? <>
      <p>Esta serie contiene ajustes negativos. Las barras muestran el signo de cada importe.</p>
      <FinanceBarChart title={metrics[metric]} series={[metrics[metric]]}
        groups={values.map(({ label, cents }) => ({ label, values: [cents] }))} />
    </> : total > 0 ? <div className="finance-donut">
      <div className="finance-donut__ring" style={{ backgroundImage: `conic-gradient(${stops.join(", ")})` }}>
        <div className="finance-donut__total"><span>Total sin IVA</span><strong>{money(total)}</strong></div>
      </div>
      <ul className="finance-donut__legend" aria-label="Importe y porcentaje por categoría">
        {slices.map(({ key, label, cents, color }) => <li key={key}>
          <span className="finance-donut__swatch" aria-hidden="true" style={{ backgroundColor: color }} />
          <span>{label}</span>
          <strong>{money(cents)}</strong>
          <span>{share.format(cents / total)}</span>
        </li>)}
      </ul>
    </div> : <p>{values.every(({ cents }) => cents === null) ? "La obra aún no tiene presupuesto aprobado." : "Sin importes en la serie seleccionada."}</p>}
  </section>;
}
