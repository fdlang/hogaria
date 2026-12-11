import { describe, expect, it } from "vitest";
import { parseDeadLetterCommand } from "../../../scripts/notification-deadletters-command.mjs";

describe("notification dead-letter command", () => {
  it("requires provider confirmation and an attributable administrator", () => {
    expect(() => parseDeadLetterCommand(["retry", "client", "123e4567-e89b-12d3-a456-426614174000", "--confirmed-not-delivered"]))
      .toThrow("operator-id");
    expect(parseDeadLetterCommand(["retry", "account-access", "123e4567-e89b-12d3-a456-426614174000", "--confirmed-not-delivered", "--operator-id=7"]))
      .toEqual({ command: "retry", queue: "account-access", id: "123e4567-e89b-12d3-a456-426614174000", operatorId: 7 });
  });

  it("keeps listing available without a write identity", () => {
    expect(parseDeadLetterCommand([])).toEqual({ command: "list" });
    expect(parseDeadLetterCommand(["list"])).toEqual({ command: "list" });
    expect(() => parseDeadLetterCommand(["list", "unexpected"])).toThrow();
  });
});
