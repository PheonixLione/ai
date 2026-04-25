import { Router } from "express";
import jwt from "jsonwebtoken";
import { logger } from "../lib/logger";
import { saveSessionFluency, getMostRecentSessionId } from "../db";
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

function computeFluencyScore(pauseMs: number, avgWords: number, vocabRatio: number): number {
  const pauseScore = Math.max(0, Math.min(10, 10 - (pauseMs - 500) / 400));
  const wordsScore = Math.max(0, Math.min(10, (avgWords - 2) / 1.2));
  const vocabScore = Math.max(0, Math.min(10, vocabRatio * 40));

  const raw = pauseScore * 0.35 + wordsScore * 0.40 + vocabScore * 0.25;
  const clamped = Math.max(1, Math.min(10, raw));
  return Math.round(clamped * 10) / 10;
}

router.post("/sessions/fluency", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { pauseMs, avgWords, vocabRatio } = req.body as {
    pauseMs?: number;
    avgWords?: number;
    vocabRatio?: number;
  };

  if (pauseMs == null || avgWords == null || vocabRatio == null) {
    res.status(400).json({ error: "Missing required fields: pauseMs, avgWords, vocabRatio" });
    return;
  }

  try {
    const fluencyScore = computeFluencyScore(pauseMs, avgWords, vocabRatio);
    const sessionId = await getMostRecentSessionId(userId);

    if (sessionId != null) {
      await saveSessionFluency(sessionId, fluencyScore);
    }

    logger.info({ userId, sessionId, fluencyScore, pauseMs, avgWords, vocabRatio }, "Fluency score computed");
    res.json({ fluency_score: fluencyScore });
  } catch (err) {
    logger.error({ err }, "Failed to save fluency score");
    res.status(500).json({ error: "Failed to save fluency score" });
  }
});

export default router;
