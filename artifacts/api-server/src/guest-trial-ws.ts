import { WebSocket as NodeWS, WebSocketServer } from "ws";
import type { IncomingMessage } from "http";
import { logger } from "./lib/logger";
import { attachGuestTrialSession } from "./guest-trial-handler";

const ipTrialTimestamps = new Map<string, number[]>();
const TRIAL_RATE_LIMIT = 3;
const TRIAL_RATE_WINDOW_MS = 60 * 60 * 1000;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const timestamps = (ipTrialTimestamps.get(ip) ?? []).filter(t => t > now - TRIAL_RATE_WINDOW_MS);
  if (timestamps.length >= TRIAL_RATE_LIMIT) return true;
  timestamps.push(now);
  ipTrialTimestamps.set(ip, timestamps);
  return false;
}

setInterval(() => {
  const cutoff = Date.now() - TRIAL_RATE_WINDOW_MS;
  for (const [ip, ts] of ipTrialTimestamps) {
    const fresh = ts.filter(t => t > cutoff);
    if (fresh.length === 0) ipTrialTimestamps.delete(ip);
    else ipTrialTimestamps.set(ip, fresh);
  }
}, 10 * 60 * 1000);

export function createGuestTrialRelay(): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  wss.on("connection", (clientWs: NodeWS, req: IncomingMessage) => {
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim()
      ?? req.socket.remoteAddress
      ?? "unknown";

    if (isRateLimited(ip)) {
      logger.warn({ ip }, "Guest trial rate limited");
      if (clientWs.readyState === NodeWS.OPEN) {
        clientWs.send(JSON.stringify({ type: "error", message: "Too many trials. Sign in for unlimited access." }));
        clientWs.close(1008, "Rate limited");
      }
      return;
    }

    logger.info({ ip }, "Guest trial voice connection");
    attachGuestTrialSession(clientWs, ip);
  });

  logger.info("Guest trial WebSocket relay created (noServer)");
  return wss;
}
