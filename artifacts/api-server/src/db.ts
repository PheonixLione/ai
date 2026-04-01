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

  logger.info("DB tables ready");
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
