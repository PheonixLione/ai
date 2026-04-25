import { Router } from "express";
import jwt from "jsonwebtoken";
import { pool } from "@workspace/db";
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

router.get("/dashboard", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const [sessionsResult, topMistakesResult, recentErrorsResult, totalsResult] = await Promise.all([
      pool.query<{ id: number; summary: string; created_at: string }>(
        `SELECT id, summary, created_at FROM session_summaries
         WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
      ),
      pool.query<{ mistake_type: string; count: string }>(
        `SELECT mistake_type, COUNT(*) AS count
         FROM grammar_logs WHERE user_id = $1
         GROUP BY mistake_type ORDER BY count DESC LIMIT 10`,
        [userId]
      ),
      pool.query<{ original_text: string; corrected_text: string; mistake_type: string; created_at: string }>(
        `SELECT original_text, corrected_text, mistake_type, created_at
         FROM grammar_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
        [userId]
      ),
      pool.query<{ total_corrections: string }>(
        `SELECT COUNT(*) AS total_corrections FROM grammar_logs WHERE user_id = $1`,
        [userId]
      ),
    ]);

    const sessions = sessionsResult.rows;
    const topMistakes = topMistakesResult.rows.map((r) => ({
      mistakeType: r.mistake_type,
      count: parseInt(r.count, 10),
    }));
    const recentErrors = recentErrorsResult.rows;
    const totalCorrections = parseInt(totalsResult.rows[0]?.total_corrections ?? "0", 10);

    const recentSummary = sessions[0]?.summary ?? null;

    logger.info({ userId, sessions: sessions.length, totalCorrections }, "Dashboard data fetched");

    res.json({
      totalSessions: sessions.length,
      totalCorrections,
      sessions,
      topMistakes,
      recentErrors,
      recentSummary,
    });
  } catch (err) {
    logger.error({ err }, "Dashboard query failed");
    res.status(500).json({ error: "Failed to load dashboard" });
  }
});

export default router;
