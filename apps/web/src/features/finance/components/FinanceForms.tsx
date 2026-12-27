import { useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { canEditFinancialPartyKind, CURRENT_FISCAL_POLICY, EXTERNAL_FINANCIAL_PARTY_KINDS, professionalTradeLabel } from "@reformapro/domain";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import type { UserDTO, UsersApi } from "@/features/users/api/users.api";
import { useResource } from "@/shared/hooks/useResource";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import type { ApiError } from "@/shared/lib/api-client";
import { formatDateTime, formatMoney } from "@/shared/lib/formatters";
import { Button, Input, Modal, Select, Spinner, Textarea } from "@/shared/ui";
import type { CashAllocationHistoryDTO, CashMethod, CashMovementDTO, FinanceApi, FinancialObligationDTO, FinancialPartyDTO, NewFinancialObligationInput, PartyKind } from "../api/finance.api";
import { eurosToCents, taxCentsFor } from "../finance-form";

const externalPartyLabels = { supplier: "Proveedor", professional: "Profesional", other: "Otro" };
type ProfessionalSource = "profile" | "account" | "external";
const normalizeProfileSearch = (text: string) => text.trim().normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");

export function PartyFormModal({ api, usersApi, onClose, onCreated }: { api: FinanceApi; usersApi: UsersApi; onClose: () => void; onCreated: (party: FinancialPartyDTO) => void }) {
  const [kind, setKind] = useState<PartyKind>("supplier"); const [name, setName] = useState("");
  const [professionalSource, setProfessionalSource] = useState<ProfessionalSource>("profile");
  const [profileSearch, setProfileSearch] = useState("");
  const [profileId, setProfileId] = useState<number | null>(null);
  const [userSearch, setUserSearch] = useState(""); const deferredUserSearch = useDeferredValue(userSearch);
  const [selectedUser, setSelectedUser] = useState<UserDTO | null>(null);
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const linked = kind === "client" || (kind === "professional" && professionalSource === "account");
  const fromProfile = kind === "professional" && professionalSource === "profile";
  const profiles = useResource(signal => fromProfile ? usersApi.listProfessionalProfiles(signal) : Promise.resolve([]), [usersApi, fromProfile]);
  const profile = profiles.data?.find(item => item.id === profileId);
  const profileQuery = normalizeProfileSearch(profileSearch);
  const visibleProfiles = (profiles.data ?? []).filter(item =>
    item.id === profileId || normalizeProfileSearch(`${item.nombre} ${professionalTradeLabel(item.profesion)}`).includes(profileQuery));
  const role = kind === "client" ? "cliente" : "profesional";
  const users = useResource(signal => linked
    ? usersApi.page({ page: 1, limit: 50, role, status: "active", search: deferredUserSearch }, signal)
    : Promise.resolve({ items: [], total: 0, page: 1, limit: 50, pages: 0 }),
  [usersApi, linked, role, deferredUserSearch]);
  const candidates = users.data?.items.filter(user => user.activo) ?? [];
  useEffect(() => { setSelectedUser(null); setUserSearch(""); setProfileId(null); setProfileSearch(""); setError(null); }, [kind, professionalSource]);

  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError(null);
    const user = linked ? selectedUser : null;
    const resolvedName = fromProfile ? profile?.nombre.trim() : user?.nombre ?? name.trim();
    if (fromProfile && (profiles.loading || profiles.error || !profile)) { setError("Selecciona una ficha profesional."); return; }
    if (!resolvedName || (linked && !user)) { setError(linked ? "Selecciona un usuario activo." : "Indica el nombre de la contraparte."); return; }
    setSaving(true);
    try { onCreated(await api.createParty({ kind, name: resolvedName, ...(user ? { userId: user.id } : {}) })); }
    catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo crear la contraparte."); }
    finally { setSaving(false); }
  };
  const dirty = kind !== "supplier" || name.trim() !== "" || selectedUser !== null;
  const requestClose = useGuardedClose(onClose, dirty, "la contraparte");

  return <Modal open onClose={saving ? undefined : requestClose} title="Nueva contraparte" width={560} unclosable={saving}>
    <form onSubmit={submit} className="finance-form">
      <p className="finance-form__intro">Crea solo la identidad operativa. Los datos fiscales se incorporarán cuando el gestor valide su estructura.</p>
      <Select label="Tipo" value={kind} disabled={saving} onChange={event => { setKind(event.target.value as PartyKind); setProfessionalSource("profile"); }}>
        {EXTERNAL_FINANCIAL_PARTY_KINDS.map(value => <option key={value} value={value}>{externalPartyLabels[value]}</option>)}
        <option value="client">Cliente</option>
      </Select>
      {kind === "professional" && <Select label="Origen del profesional" value={professionalSource} disabled={saving}
        onChange={event => setProfessionalSource(event.target.value as ProfessionalSource)}>
        <option value="profile">Usar ficha existente sin cuenta</option>
        <option value="account">Vincular cuenta existente</option>
        <option value="external">Introducir nombre manualmente</option>
      </Select>}
      {fromProfile ? <>
        <Input label="Buscar ficha profesional" value={profileSearch} onChange={event => setProfileSearch(event.target.value)} placeholder="Nombre u oficio" disabled={saving} />
        <Select label="Ficha profesional" value={profileId ?? ""} onChange={event => setProfileId(Number(event.target.value) || null)}
          disabled={profiles.loading || Boolean(profiles.error) || saving}>
          <option value="">Selecciona un profesional</option>
          {visibleProfiles.map(item => <option key={item.id} value={item.id}>{item.nombre} · {professionalTradeLabel(item.profesion)}</option>)}
        </Select>
        {profile && <p className="finance-form__intro">Se usará el nombre de la ficha para crear la contraparte.</p>}
        {profiles.loading && <p role="status">Cargando fichas profesionales…</p>}
        {profiles.error && <p role="alert" className="finance-form__error">{profiles.error} <Button type="button" small variant="ghost" onClick={() => void profiles.refresh()}>Reintentar</Button></p>}
        {!profiles.loading && !profiles.error && visibleProfiles.length === 0 && <p role="status">No se encontraron fichas profesionales.</p>}
      </> : linked ? <>
        <Input label="Buscar usuario" value={userSearch} onChange={event => setUserSearch(event.target.value)} placeholder="Nombre o correo electrónico" autoFocus />
        <Select label={kind === "client" ? "Cliente" : "Profesional"} value={selectedUser?.id ?? ""} onChange={event => setSelectedUser(candidates.find(item => item.id === Number(event.target.value)) ?? null)} disabled={users.loading || saving}>
          <option value="">Selecciona un usuario</option>
          {selectedUser && !candidates.some(user => user.id === selectedUser.id) && <option value={selectedUser.id}>{selectedUser.nombre} · {selectedUser.email}</option>}
          {candidates.map(user => <option key={user.id} value={user.id}>{user.nombre} · {user.email}</option>)}
        </Select>
      </> : <Input label="Nombre de la contraparte" value={name} maxLength={160} onChange={event => setName(event.target.value)} autoFocus disabled={saving} />}
      {users.loading && linked && <p className="finance-form__loading"><Spinner size={14} /> Cargando usuarios…</p>}
      {users.error && linked && <p role="alert" className="finance-form__error">{users.error}</p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose} disabled={saving}>Cancelar</Button><Button type="submit" loading={saving} disabled={fromProfile && (!profile || profiles.loading || Boolean(profiles.error))}>Crear contraparte</Button></footer>
    </form>
  </Modal>;
}

