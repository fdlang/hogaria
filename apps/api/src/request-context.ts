import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestContext {
  actorId: number;
  ip: string;
  userAgent: string;
  requestId?: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();
