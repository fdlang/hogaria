/**
 * ProjectDetail — unified project page (admin / cliente / profesional).
 *
 * Uses the specialised optimistic-update helpers in useProjects.ts:
 *   - useProgressUpdater   — optimistic progreso with rollback on error
 *   - useMilestoneToggler  — optimistic hito toggle with rollback on error
 *
 * The visible action set is gated by usePermissions(), so there's no
 * duplication across roles.
 */

import { useRef, useState, type FormEvent } from "react";
import { ProjectsApi, type ProjectDTO } from "../api/projects.api";
import { UsersApi } from "@/features/users/api/users.api";
import { useProject, useProgressUpdater, useMilestoneToggler } from "../hooks/useProjects";
import { useUsers } from "@/features/users/hooks/useUsers";
import { FilesApi, useProjectFiles } from "@/features/files/api/files.api";
import { usePermissions } from "@/shared/hooks/usePermissions";
import { useNotifications } from "@/shared/ui/notifications";
import { useConfirm } from "@/shared/ui/confirm";
import { Button, Input, Spinner, Badge, EmptyState, Modal } from "@/shared/ui";
import { PageHeader } from "@/shared/ui/page-header";
import { ProjectStatusBadge, ProfesionBadge } from "@/shared/ui/badges";
import { formatMoney, formatDate, formatBytes } from "@/shared/lib/formatters";
import { Profesion, professionalTradeLabel } from "@reformapro/domain";
import { ChangeOrders } from "@/features/sales/components/ChangeOrders";
import { ExclusiveAction } from "@/shared/lib/exclusive-action";
import { useResource } from "@/shared/hooks/useResource";
import type { FinanceApi } from "@/features/finance/api/finance.api";
import { HistoricalProjectAccounting } from "@/features/finance/components/HistoricalProjectAccounting";
import "./project-detail.css";

interface Props {
  apis: { projects: ProjectsApi; files: FilesApi; users: UsersApi; finance: FinanceApi };
  projectId: number;
  onBack: () => void;
}