export function EditPartyModal({ api, party, kindLabel, onClose, onSaved }: {
  api: FinanceApi; party: FinancialPartyDTO; kindLabel: string; onClose: () => void; onSaved: (party: FinancialPartyDTO) => void;
}) {
  const [name, setName] = useState(party.name);
  const [kind, setKind] = useState(party.kind);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = name.trim() !== party.name || kind !== party.kind;
  const requestClose = useGuardedClose(onClose, dirty, "la contraparte");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || !name.trim() || saving) return;
    setError(null);
    setSaving(true);
    try {
      onSaved(await api.updateParty(party.id, { name: name.trim(), kind, expectedRevision: party.revision }));
    } catch (cause) {
      setError((cause as ApiError).message || "No se pudo guardar la contraparte.");
    } finally {
      setSaving(false);
    }
  };

  return <Modal open onClose={saving ? undefined : requestClose} title="Editar contraparte" width={560} unclosable={saving}>
    <form onSubmit={submit} className="finance-form">
      <Input label="Nombre de la contraparte" value={name} onChange={event => setName(event.target.value)} maxLength={160} required autoFocus disabled={saving} />
      {canEditFinancialPartyKind(party)
        ? <Select label="Tipo" value={kind} onChange={event => setKind(event.target.value as PartyKind)} disabled={saving}>
          {EXTERNAL_FINANCIAL_PARTY_KINDS.map(value => <option key={value} value={value}>{externalPartyLabels[value]}</option>)}
          <option value="client" disabled>Cliente (requiere cuenta vinculada)</option>
        </Select>
        : <p className="finance-form__intro">Tipo vinculado a la cuenta · {kindLabel}</p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions">
        <Button type="button" variant="ghost" onClick={requestClose} disabled={saving}>Cancelar</Button>
        <Button type="submit" loading={saving} disabled={!dirty || !name.trim()}>Guardar cambios</Button>
      </footer>
    </form>
  </Modal>;
}

type SourceOption = { value: NewFinancialObligationInput["sourceType"]; label: string };
function sources(party: FinancialPartyDTO): SourceOption[] {
  const { kind } = party;
  if (kind === "client") return [{ value: "service_receivable", label: "Servicio por cobrar" },
    ...(party.historicalProjectId === undefined ? [{ value: "opening_balance", label: "Saldo inicial de cliente" }] : [])];
  if (kind === "professional") return [{ value: "work_entry", label: "Parte de trabajo externo" }, { value: "supplier_invoice", label: "Factura profesional" }, { value: "expense_receipt", label: "Justificante de gasto" }, { value: "opening_balance", label: "Saldo inicial" }];
  return [{ value: "supplier_invoice", label: "Factura de proveedor" }, { value: "expense_receipt", label: "Justificante de gasto" }, { value: "opening_balance", label: "Saldo inicial" }];
}

