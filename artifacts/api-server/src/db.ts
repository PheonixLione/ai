import { pool } from "@workspace/db";
import { createHash, randomInt } from "node:crypto";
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
    CREATE TABLE IF NOT EXISTS vocabulary_bank (
      id SERIAL PRIMARY KEY,
      word VARCHAR(100) UNIQUE NOT NULL,
      definition TEXT NOT NULL,
      example_sentence TEXT NOT NULL,
      category VARCHAR(50) NOT NULL,
      difficulty VARCHAR(20) NOT NULL
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_session_logs_user_created
    ON session_logs (user_id, created_at)
  `);

  await pool.query(`
    ALTER TABLE session_logs
    ADD COLUMN IF NOT EXISTS duration_seconds INTEGER
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS initial_level INTEGER
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS assessment_fluency INTEGER,
    ADD COLUMN IF NOT EXISTS assessment_vocabulary INTEGER,
    ADD COLUMN IF NOT EXISTS assessment_grammar INTEGER,
    ADD COLUMN IF NOT EXISTS assessment_confidence INTEGER
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS timezone VARCHAR(50) DEFAULT 'UTC'
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_vocabulary (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE NOT NULL,
      word VARCHAR(100) NOT NULL,
      taught_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, word)
    )
  `);

  await pool.query(`
    INSERT INTO vocabulary_bank (word, definition, example_sentence, category, difficulty) VALUES
      ('articulate', 'Able to express thoughts clearly and effectively', 'She gave an articulate presentation that impressed the entire board.', 'professional', 'intermediate'),
      ('leverage', 'To use something to maximum advantage', 'We can leverage our existing network to find new clients.', 'professional', 'intermediate'),
      ('concise', 'Giving a lot of information clearly in a few words', 'Please keep your answer concise and to the point.', 'professional', 'beginner'),
      ('proactive', 'Acting in anticipation of future problems or needs', 'A proactive employee does not wait to be told what to do.', 'interview', 'intermediate'),
      ('collaborate', 'To work jointly with others on a project', 'Our team collaborates closely to meet every deadline.', 'professional', 'beginner'),
      ('initiative', 'The ability to assess and act independently', 'She showed great initiative by solving the problem before anyone noticed.', 'interview', 'intermediate'),
      ('versatile', 'Able to adapt to many different functions or activities', 'He is a versatile worker who can handle many different tasks.', 'interview', 'intermediate'),
      ('resilient', 'Able to recover quickly from difficulties', 'You need to be resilient when facing setbacks at work.', 'interview', 'intermediate'),
      ('eloquent', 'Fluent and persuasive in speaking or writing', 'The lawyer made an eloquent argument that convinced the jury.', 'professional', 'advanced'),
      ('ambiguous', 'Open to more than one interpretation', 'The instructions were ambiguous, so the team was confused.', 'professional', 'intermediate'),
      ('deduce', 'To reach a conclusion by reasoning', 'From the clues, she was able to deduce what had happened.', 'casual', 'intermediate'),
      ('grasp', 'To understand something fully', 'It took me a while to grasp the concept of interest rates.', 'casual', 'beginner'),
      ('elaborate', 'To add more detail or explanation', 'Could you elaborate on what you mean by that?', 'professional', 'intermediate'),
      ('mentor', 'An experienced person who advises a less experienced one', 'My mentor helped me navigate my first year in the company.', 'interview', 'beginner'),
      ('accomplish', 'To achieve or complete successfully', 'What is the most important thing you have accomplished this year?', 'interview', 'beginner'),
      ('negotiate', 'To discuss and reach an agreement', 'I had to negotiate my salary before accepting the job offer.', 'professional', 'intermediate'),
      ('prioritise', 'To arrange things in order of importance', 'Learning to prioritise your tasks will make you more productive.', 'professional', 'beginner'),
      ('streamline', 'To make a process simpler and more efficient', 'We streamlined our workflow and cut the time in half.', 'professional', 'intermediate'),
      ('delegate', 'To give responsibility or tasks to someone else', 'Good managers know when to delegate work to their team.', 'professional', 'intermediate'),
      ('benchmark', 'A standard or point of reference for comparison', 'We use last year''s results as a benchmark for success.', 'professional', 'advanced'),
      ('transparent', 'Open and honest, not hiding anything', 'The company was transparent about its financial challenges.', 'professional', 'intermediate'),
      ('empathy', 'The ability to understand and share feelings of others', 'Empathy is an essential skill for anyone working in customer service.', 'casual', 'beginner'),
      ('perseverance', 'Continued effort despite difficulty or delay', 'Her perseverance finally paid off when she got the promotion.', 'interview', 'intermediate'),
      ('assertive', 'Confident in stating one''s needs or opinions', 'It is important to be assertive when sharing your ideas in meetings.', 'professional', 'intermediate'),
      ('coherent', 'Logical and consistent; easy to understand', 'Please make sure your report is coherent before submitting it.', 'professional', 'advanced'),
      ('candid', 'Truthful and straightforward; frank', 'I appreciate your candid feedback — it really helps me improve.', 'casual', 'intermediate'),
      ('tenacious', 'Holding firmly to a goal despite obstacles', 'You have to be tenacious if you want to succeed in a competitive field.', 'interview', 'advanced'),
      ('diligent', 'Careful and persistent in work or effort', 'He was diligent in reviewing every detail of the contract.', 'professional', 'intermediate'),
      ('tactful', 'Having the ability to say difficult things without causing offence', 'She was tactful when telling him his presentation needed improvement.', 'professional', 'intermediate'),
      ('fluent', 'Able to express oneself easily and accurately', 'She is fluent in three languages and learning a fourth.', 'casual', 'beginner'),
      ('rapport', 'A close and harmonious relationship', 'Building rapport with clients is key to long-term business success.', 'professional', 'advanced'),
      ('subtle', 'Not obvious; requiring careful attention to notice', 'There was a subtle difference in tone between the two emails.', 'casual', 'intermediate'),
      ('enthusiastic', 'Showing intense and eager enjoyment or interest', 'Try to sound enthusiastic when you introduce yourself in an interview.', 'interview', 'beginner'),
      ('constructive', 'Serving a useful purpose; intended to improve', 'His constructive criticism helped me write a much better essay.', 'professional', 'intermediate'),
      ('straightforward', 'Easy to do or understand; uncomplicated', 'The instructions were straightforward and easy to follow.', 'casual', 'beginner'),
      ('compelling', 'Evoking interest, attention, or admiration', 'She made a compelling case for why the project should be approved.', 'professional', 'advanced'),
      ('concur', 'To agree with someone', 'I concur with your assessment — the timeline seems too tight.', 'professional', 'advanced'),
      ('acquaint', 'To make someone familiar with something', 'Let me acquaint you with the key features of our product.', 'professional', 'intermediate'),
      ('sincere', 'Free from pretence; genuinely felt', 'A sincere apology goes much further than a hollow one.', 'casual', 'beginner'),
      ('navigate', 'To find a way through a complex situation', 'It can be hard to navigate office politics as a new employee.', 'professional', 'intermediate'),
      ('insightful', 'Having or showing a clear understanding of something', 'That was a very insightful question — let me think about it.', 'interview', 'intermediate'),
      ('clarify', 'To make a statement less confusing', 'Could you clarify what you mean by "as soon as possible"?', 'casual', 'beginner'),
      ('adapt', 'To adjust to new conditions', 'The ability to adapt quickly is highly valued in any industry.', 'interview', 'beginner'),
      ('meticulous', 'Showing great attention to detail', 'She was meticulous in proofreading every word of the report.', 'professional', 'advanced'),
      ('optimistic', 'Hopeful and confident about the future', 'Stay optimistic — every rejection brings you closer to the right job.', 'casual', 'beginner'),
      ('relevant', 'Closely connected or appropriate to the matter', 'Always make sure your examples are relevant to the question asked.', 'interview', 'beginner'),
      ('consistent', 'Acting the same way over time; reliable', 'Consistent practice is the fastest way to improve your English.', 'casual', 'beginner'),
      ('innovative', 'Introducing or using new ideas or methods', 'The team came up with an innovative solution to the delivery problem.', 'professional', 'intermediate'),
      ('acknowledge', 'To accept or admit the existence of something', 'It is important to acknowledge feedback, even if you disagree with it.', 'professional', 'beginner'),
      ('persevere', 'To continue despite difficulty', 'If you persevere with your English practice, fluency will come naturally.', 'casual', 'beginner')
    ON CONFLICT (word) DO NOTHING
  `);

  await pool.query(`
    ALTER TABLE session_summaries
    ADD COLUMN IF NOT EXISTS pace_score NUMERIC(4,1),
    ADD COLUMN IF NOT EXISTS sentence_score NUMERIC(4,1),
    ADD COLUMN IF NOT EXISTS vocab_score NUMERIC(4,1)
  `);

  // session_id links the row to the WS-level session so fluency POSTs can
  // attach to the correct summary instead of guessing via "most recent".
  await pool.query(`
    ALTER TABLE session_summaries
    ADD COLUMN IF NOT EXISTS session_id VARCHAR(64)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_session_summaries_user_session
    ON session_summaries (user_id, session_id)
  `);

  await pool.query(`
    ALTER TABLE users
    ALTER COLUMN username TYPE VARCHAR(255)
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS google_id VARCHAR(255) UNIQUE,
    ADD COLUMN IF NOT EXISTS avatar_url TEXT
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS session_summaries_v2 (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      session_id VARCHAR(64),
      scenario VARCHAR(50),
      summary_json JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Email verification:
  //   - Add column with DEFAULT true so existing pre-migration users keep working
  //     (they're treated as already-verified — we don't want to lock them out).
  //   - Then change DEFAULT to false so all new INSERTs (signups) start unverified.
  //   - Verification flow flips it to true once the 6-digit code is entered.
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT true
  `);
  await pool.query(`
    ALTER TABLE users ALTER COLUMN email_verified SET DEFAULT false
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS email_verifications (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      consumed_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_email_verifications_active
    ON email_verifications (email) WHERE consumed_at IS NULL
  `);

  // Security: block Supabase PostgREST anon/authenticated roles from all tables.
  // No permissive policies = default deny for those roles.
  // Service role (DATABASE_URL) bypasses RLS — app behavior unchanged.
  await pool.query(`ALTER TABLE users ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE grammar_logs ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE user_memories ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE session_summaries ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE session_summaries_v2 ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE session_logs ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE user_vocabulary ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE vocabulary_bank ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE email_verifications ENABLE ROW LEVEL SECURITY`);

  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS signup_country VARCHAR(2),
      ADD COLUMN IF NOT EXISTS signup_ip TEXT
  `);

  logger.info("DB tables ready");
}