export function ProjectDetail({ apis, projectId, onBack }: Props) {
  const project       = useProject(apis.projects, projectId);
  const updateProgress = useProgressUpdater(apis.projects, project);
  const toggleMilestone = useMilestoneToggler(apis.projects, project);
  const files          = useProjectFiles(apis.files, projectId);
  const { can, isAdmin, isCliente, isProfesional } = usePermissions();
  const professionals  = useUsers(apis.users, "profesional", isAdmin);
  const profiles = useResource(signal => isAdmin ? apis.users.listProfessionalProfiles(signal) : Promise.resolve([]), [apis.users, isAdmin]);
  const { push }       = useNotifications();
  const confirm        = useConfirm();
  const [editingProgress, setEditingProgress] = useState<number | null>(null);
  const [selectedProfessional, setSelectedProfessional] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [transitioning, setTransitioning] = useState<ProjectDTO["estado"] | null>(null);
  const projectAction = useRef(new ExclusiveAction());
  const [projectSaving, setProjectSaving] = useState(false);
  const [planningSaving, setPlanningSaving] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [archiveReason, setArchiveReason] = useState("");
  const [archiving, setArchiving] = useState(false);
  const [synchronizingMilestones, setSynchronizingMilestones] = useState(false);

  const runProjectAction = (action: () => Promise<unknown>) => projectAction.current.run(async () => {
    setProjectSaving(true);
    try { await action(); }
    finally { setProjectSaving(false); }
  });

  const handleProgressSave = async () => {
    if (editingProgress === null) return;
    try { const ran = await runProjectAction(() => updateProgress(editingProgress)); if (!ran) return; setEditingProgress(null); push("Progreso actualizado", "success"); }
    catch (e) { push((e as { message?: string }).message ?? "Error", "error"); }
  };

  const handleMilestoneToggle = async (id: string | number) => {
    try { const ran = await runProjectAction(() => toggleMilestone(id)); if (!ran) return; push("Hito actualizado", "success"); }
    catch (e) { push((e as { message?: string }).message ?? "Error", "error"); }
  };

  const handleMilestoneSynchronization = async () => {
    if (!project.data) return;
    try {
      setSynchronizingMilestones(true);
      const ran = await runProjectAction(async () => {
        const updated = await apis.projects.synchronizeMilestones(projectId, project.data!.revision ?? 0);
        project.setData(updated);
      });
      if (!ran) return;
      push("Partidas del presupuesto sincronizadas", "success");
    } catch (cause) {
      push((cause as { message?: string }).message ?? "No se pudieron sincronizar las partidas", "error");
    } finally { setSynchronizingMilestones(false); }
  };

  const handleAssignProfessional = async () => {
    if (!selectedProfessional) return;
    try {
      setAssigning(true);
      const [type, id] = selectedProfessional.split(":");
      const ran = await runProjectAction(async () => {
        const updated = type === "profile" ? await apis.projects.assignProfile(projectId, Number(id)) : await apis.projects.assign(projectId, Number(id));
        project.setData(updated);
      });
      if (!ran) return;
      setSelectedProfessional("");
      push("Profesional asignado", "success");
    } catch (e) { push((e as { message?: string }).message ?? "No se pudo asignar", "error"); }
    finally { setAssigning(false); }
  };

  const handleUnassignProfessional = async (id: number, profile = false) => {
    const ok = await confirm({ title: "Quitar del proyecto", message: profile ? "La ficha se retirará del equipo de esta obra." : "El profesional dejará de acceder a esta obra.", variant: "danger", confirmLabel: "Quitar" });
    if (!ok) return;
    try { const ran = await runProjectAction(async () => {
      const updated = profile ? await apis.projects.unassignProfile(projectId, id) : await apis.projects.unassign(projectId, id);
      project.setData(updated);
    }); if (!ran) return; push("Profesional desasignado", "success"); }
    catch (e) { push((e as { message?: string }).message ?? "No se pudo desasignar", "error"); }
  };

  const handleTransition = async (estado: ProjectDTO["estado"]) => {
    const ok = await confirm({ title: "Cambiar estado de la obra", message: `La obra pasará a ${estado.replace("_", " ")}.`, confirmLabel: "Confirmar" });
    if (!ok) return;
    try { setTransitioning(estado); const ran = await runProjectAction(async () => { await apis.projects.update(projectId, { estado, revision: project.data?.revision ?? 0 }); await project.refresh(); }); if (!ran) return; push("Estado actualizado", "success"); }
    catch (e) { push((e as { message?: string }).message ?? "No se pudo actualizar el estado", "error"); }
    finally { setTransitioning(null); }
  };

  const handlePlanningSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const milestoneName = String(form.get("milestoneName") ?? "").trim();
    const milestoneDate = String(form.get("milestoneDate") ?? "");
    if (milestoneName && !milestoneDate) {
      push("Indica la fecha del nuevo hito", "error");
      return;
    }
    const hitos = milestoneName
      ? [...(project.data?.hitos ?? []), { id: crypto.randomUUID(), nombre: milestoneName, completado: false, fecha: milestoneDate }]
      : project.data?.hitos ?? [];
    try {
      setPlanningSaving(true);
      const ran = await runProjectAction(async () => { await apis.projects.update(projectId, {
        fechaInicio: String(form.get("startDate")),
        fechaFinPrevista: String(form.get("endDate")),
        hitos,
        revision: project.data?.revision ?? 0,
      }); await project.refresh(); });
      if (!ran) return;
      formElement.reset();
      push("Planificacion guardada", "success");
    } catch (cause) {
      push((cause as { message?: string }).message ?? "No se pudo guardar la planificacion", "error");
    } finally {
      setPlanningSaving(false);
    }
  };

  const handleArchive = async () => {
    if (!project.data || archiveReason.trim().length < 10) return;
    try {
      setArchiving(true);
      const ran = await runProjectAction(async () => { await apis.projects.archive(projectId, archiveReason.trim(), project.data!.revision ?? 0); await project.refresh(); });
      if (!ran) return;
      setShowArchive(false);
      setArchiveReason("");
      push("Obra archivada. El histórico se conserva.", "success");
    } catch (cause) {
      push((cause as { message?: string }).message ?? "No se pudo archivar la obra", "error");
    } finally { setArchiving(false); }
  };

  const handleFileUpload = async (file: File, sensitive: boolean, classification?: "publico" | "tecnico" | "contrato" | "factura" | "reservado") => {
    try { await files.upload(file, sensitive, classification); push(`${file.name} subido`, "success"); }
    catch (e) { push((e as { message?: string }).message ?? "Error", "error"); }
  };

  const handleFileDelete = async (fileId: number, name: string, sensitive: boolean) => {
    const ok = await confirm({
      title: sensitive ? "⚠ Archivo sensible" : "Eliminar archivo",
      message: sensitive
        ? <>Vas a eliminar <strong>{name}</strong>, un archivo marcado como sensible. La acción quedará registrada en el audit log.</>
        : <>¿Eliminar <strong>{name}</strong>?</>,
      variant: "danger",
      confirmLabel: "Eliminar",
    });
    if (!ok) return;
    try { await files.remove(fileId); push("Archivo eliminado", "success"); }
    catch (e) { push((e as { message?: string }).message ?? "Error", "error"); }
  };

  const handleFileDownload = async (fileId: number, name: string) => {
    try {
      const blob = await apis.files.download(fileId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = name; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { push((e as { message?: string }).message ?? "No se pudo descargar el archivo", "error"); }
  };

  if (project.loading) return <div style={{ display: "flex", justifyContent: "center", padding: 60 }}><Spinner size={32} /></div>;
  if (project.error || !project.data) {
    return <div role="alert" style={{ color: "#b5483f", padding: 20 }}><p>{project.error ?? "Proyecto no encontrado"}</p><div style={{ display: "flex", gap: 8, marginTop: 12 }}><Button small onClick={() => void project.refresh()}>Reintentar</Button><Button small variant="ghost" onClick={onBack}>Volver</Button></div></div>;
  }

  const p = project.data;
  const canUpdateProgress = !p.archivedAt && can("project.update.progress",   { project: p as never });
  const canEditMilestones = !p.archivedAt && can("project.update.milestones", { project: p as never });
  const canManageProject  = !p.archivedAt && can("project.update");
  const canUploadFiles    = !p.archivedAt && can("project.read", { project: p as never });
  const hasContractualMilestones = p.hitos.some(item => item.kind === "contractual");
  const activeMilestones = p.hitos.filter(item => !item.excluded);
  const projectAssignments = p.profesionalesAsignados ?? [];
  const profileAssignments = p.fichasProfesionalesAsignadas ?? [];
  const assignableProfiles = (profiles.data ?? []).filter(item => !profileAssignments.some(assignment => assignment.profileId === item.id));
  const assignableProfessionals = (professionals.data ?? []).filter(item => item.activo && item.profesion && !projectAssignments.some(assignment => assignment.userId === item.id));
  const nextStates: Record<ProjectDTO["estado"], ProjectDTO["estado"][]> = { planificacion: ["en_curso"], en_curso: ["pausado", "finalizado"], pausado: ["en_curso", "finalizado"], finalizado: [] };
  const startReady = new Date(p.fechaFinPrevista).getTime() > new Date(p.fechaInicio).getTime() && projectAssignments.length + profileAssignments.length > 0 && p.hitos.length > 0;

  return (
    <section className="project-detail">
      <nav className="project-detail__back" style={{ marginBottom: 20 }}>
        <Button variant="ghost" small onClick={onBack}>← Volver</Button>
      </nav>

      <PageHeader
        title={p.nombre}
        subtitle={[p.direccion, p.tipo].filter(Boolean).join(" · ")}
        actions={<>
          <ProjectStatusBadge estado={p.estado} />
          {p.archivedAt && <Badge color="#71685e">ARCHIVADO</Badge>}
          {isProfesional && !p.archivedAt && p.estado === "en_curso" && (
            <a className="professional-work-link" href={`#/profesional/work?projectId=${p.id}`}>
              Registrar trabajo
            </a>
          )}
        </>}
      />
      {isAdmin && p.historical && <HistoricalProjectAccounting key={p.id} api={apis.finance} project={p} onUpdated={project.setData} />}
      {isAdmin && !p.archivedAt && <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 16 }}>
        <Button small variant="danger" disabled={projectSaving} onClick={() => setShowArchive(true)}>{p.estado === "finalizado" ? "Archivar obra" : "Cancelar y archivar obra"}</Button>
      </div>}
      {p.archivedAt && <div className="project-detail__section" role="status" style={{ marginBottom: 20, padding: 16 }}>
        <strong>Obra archivada el {formatDate(p.archivedAt)}</strong>
        {p.archiveReason && <p style={{ marginTop: 6 }}>{p.archiveReason}</p>}
      </div>}
      {isAdmin && !p.archivedAt && nextStates[p.estado].length > 0 && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 20 }}>
        {nextStates[p.estado].map(estado => <Button key={estado} small variant="ghost" loading={transitioning === estado} disabled={projectSaving || transitioning !== null || (estado === "en_curso" && p.estado === "planificacion" && !startReady) || (estado === "finalizado" && p.progreso !== 100)} onClick={() => void handleTransition(estado)}>{estado === "en_curso" ? (p.estado === "planificacion" ? "Iniciar obra" : "Reanudar obra") : estado === "pausado" ? "Pausar obra" : "Finalizar obra"}</Button>)}
        {p.estado === "planificacion" && !startReady && <p style={{ width: "100%", color: "#71685e", fontSize: 12 }}>Completa las fechas, asigna un profesional y crea al menos un hito para iniciar la obra.</p>}
        {nextStates[p.estado].includes("finalizado") && p.progreso !== 100 && <p style={{ width: "100%", color: "#71685e", fontSize: 12 }}>Completa el progreso al 100 % para finalizar la obra.</p>}
      </div>}

      <div className="project-detail-layout project-detail__layout">
        {/* ─── MAIN ──────────────────────────────────── */}
        <div className="project-detail__main">
          {isAdmin && !p.archivedAt && p.estado === "planificacion" && (
            <details className="project-detail__section project-detail__planning">
              <summary>Planificación de inicio</summary>
              <form className="project-detail__planning-form" onSubmit={handlePlanningSave}>
                <fieldset>
                  <legend>Calendario de obra</legend>
                  <Input label="Fecha de inicio" name="startDate" type="date" required defaultValue={p.fechaInicio.slice(0, 10)} />
                  <Input label="Entrega prevista" name="endDate" type="date" required defaultValue={p.fechaFinPrevista.slice(0, 10)} />
                </fieldset>
                <fieldset>
                  <legend>Nuevo hito{p.hitos.length ? " (opcional)" : ""}</legend>
                  <Input label="Nombre del hito" name="milestoneName" maxLength={300} placeholder="Ej. Demoliciones terminadas" required={p.hitos.length === 0} />
                  <Input label="Fecha del hito" name="milestoneDate" type="date" defaultValue={p.fechaFinPrevista.slice(0, 10)} required={p.hitos.length === 0} />
                </fieldset>
                <div className="project-detail__planning-actions"><Button type="submit" small loading={planningSaving} disabled={projectSaving}>Guardar planificación</Button></div>
              </form>
            </details>
          )}
          {/* Progress */}
          <section className="project-detail__section" style={{ marginBottom: 30 }}>
            <h2 style={sectionTitle}>Progreso</h2>
            <div className="project-detail__progress-card" style={{ padding: 20, background: "#fffaf4", border: "1px solid #d8c4ad", borderRadius: 10 }}>
              {editingProgress === null ? (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <strong style={{ fontSize: 28, color: "#302d29" }}>{p.progreso}%</strong>
                    {canUpdateProgress && !hasContractualMilestones && <Button small variant="ghost" onClick={() => setEditingProgress(p.progreso)}>Editar</Button>}
                  </div>
                  <div style={{ height: 8, background: "#d8c4ad", borderRadius: 4, overflow: "hidden" }}>
                    <div style={{ width: `${p.progreso}%`, height: "100%", background: "#c17248", transition: "width .3s" }} />
                  </div>
                  {hasContractualMilestones && <p style={{ marginTop: 10, fontSize: 12, color: "#71685e" }}>Calculado automáticamente según el importe sin IVA de las partidas terminadas, conservando el avance histórico cuando corresponda.</p>}
                </>
              ) : (
                <div className="project-progress-editor" style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <input type="range" aria-label="Porcentaje de progreso de la obra" min="0" max="100" value={editingProgress}
                    onChange={e => setEditingProgress(parseInt(e.target.value, 10))}
                    style={{ flex: 1 }} />
                  <strong style={{ minWidth: 50, textAlign: "right", color: "var(--copper-dark)" }}>{editingProgress}%</strong>
                  <Button small loading={projectSaving} disabled={projectSaving} onClick={handleProgressSave}>Guardar</Button>
                  <Button small variant="ghost" disabled={projectSaving} onClick={() => setEditingProgress(null)}>Cancelar</Button>
                </div>
              )}
            </div>
          </section>

          {/* Milestones */}
          <section className="project-detail__section" style={{ marginBottom: 30 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", marginBottom: 10 }}>
              <h2 style={{ ...sectionTitle, marginBottom: 0 }}>{hasContractualMilestones ? "Hitos y partidas" : "Hitos de obra"} ({activeMilestones.filter(h => h.completado).length}/{activeMilestones.length})</h2>
              {isAdmin && !p.historical && !p.archivedAt && <Button small variant="ghost" loading={synchronizingMilestones} disabled={projectSaving} onClick={() => void handleMilestoneSynchronization()}>Sincronizar presupuesto</Button>}
            </div>
            {p.hitos.length === 0
              ? <p style={{ fontSize: 12, color: "#71685e" }}>No hay hitos definidos.</p>
              : <ul className="project-milestone-list" style={{ listStyle: "none", padding: 0, display: "grid", gap: 6 }}>
                  {p.hitos.map(h => (
                    <li className="project-milestone-item" key={h.id}
                      style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, background: h.completado ? "#34d39908" : "#fffaf4", border: `1px solid ${h.completado ? "#34d399" : "#d8c4ad"}`, borderRadius: 8 }}>
                      <input type="checkbox" aria-label={`${h.completado ? "Marcar pendiente" : "Marcar completado"}: ${h.nombre}`} checked={h.completado} disabled={h.excluded || !canEditMilestones || projectSaving}
                        onChange={() => handleMilestoneToggle(h.id)}
                        style={{ cursor: canEditMilestones ? "pointer" : "not-allowed" }} />
                      <div style={{ flex: 1 }}>
                        <p style={{ fontSize: 13, color: h.excluded ? "#71685e" : h.completado ? "#34d399" : "#302d29", textDecoration: h.excluded || h.completado ? "line-through" : "none" }}>{h.nombre}</p>
                        <p style={{ fontSize: 12, color: "#71685e" }}>{h.excluded ? "Retirada del alcance por modificación aprobada" : h.kind === "contractual" ? "Partida del presupuesto" : "Hito de planificación"} · {formatDate(h.fecha.slice(0, 10))}</p>
                      </div>
                    </li>
                  ))}
                </ul>
            }
          </section>

          {/* Files */}
          <section className="project-detail__section">
            <div className="project-documents-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <h2 style={sectionTitle}>Documentos ({files.data.length})</h2>
              {canUploadFiles && <FileUploadButton onUpload={handleFileUpload} canMarkSensitive={canManageProject} />}
            </div>
            {files.loading
              ? <div style={{ display: "flex", justifyContent: "center", padding: 24 }}><Spinner /></div>
              : files.error
                ? <div role="alert" style={{ color: "#b5483f" }}><p>{files.error}</p><Button small variant="ghost" onClick={() => void files.refresh()}>Reintentar</Button></div>
              : files.data.length === 0
              ? <EmptyState icon="📄" title="Sin documentos" hint={p.archivedAt ? "No hay documentos conservados" : isAdmin ? "Sube planos, fotos, contratos o facturas" : isCliente ? "Comparte fotos o documentos generales" : "Sube fotos o documentación técnica"} />
              : <ul className="project-file-list" style={{ listStyle: "none", padding: 0, display: "grid", gap: 6 }}>
                  {files.data.map(f => (
                    <li className="project-file-item" key={f.id}
                      style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 10, background: "#fffaf4", border: "1px solid #d8c4ad", borderRadius: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <span style={{ fontSize: 18 }}>{f.tipo.startsWith("image/") ? "🖼" : f.tipo === "application/pdf" ? "📄" : "📎"}</span>
                        <button type="button" onClick={() => handleFileDownload(f.id, f.nombre)} title={`Descargar ${f.nombre}`} style={{ minWidth: 0, textAlign: "left", border: 0, padding: 0, background: "transparent", cursor: "pointer" }}>
                          <p style={{ fontSize: 13, color: "#302d29", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.nombre}</p>
                          <p style={{ fontSize: 12, color: "#71685e" }}>{formatBytes(f.tamaño)} · {formatDate(f.uploadedAt)}</p>
                        </button>
                        {f.sensitive && <Badge color="#b5483f">SENSIBLE</Badge>}
                      </div>
                      {canManageProject && <Button small variant="danger" onClick={() => handleFileDelete(f.id, f.nombre, f.sensitive)}>✕</Button>}
                    </li>
                  ))}
                </ul>
            }
          </section>
        </div>

        {/* ─── SIDEBAR ───────────────────────────────── */}
        <aside className="project-detail__sidebar">
          <div className="project-detail__aside-card" style={{ padding: 18, background: "#f8efe4", border: "1px solid #d8c4ad", borderRadius: 10, marginBottom: 14 }}>
            <h3 style={{ ...sectionTitle, marginBottom: 10 }}>Detalles</h3>
            <dl style={{ display: "grid", gap: 10, fontSize: 12 }}>
              {(isAdmin || isCliente) && p.financialSummary && <>
                <Meta k="Base imponible" v={formatMoney(p.financialSummary.baseAmount)} />
                <Meta k="IVA" v={formatMoney(p.financialSummary.vatAmount)} />
                <Meta k="Total" v={formatMoney(p.financialSummary.totalAmount)} />
              </>}
              {(isAdmin || isCliente) && !p.financialSummary && p.presupuesto !== undefined && <Meta k="Base imponible histórica" v={formatMoney(p.presupuesto)} />}
              <Meta k="Fecha inicio"      v={formatDate(p.fechaInicio.slice(0, 10))} />
              <Meta k="Entrega prevista"  v={formatDate(p.fechaFinPrevista.slice(0, 10))} />
              <Meta k="Tipo"               v={p.tipo} />
            </dl>
          </div>

          {isAdmin && (canManageProject || Boolean(p.archivedAt)) && (
            <div className="project-detail__aside-card" style={{ padding: 18, background: "#f8efe4", border: "1px solid #d8c4ad", borderRadius: 10 }}>
              <h3 style={{ ...sectionTitle, marginBottom: 10 }}>Equipo ({projectAssignments.length + profileAssignments.length})</h3>
              <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 6 }}>
                {projectAssignments.map(a => (
                  <li key={a.userId} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "#302d29" }}>
                    <ProfesionBadge profesion={a.profesion as Profesion} />
                    {canManageProject && <Button small variant="ghost" disabled={projectSaving} onClick={() => handleUnassignProfessional(a.userId)}>Quitar</Button>}
                  </li>
                ))}
              </ul>
              {profileAssignments.length > 0 && <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 6 }}>
                {profileAssignments.map(item => <li key={item.profileId} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                  <strong>{item.nombre}</strong><Badge color="#71685e">{professionalTradeLabel(item.profesion)}</Badge>
                  <Badge color="#71685e">Sin acceso</Badge>
                  {canManageProject && <Button small variant="ghost" aria-label={`Quitar a ${item.nombre}`} disabled={projectSaving}
                    onClick={() => handleUnassignProfessional(item.profileId, true)}>Quitar</Button>}
                </li>)}
              </ul>}
              {canManageProject && (
                <div style={{ display: "flex", gap: 6, marginTop: 12 }}>
                  <select aria-label="Asignar profesional" value={selectedProfessional} onChange={event => setSelectedProfessional(event.target.value)} style={{ minWidth: 0, flex: 1 }}>
                    <option value="">{professionals.loading || profiles.loading ? "Cargando profesionales…" : "Asignar profesional"}</option>
                    {assignableProfessionals.length > 0 && <optgroup label="Cuentas profesionales">{assignableProfessionals.map(item => <option key={item.id} value={`user:${item.id}`}>{item.nombre} · {item.profesion}</option>)}</optgroup>}
                    {assignableProfiles.length > 0 && <optgroup label="Fichas sin acceso">{assignableProfiles.map(item => <option key={item.id} value={`profile:${item.id}`}>{item.nombre} · {professionalTradeLabel(item.profesion)}</option>)}</optgroup>}
                  </select>
                  <Button small onClick={handleAssignProfessional} disabled={!selectedProfessional || assigning || projectSaving}>{assigning ? "…" : "Añadir"}</Button>
                </div>
              )}
              {canManageProject && profiles.error && <p role="status">No se cargaron las fichas sin acceso. <Button small variant="ghost" onClick={() => void profiles.refresh()}>Reintentar</Button></p>}
            </div>
          )}
        </aside>
      </div>
      {isAdmin && !p.historical && <HistoricalProjectAccounting key={p.id} api={apis.finance} project={p} onUpdated={project.setData} />}
      {(isAdmin || isCliente) && !p.historical && <ChangeOrders api={apis.projects} projectId={projectId} milestones={p.hitos} admin={isAdmin} readOnly={Boolean(p.archivedAt)} finalized={p.estado === "finalizado"} onChanged={project.refresh} />}
      <Modal open={showArchive} onClose={() => { if (!archiving) { setShowArchive(false); setArchiveReason(""); } }} title={p.estado === "finalizado" ? "Archivar obra" : "Cancelar y archivar obra"} width={560}>
        <p>La obra desaparecerá de las áreas operativas del cliente y los profesionales. Se conservarán presupuesto, firma, documentos, órdenes y jornadas.</p>
        <label>Motivo *<textarea rows={4} minLength={10} maxLength={1000} value={archiveReason} onChange={event => setArchiveReason(event.target.value)} placeholder="Explica el motivo del cierre administrativo" /></label>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
          <Button variant="ghost" disabled={archiving} onClick={() => { setShowArchive(false); setArchiveReason(""); }}>Volver</Button>
          <Button variant="danger" loading={archiving} disabled={projectSaving || archiveReason.trim().length < 10} onClick={() => void handleArchive()}>{p.estado === "finalizado" ? "Archivar" : "Cancelar y archivar"}</Button>
        </div>
      </Modal>
    </section>
  );
}

