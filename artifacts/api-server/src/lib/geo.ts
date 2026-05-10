import { pool } from "@workspace/db";
import { logger } from "./logger";

const PRIVATE_IP_RE = /^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1$|fc00|fd)/;

export function captureSignupGeo(userId: number, ip: string | undefined): void {
  if (!ip || PRIVATE_IP_RE.test(ip)) return;

  void (async () => {
    try {
      const res = await fetch(
        `http://ip-api.com/json/${ip}?fields=status,countryCode`,
        { signal: AbortSignal.timeout(4000) }
      );
      const data = (await res.json()) as { status: string; countryCode?: string };
      if (data.status !== "success" || !data.countryCode) return;
      await pool.query(
        `UPDATE users SET signup_country = $1, signup_ip = $2 WHERE id = $3`,
        [data.countryCode, ip, userId]
      );
      logger.debug({ userId, ip, country: data.countryCode }, "Signup geo captured");
    } catch {
      logger.debug({ userId, ip }, "Geo lookup failed (non-critical)");
    }
  })();
}
