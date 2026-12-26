import { formatMoney } from "@/shared/lib/formatters";

export type BarGroup = { label: string; caption?: string; values: Array<number | null> };

export function FinanceBarChart({ title, series, groups }: { title: string; series: string[]; groups: BarGroup[] }) {
  const maximum = groups.reduce((max, group) => group.values.reduce<number>((value, cents) =>
    Math.max(value, Math.abs(cents ?? 0)), max), 1);
  const signed = groups.some(group => group.values.some(value => value !== null && value < 0));
  return <section className="finance-chart" aria-label={title}>
    <h3>{title}</h3>
    <div className="finance-chart__groups">
      {groups.map(group => <div className="finance-chart__group" key={group.label}>
        <strong>{group.label}</strong>{group.caption && <small>{group.caption}</small>}
        {group.values.map((cents, index) => <div className="finance-chart__row" key={series[index]}>
          <span>{series[index]}</span>
          <div className={`finance-chart__track${signed ? " finance-chart__track--signed" : ""}`} aria-hidden="true">
            {cents !== null && <span className={`finance-chart__bar finance-chart__bar--${index}`}
              style={{ width: `${Math.abs(cents) / maximum * (signed ? 50 : 100)}%`,
                left: signed ? `${cents < 0 ? 50 - Math.abs(cents) / maximum * 50 : 50}%` : 0 }} />}
          </div>
          <span>{cents === null ? "Sin datos" : formatMoney(cents / 100)}</span>
        </div>)}
      </div>)}
    </div>
  </section>;
}
