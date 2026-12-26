import { unzipSync } from "fflate";
import type { ExpenseImportRow } from "@reformapro/domain";

const MiB = 1024 * 1024;
const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const xml = (root: Document | Element, tag: string) => Array.from(root.getElementsByTagNameNS(sheetNs, tag));
const combinedText = (root: Element) => xml(root, "t").map(node => node.textContent ?? "").join("");
const normalize = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function readParts(bytes: Uint8Array, names: string[]) {
  const files = unzipSync(bytes, { filter: entry => {
    if (!names.includes(entry.name)) return false;
    if (entry.originalSize > 8 * MiB) throw new Error("Una hoja supera el tamaño admitido.");
    return true;
  } });
  return (name: string) => {
    if (!Object.hasOwn(files, name)) return null;
    const text = new TextDecoder().decode(files[name]);
    if (text.includes("<!DOCTYPE")) throw new Error("El XML del Excel contiene una declaración no admitida.");
    const document = new DOMParser().parseFromString(text, "application/xml");
    if (document.getElementsByTagName("parsererror").length) throw new Error("El Excel contiene una hoja dañada.");
    return document;
  };
}

function cents(value: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,2}))?$/i.exec(value);
  if (!match) return null;
  const [, sign, units = "", fraction = "", exponent = "0"] = match;
  const digits = units + fraction;
  const cutoff = units.length + Number(exponent) + 2;
  const absolute = cutoff < 0 ? 0 : Number(digits.slice(0, cutoff).padEnd(cutoff, "0")) + (Number(digits[cutoff]) >= 5 ? 1 : 0);
  return Number.isSafeInteger(absolute) && absolute <= 100_000_000_000 ? (sign ? -absolute : absolute) : null;
}

function civilDate(value: string, date1904: boolean) {
  if (!/^\d{1,5}(?:\.\d+)?$/.test(value) || Number(value) < (date1904 ? 0 : 61)) return null;
  return new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) +
    Math.floor(Number(value)) * 86_400_000).toISOString().slice(0, 10);
}

