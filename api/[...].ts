import type { IncomingMessage, ServerResponse } from "node:http";
import { waitUntil } from "@vercel/functions";
import { dispatchPendingAccountAccess, runApi } from "./_handler.js";

/**
 * Vercel splat Function for every /api/* route.
 *
 * Vercel's Node file-system router uses `[...].ts` for a catch-all function
 * and exposes the captured suffix in `req.query.path` after the rewrite.
 */
export default function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const vercelRequest = req as IncomingMessage & { query?: Record<string, string | string[] | undefined> };
  const path = vercelRequest.query?.path;

  if (typeof path === "string" && path) {
    const url = new URL(req.url ?? "/", "http://localhost");
    url.pathname = `/api/${path.replace(/^\/+/, "")}`;
    req.url = `${url.pathname}${url.search}`;
  }

  const request = runApi(req, res, task => waitUntil(task));
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname.replace(/^\/api(?=\/|$)/, "") || "/";

  if (req.method === "POST" && pathname === "/auth/password-reset") {
    waitUntil(request.then(async () => {
      if (res.statusCode !== 202) return;
      try {
        await dispatchPendingAccountAccess();
      } catch (error) {
        // The durable outbox remains pending for the scheduled retry.
        console.error("ACCOUNT_ACCESS_FAST_PATH_FAILED", error);
      }
    }));
  }

  return request;
}
