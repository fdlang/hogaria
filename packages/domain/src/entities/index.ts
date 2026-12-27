import { Email, Money, Percentage } from "../value-objects/index.js";
import type { HistoricalProjectAccountingData } from "../historical-project-accounting.js";
import type { FiscalSnapshot } from "../financial.js";

export type UserRole = "admin" | "cliente" | "profesional";
export type UserAccountStatus = "pending_activation" | "active" | "archived";
export type Profesion = "albanil" | "electricista" | "fontanero" | "pintor" | "carpintero" | "reformista";
export interface User { id: number; email: Email; nombre: string; rol: UserRole; profesion?: Profesion; telefono?: string; activo: boolean; accountStatus?: UserAccountStatus; sessionVersion?: number; createdAt: Date; }

export type ProjectStatus = "planificacion" | "en_curso" | "pausado" | "finalizado";
export interface ProjectProfessional { userId: number; profesion?: Profesion; }
export interface ProfessionalProfile { id: number; nombre: string; profesion: string; email: string | null; telefono: string | null; createdAt: Date; }
export interface ProjectProfessionalProfile { profileId: number; nombre: string; profesion: string; }
export type ProjectMilestoneKind = "manual" | "contractual";
export interface ProjectMilestoneSource {
  type: "estimate" | "change_order";
  id: number;
  version?: number;
  lineId: string;
}
export interface ProjectMilestone {
  id: string;
  nombre: string;
  completado: boolean;
  fecha: Date;
  kind?: ProjectMilestoneKind;
  source?: ProjectMilestoneSource;
  /** Internal weight for contractual progress. Never expose it to clients or professionals. */
  weightCents?: number;
  vatRate?: number;
  excludedAt?: Date;
  excludedByChangeOrderId?: number;
}
export interface Project { id: number; revision?: number; estimateId: number | null; historicalImportKey?: string; historicalAccounting?: HistoricalProjectAccountingData; nombre: string; descripcion: string; clienteId: number | null; direccion: string; tipo: string; estado: ProjectStatus; progreso: Percentage; legacyProgressFloor?: number | null; presupuesto: Money; fiscalSnapshots?: FiscalSnapshot[]; fechaInicio: Date | null; fechaFinPrevista: Date | null; profesionalesAsignados: ProjectProfessional[]; fichasProfesionalesAsignadas?: ProjectProfessionalProfile[]; hitos: ProjectMilestone[]; archivedAt?: Date | null; archiveReason?: string | null; createdAt: Date; }

export type OpportunityStatus = "nueva" | "contactada" | "visita_agendada" | "en_estudio" | "ganada" | "descartada";
export interface Opportunity { id: number; clienteId: number | null; nombre: string; email: string | null; telefono: string | null; direccion: string; tipo: string; descripcion: string; estado: OpportunityStatus; fechaVisita: Date | null; notasInternas: string; createdAt: Date; updatedAt: Date; }

export type EstimateStatus = "borrador" | "en_revision" | "enviado" | "firmado" | "aceptado" | "rechazado" | "caducado" | "sustituido" | "anulado";
export type ChangeOrderStatus = "borrador" | "enviado" | "aprobado" | "rechazado";
export interface EstimateLine { id: string; categoria: string; descripcion: string; cantidad: number; unidad: string; precioVentaUnitario: number; costeUnitario: number | null; descuento: number; iva: number; notaCliente?: string; notaInterna?: string; pendingConfirmation?: boolean; catalogItemId?: number; catalogReference?: string; catalogPriceVersion?: number; catalogBasePrice?: number; priceOverrideReason?: string; roundingVersion?: 2; }
export type ScopeAdjustment =
  | { type: "addition" }
  | { type: "deduction"; targetMilestoneId: string };
export interface EstimateDraft { titulo: string; referencia?: string; validezDias: number; condicionesPago: string; garantia: string; notasCliente: string; notasInternas: string; partidas: EstimateLine[]; scopeAdjustment?: ScopeAdjustment; }
export interface Estimate { id: number; oportunidadId: number; clienteId: number; numero: string; titulo: string; estado: EstimateStatus; versionActual: number; borrador: EstimateDraft; motivoRechazo: string | null; motivoAnulacion?: string | null; createdAt: Date; updatedAt: Date; }
export interface EstimateVersion { id: number; estimateId: number; version: number; snapshot: EstimateDraft; enviadoAt: Date | null; firmadoAt: Date | null; firma: Record<string, unknown> | null; createdAt: Date; }
export interface ChangeOrder { id: number; revision: number; projectId: number; numero: string; estado: ChangeOrderStatus; payload: EstimateDraft; aprobadoAt: Date | null; createdAt: Date; }
export interface CatalogItem {
  id: number;
  reference: string;
  category: string;
  description: string;
  unit: import("../catalog-pricing.js").CatalogMeasurementUnit;
  salePrice: number;
  vatRate: number;
  active: boolean;
  reviewStatus: import("../catalog-pricing.js").CatalogReviewStatus;
  replacementReference: string | null;
  reviewNote: string | null;
  itemType: import("../catalog-pricing.js").CatalogItemType;
  costBreakdown: import("../catalog-pricing.js").CatalogCostBreakdown;
  costComposition: import("../catalog-pricing.js").CatalogCostComposition;
  pricingMode: import("../catalog-pricing.js").CatalogPricingMode;
  tariffZone: import("../catalog-pricing.js").CatalogTariffZone;
  priceVersion: number;
  evidence: import("../catalog-pricing.js").CatalogPriceEvidence;
  searchTerms: string[];
  createdAt: Date;
  updatedAt: Date;
}
export interface AuditEntry { id: string; action: string; userId: number; userName: string; details: Record<string, unknown>; timestamp: Date; ip: string; userAgent: string; }