// ── Email verification helpers ──────────────────────────────────────────────
const VERIFICATION_CODE_TTL_MINUTES = 15;

function hashVerificationCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

function generateSixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

// Generate a fresh 6-digit code for `email`, invalidate any prior unconsumed
// codes, and return the plaintext (caller emails it). Stored hashed.
export async function createEmailVerificationCode(email: string): Promise<string> {
  const code = generateSixDigitCode();
  const codeHash = hashVerificationCode(code);
  await pool.query(
    `UPDATE email_verifications SET consumed_at = NOW()
       WHERE email = $1 AND consumed_at IS NULL`,
    [email]
  );
  await pool.query(
    `INSERT INTO email_verifications (email, code_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '${VERIFICATION_CODE_TTL_MINUTES} minutes')`,
    [email, codeHash]
  );
  return code;
}

export type EmailVerifyResult = { valid: true } | { valid: false; reason: string };

// Validate a user-submitted code against the most-recent unconsumed code for
// `email`. On success the row is marked consumed (single-use).
export async function verifyEmailCode(email: string, code: string): Promise<EmailVerifyResult> {
  const codeHash = hashVerificationCode(code);
  const result = await pool.query<{ id: number; code_hash: string; expires_at: string }>(
    `SELECT id, code_hash, expires_at FROM email_verifications
       WHERE email = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    [email]
  );
  if (result.rows.length === 0) {
    return { valid: false, reason: "No active code for this email. Please request a new one." };
  }
  const row = result.rows[0];
  if (new Date(row.expires_at) < new Date()) {
    return { valid: false, reason: "Code has expired. Please request a new one." };
  }
  if (row.code_hash !== codeHash) {
    return { valid: false, reason: "Incorrect code. Please double-check and try again." };
  }
  await pool.query(`UPDATE email_verifications SET consumed_at = NOW() WHERE id = $1`, [row.id]);
  return { valid: true };
}

export async function markUserEmailVerified(userId: number): Promise<void> {
  await pool.query(`UPDATE users SET email_verified = true WHERE id = $1`, [userId]);
}

export async function saveSessionSummaryV2(
  userId: number,
  sessionId: string,
  scenario: string,
  summaryJson: unknown
): Promise<void> {
  await pool.query(
    `INSERT INTO session_summaries_v2 (user_id, session_id, scenario, summary_json)
     VALUES ($1, $2, $3, $4)`,
    [userId, sessionId, scenario, JSON.stringify(summaryJson)]
  );
}

export async function getPastIeltsCueCardTopics(userId: number): Promise<string[]> {
  const result = await pool.query<{ topic: string }>(
    `SELECT summary_json->>'part2_topic' AS topic
     FROM session_summaries_v2
     WHERE user_id = $1 AND scenario = 'ielts_speaking'
       AND summary_json->>'part2_topic' IS NOT NULL
       AND summary_json->>'part2_topic' != ''
     ORDER BY created_at DESC`,
    [userId]
  );
  return result.rows.map(r => r.topic);
}

export async function getLatestSessionSummaryV2(userId: number): Promise<Record<string, unknown> | null> {
  const result = await pool.query<{ summary_json: Record<string, unknown> }>(
    `SELECT summary_json FROM session_summaries_v2
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.summary_json ?? null;
}

export async function getRecentSessionSummariesV2(userId: number, limit = 3): Promise<Record<string, unknown>[]> {
  const result = await pool.query<{ summary_json: Record<string, unknown> }>(
    `SELECT summary_json FROM session_summaries_v2
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [userId, limit]
  );
  return result.rows.map(r => r.summary_json);
}

export async function getSessionCount(userId: number): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*) as count FROM session_logs WHERE user_id = $1`,
    [userId]
  );
  return parseInt(result.rows[0]?.count ?? "0", 10);
}

export type SignalScores = {
  paceScore: number;
  sentenceScore: number;
  vocabScore: number;
};

export async function saveSessionFluency(
  sessionSummaryId: number,
  score: number,
  signals?: SignalScores
): Promise<void> {
  if (signals) {
    await pool.query(
      `UPDATE session_summaries
       SET fluency_score = $1, pace_score = $2, sentence_score = $3, vocab_score = $4
       WHERE id = $5`,
      [score, signals.paceScore, signals.sentenceScore, signals.vocabScore, sessionSummaryId]
    );
  } else {
    await pool.query(
      `UPDATE session_summaries SET fluency_score = $1 WHERE id = $2`,
      [score, sessionSummaryId]
    );
  }
  logger.info({ sessionSummaryId, score }, "Session fluency score saved");
}

export type LatestFluencyResult = {
  fluencyScore: number;
  paceScore: number | null;
  sentenceScore: number | null;
  vocabScore: number | null;
};

export async function getLatestFluencyScore(userId: number): Promise<LatestFluencyResult | null> {
  const result = await pool.query<{
    fluency_score: string;
    pace_score: string | null;
    sentence_score: string | null;
    vocab_score: string | null;
  }>(
    `SELECT fluency_score, pace_score, sentence_score, vocab_score
     FROM session_summaries
     WHERE user_id = $1 AND fluency_score IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    fluencyScore: parseFloat(row.fluency_score),
    paceScore: row.pace_score != null ? parseFloat(row.pace_score) : null,
    sentenceScore: row.sentence_score != null ? parseFloat(row.sentence_score) : null,
    vocabScore: row.vocab_score != null ? parseFloat(row.vocab_score) : null,
  };
}

export async function getEarliestFluencyScore(userId: number): Promise<number | null> {
  const result = await pool.query<{ fluency_score: string }>(
    `SELECT fluency_score FROM session_summaries
     WHERE user_id = $1 AND fluency_score IS NOT NULL
     ORDER BY created_at ASC LIMIT 1`,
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

export async function logSession(userId: number, sessionId: string, durationSeconds?: number): Promise<void> {
  if (durationSeconds != null) {
    await pool.query(
      `INSERT INTO session_logs (user_id, session_id, duration_seconds) VALUES ($1, $2, $3)`,
      [userId, sessionId, Math.max(0, Math.round(durationSeconds))]
    );
  } else {
    await pool.query(
      `INSERT INTO session_logs (user_id, session_id) VALUES ($1, $2)`,
      [userId, sessionId]
    );
  }
  logger.info({ userId, sessionId, durationSeconds }, "Session logged");
}

export async function getDailyAudioSecondsUtc(userId: number): Promise<number> {
  const result = await pool.query<{ total: string | null }>(
    `SELECT COALESCE(SUM(duration_seconds), 0) AS total FROM session_logs
     WHERE user_id = $1
       AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')`,
    [userId]
  );
  return parseInt(result.rows[0]?.total ?? "0", 10);
}

export async function getSessionVocabWord(userId: number): Promise<{
  word: string;
  definition: string;
  example_sentence: string;
  category: string;
  difficulty: string;
} | null> {
  const result = await pool.query<{
    word: string;
    definition: string;
    example_sentence: string;
    category: string;
    difficulty: string;
  }>(
    `SELECT vb.word, vb.definition, vb.example_sentence, vb.category, vb.difficulty
     FROM vocabulary_bank vb
     LEFT JOIN user_vocabulary uv ON uv.word = vb.word AND uv.user_id = $1
     WHERE uv.word IS NULL
     ORDER BY RANDOM()
     LIMIT 1`,
    [userId]
  );

  if (result.rows.length > 0) {
    return result.rows[0];
  }

  const fallback = await pool.query<{
    word: string;
    definition: string;
    example_sentence: string;
    category: string;
    difficulty: string;
  }>(
    `SELECT vb.word, vb.definition, vb.example_sentence, vb.category, vb.difficulty
     FROM vocabulary_bank vb
     INNER JOIN user_vocabulary uv ON uv.word = vb.word AND uv.user_id = $1
     ORDER BY uv.taught_at ASC
     LIMIT 1`,
    [userId]
  );

  return fallback.rows[0] ?? null;
}

export async function getUserVocabulary(userId: number): Promise<Array<{
  word: string;
  definition: string | null;
  example_sentence: string | null;
  category: string | null;
  difficulty: string | null;
  taught_at: string;
}>> {
  const result = await pool.query<{
    word: string;
    definition: string | null;
    example_sentence: string | null;
    category: string | null;
    difficulty: string | null;
    taught_at: string;
  }>(
    `SELECT uv.word,
            vb.definition,
            vb.example_sentence,
            vb.category,
            vb.difficulty,
            uv.taught_at
       FROM user_vocabulary uv
  LEFT JOIN vocabulary_bank vb ON vb.word = uv.word
      WHERE uv.user_id = $1
   ORDER BY uv.taught_at DESC`,
    [userId]
  );
  return result.rows;
}

export async function markVocabularyTaught(userId: number, word: string): Promise<void> {
  await pool.query(
    `INSERT INTO user_vocabulary (user_id, word, taught_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (user_id, word) DO UPDATE SET taught_at = NOW()`,
    [userId, word.toLowerCase().trim()]
  );
  logger.info({ userId, word }, "Vocabulary word marked as taught");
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

export async function deleteUserMemory(userId: number, key: string): Promise<void> {
  await pool.query(
    `DELETE FROM user_memories WHERE user_id = $1 AND key = $2`,
    [userId, key.toLowerCase().trim()]
  );
  logger.info({ userId, key }, "User memory deleted");
}

export async function saveSessionSummary(
  userId: number,
  summary: string,
  sessionId?: string,
): Promise<number> {
  const result = await pool.query<{ id: number }>(
    `INSERT INTO session_summaries (user_id, session_id, summary) VALUES ($1, $2, $3) RETURNING id`,
    [userId, sessionId ?? null, summary]
  );
  const id = result.rows[0].id;
  logger.info({ userId, sessionId, sessionSummaryId: id }, "Session summary saved");
  return id;
}

export async function updateSessionSummaryText(summaryId: number, summary: string): Promise<void> {
  await pool.query(
    `UPDATE session_summaries SET summary = $1 WHERE id = $2`,
    [summary, summaryId]
  );
}

export async function getSessionSummaryIdBySessionId(
  userId: number,
  sessionId: string,
): Promise<number | null> {
  const result = await pool.query<{ id: number }>(
    `SELECT id FROM session_summaries WHERE user_id = $1 AND session_id = $2 LIMIT 1`,
    [userId, sessionId]
  );
  return result.rows[0]?.id ?? null;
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

// Normalize whatever pg returns for a DATE column (Date object on most installs,
// possibly a string) into a YYYY-MM-DD string in the user's local timezone.
// Without this, "last_session_date === today" compares Date vs string and is
// always false, which broke the same-day early-return and reset streaks to 1
// every time a user took a second session in one day.
function dateToLocalYMD(d: Date | string, tz: string | null): string {
  const date = typeof d === "string" ? new Date(d) : d;
  try {
    if (tz) {
      return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(date);
    }
  } catch {
    // fall through
  }
  return date.toISOString().split("T")[0];
}

export async function updateUserStreak(userId: number): Promise<void> {
  const result = await pool.query<{ current_streak: number; longest_streak: number; last_session_date: Date | string | null; timezone: string | null }>(
    `SELECT current_streak, longest_streak, last_session_date, timezone FROM users WHERE id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return;

  const { current_streak, longest_streak, last_session_date, timezone } = result.rows[0];
  const today = getTodayInTimezone(timezone);
  const lastLocal = last_session_date ? dateToLocalYMD(last_session_date, timezone) : null;

  // Same-day re-entry: leave streak alone, do not reset and do not increment.
  if (lastLocal === today) {
    return;
  }

  let newStreak: number;
  if (lastLocal) {
    const last = new Date(lastLocal + "T00:00:00Z");
    const todayDate = new Date(today + "T00:00:00Z");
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

export async function saveAssessmentScores(
  userId: number,
  scores: { fluency: number; vocabulary: number; grammar: number; confidence: number }
): Promise<void> {
  await pool.query(
    `UPDATE users
     SET assessment_fluency = $1, assessment_vocabulary = $2,
         assessment_grammar = $3, assessment_confidence = $4
     WHERE id = $5`,
    [scores.fluency, scores.vocabulary, scores.grammar, scores.confidence, userId]
  );
  logger.info({ userId, ...scores }, "Assessment dimensional scores saved");
}

export async function getSessionSummaryCount(userId: number): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM session_summaries WHERE user_id = $1`,
    [userId]
  );
  return parseInt(result.rows[0]?.count ?? "0", 10);
}

export async function getUserCreatedAt(userId: number): Promise<Date | null> {
  const result = await pool.query<{ created_at: string }>(
    `SELECT created_at FROM users WHERE id = $1`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  return new Date(result.rows[0].created_at);
}

export async function getDailySessionCountUtc(userId: number): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM session_logs
     WHERE user_id = $1
       AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')`,
    [userId]
  );
  return parseInt(result.rows[0]?.count ?? "0", 10);
}
