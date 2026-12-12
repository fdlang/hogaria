import { describe, expect, it } from "vitest";
import { trustedClientIp } from "./trusted-client-ip.js";

describe("trustedClientIp", () => {
  it("uses Vercel's protected client header and rejects forged chains", () => {
    expect(trustedClientIp({ headers: { "x-vercel-forwarded-for": "203.0.113.8", "x-forwarded-for": "198.51.100.2" }, socket: { remoteAddress: "127.0.0.1" } }, true)).toBe("203.0.113.8");
    expect(trustedClientIp({ headers: { "x-vercel-forwarded-for": "203.0.113.8, 198.51.100.2" }, socket: { remoteAddress: "127.0.0.1" } }, true)).toBe("unknown");
  });

  it("ignores forwarding headers outside Vercel and normalizes mapped IPv4", () => {
    expect(trustedClientIp({ headers: { "x-forwarded-for": "203.0.113.8" }, socket: { remoteAddress: "::ffff:127.0.0.1" } }, false)).toBe("127.0.0.1");
    expect(trustedClientIp({ headers: {}, socket: { remoteAddress: "not-an-ip" } }, false)).toBe("unknown");
  });
});
