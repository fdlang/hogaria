import { useEffect, useMemo, useRef, useState } from "react";
import { UsersApi, type ProfessionalDocumentDTO, type UserDTO } from "../api/users.api";
import { ProjectsApi } from "@/features/projects/api/projects.api";
import { useUsers } from "../hooks/useUsers";
import { useProjects } from "@/features/projects/hooks/useProjects";
import { Spinner, EmptyState, Badge, Button, Modal } from "@/shared/ui";
import { PageHeader } from "@/shared/ui/page-header";
import { StatCard } from "@/shared/ui/stat-card";
import { ProfesionBadge } from "@/shared/ui/badges";
import { formatDate } from "@/shared/lib/formatters";
import { useNotifications } from "@/shared/ui/notifications";
import { useConfirm } from "@/shared/ui/confirm";
import { PROFESIONES, Profesion, professionalTradeLabel } from "@reformapro/domain";
import { useResource } from "@/shared/hooks/useResource";
import { ProfessionalProfileForm } from "./ProfessionalProfileForm";

interface Props { apis: { users: UsersApi; projects: ProjectsApi } }
const accountStatusOf = (user: UserDTO) => user.accountStatus ?? (user.activo ? "active" : "pending_activation");

export function AdminProfesionales({ apis }: Props) {
  const users = useUsers(apis.users, "profesional");
  const projects = useProjects(apis.projects);
  const profiles = useResource(signal => apis.users.listProfessionalProfiles(signal), [apis.users]);
  const [creating, setCreating] = useState(false);
  const { push } = useNotifications();
  const [documentsFor, setDocumentsFor] = useState<UserDTO | null>(null);
  const assignments = useMemo(() => {
    const map = new Map<number, number>();
    (projects.data ?? []).forEach(project => (project.profesionalesAsignados ?? []).forEach(assignment => map.set(assignment.userId, (map.get(assignment.userId) ?? 0) + 1)));
    return map;
  }, [projects.data]);
  const profileAssignments = useMemo(() => {
    const map = new Map<number, number>();
    for (const project of projects.data ?? []) {
      for (const item of project.fichasProfesionalesAsignadas ?? []) map.set(item.profileId, (map.get(item.profileId) ?? 0) + 1);
    }
    return map;
  }, [projects.data]);

  const userList = (users.data ?? []).filter(user => accountStatusOf(user) !== "archived");
  const profileList = profiles.data ?? [];
  const customTradeCounts = new Map<string, number>();
  for (const profile of profileList) {
    if (!profile.profesion || Object.hasOwn(PROFESIONES, profile.profesion)) continue;
    const label = professionalTradeLabel(profile.profesion);
    customTradeCounts.set(label, (customTradeCounts.get(label) ?? 0) + 1);
  }
  const totalAssignments = (projects.data ?? []).reduce((total, project) => total + (project.profesionalesAsignados ?? []).length + (project.fichasProfesionalesAsignadas ?? []).length, 0);

  return <section className="private-page private-professionals">
    <PageHeader title="Profesionales" subtitle={`${userList.length + profileList.length} profesionales · ${totalAssignments} asignaciones totales`}
      actions={<Button onClick={() => setCreating(true)}>Añadir profesional sin cuenta</Button>} />
    {(users.loading || projects.loading || profiles.loading) && <p role="status">Cargando el directorio y las asignaciones…</p>}
    {users.error && <p role="alert">Cuentas profesionales: {users.error} <Button small variant="ghost" onClick={() => void users.refresh()}>Reintentar cuentas</Button></p>}
    {projects.error && <p role="alert">Asignaciones: {projects.error} <Button small variant="ghost" onClick={() => void projects.refresh()}>Reintentar asignaciones</Button></p>}
    {profiles.error && <p role="alert">Fichas sin acceso: {profiles.error} <Button small variant="ghost" onClick={() => void profiles.refresh()}>Reintentar fichas</Button></p>}
    <p><a href="#/admin/work">Gestionar jornadas, partes y tarifas internas</a></p>
    <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12, marginBottom: 30 }}>
      {Object.values(PROFESIONES).map(profession => { const total = userList.filter(user => user.profesion === profession.value && user.activo).length + profileList.filter(profile => profile.profesion === profession.value).length; return <StatCard key={profession.value} label={profession.label} value={total} accent={profession.color} icon={profession.icon} />; })}
      {[...customTradeCounts].sort(([a], [b]) => a.localeCompare(b, "es")).map(([label, total]) =>
        <StatCard key={label} label={label} value={total} accent="#71685e" />)}
    </section>
    {userList.length === 0 && profileList.length === 0 && !users.loading && !users.error && !profiles.loading && !profiles.error ? <EmptyState icon="◫" title="No hay profesionales" /> : <div role="list" style={{ display: "grid", gap: 10 }}>
      {profileList.map(profile => <article key={`profile:${profile.id}`} role="listitem" className="professional-card private-stat-card">
        <div className="professional-card__heading" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <h3>{profile.nombre}</h3><Badge color="#71685e">{professionalTradeLabel(profile.profesion)}</Badge>
          <Badge color="#71685e">Sin acceso al área privada</Badge>
          <Badge color="#60a5fa">{profileAssignments.get(profile.id) ?? 0} proyectos</Badge>
        </div>
        {(profile.email || profile.telefono) && <p className="professional-card__meta">{[profile.email, profile.telefono].filter(Boolean).join(" · ")}</p>}
      </article>)}
      {userList.map(user => {
        const profession = user.profesion ? PROFESIONES[user.profesion as Profesion] : null;
        return <article key={user.id} role="listitem" className="professional-card" style={{ padding: 16, background: user.activo ? "#fffaf4" : "#f8efe4", border: "1px solid #d8c4ad", borderRadius: 10, opacity: user.activo ? 1 : 0.7 }}>
          <div className="professional-card__main" style={{ display: "flex", alignItems: "center", gap: 14 }}>
            {profession && <div aria-hidden="true" style={{ width: 42, height: 42, borderRadius: "50%", background: `${profession.color}18`, color: profession.color, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>{profession.icon}</div>}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="professional-card__heading" style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4, flexWrap: "wrap" }}>
                <h3 style={{ fontSize: 14, fontWeight: 600, color: "#302d29" }}>{user.nombre}</h3>
                {user.profesion && <ProfesionBadge profesion={user.profesion as Profesion} />}
                <Badge color="#60a5fa">{assignments.get(user.id) ?? 0} proyectos</Badge>
                {accountStatusOf(user) === "pending_activation" && <Badge color="#a85f3b">Invitación pendiente</Badge>}
              </div>
              <p className="professional-card__meta" style={{ fontSize: 12, color: "#71685e" }}>{user.email}{user.telefono && ` · ${user.telefono}`} · desde {formatDate(user.createdAt)}</p>
              <div style={{ marginTop: 10 }}><Button small variant="ghost" onClick={() => setDocumentsFor(user)}>Documentación</Button></div>
            </div>
          </div>
        </article>;
      })}
    </div>}
    <ProfessionalDocumentsModal api={apis.users} professional={documentsFor} onClose={() => setDocumentsFor(null)} />
    {creating && <ProfessionalProfileForm api={apis.users} existingTrades={profileList.map(profile => profile.profesion)}
      onClose={() => setCreating(false)} onCreated={() => {
      setCreating(false); void profiles.refresh(); push("Ficha guardada. Ya puedes asignar al profesional a una obra.", "success");
    }} />}
  </section>;
}

