import { Router } from "express";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { extractUserIdFromAuthHeader } from "../lib/jwt-utils";
import { getLatestFluencyScore, getEarliestFluencyScore, getFluencyHistory, getUserMemories, saveUserMemory, deleteUserMemory, getUserVocabulary } from "../db";

const MEMORY_KEY_ALLOWLIST = new Set([
  "name", "nickname", "age", "city", "country", "job", "hobby", "hobbies",
  "goal", "english_goal", "native_language", "interests", "family",
  "personality", "learning_style", "favourite_topics", "level",
  "education", "school", "university", "college", "major", "field_of_study",
  "year", "grade", "semester",
]);

const SUMMARIES_PAGE_LIMIT = 100;
const MEMORY_VALUE_MAX_LEN = 1000;

const router = Router();

function getLocalDateStringForTimezone(tz: string): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(new Date());
}

function getIsoWeekMonday(localDateStr: string): string {
  const d = new Date(localDateStr + "T00:00:00Z");
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().split("T")[0];
}

function sanitizeTimezone(tz: unknown): string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 60) return "UTC";
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

function extractUserId(authHeader: string | undefined): number | null {
  return extractUserIdFromAuthHeader(authHeader);
}

router.get("/dashboard", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  // Distinguish "tz omitted" from "tz provided" — only the explicit case should
  // UPDATE users.timezone below. The home screen and Progress tab both send tz
  // now; an omitted tz would mean a legacy/unknown caller and we'd rather keep
  // the stored value than reset it to UTC.
  const tzProvided = typeof req.query["tz"] === "string" && (req.query["tz"] as string).length > 0;
  const tz = sanitizeTimezone(req.query["tz"]);

  try {
    const [sessionsResult, topMistakesResult, recentErrorsResult, totalsResult, wordsLearnedResult, streakResult, weekActivityResult, activityHistoryResult, latestFluencyScore, earliestFluencyScore, fluencyHistory, sessionLogsCountResult] = await Promise.all([
      pool.query<{
        id: number;
        summary: string;
        created_at: string;
        session_id: string | null;
        scenario: string | null;
        summary_json: Record<string, unknown> | null;
      }>(
        // LEFT JOIN session_summaries_v2 so the Sessions tab can render the
        // structured breakdown (topics, breakthroughs, struggled_with, etc.)
        // when it exists, and fall back to the V1 text summary otherwise.
        // Match on (user_id, session_id) which is the natural key.
        // The V1 row is created first with a mechanical fallback then UPDATEd
        // with AI text; V2 is generated independently and only for
        // job_interview / casual_chat. Either, both, or neither may exist.
        `SELECT ss.id, ss.summary, ss.created_at, ss.session_id,
                v2.scenario, v2.summary_json
         FROM session_summaries ss
         LEFT JOIN session_summaries_v2 v2
           ON v2.user_id = ss.user_id AND v2.session_id = ss.session_id
         WHERE ss.user_id = $1
         ORDER BY ss.created_at DESC LIMIT $2`,
        [userId, SUMMARIES_PAGE_LIMIT]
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
      pool.query<{ words_learned: string }>(
        `SELECT COUNT(DISTINCT word) AS words_learned FROM user_vocabulary WHERE user_id = $1`,
        [userId]
      ),
      pool.query<{ current_streak: number; longest_streak: number; initial_level: number | null }>(
        `SELECT current_streak, longest_streak, initial_level FROM users WHERE id = $1`,
        [userId]
      ),
      pool.query<{ practiced_date: string }>(
        // Practice days come from session_summaries (only real, completed practice sessions).
        // session_logs would also include onboarding and aborted/short sessions, which the user
        // explicitly does not want counted as "practice".
        // The double AT TIME ZONE chain is deliberate: created_at is `timestamp without time zone`
        // storing UTC values, so `created_at AT TIME ZONE 'UTC'` first attaches the UTC offset to
        // produce a timestamptz, and `... AT TIME ZONE $2` then converts to the user's wall-clock
        // time in their zone. Skipping the inner UTC step (the previous shape) treats the stored
        // value as if it were already in $2 and shifts every date by the user's offset.
        // ::text cast is load-bearing — without it node-postgres returns DATE as a JS Date
        // instance, and the Set/Map lookups below (which key by ISO string) silently miss.
        `SELECT DISTINCT (DATE((created_at AT TIME ZONE 'UTC') AT TIME ZONE $2))::text AS practiced_date
         FROM session_summaries
         WHERE user_id = $1
           AND ((created_at AT TIME ZONE 'UTC') AT TIME ZONE $2) >= date_trunc('week', NOW() AT TIME ZONE $2)
           AND ((created_at AT TIME ZONE 'UTC') AT TIME ZONE $2) < date_trunc('week', NOW() AT TIME ZONE $2) + INTERVAL '7 days'`,
        [userId, tz]
      ),
      pool.query<{ day: string; count: string }>(
        // Heatmap previously bucketed by `DATE(created_at)` (server session tz, effectively UTC),
        // which silently disagreed with the weekActivity dots above. Bucket in the user's tz so
        // every cell on this dashboard answers "did I practice on this local day?" the same way.
        `SELECT (DATE((created_at AT TIME ZONE 'UTC') AT TIME ZONE $2))::text AS day, COUNT(*) AS count
         FROM session_summaries
         WHERE user_id = $1
           AND created_at >= NOW() - INTERVAL '90 days'
         GROUP BY DATE((created_at AT TIME ZONE 'UTC') AT TIME ZONE $2)`,
        [userId, tz]
      ),
      getLatestFluencyScore(userId),
      getEarliestFluencyScore(userId),
      getFluencyHistory(userId),
      pool.query<{ total_sessions: string }>(
        // "Sessions" stat counts real completed practice — not onboarding/assessment,
        // not aborted/refreshed sessions. session_summaries is only created when the
        // session ran past 60s with meaningful activity and wasn't onboarding.
        `SELECT COUNT(*) AS total_sessions FROM session_summaries WHERE user_id = $1`,
        [userId]
      ),
      tzProvided
        ? pool.query(`UPDATE users SET timezone = $2 WHERE id = $1`, [userId, tz])
        : Promise.resolve(),
    ]);

    const sessions = sessionsResult.rows;
    const topMistakes = topMistakesResult.rows.map((r) => ({
      mistakeType: r.mistake_type,
      count: parseInt(r.count, 10),
    }));
    const recentErrors = recentErrorsResult.rows;
    const totalCorrections = parseInt(totalsResult.rows[0]?.total_corrections ?? "0", 10);

    const totalSessions = parseInt(sessionLogsCountResult.rows[0]?.total_sessions ?? "0", 10);
    const recentSummary = sessions[0]?.summary ?? null;
    const wordsLearned = parseInt(wordsLearnedResult.rows[0]?.words_learned ?? "0", 10);
    const currentStreak = streakResult.rows[0]?.current_streak ?? 0;
    const longestStreak = streakResult.rows[0]?.longest_streak ?? 0;
    const initialLevel = streakResult.rows[0]?.initial_level ?? null;

    const todayLocalStr = getLocalDateStringForTimezone(tz);

    const activityByDay = new Map(activityHistoryResult.rows.map((r) => [r.day, parseInt(r.count, 10)]));
    // Anchor the 84-day window at the user's local today (matches the SQL bucket above,
    // which is also keyed in the user's tz). Stepping by UTC days is fine because we're
    // working with YMD strings, not absolute instants.
    const todayUTC = new Date(todayLocalStr + "T00:00:00Z");
    const activityHistory: { date: string; count: number }[] = Array.from({ length: 84 }, (_, i) => {
      const d = new Date(todayUTC);
      d.setUTCDate(d.getUTCDate() - (83 - i));
      const dateStr = d.toISOString().split("T")[0];
      return { date: dateStr, count: activityByDay.get(dateStr) ?? 0 };
    });

    const practicedDates = new Set(weekActivityResult.rows.map((r) => r.practiced_date));
    const weekMondayStr = getIsoWeekMonday(todayLocalStr);
    const weekActivity: boolean[] = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(weekMondayStr + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + i);
      const dateStr = d.toISOString().split("T")[0];
      return practicedDates.has(dateStr);
    });

    logger.info({ userId, tz, totalSessions, totalCorrections, wordsLearned, currentStreak, latestFluencyScore, earliestFluencyScore }, "Dashboard data fetched");

    res.json({
      totalSessions,
      totalCorrections,
      wordsLearned,
      sessions,
      topMistakes,
      recentErrors,
      recentSummary,
      currentStreak,
      longestStreak,
      weekActivity,
      activityHistory,
      latestFluencyScore: latestFluencyScore?.fluencyScore ?? null,
      fluencyBreakdown: latestFluencyScore ? {
        pace: latestFluencyScore.paceScore,
        sentenceLength: latestFluencyScore.sentenceScore,
        vocabulary: latestFluencyScore.vocabScore,
      } : null,
      earliestFluencyScore,
      fluencyHistory,
      initialLevel,
    });
  } catch (err) {
    logger.error({ err }, "Dashboard query failed");
    res.status(500).json({ error: "Failed to load dashboard" });
  }
});