export function ObligationFormModal({ api, project, fixedParty, movementDirection, onClose, onCreated }: { api: FinanceApi; project: ProjectDTO; fixedParty?: FinancialPartyDTO; movementDirection?: CashMovementDTO["direction"]; onClose: () => void; onCreated: (id: string) => void }) {
  const [partySearch, setPartySearch] = useState(""); const deferredSearch = useDeferredValue(partySearch);
  const parties = useResource(signal => fixedParty ? Promise.resolve(null) : api.parties({ page: 1, limit: 50, status: "active", search: deferredSearch }, signal), [api, deferredSearch, fixedParty]);
  const [party, setParty] = useState<FinancialPartyDTO | null>(fixedParty ?? null); const [sourceType, setSourceType] = useState(""); const [sourceId, setSourceId] = useState("");
  const [base, setBase] = useState(""); const [vatRate, setVatRate] = useState(CURRENT_FISCAL_POLICY.defaultVatRate); const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const options = useMemo(() => party ? sources(party) : [], [party]);
  useEffect(() => { if (!options.some(option => option.value === sourceType)) setSourceType(options[0]?.value ?? ""); }, [options, sourceType]);
  const baseCents = eurosToCents(base); const taxCents = baseCents === null ? null : taxCentsFor(baseCents, vatRate);
  const totalCents = baseCents !== null && taxCents !== null ? baseCents + taxCents : null;
  const direction = party?.kind === "client" ? "receivable" : "payable";
  const validate = () => {
    if (!party) return "Selecciona una contraparte.";
    if (!sourceType) return "Selecciona el origen del documento.";
    if (movementDirection && (direction === "receivable" ? "inflow" : "outflow") !== movementDirection) {
      return "Para esta devolución, selecciona un documento de abono existente.";
    }
    if (!sourceId.trim()) return "Indica una referencia documental.";
    if (baseCents === null || baseCents <= 0 || taxCents === null || totalCents === null || !Number.isSafeInteger(totalCents)) return "Indica una base imponible válida con un máximo de dos decimales.";
    return null;
  };
  const continueToReview = (event: FormEvent) => { event.preventDefault(); const issue = validate(); setError(issue); if (!issue) setReview(true); };
  const save = async () => {
    const issue = validate(); if (issue || !party || baseCents === null || taxCents === null) { setError(issue); setReview(false); return; }
    setSaving(true); setError(null);
    try {
      const saved = await api.createObligation({ projectId: project.id, partyId: party.id, direction, sourceType, sourceId: sourceId.trim(), baseCents, taxCents });
      onCreated(saved.id);
    } catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo crear el documento."); }
    finally { setSaving(false); }
  };
  const dirty = party !== null || sourceId.trim() !== "" || base.trim() !== "" || vatRate !== CURRENT_FISCAL_POLICY.defaultVatRate || review;
  const requestClose = useGuardedClose(onClose, dirty, "el documento financiero");

  return <Modal open onClose={saving ? undefined : requestClose} title={review ? "Revisar documento" : "Nuevo documento financiero"} width={640} unclosable={saving}>
    {!review ? <form onSubmit={continueToReview} className="finance-form">
      <p className="finance-form__intro">El documento se guardará como borrador. Contabilizarlo será una acción posterior e inmutable.</p>
      <div className="finance-form__context"><span>Obra</span><strong>{project.nombre}</strong></div>
      {fixedParty ? <div className="finance-form__context"><span>Contraparte</span><strong>{fixedParty.name}</strong></div> : <>
      <Input label="Buscar contraparte" value={partySearch} onChange={event => setPartySearch(event.target.value)} placeholder="Nombre del cliente o proveedor" />
      <Select label="Contraparte" value={party?.id ?? ""} onChange={event => setParty(parties.data?.items.find(item => item.id === event.target.value) ?? null)} disabled={parties.loading}>
        <option value="">Selecciona una contraparte</option>{party && !parties.data?.items.some(item => item.id === party.id) && <option value={party.id}>{party.name}</option>}{parties.data?.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select>
      {parties.error && <p role="alert" className="finance-form__error">{parties.error}</p>}</>}
      <div className="finance-form__grid"><Select label="Tipo de documento" value={sourceType} onChange={event => setSourceType(event.target.value)} disabled={!party}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</Select><Input label="Referencia" value={sourceId} maxLength={160} onChange={event => setSourceId(event.target.value)} placeholder="Ej. F-2026-104" /></div>
      <div className="finance-form__grid"><Input label="Base imponible (€)" inputMode="decimal" value={base} onChange={event => setBase(event.target.value)} placeholder="0,00" /><Select label="IVA" value={vatRate} onChange={event => setVatRate(Number(event.target.value))}>{CURRENT_FISCAL_POLICY.selectableVatRates.map(rate => <option key={rate} value={rate}>{rate} %</option>)}</Select></div>
      {totalCents !== null && <p className="finance-form__total">Total previsto <strong>{formatMoney(totalCents / 100)}</strong></p>}
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose}>Cancelar</Button><Button type="submit">Revisar documento</Button></footer>
    </form> : <div className="finance-form">
      <p className="finance-form__intro">Comprueba los datos. Tras crearlo seguirá en borrador y todavía podrá descartarse fuera del registro contable.</p>
      <dl className="finance-review"><div><dt>Obra</dt><dd>{project.nombre}</dd></div><div><dt>Contraparte</dt><dd>{party?.name}</dd></div><div><dt>Documento</dt><dd>{options.find(option => option.value === sourceType)?.label} · {sourceId.trim()}</dd></div><div><dt>Base imponible</dt><dd>{formatMoney((baseCents ?? 0) / 100)}</dd></div><div><dt>IVA ({vatRate} %)</dt><dd>{formatMoney((taxCents ?? 0) / 100)}</dd></div><div><dt>Total</dt><dd><strong>{formatMoney((totalCents ?? 0) / 100)}</strong></dd></div></dl>
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={() => setReview(false)} disabled={saving}>Volver</Button><Button type="button" loading={saving} onClick={() => void save()}>Crear borrador</Button></footer>
    </div>}
  </Modal>;
}

