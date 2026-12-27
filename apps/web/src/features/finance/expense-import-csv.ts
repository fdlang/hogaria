import { historicalImportOriginIsValid, type ExpenseImportRow } from "@reformapro/domain";

const headers = [
  "id_origen", "fila", "referencia", "fecha", "obra", "categoria", "contraparte", "concepto",
  "ingreso_eur", "gasto_eur", "iva_soportado_eur", "iva_repercutido_eur", "base_segun_excel_eur",
  "observaciones", "contrato", "codigo", "emisor", "incidencias",
] as const;

function records(content: string): string[][] {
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

export function readExpenseCsv(content: string) {
  const [head = [], ...lines] = records(content);
  if (new Set(head).size !== head.length || !headers.every(key => head.includes(key))) {
    throw new Error("Selecciona el CSV de movimientos (01_movimientos.csv), separado por punto y coma.");
  }
  const indexes = new Map(head.map((key, index) => [key, index]));
  const rows: ExpenseImportRow[] = [];
  const sourceIssues = new Map<number, string>();
  const numbers = new Set<number>();
  const ids = new Set<string>();
  let zeroRows = 0;
  for (const [index, fields] of lines.entries()) {
    const position = index + 2;
    const value = (key: typeof headers[number]) => fields[indexes.get(key)!]!;
    if (fields.length !== head.length) throw new Error(`Hay un número de columnas inválido en el registro ${position} del CSV.`);
    const row = Number(value("fila"));
    const id = value("id_origen");
    if (!/^\d+$/.test(value("fila")) || !Number.isSafeInteger(row) || row < 1 || !id || ids.has(id) || numbers.has(row)) {
      throw new Error(`Identificador de origen vacío, inválido o duplicado en el registro ${position} del CSV.`);
    }
    ids.add(id);
    numbers.add(row);
    function cents(key: typeof headers[number]) {
      const raw = value(key);
      if (!raw) return null;
      const match = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(raw);
      if (!match) throw new Error(`Importe inválido en la fila de origen ${row} (${key}).`);
      const amount = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
      if (!Number.isSafeInteger(amount) || amount > 100_000_000_000) {
        throw new Error(`Importe fuera de rango en la fila de origen ${row} (${key}).`);
      }
      return match[1] ? -amount : amount;
    }
    const income = cents("ingreso_eur") ?? 0;
    const expense = cents("gasto_eur") ?? 0;
    const tax = cents("iva_soportado_eur");
    const salesTax = cents("iva_repercutido_eur");
    const reportedNet = cents("base_segun_excel_eur");
    if (!income && !expense) { zeroRows++; continue; }
    const date = value("fecha");
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date)) {
      throw new Error(`Fecha inválida en la fila de origen ${row}.`);
    }
    const issue = value("incidencias");
    if (issue) sourceIssues.set(row, issue);
    rows.push({ row, originId: historicalImportOriginIsValid(id, row) ? id : undefined, reference: value("referencia"), date: date || null, project: value("obra"), party: value("contraparte"),
      category: value("categoria"), description: value("concepto"), income, expense, tax, salesTax, reportedNet,
      notes: value("observaciones"), contract: value("contrato"), code: value("codigo"), issuer: value("emisor") });
  }
  if (!rows.length) throw new Error("El CSV no contiene apuntes con importe.");
  return { rows, zeroRows, purchases: null, sourceIssues };
}

export function verifyExpenseControlCsv(content: string, movements: readonly ExpenseImportRow[]) {
  const [header = [], ...lines] = records(content);
  if (header.join(";") !== "obra;apuntes;ingresos_eur;gastos_netos_eur;diferencia_eur") {
    throw new Error("Selecciona el archivo 03_control_por_obra.csv.");
  }
  const totals = new Map<string, { count: number; income: bigint; expense: bigint }>();
  for (const movement of movements) {
    const total = totals.get(movement.project) ?? { count: 0, income: 0n, expense: 0n };
    total.count++;
    total.income += BigInt(movement.income);
    total.expense += BigInt(movement.expense);
    totals.set(movement.project, total);
  }
  const cents = (raw: string) => {
    if (!/^-?\d+(?:[.,]\d{1,2})?$/.test(raw)) throw new Error("Importe inválido en el archivo de control.");
    const [units = "0", fraction = ""] = raw.replace(",", ".").split(".");
    return BigInt(units) * 100n + (raw.startsWith("-") ? -1n : 1n) * BigInt(fraction.padEnd(2, "0"));
  };
  for (const line of lines) {
    const [project = "", count = "", income = "", expense = "", difference = ""] = line;
    const calc = totals.get(project);
    if (line.length !== 5 || !calc || !/^\d+$/.test(count) || Number(count) !== calc.count || cents(income) !== calc.income ||
      cents(expense) !== calc.expense || cents(difference) !== calc.income - calc.expense) {
      throw new Error(`Los apuntes o importes de «${project || "obra sin identificar"}» no cuadran con el control.`);
    }
    totals.delete(project);
  }
  if (totals.size) throw new Error("Faltan obras del archivo de movimientos en el control.");
  return lines.length;
}