router.get("/memories/summaries", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }
  try {
    const result = await pool.query<{ id: number; summary: string; created_at: string }>(
      `SELECT id, summary, created_at FROM session_summaries WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [userId, SUMMARIES_PAGE_LIMIT]
    );
    res.json({ summaries: result.rows });
  } catch (err) {
    logger.error({ err }, "Failed to fetch summaries");
    res.status(500).json({ error: "Failed to fetch summaries" });
  }
});

router.delete("/memories/summaries/:id", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }
  const id = parseInt(req.params["id"] ?? "", 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const check = await pool.query<{ user_id: number }>(
      `SELECT user_id FROM session_summaries WHERE id = $1`,
      [id]
    );
    if (check.rows.length === 0 || check.rows[0].user_id !== userId) {
      res.status(404).json({ error: "Not found" }); return;
    }
    await pool.query(`DELETE FROM session_summaries WHERE id = $1`, [id]);
    res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Failed to delete summary");
    res.status(500).json({ error: "Failed to delete summary" });
  }
});

router.get("/memories", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }
  try {
    // Surface updated_at to the client. Aria's list_user_memories tool still
    // calls getUserMemories() (key/value only) — that contract is preserved.
    // This dashboard-only route returns the timestamp so the Memory tab can
    // show "Saved <date>" next to each fact for transparency about what
    // Aria remembers and when she last heard it.
    const result = await pool.query<{ key: string; value: string; updated_at: string }>(
      `SELECT key, value, updated_at FROM user_memories
       WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId]
    );
    res.json({ memories: result.rows });
  } catch (err) {
    logger.error({ err }, "Failed to fetch memories");
    res.status(500).json({ error: "Failed to fetch memories" });
  }
});

