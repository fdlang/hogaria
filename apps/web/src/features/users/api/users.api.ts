/**
 * Users feature — API class only.
 * Hooks live in ./hooks/useUsers.ts.
 */

import { ApiClient } from "@/shared/lib/api-client";
import { ApiContractError, isRecord } from "@/shared/lib/contracts";
import { normalizeProfessionalTrade } from "@reformapro/domain";

export interface ProfessionalProfileDTO {
  id: number; nombre: string; profesion: string; email: string | null; telefono: string | null; createdAt: string;
}
const isProfile = (value: unknown): value is ProfessionalProfileDTO => isRecord(value) &&
  Number.isSafeInteger(value.id) && typeof value.nombre === "string" && typeof value.profesion === "string" &&
  Boolean(normalizeProfessionalTrade(value.profesion)) && (value.email === null || typeof value.email === "string") &&
  (value.telefono === null || typeof value.telefono === "string") && typeof value.createdAt === "string";

export interface UserDTO {
  id: number; email: string; nombre: string;
  rol: "admin" | "cliente" | "profesional";
  profesion?: string | null; telefono?: string | null;
  activo: boolean; accountStatus?: "pending_activation" | "active" | "archived"; createdAt: string;
}

export interface CreateUserPayload {
  email: string; nombre: string;
  rol: "admin" | "cliente" | "profesional";
  profesion?: string; telefono?: string;
}

export interface ProfessionalDocumentDTO {
  id: number; professionalId: number; uploadedBy: number;
  nombre: string; tipo: string; tamano: number; uploadedAt: string;
}
export interface UserPage { items: UserDTO[]; total: number; page: number; limit: number; pages: number }

const roles: UserDTO["rol"][] = ["admin", "cliente", "profesional"];
const accountStatuses: NonNullable<UserDTO["accountStatus"]>[] = ["pending_activation", "active", "archived"];
const optionalString = (value: unknown) => value === undefined || value === null || typeof value === "string";
const isUser = (value: unknown): value is UserDTO => isRecord(value) && Number.isSafeInteger(value.id) &&
  typeof value.email === "string" && typeof value.nombre === "string" && roles.includes(value.rol as UserDTO["rol"]) &&
  optionalString(value.profesion) && optionalString(value.telefono) && typeof value.activo === "boolean" &&
  (value.accountStatus === undefined || accountStatuses.includes(value.accountStatus as NonNullable<UserDTO["accountStatus"]>)) &&
  typeof value.createdAt === "string";

export const parseUser = (value: unknown): UserDTO => {
  if (!isUser(value)) throw new ApiContractError("el usuario");
  return value;
};

export const parseUserPage = (value: unknown): UserPage => {
  if (!isRecord(value) || !Array.isArray(value.items) || value.items.some(item => !isUser(item)) ||
    !Number.isSafeInteger(value.total) || !Number.isSafeInteger(value.page) || !Number.isSafeInteger(value.limit) ||
    !Number.isSafeInteger(value.pages)) throw new ApiContractError("los usuarios paginados");
  return value as unknown as UserPage;
};

export class UsersApi {
  constructor(private readonly http: ApiClient) {}
  async listProfessionalProfiles(signal?: AbortSignal): Promise<ProfessionalProfileDTO[]> {
    const result = await this.http.get<unknown>("/professional-profiles", signal);
    if (!Array.isArray(result) || !result.every(isProfile)) throw new ApiContractError("las fichas de profesionales");
    return result;
  }
  async createProfessionalProfile(input: { nombre: string; profesion: string; email?: string; telefono?: string }): Promise<ProfessionalProfileDTO> {
    const result = await this.http.post<unknown>("/professional-profiles", input);
    if (!isProfile(result)) throw new ApiContractError("la ficha del profesional");
    return result;
  }
  async list(role?: UserDTO["rol"], signal?: AbortSignal): Promise<UserDTO[]> {
    const first = await this.page({ page: 1, limit: 100, role }, signal);
    if (first.pages > 5) throw new Error("Hay demasiados usuarios para este selector. Acota la búsqueda.");
    const remaining = await Promise.all(Array.from({ length: Math.max(0, first.pages - 1) }, (_, index) => this.page({ page: index + 2, limit: 100, role }, signal)));
    return [first, ...remaining].flatMap(result => result.items);
  }
  async page(query: { page: number; limit?: number; search?: string; role?: UserDTO["rol"] | "all"; status?: string }, signal?: AbortSignal): Promise<UserPage> {
    const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit ?? 20) });
    if (query.search) params.set("search", query.search);
    if (query.role && query.role !== "all") params.set("role", query.role);
    if (query.status) params.set("status", query.status);
    return parseUserPage(await this.http.get<unknown>(`/users?${params}`, signal));
  }
  async create(payload: CreateUserPayload): Promise<{ user: UserDTO; invitationSent: boolean }> {
    const value = await this.http.post<unknown>("/users", payload);
    if (!isRecord(value) || typeof value.invitationSent !== "boolean") throw new ApiContractError("el alta de usuario");
    return { user: parseUser(value.user), invitationSent: value.invitationSent };
  }
  async update(id: number, changes: Partial<UserDTO>): Promise<UserDTO> { return parseUser(await this.http.patch<unknown>(`/users/${id}`, changes)); }
  delete(id: number): Promise<void> { return this.http.delete(`/users/${id}`); }
  reactivate(id: number): Promise<{ sent: boolean; status: "sent" | "queued" | "existing_or_in_progress"; expiresAt?: string; email: string }> { return this.http.post(`/users/${id}/reactivate`, {}); }
  resetAccess(id: number): Promise<{ sent: boolean; status: "sent" | "queued" | "existing_or_in_progress"; expiresAt?: string; email: string }> { return this.http.post(`/users/${id}/reset-access`, {}); }
  requestPasswordReset(email: string): Promise<{ accepted: true; message: string }> { return this.http.post("/auth/password-reset", { email }); }
  activateAccount(token: string, password: string): Promise<void> { return this.http.post("/auth/activate", { token, password }); }
  listProfessionalDocuments(id: number): Promise<ProfessionalDocumentDTO[]> { return this.http.get(`/professionals/${id}/documents`); }
  async uploadProfessionalDocument(id: number, file: File): Promise<ProfessionalDocumentDTO> {
    if (file.size > 3 * 1024 * 1024) throw new Error("El archivo supera el límite de 3 MB");
    if (!["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"].includes(file.type)) throw new Error("Solo se admiten PDF e imágenes");
    return this.http.post(`/professionals/${id}/documents`, { nombre: file.name, tipo: file.type, tamano: file.size, contenidoBase64: await toBase64(file) });
  }
  downloadProfessionalDocument(id: number): Promise<Blob> { return this.http.download(`/professional-documents/${id}/download`); }
  deleteProfessionalDocument(id: number): Promise<void> { return this.http.delete(`/professional-documents/${id}`); }
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer el archivo"));
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result.split(",", 2)[1] ?? "") : reject(new Error("No se pudo leer el archivo"));
    reader.readAsDataURL(file);
  });
}
