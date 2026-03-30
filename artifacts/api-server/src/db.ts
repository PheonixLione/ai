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

  // Add user_id column if the table pre-existed without it
  await pool.query(`
    ALTER TABLE grammar_logs
    ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
  `);

  logger.info("grammar_logs table ready");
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
