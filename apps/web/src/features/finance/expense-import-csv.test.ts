import { describe, expect, it } from "vitest";
import { readExpenseCsv, verifyExpenseControlCsv } from "./expense-import-csv";

const head = "id_origen;fila;referencia;fecha;obra;categoria;contraparte;concepto;ingreso_eur;gasto_eur;iva_soportado_eur;iva_repercutido_eur;base_segun_excel_eur;observaciones;contrato;codigo;emisor;incidencias";
const expense = 'MOV-8;8;R-8;2026-12-01;Alcorcón;Material;Proveedor;"Compra; ""obra""\ncontinuación";;35,25;6.12;;29.13;;;;;Cotejar justificante';

describe("CSV de movimientos históricos", () => {
  it("preserva céntimos, notas de cotejo y celdas entre comillas", () => {
    const result = readExpenseCsv(`\ufeff${head}\r\n${expense}\r\n`);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ row: 8, date: "2026-12-01", income: 0, expense: 3525, tax: 612,
      reportedNet: 2913, salesTax: null, description: 'Compra; "obra"\ncontinuación' });
    expect(result.sourceIssues.get(8)).toBe("Cotejar justificante");
  });

  it("distingue entre IVA sin informar e IVA cero y conserva los abonos", () => {
    const result = readExpenseCsv(`${head}\n${expense.replace("35,25;6.12;;29.13", "-35,25;0;;")}`);
    expect(result.rows[0]).toMatchObject({ expense: -3525, tax: 0, reportedNet: null });
  });

  it("rechaza formato, duplicados, fechas inexistentes e importes ambiguos", () => {
    expect(() => readExpenseCsv("proveedor;total\nUno;12.30")).toThrow("CSV de movimientos");
    expect(() => readExpenseCsv(`${head}\n${expense}\n${expense}`)).toThrow("duplicado");
    expect(() => readExpenseCsv(`${head}\n${expense.replace("2026-12-01", "2026-02-29")}`)).toThrow("Fecha inválida");
    expect(() => readExpenseCsv(`${head}\n${expense.replace("35,25", "1.235,25")}`)).toThrow("Importe inválido");
    expect(() => readExpenseCsv(`${head}\n${expense.slice(0, expense.indexOf('""'))}`)).toThrow("sin cerrar");
  });

  it("coteja el total exacto por obra y rechaza diferencias de un céntimo", () => {
    const report = "obra;apuntes;ingresos_eur;gastos_netos_eur;diferencia_eur\nAlcorcón;1;0.00;35.25;-35.25";
    const { rows } = readExpenseCsv(`${head}\n${expense}`);
    expect(verifyExpenseControlCsv(report, rows)).toBe(1);
    expect(() => verifyExpenseControlCsv(report.replace("-35.25", "-35.24"), rows)).toThrow("no cuadran");
  });
});
