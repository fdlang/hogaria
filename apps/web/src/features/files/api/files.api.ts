/** Project documents persisted in private object storage through the API. */

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient } from "@/shared/lib/api-client";
import { PRIVATE_UPLOAD_LIMIT_LABEL, formatUploadBytes, privateUploadSizeError } from "@reformapro/domain";

export interface FileDTO {
  id: number; projectId: number; uploadedBy: number;
  nombre: string; tipo: string; tamaño: number;
  sensitive: boolean;
  classification?: "publico" | "tecnico" | "contrato" | "factura" | "reservado";
  uploadedAt: string;
}

const ALLOWED_MIMES = [
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "application/pdf",
];

export class FilesApi {
  constructor(private readonly http: ApiClient) {}
  list(projectId: number): Promise<FileDTO[]> { return this.http.get(`/projects/${projectId}/files`); }

  async upload(projectId: number, file: File, sensitive: boolean, classification?: FileDTO["classification"]): Promise<FileDTO> {
    const sizeError = privateUploadSizeError(file.size);
    if (sizeError) throw new Error(sizeError);
    if (!ALLOWED_MIMES.includes(file.type)) throw new Error(`Tipo no permitido: ${file.type}`);
    const contenidoBase64 = await toBase64(file);
    try {
      return await this.http.post(`/projects/${projectId}/files`, {
        nombre: file.name, tipo: file.type, tamaño: file.size, sensitive, contenidoBase64, ...(classification ? { classification } : {}),
      });
    } catch (error) {
      if ((error as { status?: number } | null)?.status === 413) {
        throw new Error(`El servidor rechazó el envío por su tamaño. El archivo seleccionado pesa ${formatUploadBytes(file.size)} y el límite de archivo es de ${PRIVATE_UPLOAD_LIMIT_LABEL}.`);
      }
      throw error;
    }
  }

  delete(fileId: number): Promise<void> { return this.http.delete(`/files/${fileId}`); }
  download(fileId: number): Promise<Blob> { return this.http.download(`/files/${fileId}/download`); }
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer el archivo"));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") { reject(new Error("No se pudo leer el archivo")); return; }
      resolve(result.split(",", 2)[1] ?? "");
    };
    reader.readAsDataURL(file);
  });
}

export function useProjectFiles(api: FilesApi, projectId: number | null) {
  const [data, setData] = useState<FileDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const activeProject = useRef(projectId);
  activeProject.current = projectId;

  const refresh = useCallback(async () => {
    if (projectId == null) return;
    const token = ++request.current;
    setLoading(true); setError(null);
    try { const files = await api.list(projectId); if (token === request.current) setData(files); }
    catch (e) { if (token === request.current) setError((e as { message?: string }).message ?? "Error"); }
    finally { if (token === request.current) setLoading(false); }
  }, [api, projectId]);

  useEffect(() => {
    request.current++;
    setData([]); setError(null); setLoading(projectId != null);
    if (projectId != null) void refresh();
  }, [projectId, refresh]);

  const upload = useCallback(async (file: File, sensitive: boolean, classification?: FileDTO["classification"]) => {
    if (projectId == null) return;
    const targetProject = projectId;
    const created = await api.upload(targetProject, file, sensitive, classification);
    if (activeProject.current === targetProject) setData(list => [...list, created]);
    return created;
  }, [api, projectId]);

  const remove = useCallback(async (fileId: number) => {
    const targetProject = activeProject.current;
    await api.delete(fileId);
    if (activeProject.current === targetProject) setData(list => list.filter(f => f.id !== fileId));
  }, [api]);

  return { data, loading, error, refresh, upload, remove };
}