router.put("/memories/:key", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }
  const key = (req.params["key"] ?? "").toLowerCase().trim();
  const value = (req.body as Record<string, unknown>)?.value;
  if (!key || typeof value !== "string" || !value.trim()) {
    res.status(400).json({ error: "Invalid key or value" }); return;
  }
  if (value.length > MEMORY_VALUE_MAX_LEN) {
    res.status(400).json({ error: `value must be ${MEMORY_VALUE_MAX_LEN} characters or fewer` }); return;
  }
  if (!MEMORY_KEY_ALLOWLIST.has(key)) {
    res.status(400).json({ error: "Key not in allowlist" }); return;
  }
  try {
    await saveUserMemory(userId, key, value);
    res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Failed to update memory");
    res.status(500).json({ error: "Failed to update memory" });
  }
});

router.delete("/memories/:key", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }
  const key = (req.params["key"] ?? "").toLowerCase().trim();
  try {
    await deleteUserMemory(userId, key);
    res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Failed to delete memory");
    res.status(500).json({ error: "Failed to delete memory" });
  }
});

router.get("/vocabulary", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return; }
  try {
    const vocabulary = await getUserVocabulary(userId);
    res.json({ vocabulary });
  } catch (err) {
    logger.error({ err }, "Failed to fetch vocabulary");
    res.status(500).json({ error: "Failed to fetch vocabulary" });
  }
});

export default router;
