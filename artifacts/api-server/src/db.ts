import { pool } from "@workspace/db";
import { logger } from "./lib/logger";

export async function initDb(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS grammar_logs (
      id SERIAL PRIMARY KEY,
      session_id VARCHAR(255),
      original_text TEXT,
      corrected_text TEXT,
      mistake_type VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  logger.info("grammar_logs table ready");
}

export async function logGrammarError(
  sessionId: string,
  originalText: string,
  correctedText: string,
  mistakeType: string
): Promise<void> {
  await pool.query(
    `INSERT INTO grammar_logs (session_id, original_text, corrected_text, mistake_type)
     VALUES ($1, $2, $3, $4)`,
    [sessionId, originalText, correctedText, mistakeType]
  );
  logger.info({ sessionId, mistakeType }, "Grammar error logged to DB");
}
