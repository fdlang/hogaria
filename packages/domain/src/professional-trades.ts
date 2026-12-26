import { PROFESIONES_LIST } from "./constants.js";

export const MAX_PROFESSIONAL_TRADE_LENGTH = 80;

export function normalizeProfessionalTrade(value: string) {
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || name.length > MAX_PROFESSIONAL_TRADE_LENGTH || /[\p{Cc}\p{Cf}]/u.test(name) || !/\p{L}/u.test(name)) return null;
  const key = name.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
  const standard = PROFESIONES_LIST.find(trade => trade.value === key);
  return { key, name: standard?.value ?? name, standard: Boolean(standard) };
}

export function professionalTradeLabel(value: string) {
  return PROFESIONES_LIST.find(trade => trade.value === value)?.label ?? value;
}
