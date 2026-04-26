import type { Request, Response, NextFunction, RequestHandler } from "express";

// Minimal security headers — set on every API response. Equivalent to a small
// subset of helmet defaults, written inline to avoid pulling a new dependency.
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // The API serves only JSON — a tight default-src none CSP is safe and blocks
  // any accidental HTML/script execution if a response is ever rendered.
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  next();
};

// Simple in-memory fixed-window rate limiter. Per IP. Resets every windowMs.
// Sufficient for a single-instance Cloud Run service; per-instance state means
// real attackers spread across requests would bypass with multiple instances,
// but with min-instances=1, max-instances=10, and session-affinity, the typical
// abuser hits one instance and is throttled.
export function rateLimit(opts: { windowMs: number; max: number; key?: (req: Request) => string }): RequestHandler {
  const { windowMs, max } = opts;
  const keyFn = opts.key ?? ((req: Request) => req.ip ?? req.socket.remoteAddress ?? "unknown");
  const buckets = new Map<string, { count: number; resetAt: number }>();

  // Periodic cleanup to keep map bounded
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of buckets) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }, Math.max(windowMs, 60_000)).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = keyFn(req);
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "Too many requests" });
      return;
    }
    bucket.count += 1;
    next();
  };
}
