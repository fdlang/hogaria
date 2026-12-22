import { describe, expect, it, vi } from "vitest";
import { consumeSessionReturnPath, rememberSessionReturnPath, SESSION_RETURN_PATH_KEY } from "./session-continuity";

const storage = (initial?: string) => {
  const values = new Map<string, string>();
  if (initial) values.set(SESSION_RETURN_PATH_KEY, initial);
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
  } as unknown as Storage;
};

describe("session continuity", () => {
  it("remembers only private application routes", () => {
    const target = storage();
    rememberSessionReturnPath(target, "#/admin/finance?project=7&tab=summary");
    rememberSessionReturnPath(target, "https://attacker.invalid");
    expect(target.setItem).toHaveBeenCalledOnce();
    expect(target.setItem).toHaveBeenCalledWith(SESSION_RETURN_PATH_KEY, "#/admin/finance?project=7&tab=summary");
  });

  it("returns only a route authorized for the authenticated role and consumes it", () => {
    const allowed = storage("#/cliente/budgets?state=sent");
    expect(consumeSessionReturnPath(allowed, "cliente")).toBe("#/cliente/budgets?state=sent");
    expect(allowed.removeItem).toHaveBeenCalledWith(SESSION_RETURN_PATH_KEY);

    const forbidden = storage("#/admin/users");
    expect(consumeSessionReturnPath(forbidden, "cliente")).toBeNull();
    expect(forbidden.removeItem).toHaveBeenCalledWith(SESSION_RETURN_PATH_KEY);
  });
});