export const cashMethods: ReadonlyArray<{ value: CashMethod; label: string }> = [
  { value: "transfer", label: "Transferencia" }, { value: "card", label: "Tarjeta" },
  { value: "direct_debit", label: "Domiciliación" }, { value: "cash", label: "Efectivo" }, { value: "other", label: "Otro" },
];
const localDate = () => new Intl.DateTimeFormat("sv-SE").format(new Date());
const idempotencyKey = () => `cash-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

export function MovementFormModal({ api, onClose, onCreated }: { api: FinanceApi; onClose: () => void; onCreated: () => void }) {
  const [partySearch, setPartySearch] = useState(""); const deferredSearch = useDeferredValue(partySearch);
  const parties = useResource(signal => api.parties({ page: 1, limit: 50, status: "active", search: deferredSearch }, signal), [api, deferredSearch]);
  const [party, setParty] = useState<FinancialPartyDTO | null>(null); const [initialOccurredOn] = useState(localDate); const [occurredOn, setOccurredOn] = useState(initialOccurredOn);
  const [amount, setAmount] = useState(""); const [method, setMethod] = useState<CashMethod>("transfer"); const [reference, setReference] = useState("");
  const [clientDirection, setClientDirection] = useState<"inflow" | "outflow">("inflow");
  const [key] = useState(idempotencyKey); const [review, setReview] = useState(false); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const amountCents = eurosToCents(amount);
  const direction = party?.kind === "client" ? clientDirection : "outflow";
  const movementLabel = direction === "inflow" ? "Cobro" : party?.kind === "client" ? "Devolución al cliente" : "Pago";
  const validate = () => {
    if (!party) return "Selecciona una contraparte.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredOn)) return "Indica una fecha válida.";
    if (amountCents === null || amountCents <= 0) return "Indica un importe válido con un máximo de dos decimales.";
    return null;
  };
  const continueToReview = (event: FormEvent) => { event.preventDefault(); const issue = validate(); setError(issue); if (!issue) setReview(true); };
  const save = async () => {
    const issue = validate(); if (issue || !party || amountCents === null) { setError(issue); setReview(false); return; }
    setSaving(true); setError(null);
    try { await api.createMovement({ partyId: party.id, direction, occurredOn, amountCents, method, ...(reference.trim() ? { reference: reference.trim() } : {}), idempotencyKey: key }); onCreated(); }
    catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo crear el movimiento."); }
    finally { setSaving(false); }
  };
  const dirty = party !== null || occurredOn !== initialOccurredOn || amount.trim() !== "" || method !== "transfer" || reference.trim() !== "" || review;
  const requestClose = useGuardedClose(onClose, dirty, "el cobro o pago");
  return <Modal open onClose={saving ? undefined : requestClose} title={review ? "Revisar movimiento" : "Nuevo cobro o pago"} width={640} unclosable={saving}>
    {!review ? <form onSubmit={continueToReview} className="finance-form">
      <p className="finance-form__intro">Registra primero el movimiento global de caja. Después de confirmarlo podrás conciliarlo con un documento y una obra.</p>
      <Input label="Buscar contraparte" value={partySearch} onChange={event => setPartySearch(event.target.value)} placeholder="Nombre del cliente, profesional o proveedor" />
      <Select label="Contraparte" value={party?.id ?? ""} onChange={event => {
        setParty(parties.data?.items.find(item => item.id === event.target.value) ?? null);
        setClientDirection("inflow");
      }} disabled={parties.loading}>
        <option value="">Selecciona una contraparte</option>{party && !parties.data?.items.some(item => item.id === party.id) && <option value={party.id}>{party.name}</option>}{parties.data?.items.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind === "client" ? "Cliente" : item.kind === "professional" ? "Profesional" : item.kind === "supplier" ? "Proveedor" : "Otro"}</option>)}
      </Select>
      {parties.error && <p role="alert" className="finance-form__error">{parties.error}</p>}
      {party?.kind === "client" ? <Select label="Tipo de movimiento" value={clientDirection}
        onChange={event => setClientDirection(event.target.value === "outflow" ? "outflow" : "inflow")}>
        <option value="inflow">Cobro del cliente</option>
        <option value="outflow">Devolución al cliente</option>
      </Select> : party && <div className="finance-form__context"><span>Tipo de movimiento</span><strong>Pago</strong></div>}
      <div className="finance-form__grid"><Input label="Fecha" type="date" value={occurredOn} onChange={event => setOccurredOn(event.target.value)} /><Input label="Importe (€)" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0,00" /></div>
      <div className="finance-form__grid"><Select label="Medio" value={method} onChange={event => setMethod(event.target.value as CashMethod)}>{cashMethods.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</Select><Input label="Referencia (opcional)" value={reference} maxLength={160} onChange={event => setReference(event.target.value)} placeholder="Ej. transferencia 12/12" /></div>
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose}>Cancelar</Button><Button type="submit">Revisar movimiento</Button></footer>
    </form> : <div className="finance-form">
      <p className="finance-form__intro">Comprueba los datos. El movimiento se guardará como borrador y no afectará a la caja hasta que lo confirmes.</p>
      <dl className="finance-review"><div><dt>Movimiento</dt><dd>{movementLabel}</dd></div><div><dt>Contraparte</dt><dd>{party?.name}</dd></div><div><dt>Fecha</dt><dd>{occurredOn}</dd></div><div><dt>Medio</dt><dd>{cashMethods.find(option => option.value === method)?.label}</dd></div><div><dt>Referencia</dt><dd>{reference.trim() || "Sin referencia"}</dd></div><div><dt>Importe</dt><dd><strong>{formatMoney((amountCents ?? 0) / 100)}</strong></dd></div></dl>
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={() => setReview(false)} disabled={saving}>Volver</Button><Button type="button" loading={saving} onClick={() => void save()}>Crear borrador</Button></footer>
    </div>}
  </Modal>;
}

export function AllocationFormModal({ api, movement, projectName, initialDocument, onOpenDocuments, onClose, onCreated }: { api: FinanceApi; movement: CashMovementDTO; projectName: (projectId: number) => string; initialDocument?: FinancialObligationDTO; onOpenDocuments: () => void; onClose: () => void; onCreated: () => void }) {
  const direction = movement.direction === "inflow" ? "receivable" : "payable";
  const [documentSearch, setDocumentSearch] = useState("");
  const [documentPage, setDocumentPage] = useState(1);
  const [showDrafts, setShowDrafts] = useState(initialDocument?.status === "draft");
  const deferredDocumentSearch = useDeferredValue(documentSearch);
  const obligations = useResource(
    signal => initialDocument ? Promise.resolve(null) : api.obligations({ page: documentPage, limit: 20, search: deferredDocumentSearch, partyId: movement.partyId, direction,
      ...(showDrafts ? { status: "draft" } : { status: "posted", pendingOnly: true }) }, signal),
    [api, documentPage, deferredDocumentSearch, movement.partyId, direction, showDrafts, initialDocument],
  );
  const listedDocuments = useMemo(() => obligations.data?.items.filter(item =>
    item.status === (showDrafts ? "draft" : "posted") && item.grossCents > item.allocatedCents) ?? [], [obligations.data, showDrafts]);
  const [obligation, setObligation] = useState<FinancialObligationDTO | null>(initialDocument ?? null);
  const [amount, setAmount] = useState(() => initialDocument
    ? (Math.min(movement.amountCents - movement.allocatedCents, initialDocument.grossCents - initialDocument.allocatedCents) / 100).toFixed(2).replace(".", ",") : "");
  const [review, setReview] = useState(false); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<string | null>(null);
  const [freshMovement, setFreshMovement] = useState<CashMovementDTO | null>(null);
  const [refreshedDocument, setRefreshedDocument] = useState<FinancialObligationDTO | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const currentMovement = freshMovement ?? movement;
  const amountCents = eurosToCents(amount); const availableCents = Math.max(0, currentMovement.amountCents - currentMovement.allocatedCents);
  const outstandingCents = obligation ? Math.max(0, obligation.grossCents - obligation.allocatedCents) : 0;
  const maximumCents = Math.min(availableCents, outstandingCents);
  const isReceipt = direction === "receivable";
  const needsPosting = obligation?.status === "draft";
  const candidates = useMemo(() => refreshedDocument
    ? [refreshedDocument, ...listedDocuments.filter(item => item.id !== refreshedDocument.id)] : listedDocuments, [refreshedDocument, listedDocuments]);
  const changeDocumentStatus = () => {
    setShowDrafts(current => !current);
    setDocumentPage(1);
    setRefreshedDocument(null);
    selectDocument("");
  };
  const selectDocument = (id: string) => {
    const selected = candidates.find(item => item.id === id) ?? null;
    setObligation(selected);
    setAmount(selected ? (Math.min(availableCents, selected.grossCents - selected.allocatedCents) / 100).toFixed(2).replace(".", ",") : "");
    setError(null);
    setErrorField(null);
    setRefreshRequired(false);
    setUnavailable(false);
  };
  useEffect(() => { if (!initialDocument && obligation && !candidates.some(item => item.id === obligation.id)) setObligation(null); }, [candidates, obligation, initialDocument]);
  useEffect(() => { if (!review && errorField === "amountCents") amountRef.current?.focus(); }, [errorField, review]);
  const validate = () => {
    if (refreshRequired || unavailable) return "Actualiza los saldos antes de continuar.";
    if (!obligation) return "Selecciona un documento pendiente.";
    if (amountCents === null || amountCents <= 0) return "Indica un importe válido con un máximo de dos decimales.";
    if (amountCents > maximumCents) return `El importe no puede superar ${formatMoney(maximumCents / 100)}.`;
    return null;
  };
  const refreshBalances = async () => {
    if (!obligation || saving) return;
    setSaving(true);
    try {
      const [movements, documents] = await Promise.all([
        api.movements({ page: 1, limit: 1, movementId: movement.id }),
        api.obligations({ page: 1, limit: 1, projectId: obligation.projectId, obligationId: obligation.id }),
      ]);
      const updatedMovement = movements.items.find(item => item.id === movement.id);
      const updatedDocument = documents.items.find(item => item.id === obligation.id);
      const available = updatedMovement ? updatedMovement.amountCents - updatedMovement.allocatedCents : 0;
      const outstanding = updatedDocument ? updatedDocument.grossCents - updatedDocument.allocatedCents : 0;
      if (!updatedMovement || updatedMovement.status !== "confirmed" || available <= 0 ||
        !updatedDocument || updatedDocument.status === "voided" || outstanding <= 0) {
        setUnavailable(true);
        setRefreshRequired(false);
        setError("El movimiento o el documento ya no tienen saldo disponible para conciliar.");
        return;
      }
      setFreshMovement(updatedMovement);
      setObligation(updatedDocument);
      setRefreshedDocument(updatedDocument);
      setAmount((Math.min(amountCents ?? Infinity, available, outstanding) / 100).toFixed(2).replace(".", ","));
      setError(null);
      setErrorField(null);
      setRefreshRequired(false);
      setReview(false);
    } catch (cause) {
      setError((cause as Error).message || "No se pudieron actualizar los saldos.");
    } finally { setSaving(false); }
  };
  const continueToReview = (event: FormEvent) => { event.preventDefault(); const issue = validate(); setError(issue); setErrorField(issue && obligation ? "amountCents" : null); if (!issue) setReview(true); };
  const save = async () => {
    const issue = validate(); if (issue || !obligation || amountCents === null) { setError(issue); setReview(false); return; }
    setSaving(true); setError(null); setErrorField(null);
    try {
      const input = { movementId: movement.id, obligationId: obligation.id, amountCents, idempotencyKey };
      if (needsPosting) await api.postAndAllocate({ ...input, expectedRevision: obligation.revision });
      else await api.allocate(input);
      onCreated();
    }
    catch (cause) {
      const apiError = cause as Partial<ApiError>;
      setError(apiError.message ?? "No se pudo conciliar el movimiento.");
      if (apiError.status === 409 || apiError.status === 404) setRefreshRequired(true);
      if (apiError.field === "amountCents") { setErrorField("amountCents"); setReview(false); }
    }
    finally { setSaving(false); }
  };
  const dirty = obligation !== null || amount.trim() !== "" || review;
  const requestClose = useGuardedClose(onClose, dirty, "la conciliación");
  return <Modal open onClose={saving ? undefined : requestClose} title={review ? "Confirmar conciliación" : "Conciliar movimiento"} width={640} unclosable={saving}>
    {!review ? <form onSubmit={continueToReview} className="finance-form">
      <div className="finance-form__context"><span>{isReceipt ? "Cobro de" : "Pago a"} {movement.partyName} · Disponible</span><strong>{formatMoney(availableCents / 100)}</strong></div>
      {initialDocument ? <div className="finance-form__context"><span>Documento en {projectName(initialDocument.projectId)}</span><strong>{initialDocument.sourceId}</strong></div> : <>
      <Input label="Buscar documento" value={documentSearch} onChange={event => { setDocumentSearch(event.target.value); setDocumentPage(1); }} placeholder="Referencia o contraparte" />
      <Button type="button" small variant="ghost" onClick={changeDocumentStatus}>
        {showDrafts ? "Ver documentos contabilizados" : "Buscar documentos en borrador"}
      </Button>
      {(obligations.loading || candidates.length > 0) && <Select label="Documento pendiente" value={obligation?.id ?? ""} onChange={event => selectDocument(event.target.value)} disabled={obligations.loading}>
        <option value="">Selecciona un documento</option>{candidates.map(item => <option key={item.id} value={item.id}>{item.sourceId} · {projectName(item.projectId)} · pendiente {formatMoney((item.grossCents - item.allocatedCents) / 100)}</option>)}
      </Select>}
      {obligations.data && obligations.data.pages > 1 && <nav className="private-pagination finance-pagination" aria-label="Páginas de documentos">
        <Button type="button" small variant="ghost" disabled={documentPage <= 1 || obligations.loading} onClick={() => setDocumentPage(value => value - 1)}>Anterior</Button>
        <span>Página {obligations.data.page} de {obligations.data.pages}</span>
        <Button type="button" small variant="ghost" disabled={documentPage >= obligations.data.pages || obligations.loading} onClick={() => setDocumentPage(value => value + 1)}>Siguiente</Button>
      </nav>}
      {obligations.error && <p role="alert" className="finance-form__error">{obligations.error} <Button type="button" small variant="ghost" onClick={() => void obligations.refresh()}>Reintentar</Button></p>}
      {!obligations.loading && !obligations.error && candidates.length === 0 && <>
        <div role="status">
          {deferredDocumentSearch.trim() ? <p>Ningún documento coincide con la búsqueda.</p> : showDrafts ? <p>No hay borradores compatibles para {movement.partyName}.</p> : <>
            <strong>Falta un documento {isReceipt ? "por cobrar" : "por pagar"}</strong>
            <p>Elige la obra y prepara el documento de {movement.partyName} con el importe total del soporte.</p>
          </>}
        </div>
        <Button type="button" small variant="ghost" onClick={onOpenDocuments}>Ir a Documentos de obra</Button>
      </>}</>}
      {obligation && <Input ref={amountRef} label="Importe a conciliar (€)" inputMode="decimal" value={amount} onChange={event => { setAmount(event.target.value); setError(null); setErrorField(null); }} error={errorField === "amountCents" ? error ?? undefined : undefined} />}
      {obligation && <p className="finance-form__limit">Máximo conciliable: <strong>{formatMoney(maximumCents / 100)}</strong></p>}
      {error && !errorField && <p role="alert" className="finance-form__error">{error}</p>}
      {refreshRequired && <Button type="button" loading={saving} onClick={() => void refreshBalances()}>Actualizar saldos</Button>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose}>Cancelar</Button><Button type="submit" disabled={!obligation || obligations.loading || refreshRequired || unavailable || saving}>Revisar conciliación</Button></footer>
    </form> : <div className="finance-form">
      <p className="finance-form__intro">{needsPosting ? "Comprueba el borrador. El documento quedará contabilizado de forma definitiva y Hogaria vinculará el movimiento existente." :
        "La conciliación vinculará este movimiento de caja con el documento y la obra indicados."}</p>
      <dl className="finance-review"><div><dt>Contraparte</dt><dd>{movement.partyName}</dd></div><div><dt>Movimiento</dt><dd>{movement.reference ?? movement.occurredOn}</dd></div><div><dt>Documento</dt><dd>{obligation?.sourceId}</dd></div><div><dt>Obra</dt><dd>{obligation ? projectName(obligation.projectId) : "—"}</dd></div><div><dt>Importe a conciliar</dt><dd><strong>{formatMoney((amountCents ?? 0) / 100)}</strong></dd></div>
        <div><dt>Quedará pendiente en el documento</dt><dd>{formatMoney(Math.max(0, outstandingCents - (amountCents ?? 0)) / 100)}</dd></div>
        <div><dt>Quedará sin conciliar en Caja real</dt><dd>{formatMoney(Math.max(0, availableCents - (amountCents ?? 0)) / 100)}</dd></div>
      </dl>
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={() => setReview(false)} disabled={saving}>Volver</Button>
        {refreshRequired ? <Button type="button" loading={saving} onClick={() => void refreshBalances()}>Actualizar saldos</Button> :
          <Button type="button" loading={saving} disabled={unavailable} onClick={() => void save()}>{needsPosting ? "Contabilizar y conciliar" : "Confirmar conciliación"}</Button>}
      </footer>
    </div>}
  </Modal>;
}

export function ExistingMovementPicker({ api, document, onSelect, onClose }: {
  api: FinanceApi; document: FinancialObligationDTO; onSelect: (movement: CashMovementDTO) => void; onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const movements = useResource(signal => api.movements({ page, limit: 20, partyId: document.partyId,
    direction: document.direction === "receivable" ? "inflow" : "outflow", status: "confirmed", unallocatedOnly: true }, signal), [api, document, page]);
  return <Modal open onClose={onClose} title="Vincular movimiento existente" width={640}>
    <div className="finance-form">
      <p>{document.sourceId} · {document.partyName} · Pendiente {formatMoney((document.grossCents - document.allocatedCents) / 100)}</p>
      {movements.loading ? <p role="status">Buscando en Caja real…</p> : movements.error ? <p role="alert">{movements.error} <Button small onClick={() => void movements.refresh()}>Reintentar</Button></p> :
        movements.data?.items.length ? <ul className="finance-import-rows">{movements.data.items.map(item => <li className="finance-row-actions" key={item.id}>
          <span>{item.occurredOn} · {item.reference ?? "Sin referencia"} · Disponible {formatMoney((item.amountCents - item.allocatedCents) / 100)}</span>
          <Button small onClick={() => onSelect(item)}>Elegir movimiento</Button>
        </li>)}</ul> : <p>No hay movimientos confirmados con saldo disponible para esta contraparte.</p>}
      {movements.data && movements.data.pages > 1 && <nav aria-label="Páginas de movimientos" className="private-pagination">
        <Button small disabled={page === 1 || movements.loading} onClick={() => setPage(page - 1)}>Anterior</Button>
        <span>Página {page} de {movements.data.pages}</span>
        <Button small disabled={page >= movements.data.pages || movements.loading} onClick={() => setPage(page + 1)}>Siguiente</Button>
      </nav>}
    </div>
  </Modal>;
}

export function CorrectionReasonModal({ title, description, actionLabel, onClose, onSubmit }: { title: string; description: string; actionLabel: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); const value = reason.trim();
    if (value.length < 3) { setError("Explica el motivo con al menos tres caracteres."); return; }
    setSaving(true); setError(null);
    try { await onSubmit(value); }
    catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo completar la corrección."); }
    finally { setSaving(false); }
  };
  const requestClose = useGuardedClose(onClose, reason.trim() !== "", "el motivo de la corrección");
  return <Modal open onClose={saving ? undefined : requestClose} title={title} width={560} unclosable={saving}>
    <form className="finance-form" onSubmit={submit}>
      <p className="finance-form__intro">{description}</p>
      <Textarea label="Motivo de la corrección" rows={4} minLength={3} maxLength={500} required value={reason} onChange={event => setReason(event.target.value)} autoFocus />
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose} disabled={saving}>Cancelar</Button><Button type="submit" loading={saving}>{actionLabel}</Button></footer>
    </form>
  </Modal>;
}

export function AllocationHistoryModal({ api, movement, projectName, onOpenDocument, onClose, onUpdated }: {
  api: FinanceApi; movement: CashMovementDTO; projectName: (projectId: number) => string;
  onOpenDocument: (item: CashAllocationHistoryDTO) => void; onClose: () => void; onUpdated: () => void;
}) {
  const [page, setPage] = useState(1); const history = useResource(signal => api.allocations(movement.id, page, signal), [api, movement.id, page]);
  const [selected, setSelected] = useState<CashAllocationHistoryDTO | null>(null); const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const reverse = async (event: FormEvent) => {
    event.preventDefault(); const value = reason.trim();
    if (!selected || value.length < 3) { setError("Explica el motivo con al menos tres caracteres."); return; }
    setSaving(true); setError(null);
    try { await api.reverseAllocation(selected.id, value); onUpdated(); }
    catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo revertir la conciliación."); }
    finally { setSaving(false); }
  };
  const requestClose = useGuardedClose(onClose, reason.trim() !== "", "la reversión de la conciliación");
  return <Modal open onClose={saving ? undefined : requestClose} title={selected ? "Revertir conciliación" : "Histórico de conciliaciones"} width={700} unclosable={saving}>
    {selected ? <form className="finance-form" onSubmit={reverse}>
      <p className="finance-form__intro">Se añadirá un asiento compensatorio. El registro original seguirá visible y el importe volverá a quedar pendiente de conciliación.</p>
      <dl className="finance-review"><div><dt>Documento</dt><dd>{selected.obligationSourceId}</dd></div><div><dt>Obra</dt><dd>{selected.projectName || projectName(selected.projectId)}</dd></div><div><dt>Importe</dt><dd><strong>{formatMoney(selected.amountCents / 100)}</strong></dd></div></dl>
      <Textarea label="Motivo de la reversión" rows={4} minLength={3} maxLength={500} required value={reason} onChange={event => setReason(event.target.value)} autoFocus />
      {error && <p role="alert" className="finance-form__error">{error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={() => { setSelected(null); setReason(""); setError(null); }} disabled={saving}>Volver</Button><Button type="submit" loading={saving}>Revertir conciliación</Button></footer>
    </form> : <div className="finance-form">
      <div className="finance-form__context"><span>{movement.direction === "inflow" ? "Cobro" : "Pago"} · {movement.partyName}</span><strong>{formatMoney(movement.amountCents / 100)}</strong></div>
      {history.loading ? <p className="finance-form__loading" role="status"><Spinner size={16} /> Cargando histórico…</p> : history.error
        ? <div role="alert" className="finance-form__error"><p>{history.error}</p><Button small variant="ghost" onClick={() => void history.refresh()}>Reintentar</Button></div>
        : !history.data?.items.length ? <p className="finance-form__intro">Este movimiento todavía no tiene conciliaciones.</p>
        : <div className="finance-allocation-list">{history.data.items.map(item => <article key={item.id}>
          <div>
            <strong>{item.obligationSourceId}</strong>
            <span>{item.projectName || projectName(item.projectId)} · {formatMoney(item.amountCents / 100)}</span>
            <span><time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time></span>
            {item.reversed && <small>Revertida: {item.reversalReason}</small>}
          </div>
          <div className="finance-row-actions">
            <Button small variant="ghost" aria-label={`Ver documento ${item.obligationSourceId}`} onClick={() => onOpenDocument(item)}>Ver documento</Button>
            {!item.reversed && <Button small variant="ghost" onClick={() => setSelected(item)}>Revertir</Button>}
          </div>
        </article>)}</div>}
      {history.data && history.data.pages > 1 && <div className="finance-form__pager"><Button small variant="ghost" disabled={page <= 1 || history.loading} onClick={() => setPage(value => value - 1)}>Anterior</Button><span>{page} de {history.data.pages}</span><Button small variant="ghost" disabled={page >= history.data.pages || history.loading} onClick={() => setPage(value => value + 1)}>Siguiente</Button></div>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={requestClose}>Cerrar</Button></footer>
    </div>}
  </Modal>;
}