const sectionTitle = { fontSize: 12, fontWeight: 700, color: "var(--copper-dark)", textTransform: "uppercase" as const, letterSpacing: ".05em", marginBottom: 10 };

function Meta({ k, v }: { k: string; v: string }) {
  return (
    <div className="project-detail__meta" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 8, borderBottom: "1px solid #decdb8" }}>
      <dt style={{ color: "#71685e" }}>{k}</dt>
      <dd style={{ color: "#302d29", fontWeight: 600 }}>{v}</dd>
    </div>
  );
}

function FileUploadButton({ onUpload, canMarkSensitive }: {
  onUpload: (file: File, sensitive: boolean, classification: "publico" | "tecnico" | "contrato" | "factura" | "reservado") => Promise<void>;
  canMarkSensitive: boolean;
}) {
  const [classification, setClassification] = useState<"publico" | "tecnico" | "contrato" | "factura" | "reservado">("publico");
  const [uploading, setUploading] = useState(false);
  return (
    <div className="file-upload-controls" style={{ display: "flex", alignItems: "center", gap: 10 }}>
      {canMarkSensitive && (
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#71685e" }}>
          Tipo de documento
          <select value={classification} onChange={e => setClassification(e.target.value as typeof classification)}>
            <option value="publico">General</option><option value="tecnico">Documentación técnica</option><option value="contrato">Contrato</option><option value="factura">Factura</option><option value="reservado">Reservado</option>
          </select>
        </label>
      )}
      <label style={{ position: "relative", overflow: "hidden", cursor: uploading ? "wait" : "pointer", padding: "6px 12px", fontSize: 12, fontWeight: 600, background: "#c17248", color: "#302d29", borderRadius: 6 }}>
        {uploading ? "Subiendo…" : "+ Subir archivo"}
        <input type="file" aria-label="Seleccionar archivo para subir" disabled={uploading} style={{ position: "absolute", inset: 0, opacity: 0, cursor: uploading ? "wait" : "pointer" }}
          onChange={async e => {
            const file = e.target.files?.[0];
            if (file) {
              setUploading(true);
              try { await onUpload(file, ["contrato", "factura", "reservado"].includes(classification), classification); }
              finally { setUploading(false); }
            }
            e.target.value = "";
          }} />
      </label>
    </div>
  );
}
