import { randomUUID } from "node:crypto";

const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

export function resolveRequestId(value: unknown, create: () => string = randomUUID): string {
  return typeof value === "string" && SAFE_REQUEST_ID.test(value) ? value : create();
}
