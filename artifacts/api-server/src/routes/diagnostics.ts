import { Router, type IRouter } from "express";
import { logger } from "../lib/logger";
import { extractUserIdFromAuthHeader } from "../lib/jwt-utils";

const router: IRouter = Router();

// Lightweight, privacy-respecting client telemetry. The frontend POSTs a
// small JSON payload after each session so we can see which hardware /
// browser combinations are failing in the wild without having to test every
// PC manually. No audio data, no transcript, no PII — just capability flags
// and the session outcome. JWT is optional; if a valid bearer is present we
// stamp the user id into the log so a single user's pattern across sessions
// can be reconstructed.
router.post("/diagnostics", (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== "object") {
    res.status(400).json({ error: "invalid_body" });
    return;
  }

  const pickStr = (k: string): string | undefined => {
    const v = body[k];
    return typeof v === "string" ? v.slice(0, 64) : undefined;
  };
  const pickNum = (k: string): number | undefined => {
    const v = body[k];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  const pickBool = (k: string): boolean | undefined => {
    const v = body[k];
    return typeof v === "boolean" ? v : undefined;
  };

  const userId = extractUserIdFromAuthHeader(req.headers.authorization);

  logger.info(
    {
      diag: {
        userId: userId ?? null,
        scenario: pickStr("scenario"),
        audioContextSampleRate: pickNum("audioContextSampleRate"),
        audioContextRequested: pickNum("audioContextRequested"),
        micSampleRate: pickNum("micSampleRate"),
        channelCount: pickNum("channelCount"),
        autoGainControl: pickBool("autoGainControl"),
        echoCancellation: pickBool("echoCancellation"),
        noiseSuppression: pickBool("noiseSuppression"),
        audioWorkletSupported: pickBool("audioWorkletSupported"),
        isIos: pickBool("isIos"),
        sessionDurationMs: pickNum("sessionDurationMs"),
        sessionCompleted: pickBool("sessionCompleted"),
        errorCount: pickNum("errorCount"),
        browserPlatform: pickStr("browserPlatform"),
        userAgent: pickStr("userAgent"),
        connectionType: pickStr("connectionType"),
        connectionDownlink: pickNum("connectionDownlink"),
        endReason: pickStr("endReason"),
      },
    },
    "client_diagnostics",
  );

  res.status(204).end();
});

export default router;
