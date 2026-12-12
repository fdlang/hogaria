import { ValidationError } from "./errors/index.js";

export interface FiscalPolicy {
  validFrom: string;
  validUntil: string | null;
  defaultVatRate: number;
  selectableVatRates: readonly number[];
  externalValidation: "gestor";
}

export const FISCAL_POLICIES: readonly FiscalPolicy[] = [{
  validFrom: "2026-09-26",
  validUntil: null,
  defaultVatRate: 21,
  selectableVatRates: [21, 10, 4, 0],
  externalValidation: "gestor",
}];

export function fiscalDateInMadrid(at: Date): string {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new ValidationError("Fecha fiscal inválida");
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function fiscalPolicyAt(at: Date): FiscalPolicy {
  const date = fiscalDateInMadrid(at);
  const policy = [...FISCAL_POLICIES].reverse().find((candidate) =>
    candidate.validFrom <= date && (!candidate.validUntil || date <= candidate.validUntil));
  if (!policy) throw new ValidationError("No hay parametros fiscales vigentes para la fecha");
  return policy;
}

export const CURRENT_FISCAL_POLICY = FISCAL_POLICIES[FISCAL_POLICIES.length - 1]!;
