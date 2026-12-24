import type { ExpenseCategory, ExpenseSuggestion } from "@reformapro/domain";
import { eurosToCents } from "./finance-form";

const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const amountsAtEnd = /(?:^|\s)((?:\d{1,3}(?:\.\d{3})+|\d+)[,.]\d{2})\s*(?:€|EUR)?\s*$/i;
const categories: [RegExp, ExpenseCategory][] = [
  [/\b(gasoleo|gasoil|diesel|gasolina|combustible|adblue)\b/, "fuel"],
  [/\b(brocas?|taladro|radial|martillo|herramientas?|destornillador)\b/, "tools"],
  [/\b(mano de obra|honorarios|servicio de instalacion|servicio profesional)\b/, "professional_services"],
  [/\b(porte|portes|transporte|envio|mensajeria)\b/, "transport"],
  [/\b(cemento|yeso|silicona|pintura|tornillos?|azulejos?|ladrillos?|mortero|madera|tuberias?)\b/, "materials"],
];
const baseLabel = /^(?:base(?:\s+imponible)?|total base)\s*[:\s]/;
const taxLabel = /^(?:total\s+iva|cuota\s+iva|iva)\s*[:\s]/;
const totalLabel = /^(?:importe total|total a pagar|total(?:\s+factura)?)\s*[:\s]/;

export function extractExpenseSuggestion(text: string): ExpenseSuggestion {
  const rows = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const readTotal = (label: RegExp) => {
    const matches = rows.flatMap(row => {
      if (!label.test(normalize(row))) return [];
      const value = amountsAtEnd.exec(row)?.[1];
      return value ? [eurosToCents(value.includes(",") ? value.replace(/\./g, "") : value)] : [];
    });
    const unique = [...new Set(matches)];
    return unique.length === 1 ? unique[0]! : null;
  };
  const grossCents = readTotal(totalLabel);
  const lines = rows.flatMap(row => {
    const normalized = normalize(row);
    if (/^(?:total\b|importe total\b|base\b|iva\b|cuota\b|sub\s*total\b|factura\b|ticket\b|efectivo\b|tarjeta\b|cambio\b|descuento\b|pagado\b|entregado\b|a pagar\b)/.test(normalized)) return [];
    const match = amountsAtEnd.exec(row);
    if (!match || /[-−]\s*$/.test(row.slice(0, match.index + 1))) return [];
    const description = row.slice(0, match.index).trim().slice(0, 240);
    if (!/\p{L}/u.test(description)) return [];
    const raw = match[1]!;
    const cents = eurosToCents(raw.includes(",") ? raw.replace(/\./g, "") : raw);
    if (!cents) return [];
    const category = categories.find(([pattern]) => pattern.test(normalize(description)))?.[1] ?? "other";
    return [{ description, category, grossCents: cents }];
  }).slice(0, 100);
  const amountsMatch = grossCents !== null && lines.reduce((total, line) => total + line.grossCents, 0) === grossCents;
  const title = rows.find(row => /^factura(?:\s+simplificada)?\b|^ti[ck]k?et\b/i.test(row));
  const supplier = rows.slice(0, 5).find(row => /^(?:proveedor|emisor|raz[oó]n social)\s*:/i.test(row));
  return {
    supplierName: supplier?.split(":").slice(1).join(":").trim().slice(0, 160) || null,
    documentKind: title ? /^factura\b/i.test(title) && !/^factura\s+simplificada/i.test(title) ? "supplier_invoice" : "expense_receipt" : null,
    baseCents: readTotal(baseLabel), taxCents: readTotal(taxLabel), grossCents,
    lines: lines.map(line => ({ ...line, grossCents: amountsMatch ? line.grossCents : null })),
  };
}
