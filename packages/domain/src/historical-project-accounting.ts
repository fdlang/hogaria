import { ValidationError } from "./errors/index.js";
import { historicalProjectKey } from "./workflows.js";

export function readAccountingCsvRecords(content: string): string[][] {
  const rows: string[][] = [];
  const source = content.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i <= source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === undefined) throw new Error("El CSV contiene un campo entre comillas sin cerrar.");
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === ";" || char === "\n" || char === undefined) {
      fields.push(field.trim());
      field = "";
      closed = false;
      if (char !== ";") {
        if (fields.length !== 1 || fields[0]) rows.push(fields);
        fields = [];
      }
    } else if (char === '"' && !field && !closed) {
      quoted = true;
    } else {
      if (closed || char === '"') throw new Error("El CSV contiene comillas fuera de un campo.");
      field += char;
    }
  }
  return rows;
}

export interface HistoricalProjectScope {
  sourceRow: number;
  scope: string;
  status: string;
  notes: string;
  budgetCents: number;
}

export interface HistoricalProjectPart {
  sourceRow: number;
  contract: string;
  description: string;
  category: string;
  originalBaseCents: number;
  originalTaxCents: number;
  originalTotalCents: number;
  finalTotalCents: number;
}

export interface HistoricalProjectAccountingData {
  scope?: HistoricalProjectScope;
  parts?: HistoricalProjectPart[];
}

function cents(value: string) {
  const parsed = /^(\d{1,9})(?:[.,](\d{1,24}))?$/.exec(value);
  if (!parsed) throw new ValidationError("Importe histórico inválido");
  const fraction = (parsed[2] ?? "").padEnd(3, "0");
  return Number(parsed[1]) * 100 + Number(fraction.slice(0, 2)) + (Number(fraction[2]) >= 5 ? 1 : 0);
}

function sourceRow(value: string) {
  if (!/^[1-9]\d{0,7}$/.test(value)) throw new ValidationError("Número de fila histórica inválido");
  return Number(value);
}

function description(value: string, maximum = 1000, required = true) {
  if ((required && !value) || value.length > maximum || /\u0000/u.test(value)) throw new ValidationError("Texto histórico inválido");
  return value;
}

/** Negocio. Conserva el alcance y las partidas del Excel como datos históricos.
 * Se importan por obra y no generan firmas, ingresos ni pagos. Vigente 2026-12-27. Revisar 2027-03-27. */
export function readHistoricalProjectScope(csv: string, sourceName: string): HistoricalProjectScope {
  const [columns, ...rows] = readAccountingCsvRecords(csv);
  if (columns?.[0] !== "fila_excel" || !rows.some(row => row[1] === "Obra" && row[2] === "Trabajo contratado" &&
    row[3] === "Presupuesto (€)" && row[12] === "Estado" && row[13] === "Notas"))
    throw new ValidationError("Selecciona la hoja 04_Obras.csv");
  const matches = rows.filter(row => historicalProjectKey(row[1] ?? "") === historicalProjectKey(sourceName) && /^\d+$/.test(row[0] ?? ""));
  if (matches.length !== 1) throw new ValidationError("El CSV debe contener una única ficha de la obra de origen");
  const [row = "", , scope = "", budget = "", , , , , , , , , status = "", notes = ""] = matches[0] ?? [];
  return { sourceRow: sourceRow(row), scope: description(scope), status: description(status, 100, false),
    notes: description(notes, 2000, false), budgetCents: cents(budget) };
}

export function readHistoricalProjectParts(csv: string, sourceName: string): HistoricalProjectPart[] {
  const [columns, ...rows] = readAccountingCsvRecords(csv);
  const header = rows.findIndex(row => row[1] === "Contrato" && row[2] === "Partida" && row[3] === "Sector" &&
    row[4]?.startsWith("Base imponible original") && row[5]?.includes("original") &&
    row[6] === "Total original IVA incl. (€)" && row[7] === "Total final IVA incl. (€)");
  const title = rows.slice(0, header).find(row => /^Obra .+ · presupuesto por partida$/iu.test(row[1] ?? ""))?.[1];
  if (columns?.[0] !== "fila_excel" || header < 0 || !title)
    throw new ValidationError("Selecciona una hoja de presupuesto por partida");
  if (historicalProjectKey(title.replace(/^Obra | · presupuesto por partida$/giu, "")) !== historicalProjectKey(sourceName))
    throw new ValidationError("El CSV de partidas pertenece a otra obra");
  const sourceRows = new Set<number>();
  const parts: HistoricalProjectPart[] = [];
  for (const [row = "", contract = "", concept = "", category = "", base = "", tax = "", total = "", final = ""] of rows.slice(header + 1)) {
    if (!contract && !concept) continue;
    const number = sourceRow(row);
    if (sourceRows.has(number)) throw new ValidationError("Hay partidas con número de fila repetido");
    sourceRows.add(number);
    parts.push({ sourceRow: number, contract: description(contract, 240), description: description(concept),
      category: description(category, 240, false), originalBaseCents: cents(base), originalTaxCents: cents(tax),
      originalTotalCents: cents(total), finalTotalCents: cents(final) });
  }
  if (!parts.length || parts.length > 300) throw new ValidationError("El CSV debe incluir entre 1 y 300 partidas");
  return parts;
}
