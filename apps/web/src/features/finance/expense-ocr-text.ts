import type { ExpenseCategory, ExpenseSuggestion } from "@reformapro/domain";
import { eurosToCents } from "./finance-form";

const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const amountsAtEnd = /(?:^|\s)((?:\d{1,3}(?:\.\d{3})+|\d+)[,.]\d{2})\s*(?:€|EUR)?\s*$/i;
const decimal = (raw: string) => eurosToCents(raw.replace(/\s/g, "").replace(/\.(?=.*[,])/g, ""));
const productCode = /^(?:[|!Ili]\s+)?(?:\d{13}|(?=[\d')]{13,14}(?:\s|$))\d{8,12}[)'][\d')]+)(?=\s|$)\s*/;
const rereadProductCode = /^(?:\d{12}|\d{8,12} \d{1,3}'\d{2,4})(?=\s|$)\s*/;
const retailer = /\bobramat\b/i;
const skipLine = /^(?:total\b|importe total\b|base\b|iva\b|cuota\b|sub\s*total\b|factura\b|ticket\b|efectivo\b|tarjeta\b|cambio\b|descuento\b|pagado\b|entregado\b|a pagar\b)/;

function splitProductAmount(row: string, nextRow: string | undefined, code: RegExp) {
  const amounts = row.replace(code, "").replace(/\s+(?:Fo|[¡!|][A-Z]?)$/i, "").trim();
  if (!amounts) return nextRow && /^\d+[,.]\d{2}$/.test(nextRow) ? decimal(nextRow) : null;
  if (/^\d+[,.]\d{2}$/.test(amounts)) return decimal(amounts);
  const multipack = /^(\d+)\s*[x×]{1,2}\s*(\d+[,.:]\d{2})\s+(\d+(?:[,.]\d{2})?)$/i.exec(amounts);
  if (!multipack) return null;
  const unit = decimal(multipack[2]!.replace(":", "."));
  const printedTotal = multipack[3]!;
  const total = /^[1-9]\d{2,}$/.test(printedTotal) ? Number(printedTotal) : decimal(printedTotal);
  return unit !== null && total !== null && Number.isSafeInteger(total) && Number(multipack[1]) * unit === total ? total : null;
}
const categories: [RegExp, ExpenseCategory][] = [
  [/\b(gasoleo|gasoil|diesel|gasolina|combustible|adblue)\b/, "fuel"],
  [/\b(brocas?|taladro|radial|martillo|herramientas?|destornillador|guantes?)\b/, "tools"],
  [/\b(mano de obra|honorarios|servicio de instalacion|servicio profesional)\b/, "professional_services"],
  [/\b(porte|portes|transporte|envio|mensajeria)\b/, "transport"],
  [/\b(cemento|yeso|silicona|pintura|spray|tornillos?|azulejos?|ladrillos?|mortero|madera|tuberias?|manguitos?|latiguillos?|alargaderas?|llave\s+(?:de\s+)?corte)\b/, "materials"],
];
const baseLabel = /^(?:base(?:\s+imponible)?|total base)\s*[:\s]/;
const taxLabel = /^(?:total\s+iva|cuota\s+iva|iva)\s*[:\s]/;
const totalLabel = /^(?:importe total|total a pagar|total(?:\s+factura)?)\s*[:\s]/;

export function extractExpenseSuggestion(text: string, verifiedObramatTotal?: number): ExpenseSuggestion {
  const rows = text.split(/\r?\n/).map(line => line.trim().replace(/^[|*]+\s*/, "").replace(/\s+[|—]+$/, "").trim()).filter(Boolean);
  const readTotal = (label: RegExp) => {
    const matches = rows.flatMap(row => {
      if (!label.test(normalize(row))) return [];
      const value = amountsAtEnd.exec(row)?.[1];
      return value ? [decimal(value)] : [];
    });
    const unique = [...new Set(matches)];
    return unique.length === 1 ? unique[0]! : null;
  };
  const merchant = rows.slice(0, 5).some(row => retailer.test(row));
  const labelledGross = readTotal(totalLabel);
  const received = readTotal(/^efectivo\s*[:\s]/);
  const change = readTotal(/^cambio\s*[:\s]/);
  let grossCents = labelledGross ?? (merchant && rows.some(row => /^total\s+\d+\s+art\b/i.test(row)) &&
    !rows.some(row => /^(?:tarjeta|visa|mastercard|bizum)\b/i.test(row)) &&
    received !== null && change !== null && received > change ? received - change : null);
  let baseCents = readTotal(baseLabel);
  let taxCents = readTotal(taxLabel);
  if (merchant && grossCents !== null && baseCents === null && taxCents === null) {
    const taxRows = rows.map(row => /^(\d{1,2}[,.]\d{2})\s*%\s*:?\s+(\d+[,.]\s*\d{2})\s*[^\d.,%+−-]*\s+(\d+[,.]\d{2})$/.exec(row));
    const parsed = taxRows.filter(match => match !== null);
    if (parsed.length === 1) {
      const [, rate, printedTax, printedBase] = parsed[0]!;
      const rateBps = decimal(rate!);
      const tax = decimal(printedTax!);
      const base = decimal(printedBase!);
      if (rateBps !== null && tax !== null && base !== null && base + tax === grossCents &&
        Math.round(base * rateBps / 10_000) === tax) {
        baseCents = base;
        taxCents = tax;
      }
    }
  }
  if (labelledGross === null && (baseCents === null || taxCents === null || baseCents + taxCents !== grossCents)) {
    grossCents = null;
  }
  if (merchant && grossCents === null && verifiedObramatTotal !== undefined) grossCents = verifiedObramatTotal;
  const lines = rows.flatMap((row, index) => {
    if (skipLine.test(normalize(row)) || productCode.test(row)) return [];
    const match = amountsAtEnd.exec(row);
    const productRow = rows[index + 1];
    const code = productRow && productCode.test(productRow) ? productCode : rereadProductCode;
    const splitProduct = merchant && productRow !== undefined &&
      (code === productCode || (verifiedObramatTotal !== undefined && code.test(productRow)));
    if (merchant && !splitProduct) return [];
    if (!splitProduct && (!match || /[-−]\s*$/.test(row.slice(0, match.index + 1)))) return [];
    const description = (splitProduct ? row.replace(/^[a-z]\s+(?=[A-ZÁÉÍÓÚ])/, "") : row.slice(0, match!.index)).trim().slice(0, 240);
    if (!/\p{L}/u.test(description)) return [];
    const cents = splitProduct ? splitProductAmount(productRow, rows[index + 2], code) : match ? decimal(match[1]!) : null;
    if (!splitProduct && !cents) return [];
    const category = categories.find(([pattern]) => pattern.test(normalize(description)))?.[1] ?? "other";
    return [{ description, category, grossCents: cents }];
  }).slice(0, 100);
  const knownTotal = lines.reduce((total, line) => total + (line.grossCents ?? 0), 0);
  const complete = lines.every(line => line.grossCents !== null);
  const amountsUsable = grossCents !== null && (complete ? knownTotal === grossCents : merchant && knownTotal < grossCents);
  const title = rows.find(row => /^factura(?:\s+simplificada)?\b|^ti[ck]k?et\b/i.test(row));
  const supplier = rows.slice(0, 5).find(row => /^(?:proveedor|emisor|raz[oó]n social)\s*:/i.test(row));
  return {
    supplierName: supplier?.split(":").slice(1).join(":").trim().slice(0, 160) || (merchant ? "OBRAMAT" : null),
    documentKind: title ? /^factura\b/i.test(title) && !/^factura\s+simplificada/i.test(title) ? "supplier_invoice" : "expense_receipt" : null,
    baseCents, taxCents, grossCents,
    lines: lines.map(line => ({ ...line, grossCents: amountsUsable ? line.grossCents : null })),
  };
}
