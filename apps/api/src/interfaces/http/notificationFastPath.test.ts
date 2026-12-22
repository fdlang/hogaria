import { describe, expect, it, vi } from "vitest";
import { scheduleNotificationFastPath } from "./notificationFastPath.js";

describe("notification fast path", () => {
  it("entrega la tarea al planificador sin esperar a que termine", () => {
    const pending = new Promise<void>(() => undefined);
    const flush = vi.fn(() => pending);
    const schedule = vi.fn();

    expect(scheduleNotificationFastPath({ method: "POST", pathname: "/projects/7", status: 200, flush, schedule })).toBe(true);
    expect(flush).toHaveBeenCalledOnce();
    expect(schedule).toHaveBeenCalledWith(expect.any(Promise));
  });

  it.each([
    ["GET", "/projects", 200],
    ["POST", "/projects", 422],
    ["POST", "/notifications/read-all", 200],
  ])("no programa trabajo para %s %s con estado %s", (method, pathname, status) => {
    const flush = vi.fn(async () => undefined);
    const schedule = vi.fn();
    expect(scheduleNotificationFastPath({ method, pathname, status, flush, schedule })).toBe(false);
    expect(flush).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
  });
});
