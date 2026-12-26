import { useDeferredValue, useId, useState, type FormEvent } from "react";
import { calculateCostPlanLine, COST_PLAN_MEASUREMENT_UNITS, CURRENT_FISCAL_POLICY, EXPENSE_CATEGORY_LABELS, expenseCategoryKey, MAX_EXPENSE_CATEGORY_LENGTH, normalizeExpenseCategory } from "@reformapro/domain";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import { useResource } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal, Select } from "@/shared/ui";
import type { CostPlanEntryDTO, CostPlanKind, CostPlanMeasurementUnit, FinanceApi } from "../api/finance.api";
import { decimalToMilli, eurosToCents } from "../finance-form";

const newKey = () => `cost-plan-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

export function CostPlanEntryFormModal({ api, project, initialKind, entry, onClose, onCreated }: {
  api: FinanceApi; project: ProjectDTO; initialKind: CostPlanKind; entry?: CostPlanEntryDTO; onClose: () => void; onCreated: () => void;
}) {
  const [kind, setKind] = useState<CostPlanKind>(initialKind);
  const initialQuantity = String((entry?.quantityMilli ?? 1000) / 1000);
  const initialPrice = entry ? (entry.unitPriceCents / 100).toFixed(2) : "";
  const initialVat = entry ? (entry.vatRateBasisPoints === null ? null : entry.vatRateBasisPoints / 100) : CURRENT_FISCAL_POLICY.defaultVatRate;
  const [category, setCategory] = useState(entry?.category ?? ""); const [description, setDescription] = useState(entry?.description ?? "");
  const [quantity, setQuantity] = useState(initialQuantity); const [unit, setUnit] = useState<CostPlanMeasurementUnit>(entry?.measurementUnit ?? "global");
  const [unitPrice, setUnitPrice] = useState(initialPrice); const [vatRate, setVatRate] = useState(initialVat);
  const [plannedStartOn, setPlannedStartOn] = useState(entry?.plannedStartOn ?? ""); const [plannedEndOn, setPlannedEndOn] = useState(entry?.plannedEndOn ?? "");
  const [partySearch, setPartySearch] = useState(""); const deferredPartySearch = useDeferredValue(partySearch);
  const [party, setParty] = useState<{ id: string; name: string } | null>(entry?.partyId ? { id: entry.partyId, name: entry.partyName ?? "Contraparte actual" } : null);
  const [key] = useState(newKey); const [review, setReview] = useState(false); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const parties = useResource(signal => kind === "commitment"
    ? api.parties({ page: 1, limit: 50, status: "active", search: deferredPartySearch }, signal)
    : Promise.resolve({ items: [], total: 0, page: 1, limit: 50, pages: 1 }),
  [api, kind, deferredPartySearch]);
  const candidates = parties.data?.items.filter(item => item.kind !== "client") ?? [];
  const directory = useResource(signal => api.expenseCategories(signal), [api]);
  const categoryList = useId();
  const categories = [...new Set([
    ...Object.values(EXPENSE_CATEGORY_LABELS),
    ...(directory.data ?? []).map(name => Object.hasOwn(EXPENSE_CATEGORY_LABELS, name)
      ? EXPENSE_CATEGORY_LABELS[name as keyof typeof EXPENSE_CATEGORY_LABELS] : name),
  ])].sort((a, b) => a.localeCompare(b, "es"));
  const typedCategory = normalizeExpenseCategory(category);
  const existingCategory = typedCategory && categories.find(name => expenseCategoryKey(name) === expenseCategoryKey(typedCategory));
  const categoryName = existingCategory || typedCategory;
  const quantityMilli = decimalToMilli(quantity); const unitPriceCents = eurosToCents(unitPrice);
  const totals = (() => { try { return quantityMilli && unitPriceCents ? calculateCostPlanLine(quantityMilli, unitPriceCents, (vatRate ?? 0) * 100) : null; } catch { return null; } })();
  const validate = () => {
    if (!categoryName) return "Indica una categoría válida para poder agrupar y comparar los costes.";
    if (!description.trim()) return "Describe el trabajo, suministro o compromiso.";
    if (quantityMilli === null || quantityMilli <= 0) return "Indica una cantidad válida con un máximo de tres decimales.";
    if (unitPriceCents === null || unitPriceCents <= 0) return "Indica un precio unitario válido con un máximo de dos decimales.";
    if (!totals) return "La cantidad o el precio unitario superan el límite permitido.";
    if (vatRate !== null && !CURRENT_FISCAL_POLICY.selectableVatRates.includes(vatRate)) return "Selecciona un IVA vigente.";
    if (plannedStartOn && plannedEndOn && plannedStartOn > plannedEndOn) return "La fecha final prevista no puede ser anterior a la inicial.";
    if (kind === "commitment" && !party) return "Selecciona el proveedor o profesional del compromiso.";
    return null;
  };
  const continueToReview = (event: FormEvent) => {
    event.preventDefault();
    const issue = validate();
    setError(issue);
    if (!issue && categoryName) {
      setCategory(categoryName);
      setReview(true);
    }
  };
  const save = async () => {
    const issue = validate();
    if (issue || !categoryName || quantityMilli === null || unitPriceCents === null || !totals) { setError(issue); setReview(false); return; }
    setSaving(true); setError(null);
    try {
      const details = { projectId: project.id, partyId: party?.id, category: categoryName, description: description.trim(),
        quantityMilli, measurementUnit: unit, unitPriceCents, plannedStartOn: plannedStartOn || undefined, plannedEndOn: plannedEndOn || undefined };
      if (entry) await api.updateDraftCostPlanEntry(entry.id, { ...details, vatRate, expectedRevision: entry.revision });
      else if (vatRate !== null) await api.createCostPlanEntry({ ...details, kind, vatRate, idempotencyKey: key });
      onCreated();
    } catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo guardar la previsión de costes."); }
    finally { setSaving(false); }
  };
  const changeKind = (value: CostPlanKind) => { setKind(value); setParty(null); setPartySearch(""); setError(null); };
  const dirty = kind !== initialKind || category !== (entry?.category ?? "") || description !== (entry?.description ?? "") ||
    quantity !== initialQuantity || unit !== (entry?.measurementUnit ?? "global") || unitPrice !== initialPrice ||
    vatRate !== initialVat || plannedStartOn !== (entry?.plannedStartOn ?? "") || plannedEndOn !== (entry?.plannedEndOn ?? "") ||
    (party?.id ?? null) !== (entry?.partyId ?? null) || review;
  const requestClose = useGuardedClose(onClose, dirty, "la previsión de costes");

  return <Modal open onClose={saving ? undefined : requestClose} title={review ? "Revisar previsión de costes" : entry ? "Editar borrador de costes" : "Nueva previsión de costes"} width={640} unclosable={saving}>
    {!review ? <form className="finance-form" onSubmit={continueToReview}>
      <p className="finance-form__intro">El presupuesto objetivo define cuánto se prevé gastar. Un compromiso registra una oferta o pedido ya asumido con una contraparte.</p>
      <Select label="Tipo" value={kind} disabled={Boolean(entry)} onChange={event => changeKind(event.target.value as CostPlanKind)}>
        <option value="budget">Presupuesto objetivo</option><option value="commitment">Compromiso con proveedor o profesional</option>
      </Select>
      {kind === "commitment" && <>
        <Input label="Buscar contraparte" value={partySearch} onChange={event => setPartySearch(event.target.value)} placeholder="Proveedor, profesional u otra contraparte" />
        <Select label="Contraparte" value={party?.id ?? ""} onChange={event => setParty(candidates.find(item => item.id === event.target.value) ?? null)} disabled={parties.loading}>
          <option value="">Selecciona una contraparte</option>
          {party && !candidates.some(item => item.id === party.id) && <option value={party.id}>{party.name}</option>}
          {candidates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        {parties.error && <p role="alert" className="finance-form__error">{parties.error}</p>}
      </>}
      <div className="finance-form__grid">
        <div>
          <Input label="Categoría" value={category} list={categoryList} maxLength={MAX_EXPENSE_CATEGORY_LENGTH} aria-describedby={`${categoryList}-help`} onChange={event => setCategory(event.target.value)} placeholder="Ej. Materiales" />
          <datalist id={categoryList}>{categories.map(name => <option key={name} value={name} />)}</datalist>
          <p className="finance-form__intro" id={`${categoryList}-help`}>Selecciona una categoría existente o escribe una nueva.</p>
          {directory.error && <p role="status">No se han cargado las categorías guardadas. <Button type="button" small variant="ghost" onClick={() => void directory.refresh()}>Reintentar</Button></p>}
        </div>
        <Input label="Cantidad" inputMode="decimal" value={quantity} onChange={event => setQuantity(event.target.value)} placeholder="1" />
      </div>
      <div className="finance-form__grid"><Select label="Unidad" value={unit} onChange={event => setUnit(event.target.value as CostPlanMeasurementUnit)}>{COST_PLAN_MEASUREMENT_UNITS.map(value => <option key={value} value={value}>{value}</option>)}</Select><Input label="Precio unitario sin IVA (€)" inputMode="decimal" value={unitPrice} onChange={event => setUnitPrice(event.target.value)} placeholder="0,00" /></div>
      <div className="finance-form__grid"><Select label="IVA" value={vatRate ?? ""} onChange={event => setVatRate(event.target.value === "" ? null : Number(event.target.value))}>
        {initialVat === null && <option value="">Sin informar</option>}
        {CURRENT_FISCAL_POLICY.selectableVatRates.map(rate => <option key={rate} value={rate}>{rate} %</option>)}
      </Select><div /></div>
      <div className="finance-form__grid"><Input label="Inicio previsto (opcional)" type="date" value={plannedStartOn} onChange={event => setPlannedStartOn(event.target.value)} /><Input label="Fin previsto (opcional)" type="date" value={plannedEndOn} onChange={event => setPlannedEndOn(event.target.value)} /></div>
      <Input label="Descripción" value={description} maxLength={entry ? 500 : 300} onChange={event => setDescription(event.target.value)} placeholder="Ej. Fabricación e instalación de armarios" />
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose}>Cancelar</Button><Button type="submit">Revisar previsión</Button></footer>
    </form> : <div className="finance-form">
      <p className="finance-form__intro">Comprueba los datos antes de guardar. Podrás corregir el borrador hasta que se apruebe.</p>
      {directory.data && !existingCategory && <p className="finance-form__notice">«{category}» se ofrecerá como categoría al aprobar la previsión.</p>}
      <dl className="finance-review"><div><dt>Obra</dt><dd>{project.nombre}</dd></div><div><dt>Tipo</dt><dd>{kind === "budget" ? "Presupuesto objetivo" : "Compromiso"}</dd></div>{kind === "commitment" && <div><dt>Contraparte</dt><dd>{party?.name}</dd></div>}<div><dt>Categoría</dt><dd>{category.trim()}</dd></div><div><dt>Descripción</dt><dd>{description.trim()}</dd></div><div><dt>Medición</dt><dd>{quantity.replace(".", ",")} {unit} × {formatMoney((unitPriceCents ?? 0) / 100)}</dd></div><div><dt>Base sin IVA</dt><dd>{formatMoney((totals?.amountCents ?? 0) / 100)}</dd></div><div><dt>IVA{vatRate !== null && ` (${vatRate} %)`}</dt><dd>{vatRate === null ? "Sin informar" : formatMoney((totals?.taxCents ?? 0) / 100)}</dd></div><div><dt>Total previsto</dt><dd><strong>{vatRate === null ? "Pendiente de IVA" : formatMoney((totals?.grossCents ?? 0) / 100)}</strong></dd></div>{(plannedStartOn || plannedEndOn) && <div><dt>Periodo previsto</dt><dd>{plannedStartOn || "Sin inicio"} — {plannedEndOn || "Sin fin"}</dd></div>}</dl>
      {kind === "budget" && <p className="finance-form__notice">Esta línea se incorporará a la versión de presupuesto en borrador. La aprobación posterior afectará a todas las líneas de esa versión.</p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={() => setReview(false)} disabled={saving}>Volver</Button><Button type="button" loading={saving} onClick={() => void save()}>{entry ? "Guardar cambios" : "Crear borrador"}</Button></footer>
    </div>}
  </Modal>;
}
