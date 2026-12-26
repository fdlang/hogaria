import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui";
import type { ProjectsApi, ProjectDTO } from "@/features/projects/api/projects.api";
import type { ChangeOrderDTO } from "../api/sales.api";
import { formatMoney } from "@/shared/lib/formatters";
import { calculateEstimateLineTotals, calculateEstimateTotals, CURRENT_FISCAL_POLICY } from "@reformapro/domain";

export function ChangeOrders({ api, projectId, milestones, admin, readOnly = false, finalized = false, onChanged }: { api: ProjectsApi; projectId: number; milestones: ProjectDTO["hitos"]; admin: boolean; readOnly?: boolean; finalized?: boolean; onChanged: () => Promise<unknown> }) {
  const [items, setItems] = useState<ChangeOrderDTO[]>([]);
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [conditions, setConditions] = useState("");
  const [vat, setVat] = useState(CURRENT_FISCAL_POLICY.defaultVatRate);
  const [adjustmentType, setAdjustmentType] = useState<"addition" | "deduction">("addition");
  const [targetMilestoneId, setTargetMilestoneId] = useState("");
  const [editing, setEditing] = useState<ChangeOrderDTO | null>(null);
  const [password, setPassword] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  const activeProject = useRef(projectId);
  activeProject.current = projectId;
  const reload = async () => {
    const targetProject = projectId;
    const token = ++request.current;
    setLoading(true);
    try { const result = await api.changes(targetProject); if (activeProject.current === targetProject && token === request.current) setItems(result); }
    finally { if (activeProject.current === targetProject && token === request.current) setLoading(false); }
  };
  useEffect(() => {
    request.current++; setItems([]); setEditing(null); setSelected(null); setPassword(""); setError(""); setBusy(false);
    setDescription(""); setPrice(""); setConditions(""); setVat(CURRENT_FISCAL_POLICY.defaultVatRate); setAdjustmentType("addition"); setTargetMilestoneId("");
    void reload().catch(() => { if (activeProject.current === projectId) { setLoading(false); setError("No se pudieron cargar las órdenes de cambio"); } });
  }, [api, projectId]);
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return; const targetProject = projectId; setBusy(true); setError("");
    try { await action(); if (activeProject.current !== targetProject) return; setPassword(""); setSelected(null); await reload(); await onChanged(); }
    catch (cause) { if (activeProject.current === targetProject) setError((cause as Error).message || "No se pudo completar la acción"); }
    finally { if (activeProject.current === targetProject) setBusy(false); }
  };
  const removableMilestones = milestones.filter(item => item.kind === "contractual" && !item.completado && !item.excluded && (item.scopeAmount ?? 0) > 0 && item.vatRate !== undefined);
  const selectedMilestone = removableMilestones.find(item => String(item.id) === targetMilestoneId);
  return <section className={`sales-card project-change-orders${admin ? " project-change-orders--admin" : " project-change-orders--client"}`} aria-label="Modificaciones de obra">
    <header className="project-change-orders__header"><div><p className="eyebrow">Control de alcance</p><h2>Modificaciones de obra</h2><p>Las ampliaciones y retiradas conservan el presupuesto firmado y solo cambian el contrato vigente tras la aprobación del cliente.</p></div>
    <Button small variant="ghost" disabled={busy} onClick={() => void run(reload)}>Actualizar modificaciones</Button>
    </header>
    {error && <p className="project-change-orders__alert" role="alert">{error}</p>}
    {loading && <p role="status">Cargando órdenes de cambio…</p>}
    {finalized && <p>La obra está finalizada. El alcance queda cerrado.</p>}
    {admin && !readOnly && !finalized && <form className="project-change-orders__form" onSubmit={event => { event.preventDefault(); void run(async () => {
      if (adjustmentType === "deduction" && !selectedMilestone) throw new Error("Selecciona una partida contractual pendiente");
      const lineDescription = adjustmentType === "deduction" ? `Reducción de: ${selectedMilestone!.nombre}` : description.trim();
      const draft = { titulo: lineDescription, validezDias: 30, condicionesPago: conditions, garantia: "", notasCliente: "", notasInternas: "", scopeAdjustment: adjustmentType === "deduction" ? { type: "deduction" as const, targetMilestoneId } : { type: "addition" as const }, partidas: [{ id: crypto.randomUUID(), categoria: adjustmentType === "deduction" ? "Reducción de alcance" : "Ampliación", descripcion: lineDescription, cantidad: 1, unidad: "global", precioVentaUnitario: Number(price), costeUnitario: null, descuento: 0, iva: adjustmentType === "deduction" ? selectedMilestone!.vatRate! : vat }] };
      if (editing) await api.editChange(projectId, editing.id, draft, editing.revision); else await api.createChange(projectId, draft);
      setDescription(""); setPrice(""); setConditions(""); setEditing(null); setAdjustmentType("addition"); setTargetMilestoneId("");
    }); }}>
      <label>Tipo de modificación<select value={adjustmentType} disabled={Boolean(editing)} onChange={event => { setAdjustmentType(event.target.value as "addition" | "deduction"); setTargetMilestoneId(""); setPrice(""); }}><option value="addition">Añadir trabajo</option><option value="deduction">Reducir o retirar una partida</option></select></label>
      {adjustmentType === "deduction" ? <>
        <label>Partida pendiente que se reduce<select required value={targetMilestoneId} onChange={event => { const next = removableMilestones.find(item => String(item.id) === event.target.value); setTargetMilestoneId(event.target.value); setPrice(next ? String(next.scopeAmount) : ""); }}><option value="">Selecciona una partida</option>{removableMilestones.map(item => <option key={item.id} value={String(item.id)}>{item.nombre} · quedan {formatMoney(item.scopeAmount ?? 0)} sin IVA</option>)}</select></label>
        <label>Importe que se descuenta sin IVA (€)<input type="number" required min="0.01" max={selectedMilestone?.scopeAmount} step="0.01" value={price} onChange={event => setPrice(event.target.value)} /></label>
        {selectedMilestone && <p className="project-change-orders__alert">Máximo disponible: {formatMoney(selectedMilestone.scopeAmount ?? 0)} sin IVA. Si descuentas todo, la partida quedará retirada; si descuentas una parte, conservará el alcance restante.</p>}
      </> : <>
        <label>Alcance de la ampliación<textarea required value={description} onChange={event => setDescription(event.target.value)} /></label>
        <label>Importe sin IVA (€)<input type="number" required min="0.01" step="0.01" value={price} onChange={event => setPrice(event.target.value)} /></label>
        <label>IVA (%)<select value={vat} onChange={event => setVat(Number(event.target.value))}>{CURRENT_FISCAL_POLICY.selectableVatRates.map(value => <option key={value} value={value}>{value} %</option>)}</select></label>
      </>}
      <label>Motivo, observaciones y condiciones<textarea required value={conditions} onChange={event => setConditions(event.target.value)} /></label>
      <Button type="submit" loading={busy} disabled={adjustmentType === "deduction" && (!selectedMilestone || !Number(price))}>{editing ? "Guardar cambios del borrador" : adjustmentType === "deduction" ? "Guardar reducción como borrador" : "Guardar ampliación como borrador"}</Button>
      {editing && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setEditing(null); setDescription(""); setPrice(""); setConditions(""); setAdjustmentType("addition"); setTargetMilestoneId(""); }}>Cancelar edición</Button>}
    </form>}
    {!loading && !error && items.length === 0 && <p>No hay modificaciones publicadas.</p>}
    {items.map(item => {
      const proposal = item.propuesta ?? item.payload;
      const isDeduction = proposal?.scopeAdjustment?.type === "deduction";
      const total = proposal ? calculateEstimateTotals(proposal.partidas).totalConIva : 0;
      return <article className="project-change-order" key={item.id}>
        <p className="project-change-order__reference">{item.numero} · {isDeduction ? "retirada" : "ampliación"} · {item.estado}</p><h3>{proposal?.titulo}</h3>
        {proposal?.partidas.map(line => <p key={line.id}>{line.descripcion} · {formatMoney(calculateEstimateLineTotals(line).totalSinIva)} sin IVA · IVA {line.iva}%{line.pendingConfirmation && <strong className="estimate-pending-confirmation"> · ESTIMACIÓN PENDIENTE DE CONFIRMACIÓN</strong>}</p>)}
        <p>{proposal?.condicionesPago}</p>
        <p><strong>{isDeduction ? "Reducción del contrato" : "Ampliación"} con IVA: {isDeduction ? "−" : ""}{formatMoney(total)}</strong></p>
        {admin && !readOnly && !finalized && item.estado === "borrador" && <div className="project-change-order__actions">
          {item.payload?.partidas.length === 1 && <Button variant="ghost" disabled={busy} onClick={() => {
            const payload = item.payload!; const line = payload.partidas[0]!;
            const adjustment = payload.scopeAdjustment;
            const type = adjustment?.type ?? "addition";
            setEditing(item); setAdjustmentType(type); setTargetMilestoneId(adjustment?.type === "deduction" ? adjustment.targetMilestoneId : ""); setDescription(type === "deduction" ? "" : payload.titulo); setPrice(String(line.cantidad*line.precioVentaUnitario*(1-line.descuento/100))); setConditions(payload.condicionesPago); setVat(line.iva);
          }}>Editar borrador</Button>}
          <Button disabled={busy || editing?.id === item.id} onClick={() => void run(() => api.decideChange(projectId, item.id, "enviado", item.revision))}>Publicar para aprobación</Button>
        </div>}
        {!admin && !readOnly && item.estado === "enviado" && <div className="project-change-order__actions">
          <Button small variant="ghost" disabled={busy} onClick={() => { setSelected(item.id); setPassword(""); }}>Revisar decisión</Button>
          {selected === item.id && <div className="project-change-order__decision"><label>Confirma tu contraseña<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
            <p>Al aprobar aceptas el alcance y el importe indicado, que {isDeduction ? "se descontará del contrato vigente" : "se añadirá a tu obra"}.</p>
            {!finalized && <Button disabled={busy || !password} onClick={() => void run(() => api.decideChange(projectId, item.id, "aprobado", item.revision, password))}>{isDeduction ? "Aceptar retirada" : "Aceptar ampliación"}</Button>}
            <Button variant="ghost" disabled={busy || !password} onClick={() => void run(() => api.decideChange(projectId, item.id, "rechazado", item.revision, password))}>Rechazar</Button>
          </div>}
        </div>}
      </article>;
    })}
  </section>;
}