function sheetPath(workbook: Document | null, relations: Document | null, name: string) {
  const sheet = workbook && xml(workbook, "sheet").find(item => normalize(item.getAttribute("name") ?? "") === name);
  const relationId = sheet?.getAttributeNS(relationNs, "id");
  if (!relationId) return null;
  const relation = relations && Array.from(relations.documentElement.children).find(item => item.getAttribute("Id") === relationId);
  const target = relation?.getAttribute("Target")?.replace(/^\/?xl\//, "") ?? "";
  if (!/^worksheets\/[\w.-]+\.xml$/.test(target) || relation?.getAttribute("TargetMode") === "External") {
    throw new Error("Una hoja del Excel apunta a una ubicación no admitida.");
  }
  return `xl/${target}`;
}

function rowValues(source: Element, shared: string[], columns: ReadonlySet<string>) {
  const values: Record<string, string> = {};
  for (const cell of xml(source, "c")) {
    const column = cell.getAttribute("r")?.match(/^[A-Z]+/)?.[0];
    if (!column || !columns.has(column)) continue;
    const value = xml(cell, "v")[0]?.textContent ?? "";
    values[column] = (cell.getAttribute("t") === "s" ? shared[Number(value)] ?? "" :
      cell.getAttribute("t") === "inlineStr" ? combinedText(cell) : value).trim();
  }
  return values;
}

function readPurchases(table: Document, shared: string[], date1904: boolean) {
  const columns = new Set("A B C D E F G H I J K L M N O P Q Y Z AA AB".split(" "));
  let headerFound = false;
  const lines = xml(table, "row").flatMap(source => {
    const v = rowValues(source, shared, columns);
    if (!headerFound) {
      headerFound = normalize(v.A ?? "") === "proveedor" && normalize(v.I ?? "") === "concepto / modelo" &&
        normalize(v.Q ?? "") === "total (€)";
      return [];
    }
    if (!v.A || !v.I) return [];
    return [{ row: Number(source.getAttribute("r")), party: v.A, date: civilDate(v.B ?? "", date1904),
      originalDate: v.B, project: v.C, zone: v.D, area: v.E, code: v.F, invoice: v.G, reference: v.H,
      description: v.I, size: v.J, quantity: v.K, unit: v.L, unitPrice: v.M, discount: v.N,
      base: cents(v.O ?? ""), tax: cents(v.P ?? ""), gross: cents(v.Q ?? ""),
      notes: v.Y, source: v.Z, item: v.AA, sector: v.AB }];
  });
  if (!headerFound) throw new Error("Compras detalle no contiene las columnas esperadas.");
  return lines;
}

export function readExpenseWorkbook(bytes: Uint8Array) {
  if (bytes.length > 10 * MiB) throw new Error("El Excel supera el límite de 10 MiB.");
  const workbookName = "xl/workbook.xml";
  const relationsName = "xl/_rels/workbook.xml.rels";
  const manifest = readParts(bytes, [workbookName, relationsName]);
  const workbook = manifest(workbookName);
  const relations = manifest(relationsName);
  const path = sheetPath(workbook, relations, "movimientos");
  if (!path) throw new Error("No se encontró la hoja Movimientos dentro del Excel.");
  const purchasesPath = sheetPath(workbook, relations, "compras detalle");
  const read = readParts(bytes, [path, "xl/sharedStrings.xml", ...(purchasesPath ? [purchasesPath] : [])]);
  const table = read(path);
  const strings = read("xl/sharedStrings.xml");
  const shared = strings ? xml(strings, "si").map(combinedText) : [];
  const date1904 = ["1", "true"].includes(workbook ? xml(workbook, "workbookPr")[0]?.getAttribute("date1904") ?? "" : "");
  const headings = { A: "ref. origen", B: "fecha", D: "obra", E: "categoria", F: "proveedor / cliente", G: "concepto", H: "ingreso", I: "gasto", J: "iva soportado" };
  const columns = new Set([...Object.keys(headings), "K", "M", "N", "O", "P", "Q"]);
  const rows: ExpenseImportRow[] = [];
  let headerFound = false;
  let zeroRows = 0;
  if (!table) throw new Error("La hoja Movimientos está vacía.");
  for (const source of xml(table, "row")) {
    const row = Number(source.getAttribute("r"));
    const values = rowValues(source, shared, columns);
    if (!headerFound) {
      headerFound = Object.entries(headings).every(([key, title]) =>
        normalize(values[key] ?? "").replace(/\s*\(€\)$/, "") === title);
      continue;
    }
    if (!(values.H || values.I)) continue;
    const income = cents(values.H || "0");
    const expense = cents(values.I || "0");
    const tax = values.J ? cents(values.J) : null;
    if (income === null || expense === null || (values.J && tax === null)) throw new Error(`Hay un importe inválido en Movimientos, fila ${row}.`);
    if (!income && !expense) { zeroRows++; continue; }
    rows.push({ row, reference: values.A ?? "", date: civilDate(values.B ?? "", date1904), project: values.D ?? "",
      category: values.E ?? "", party: values.F ?? "", description: values.G ?? "", income, expense, tax,
      salesTax: values.K ? cents(values.K) : null, reportedNet: values.P ? cents(values.P) : null,
      notes: values.M ?? "", contract: values.N ?? "", code: values.O ?? "", issuer: values.Q ?? "" });
  }
  if (!headerFound || !rows.length) throw new Error("La hoja Movimientos no contiene el formato esperado o no tiene apuntes con importe.");
  const purchaseTable = purchasesPath ? read(purchasesPath) : null;
  return { rows, zeroRows, purchases: purchaseTable ? readPurchases(purchaseTable, shared, date1904) : null };
}
