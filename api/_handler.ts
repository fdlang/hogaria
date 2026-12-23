import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";

type ApiModule = {
  apiHandler: (req: IncomingMessage, res: ServerResponse, scheduleBackground?: (task: Promise<void>) => void) => Promise<void>;
  dispatchPendingAccountAccess: () => Promise<void>;
};

// Vercel's function bundler rewrites a static `import()` into `require()`.
// Constructing it at runtime preserves Node's native module loader for the
// self-contained CommonJS application bundle.
const importApplication = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<ApiModule>;
let applicationPromise: Promise<ApiModule> | null = null;

function loadApplication(): Promise<ApiModule> {
  if (!applicationPromise) {
    const root = process.cwd().replace(/\\/g, "/");
    const specifier = new URL(`file://${root}/api/_app.cjs`).href;
    applicationPromise = importApplication(specifier).catch(error => {
      applicationPromise = null;
      throw error;
    });
  }
  return applicationPromise;
}

/**
 * Loads the application lazily so configuration failures are logged and
 * returned as JSON rather than becoming an opaque Vercel invocation failure.
 */
export async function runApi(req: IncomingMessage, res: ServerResponse, scheduleBackground?: (task: Promise<void>) => void): Promise<void> {
  const suppliedRequestId = req.headers["x-request-id"];
  const requestId = typeof suppliedRequestId === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(suppliedRequestId)
    ? suppliedRequestId
    : randomUUID();
  req.headers["x-request-id"] = requestId;
  res.setHeader("X-Request-Id", requestId);
  try {
    const { apiHandler } = await loadApplication();
    await apiHandler(req, res, scheduleBackground);
  } catch (error) {
    console.error(JSON.stringify({
      event: "API_BOOTSTRAP_FAILED",
      requestId,
      errorType: error instanceof Error ? error.name : typeof error,
    }));
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({
        code: "API_STARTUP_FAILED",
        message: "El área privada no está disponible temporalmente. Inténtalo de nuevo en unos minutos.",
      }));
    }
  }
}

export async function dispatchPendingAccountAccess(): Promise<void> {
  const application = await loadApplication();
  await application.dispatchPendingAccountAccess();
}
