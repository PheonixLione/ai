import { pool } from "@workspace/db";
import { logger } from "./lib/logger";

export async function initDb(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(50) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS grammar_logs (
      id SERIAL PRIMARY KEY,
      session_id VARCHAR(255),
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      original_text TEXT,
      corrected_text TEXT,
      mistake_type VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    ALTER TABLE grammar_logs
    ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_memories (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE NOT NULL,
      key VARCHAR(100) NOT NULL,
      value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, key)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS session_summaries (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE NOT NULL,
      summary TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS current_streak INT DEFAULT 0,
    ADD COLUMN IF NOT EXISTS longest_streak INT DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_session_date DATE
  `);

  await pool.query(`
    ALTER TABLE session_summaries
    ADD COLUMN IF NOT EXISTS fluency_score NUMERIC(4,1)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS session_logs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE NOT NULL,
      session_id VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_session_logs_user_created
    ON session_logs (user_id, created_at)
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS initial_level INTEGER
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS timezone VARCHAR(50) DEFAULT 'UTC'
  `);

  logger.info("DB tables ready");
}

export async function saveSessionFluency(sessionSummaryId: number, score: number): Promise<void> {
  await pool.query(
    `UPDATE session_summaries SET fluency_score = $1 WHERE id = $2`,
    [score, sessionSummaryId]
  );
  logger.info({ sessionSummaryId, score }, "Session fluency score saved");
}

export async function getLatestFluencyScore(userId: number): Promise<number | null> {
  const result = await pool.query<{ fluency_score: string }>(
    `SELECT fluency_score FROM session_summaries
     WHERE user_id = $1 AND fluency_score IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return parseFloat(result.rows[0].fluency_score);
}

export async function getFluencyHistory(userId: number): Promise<Array<{ date: string; score: number }>> {
  const result = await pool.query<{ date: string; score: string }>(
    `SELECT DATE(created_at) AS date, fluency_score AS score
     FROM session_summaries
     WHERE user_id = $1 AND fluency_score IS NOT NULL
     ORDER BY created_at ASC`,
    [userId]
  );
  return result.rows.map((r) => ({ date: r.date, score: parseFloat(r.score) }));
}

export async function getFluencyScoreDistribution(): Promise<{
  total: number;
  avg_score: number | null;
  min_score: number | null;
  max_score: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
}> {
  const result = await pool.query<{
    total: string;
    avg_score: string | null;
    min_score: string | null;
    max_score: string | null;
    p25: string | null;
    p50: string | null;
    p75: string | null;
  }>(`
    SELECT
      COUNT(*)                                                          AS total,
      ROUND(AVG(fluency_score)::numeric, 2)                            AS avg_score,
      MIN(fluency_score)                                                AS min_score,
      MAX(fluency_score)                                                AS max_score,
      PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY fluency_score)      AS p25,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY fluency_score)      AS p50,
      PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY fluency_score)      AS p75
    FROM session_summaries
    WHERE fluency_score IS NOT NULL
  `);
  const row = result.rows[0];
  const parse = (v: string | null) => (v == null ? null : parseFloat(v));
  return {
    total: parseInt(row.total, 10),
    avg_score: parse(row.avg_score),
    min_score: parse(row.min_score),
    max_score: parse(row.max_score),
    p25: parse(row.p25),
    p50: parse(row.p50),
    p75: parse(row.p75),
  };
}

export async function getMostRecentSessionId(userId: number): Promise<number | null> {
  const result = await pool.query<{ id: number }>(
    `SELECT id FROM session_summaries WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.id ?? null;
}

export async function logSession(userId: number, sessionId: string): Promise<void> {
  await pool.query(
    `INSERT INTO session_logs (user_id, session_id) VALUES ($1, $2)`,
    [userId, sessionId]
  );
  logger.info({ userId, sessionId }, "Session logged");
}

export async function logGrammarError(
  sessionId: string,
  originalText: string,
  correctedText: string,
  mistakeType: string,
  userId: number | null = null
): Promise<void> {
  await pool.query(
    `INSERT INTO grammar_logs (session_id, user_id, original_text, corrected_text, mistake_type)
     VALUES ($1, $2, $3, $4, $5)`,
    [sessionId, userId, originalText, correctedText, mistakeType]
  );
  logger.info({ sessionId, userId, mistakeType }, "Grammar error logged to DB");
}

export async function saveUserMemory(userId: number, key: string, value: string): Promise<void> {
  await pool.query(
    `INSERT INTO user_memories (user_id, key, value, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [userId, key.toLowerCase().trim(), value.trim()]
  );
  logger.info({ userId, key }, "User memory saved");
}

export async function getUserMemories(userId: number): Promise<Array<{ key: string; value: string }>> {
  const result = await pool.query<{ key: string; value: string }>(
    `SELECT key, value FROM user_memories WHERE user_id = $1 ORDER BY updated_at DESC`,
    [userId]
  );
  return result.rows;
}

export async function saveSessionSummary(userId: number, summary: string): Promise<void> {
  await pool.query(
    `INSERT INTO session_summaries (user_id, summary) VALUES ($1, $2)`,
    [userId, summary]
  );
  logger.info({ userId }, "Session summary saved");
}

export async function getRecentSummaries(userId: number, limit = 3): Promise<string[]> {
  const result = await pool.query<{ summary: string }>(
    `SELECT summary FROM session_summaries WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit]
  );
  return result.rows.map((r) => r.summary);
}

function getTodayInTimezone(tz: string | null): string {
  try {
    if (tz) {
      return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    }
  } catch {
    // fall through to UTC fallback
  }
  return new Date().toISOString().split("T")[0];
}

export async function updateUserStreak(userId: number): Promise<void> {
  const result = await pool.query<{ current_streak: number; longest_streak: number; last_session_date: string | null; timezone: string | null }>(
    `SELECT current_streak, longest_streak, last_session_date, timezone FROM users WHERE id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return;

  const { current_streak, longest_streak, last_session_date, timezone } = result.rows[0];
  const today = getTodayInTimezone(timezone);

  if (last_session_date === today) {
    return;
  }

  let newStreak: number;
  if (last_session_date) {
    const last = new Date(last_session_date);
    const todayDate = new Date(today);
    const diffDays = Math.round((todayDate.getTime() - last.getTime()) / 86400000);
    newStreak = diffDays === 1 ? current_streak + 1 : 1;
  } else {
    newStreak = 1;
  }

  const newLongest = Math.max(longest_streak, newStreak);

  await pool.query(
    `UPDATE users SET current_streak = $1, longest_streak = $2, last_session_date = $3 WHERE id = $4`,
    [newStreak, newLongest, today, userId]
  );
  logger.info({ userId, newStreak, newLongest }, "User streak updated");
}

export async function saveInitialLevel(userId: number, level: number): Promise<void> {
  await pool.query(
    `UPDATE users SET initial_level = $1 WHERE id = $2`,
    [level, userId]
  );
  logger.info({ userId, level }, "Initial fluency level saved");
}

export async function getSessionSummaryCount(userId: number): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM session_summaries WHERE user_id = $1`,
    [userId]
  );
  return parseInt(result.rows[0]?.count ?? "0", 10);
}
