import { Router } from "express";
import { logger } from "../lib/logger";
import { rateLimit } from "../lib/security";

const router = Router();

// Anti-spam: 5 submissions / 15 min / IP.
const feedbackLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });

// Forwards landing-page feedback to a Google Apps Script Web App that appends
// to a Sheet. Set FEEDBACK_WEBHOOK_URL in Cloud Run to enable; if unset the
// server logs the feedback (so dev never silently drops messages).
const FEEDBACK_WEBHOOK_URL = process.env.FEEDBACK_WEBHOOK_URL;

router.post("/feedback", feedbackLimiter, async (req, res) => {
  const body = req.body as { name?: unknown; email?: unknown; message?: unknown };
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  const email = typeof body.email === "string" ? body.email.trim().slice(0, 200) : "";
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";

  if (!message) {
    return res.status(400).json({ error: "Message is required" });
  }

  const payload = {
    name,
    email,
    message,
    user_agent: req.get("user-agent")?.slice(0, 500) ?? "",
    ip: req.ip ?? "",
    timestamp: new Date().toISOString(),
  };

  if (!FEEDBACK_WEBHOOK_URL) {
    logger.warn({ feedback: payload }, "[NO FEEDBACK_WEBHOOK_URL] feedback logged instead of forwarded");
    return res.json({ ok: true });
  }

  // Fire-and-forget on the network call but await so we can surface 5xx to the
  // user if the Apps Script endpoint is broken. Apps Script web apps return
  // 200 with text/plain on success; we only care that they didn't 5xx.
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    const r = await fetch(FEEDBACK_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
    clearTimeout(timer);
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      logger.error({ status: r.status, body: txt.slice(0, 200) }, "Feedback webhook failed");
      return res.status(502).json({ error: "Could not record feedback. Please try again." });
    }
    logger.info({ name, email: email ? "[present]" : "[blank]" }, "Feedback forwarded");
    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "Feedback webhook threw");
    return res.status(502).json({ error: "Could not record feedback. Please try again." });
  }
});

export default router;
