import { useDeferredValue, useState, type FormEvent } from "react";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import { useResource } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal, Select } from "@/shared/ui";
import type { CostPlanKind, FinanceApi, FinancialPartyDTO } from "../api/finance.api";
import { eurosToCents } from "../finance-form";

const newKey = () => `cost-plan-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

export function CostPlanEntryFormModal({ api, project, initialKind, onClose, onCreated }: {
  api: FinanceApi; project: ProjectDTO; initialKind: CostPlanKind; onClose: () => void; onCreated: () => void;
}) {
  const [kind, setKind] = useState<CostPlanKind>(initialKind);
  const [category, setCategory] = useState(""); const [description, setDescription] = useState(""); const [amount, setAmount] = useState("");
  const [partySearch, setPartySearch] = useState(""); const deferredPartySearch = useDeferredValue(partySearch);
  const [party, setParty] = useState<FinancialPartyDTO | null>(null);
  const [key] = useState(newKey); const [review, setReview] = useState(false); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const parties = useResource(signal => kind === "commitment"
    ? api.parties({ page: 1, limit: 50, status: "active", search: deferredPartySearch }, signal)
    : Promise.resolve({ items: [], total: 0, page: 1, limit: 50, pages: 1 }),
  [api, kind, deferredPartySearch]);
  const candidates = parties.data?.items.filter(item => item.kind !== "client") ?? [];
  const amountCents = eurosToCents(amount);
  const validate = () => {
    if (!category.trim()) return "Indica una categoría para poder agrupar y comparar los costes.";
    if (!description.trim()) return "Describe el trabajo, suministro o compromiso.";
    if (amountCents === null || amountCents <= 0) return "Indica un importe válido con un máximo de dos decimales.";
    if (kind === "commitment" && !party) return "Selecciona el proveedor o profesional del compromiso.";
    return null;
  };
  const continueToReview = (event: FormEvent) => { event.preventDefault(); const issue = validate(); setError(issue); if (!issue) setReview(true); };
  const save = async () => {
    const issue = validate();
    if (issue || amountCents === null) { setError(issue); setReview(false); return; }
    setSaving(true); setError(null);
    try {
      await api.createCostPlanEntry({ projectId: project.id, kind, ...(kind === "commitment" && party ? { partyId: party.id } : {}), category: category.trim(), description: description.trim(), amountCents, idempotencyKey: key });
      onCreated();
    } catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo guardar la previsión de costes."); }
    finally { setSaving(false); }
  };
  const changeKind = (value: CostPlanKind) => { setKind(value); setParty(null); setPartySearch(""); setError(null); };
  const dirty = kind !== initialKind || category.trim() !== "" || description.trim() !== "" || amount.trim() !== "" || party !== null || review;
  const requestClose = useGuardedClose(onClose, dirty, "la previsión de costes");

  return <Modal open onClose={saving ? undefined : requestClose} title={review ? "Revisar previsión de costes" : "Nueva previsión de costes"} width={640} unclosable={saving}>
    {!review ? <form className="finance-form" onSubmit={continueToReview}>
      <p className="finance-form__intro">El presupuesto objetivo define cuánto se prevé gastar. Un compromiso registra una oferta o pedido ya asumido con una contraparte.</p>
      <Select label="Tipo" value={kind} onChange={event => changeKind(event.target.value as CostPlanKind)}>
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
      <div className="finance-form__grid"><Input label="Categoría" value={category} maxLength={100} onChange={event => setCategory(event.target.value)} placeholder="Ej. Carpintería" /><Input label="Importe sin IVA (€)" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0,00" /></div>
      <Input label="Descripción" value={description} maxLength={300} onChange={event => setDescription(event.target.value)} placeholder="Ej. Fabricación e instalación de armarios" />
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose}>Cancelar</Button><Button type="submit">Revisar previsión</Button></footer>
    </form> : <div className="finance-form">
      <p className="finance-form__intro">Comprueba los datos antes de crear el borrador. Todavía podrás eliminarlo mientras no se apruebe.</p>
      <dl className="finance-review"><div><dt>Obra</dt><dd>{project.nombre}</dd></div><div><dt>Tipo</dt><dd>{kind === "budget" ? "Presupuesto objetivo" : "Compromiso"}</dd></div>{kind === "commitment" && <div><dt>Contraparte</dt><dd>{party?.name}</dd></div>}<div><dt>Categoría</dt><dd>{category.trim()}</dd></div><div><dt>Descripción</dt><dd>{description.trim()}</dd></div><div><dt>Importe sin IVA</dt><dd><strong>{formatMoney((amountCents ?? 0) / 100)}</strong></dd></div></dl>
      {kind === "budget" && <p className="finance-form__notice">Esta línea se incorporará a la versión de presupuesto en borrador. La aprobación posterior afectará a todas las líneas de esa versión.</p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={() => setReview(false)} disabled={saving}>Volver</Button><Button type="button" loading={saving} onClick={() => void save()}>Crear borrador</Button></footer>
    </div>}
  </Modal>;
}
