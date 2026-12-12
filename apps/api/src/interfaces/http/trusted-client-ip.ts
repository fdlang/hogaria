import { isIP } from "node:net";

type ClientIpRequest = {
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress: string | undefined };
};

function normalizedIp(value: string | undefined): string | null {
  if (!value) return null;
  const candidate = value.trim();
  if (candidate.includes(",")) return null;
  const unwrapped = candidate.startsWith("[") && candidate.endsWith("]") ? candidate.slice(1, -1) : candidate;
  const ipv4 = unwrapped.startsWith("::ffff:") ? unwrapped.slice(7) : unwrapped;
  return isIP(ipv4) ? ipv4 : null;
}

/** Only Vercel's protected header is trusted in production; direct Node traffic uses the socket peer. */
export function trustedClientIp(request: ClientIpRequest, vercel = process.env.VERCEL === "1"): string {
  if (vercel) {
    const header = request.headers["x-vercel-forwarded-for"];
    return normalizedIp(typeof header === "string" ? header : undefined) ?? "unknown";
  }
  return normalizedIp(request.socket.remoteAddress) ?? "unknown";
}
