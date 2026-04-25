import { Router } from "express";
import jwt from "jsonwebtoken";
import { pool } from "@workspace/db";
import { getSessionSummaryCount, saveInitialLevel } from "../db";
import { logger } from "../lib/logger";
import { JWT_SECRET } from "./auth";

const router = Router();

function extractUserId(authHeader: string | undefined): number | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  try {
    const payload = jwt.verify(authHeader.slice(7), JWT_SECRET) as { userId: number };
    return payload.userId;
  } catch {
    return null;
  }
}

router.get("/onboarding-status", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const [count, levelResult] = await Promise.all([
      getSessionSummaryCount(userId),
      pool.query<{ initial_level: number | null }>(
        `SELECT initial_level FROM users WHERE id = $1`,
        [userId]
      ),
    ]);
    const hasInitialLevel = levelResult.rows[0]?.initial_level != null;
    const needsOnboarding = !hasInitialLevel && count === 0;
    logger.info({ userId, sessionCount: count, hasInitialLevel, needsOnboarding }, "Onboarding status checked");
    res.json({ needsOnboarding });
  } catch (err) {
    logger.error({ err }, "Failed to check onboarding status");
    res.status(500).json({ error: "Failed to check onboarding status" });
  }
});

router.post("/save-initial-level", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { level } = req.body as { level?: unknown };
  if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 10) {
    res.status(400).json({ error: "level must be an integer between 1 and 10" });
    return;
  }

  try {
    await saveInitialLevel(userId, level);
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "Failed to save initial level");
    res.status(500).json({ error: "Failed to save initial level" });
  }
});

export default router;
