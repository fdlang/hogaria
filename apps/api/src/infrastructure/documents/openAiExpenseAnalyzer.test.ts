import { describe, expect, it, vi } from "vitest";
import { OpenAiExpenseAnalyzer } from "./openAiExpenseAnalyzer.js";

const proposal = { supplierName: "Proveedor ficticio", documentKind: "expense_receipt", baseCents: null, taxCents: null,
  grossCents: 320, lines: [{ description: "Broca", category: "tools", grossCents: 320 }] };
const response = (value: unknown) => Response.json({
  status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }],
});

describe("OpenAiExpenseAnalyzer", () => {
  it.each([
    ["image/jpeg", { type: "input_image", image_url: "data:image/jpeg;base64,AQI=", detail: "high" }],
    ["application/pdf", { type: "input_file", filename: "justificante.pdf", file_data: "data:application/pdf;base64,AQI=" }],
  ])("sends a single %s document as a structured, non-stored request", async (mime, document) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response(proposal));
    const analyzer = new OpenAiExpenseAnalyzer("test-key", "gpt-4.1-mini", request);
    await expect(analyzer.analyze(Uint8Array.of(1, 2), mime)).resolves.toEqual(proposal);
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(options).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer test-key" } });
    expect(JSON.parse(String(options?.body))).toMatchObject({
      store: false, input: [{ role: "user", content: [document] }],
      text: { format: { type: "json_schema", strict: true } },
    });
  });

  it("rejects refusals, incorrect amounts and unavailable responses", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "refusal" }] }] }))
      .mockResolvedValueOnce(response({ ...proposal, grossCents: 1.2 }))
      .mockResolvedValueOnce(new Response("", { status: 429 }));
    const analyzer = new OpenAiExpenseAnalyzer("test-key", "gpt-4.1-mini", request);
    const run = () => analyzer.analyze(Uint8Array.of(1), "image/png");
    await expect(run()).rejects.toMatchObject({ reason: "incomplete" });
    await expect(run()).rejects.toMatchObject({ reason: "incomplete" });
    await expect(run()).rejects.toMatchObject({ reason: "rate" });
  });

  it.each([[401, "invalid_api_key", "credentials"], [403, "missing_scope", "access"],
    [429, "credit_balance_exhausted", "quota"], [429, "api_key_spend_limit_exceeded", "quota"],
    [404, "model_not_found", "model"]] as const)("classifies HTTP %i with code %s", async (status, code, reason) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code, message: "provider detail" } }, { status }));
    await expect(new OpenAiExpenseAnalyzer("test-key", "gpt-4.1-mini", request).analyze(Uint8Array.of(1), "image/png"))
      .rejects.toMatchObject({ reason, message: `Expense analysis: ${reason}` });
  });
});
