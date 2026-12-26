import { useMemo, useState } from "react";
import { PRIVATE_UPLOAD_LIMIT_LABEL } from "@reformapro/domain";
import type { FilesApi } from "@/features/files/api/files.api";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import { useResource } from "@/shared/hooks/useResource";
import { Button, Input, Modal, Select, Spinner } from "@/shared/ui";
import type { FinanceApi, FinancialAttachmentDTO, FinancialAttachmentKind, FinancialAttachmentTargetType } from "../api/finance.api";

export interface AttachmentTarget {
  targetType: FinancialAttachmentTargetType;
  targetId: string;
  label: string;
  kinds: FinancialAttachmentKind[];
}

const labels: Record<FinancialAttachmentKind, string> = {
  offer: "Oferta", purchase_order: "Pedido", supplier_invoice: "Factura de proveedor", expense_receipt: "Justificante de gasto",
};

export function FinancialAttachmentModal({ api, filesApi, project, target, onClose }: {
  api: FinanceApi; filesApi: FilesApi; project: ProjectDTO; target: AttachmentTarget; onClose: () => void;
}) {
  const links = useResource(signal => api.financialAttachments(project.id, signal), [api, project.id]);
  const files = useResource(() => filesApi.list(project.id), [filesApi, project.id]);
  const [kind, setKind] = useState<FinancialAttachmentKind>(target.kinds[0]!);
  const [fileId, setFileId] = useState(""); const [newFile, setNewFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<FinancialAttachmentDTO | null>(null); const [reason, setReason] = useState("");
  const readOnly = Boolean(project.archivedAt);
  const targetLinks = links.data?.filter(item => item.targetType === target.targetType && item.targetId === target.targetId) ?? [];
  const linkedFileIds = useMemo(() => new Set(links.data?.map(item => item.fileId) ?? []), [links.data]);
  const candidates = (files.data ?? []).filter(file => file.sensitive && (file.classification ?? "reservado") === "reservado" && !linkedFileIds.has(file.id));

  const link = async () => {
    setSaving(true); setError(null);
    try {
      const selectedId = newFile ? (await filesApi.upload(project.id, newFile, true, "reservado")).id : Number(fileId);
      if (!Number.isSafeInteger(selectedId) || selectedId < 1) throw new Error("Selecciona un archivo reservado o sube uno nuevo.");
      await api.addFinancialAttachment({ projectId: project.id, fileId: selectedId, kind, targetType: target.targetType, targetId: target.targetId });
      setFileId(""); setNewFile(null); await Promise.all([links.refresh(), files.refresh()]);
    } catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo vincular el archivo."); }
    finally { setSaving(false); }
  };
  const download = async (item: FinancialAttachmentDTO) => {
    try {
      const blob = await filesApi.download(item.fileId); const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = item.fileName; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo descargar el archivo."); }
  };
  const remove = async () => {
    if (!removing || reason.trim().length < 5) { setError("Explica el motivo de la retirada con al menos cinco caracteres."); return; }
    setSaving(true); setError(null);
    try { await api.removeFinancialAttachment(removing.id, removing.revision, reason.trim()); setRemoving(null); setReason(""); await links.refresh(); }
    catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo retirar el vínculo."); }
    finally { setSaving(false); }
  };

  return <Modal open onClose={saving ? undefined : onClose} title="Archivos del registro económico" width={680} unclosable={saving}>
    <div className="finance-form">
      <div className="finance-form__context"><span>Obra</span><strong>{project.nombre}</strong><span>Registro</span><strong>{target.label}</strong></div>
      <p className="finance-form__intro">Los archivos son privados y reservados. Al vincularlos pasan a formar parte del histórico económico y no podrán eliminarse.</p>
      {readOnly && <p className="finance-form__notice">La obra está archivada: puedes consultar, descargar o retirar vínculos existentes, pero no añadir documentos.</p>}
      {links.loading || files.loading ? <p className="finance-form__loading"><Spinner size={14} /> Cargando archivos…</p> : <>
        {targetLinks.length > 0 && <div className="finance-attachment-list">{targetLinks.map(item => <article key={item.id}>
          <div><strong>{item.fileName}</strong><small>{labels[item.kind]} · {(item.size / 1024).toLocaleString("es-ES", { maximumFractionDigits: 1 })} KB</small></div>
          {removing?.id === item.id ? <div className="finance-attachment-remove"><Input label="Motivo de retirada" value={reason} maxLength={500} onChange={event => setReason(event.target.value)} /><Button small variant="ghost" onClick={() => { setRemoving(null); setReason(""); }}>Cancelar</Button><Button small onClick={() => void remove()}>Confirmar</Button></div> : <div className="finance-row-actions"><Button small variant="ghost" onClick={() => void download(item)}>Descargar</Button><Button small variant="ghost" onClick={() => setRemoving(item)}>Retirar vínculo</Button></div>}
        </article>)}</div>}
        <Select label="Tipo de documento" value={kind} onChange={event => setKind(event.target.value as FinancialAttachmentKind)} disabled={readOnly}>{target.kinds.map(value => <option key={value} value={value}>{labels[value]}</option>)}</Select>
        <Select label="Archivo reservado existente" value={fileId} onChange={event => { setFileId(event.target.value); setNewFile(null); }} disabled={readOnly || Boolean(newFile)}><option value="">Selecciona un archivo</option>{candidates.map(file => <option key={file.id} value={file.id}>{file.nombre}</option>)}</Select>
        <label className="finance-file-picker"><span>O subir un archivo nuevo (PDF o imagen, máximo {PRIVATE_UPLOAD_LIMIT_LABEL})</span><input type="file" disabled={readOnly} accept="application/pdf,image/jpeg,image/png,image/webp,image/gif" onChange={event => { setNewFile(event.target.files?.[0] ?? null); setFileId(""); }} /></label>
      </>}
      {(links.error || files.error || error) && <p role="alert" className="finance-form__error">{error ?? links.error ?? files.error}</p>}
      <footer className="finance-form__actions"><Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cerrar</Button><Button type="button" loading={saving} disabled={readOnly || links.loading || files.loading || (!fileId && !newFile)} onClick={() => void link()}>Vincular archivo</Button></footer>
    </div>
  </Modal>;
}