function ProfessionalDocumentsModal({ api, professional, onClose }: { api: UsersApi; professional: UserDTO | null; onClose: () => void }) {
  const { push } = useNotifications();
  const confirm = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const [documents, setDocuments] = useState<ProfessionalDocumentDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const activeProfessional = useRef(professional?.id ?? null);
  activeProfessional.current = professional?.id ?? null;

  useEffect(() => {
    if (!professional) { setDocuments([]); return; }
    let active = true;
    setLoading(true);
    setLoadError("");
    api.listProfessionalDocuments(professional.id)
      .then(items => { if (active) setDocuments(items); })
      .catch(error => { if (active) { const message = (error as { message?: string }).message ?? "No se pudo cargar la documentación"; setLoadError(message); push(message, "error"); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, professional, push, reloadKey]);

  const upload = async (file: File | undefined) => {
    if (!professional || !file) return;
    setUploading(true);
    const professionalId = professional.id;
    try { const created = await api.uploadProfessionalDocument(professionalId, file); if (activeProfessional.current === professionalId) { setDocuments(current => [created, ...current]); push("Documento guardado", "success"); } }
    catch (error) { push((error as { message?: string }).message ?? "No se pudo subir el documento", "error"); }
    finally { setUploading(false); if (inputRef.current) inputRef.current.value = ""; }
  };
  const download = async (document: ProfessionalDocumentDTO) => {
    try { const blob = await api.downloadProfessionalDocument(document.id); const url = URL.createObjectURL(blob); const link = window.document.createElement("a"); link.href = url; link.download = document.nombre; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
    catch (error) { push((error as { message?: string }).message ?? "No se pudo descargar el documento", "error"); }
  };
  const remove = async (document: ProfessionalDocumentDTO) => {
    if (!await confirm({ title: "Eliminar documento", message: <>¿Eliminar <strong>{document.nombre}</strong>?</>, variant: "danger", confirmLabel: "Eliminar" })) return;
    const professionalId = professional?.id ?? null;
    try { await api.deleteProfessionalDocument(document.id); if (activeProfessional.current === professionalId) { setDocuments(current => current.filter(item => item.id !== document.id)); push("Documento eliminado", "success"); } }
    catch (error) { push((error as { message?: string }).message ?? "No se pudo eliminar el documento", "error"); }
  };

  return <Modal open={professional !== null} onClose={() => { if (!uploading) onClose(); }} title={professional ? `Documentación · ${professional.nombre}` : "Documentación"} width={640}>
    <p style={{ color: "#71685e", fontSize: 13, marginBottom: 16 }}>Documentación interna del profesional. Solo es accesible para administración.</p>
    <input ref={inputRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp,image/gif" hidden onChange={event => void upload(event.target.files?.[0])} />
    <Button small loading={uploading} disabled={uploading} onClick={() => inputRef.current?.click()}>+ Subir documentación</Button>
    {loading ? <div style={{ padding: 24, textAlign: "center" }}><Spinner size={24} /></div> : loadError ? <div role="alert" style={{ padding: "24px 0", color: "#b5483f" }}><p>{loadError}</p><Button small variant="ghost" onClick={() => setReloadKey(value => value + 1)}>Reintentar</Button></div> : documents.length === 0 ? <p style={{ padding: "24px 0", color: "#71685e" }}>No hay documentos guardados.</p> : <ul style={{ listStyle: "none", padding: 0, marginTop: 18, display: "grid", gap: 8 }}>
      {documents.map(document => <li key={document.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: 10, border: "1px solid #d8c4ad", borderRadius: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}><strong style={{ display: "block", overflowWrap: "anywhere" }}>{document.nombre}</strong><span style={{ color: "#71685e", fontSize: 12 }}>{formatDate(document.uploadedAt)} · {(document.tamano / 1024).toFixed(0)} KB</span></div>
        <Button small variant="ghost" onClick={() => void download(document)}>Descargar</Button><Button small variant="danger" onClick={() => void remove(document)}>Eliminar</Button>
      </li>)}
    </ul>}
  </Modal>;
}
