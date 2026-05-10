import { Router } from "express";
import { timingSafeEqual } from "crypto";
import { logger } from "../lib/logger";
import { saveSessionFluency, getMostRecentSessionId, getFluencyScoreDistribution, getSessionSummaryIdBySessionId } from "../db";
import { extractUserIdFromAuthHeader, verifyJwt } from "../lib/jwt-utils";

const router = Router();

const ADMIN_SECRET = process.env["ADMIN_SECRET"] ?? null;
const ADMIN_SECRET_BUF = ADMIN_SECRET ? Buffer.from(ADMIN_SECRET, "utf8") : null;

if (!ADMIN_SECRET) {
  logger.warn("ADMIN_SECRET is not set — secret-header access to admin endpoints is disabled");
}

function extractUserId(authHeader: string | undefined): number | null {
  return extractUserIdFromAuthHeader(authHeader);
}

function constantTimeEqualsAdmin(provided: string | undefined): boolean {
  if (!ADMIN_SECRET_BUF || !provided) return false;
  const providedBuf = Buffer.from(provided, "utf8");
  if (providedBuf.length !== ADMIN_SECRET_BUF.length) return false;
  return timingSafeEqual(providedBuf, ADMIN_SECRET_BUF);
}

function isAdminRequest(authHeader: string | undefined, adminHeader: string | undefined): boolean {
  if (constantTimeEqualsAdmin(adminHeader)) {
    return true;
  }
  if (!authHeader?.startsWith("Bearer ")) return false;
  try {
    return verifyJwt(authHeader.slice(7)).isAdmin === true;
  } catch {
    return false;
  }
}

// ── Fluency scoring constants ─────────────────────────────────────────────────
//
// Calibrated against CEFR proficiency benchmarks (A1–C2).
// Each signal is scored 0–10 and then combined into a weighted composite.
//
// Observed ranges per proficiency band:
//
//          │  avg pause (ms)  │ words / segment │ long-word ratio
//  ────────┼──────────────────┼─────────────────┼─────────────────
//  A1/A2   │  2 000 – 4 500   │      2 – 4      │    0 –  8 %
//  B1      │  1 000 – 2 000   │      5 – 8      │   10 – 15 %
//  B2      │    600 – 1 200   │      7 – 12     │   15 – 22 %
//  C1/C2   │      < 600       │     10 +        │     > 20 %
//
// ── Signal 1: pauseMs ────────────────────────────────────────────────────────
//  Measured as the average gap (ms) between VAD-detected speech segments.
//  Longer hesitation pauses reflect word-retrieval difficulty; fluent speakers
//  keep pauses short or fill them with discourse markers.
//
//  BASE_PAUSE_MS = 700   — resting pause of a comfortable B2/C1 speaker.
//                          Score is 10 at or below this value.
//  PAUSE_MS_PER_PT = 450 — each 450 ms above baseline costs 1 scoring point.
//                          Score reaches 0 at 700 + 10×450 = 5 200 ms,
//                          which maps to a halting A1 speaker.
//
// ── Signal 2: avgWords ───────────────────────────────────────────────────────
//  Mean number of words per VAD-detected speech segment (from transcript).
//  Longer utterances indicate stronger grammatical command and idea elaboration.
//
//  WORDS_OFFSET = 3  — segments ≤ 3 words score 0 (short affirmations / noise).
//  WORDS_PER_PT = 1.0 — each word above offset earns 1 point.
//                       Score reaches 10 at 13 words/segment (B2+).
//
// ── Signal 3: vocabRatio ─────────────────────────────────────────────────────
//  Fraction of transcript words with > 7 characters — a lightweight proxy for
//  advanced vocabulary breadth.
//  Typical English distribution: ~5–8 % beginner, ~12–18 % intermediate,
//  ~20–28 % advanced.
//
//  VOCAB_MULTIPLIER = 30 — score 10 at ≈ 33 % long-word ratio (C1/C2 level).
//                          Previous value of 40 required only 25 %, placing
//                          the ceiling too low and compressing the B1–B2 range.
//
// ── Signal 4: turnCount (optional) ──────────────────────────────────────────
//  Number of distinct speech segments with transcription in the session.
//  A higher turn count reflects sustained engagement and conversational
//  confidence.  Normalised to a 0–10 sub-score where 12+ turns = 10.
//
//  TURNS_PER_PT = 1.2 — each turn above 0 earns ~0.83 points.
//
// ── Composite weights ────────────────────────────────────────────────────────
//  Delivery (pace + utterance length) accounts for 75 % of the score because
//  it captures real-time processing fluency.  Vocabulary richness adds 25 %.
//  When turnCount is available an extra engagement bonus is applied.
//
//  Without turnCount:  pause 0.42 · words 0.33 · vocab 0.25
//  With    turnCount:  pause 0.38 · words 0.30 · vocab 0.22 · turns 0.10
// ─────────────────────────────────────────────────────────────────────────────

const BASE_PAUSE_MS    = 700;   // ms — comfortable pause for a B2 speaker
const PAUSE_MS_PER_PT  = 450;   // ms per scoring point (wider band → fairer curve)
const WORDS_OFFSET     = 3;     // words — segments at or below this score 0
const WORDS_PER_PT     = 1.0;   // words per scoring point above offset
const VOCAB_MULTIPLIER = 30;    // ratio × 30 → score 10 at ≈ 33% long words
const TURNS_PER_PT     = 1.2;   // turns per scoring point (max 10 at ~12 turns)

type SignalBreakdown = {
  paceScore: number;
  sentenceScore: number;
  vocabScore: number;
};

function computeFluencyScore(
  pauseMs: number,
  avgWords: number,
  vocabRatio: number,
  turnCount?: number,
): { total: number; breakdown: SignalBreakdown } {
  const paceScore = Math.max(0, Math.min(10, 10 - (pauseMs - BASE_PAUSE_MS) / PAUSE_MS_PER_PT));
  const wordsScore = Math.max(0, Math.min(10, (avgWords - WORDS_OFFSET) / WORDS_PER_PT));
  const vocabScore = Math.max(0, Math.min(10, vocabRatio * VOCAB_MULTIPLIER));

  let raw: number;

  if (turnCount != null && turnCount > 0) {
    const turnsScore = Math.max(0, Math.min(10, turnCount / TURNS_PER_PT));
    raw = paceScore * 0.38 + wordsScore * 0.30 + vocabScore * 0.22 + turnsScore * 0.10;
  } else {
    raw = paceScore * 0.42 + wordsScore * 0.33 + vocabScore * 0.25;
  }
  const clamped = Math.max(1, Math.min(10, raw));
  const total = Math.round(clamped * 10) / 10;

  return {
    total,
    breakdown: {
      paceScore: Math.round(paceScore * 10) / 10,
      sentenceScore: Math.round(wordsScore * 10) / 10,
      vocabScore: Math.round(vocabScore * 10) / 10,
    },
  };
}

router.post("/sessions/fluency", async (req, res) => {
  const userId = extractUserId(req.headers.authorization);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { pauseMs, avgWords, vocabRatio, turnCount, sessionId } = req.body as {
    pauseMs?: number;
    avgWords?: number;
    vocabRatio?: number;
    turnCount?: number;
    sessionId?: string;
  };

  if (pauseMs == null || avgWords == null || vocabRatio == null) {
    res.status(400).json({ error: "Missing required fields: pauseMs, avgWords, vocabRatio" });
    return;
  }

  // Reject malformed session_id (16 hex chars from the WS-level randomBytes(8))
  const sanitizedSessionId =
    typeof sessionId === "string" && /^[a-f0-9]{1,64}$/i.test(sessionId)
      ? sessionId
      : null;

  // Guard against non-finite or out-of-range inputs that would corrupt stored scores
  const isFinitePositive = (v: number) => Number.isFinite(v) && v >= 0;
  if (
    !isFinitePositive(pauseMs) ||
    !isFinitePositive(avgWords) ||
    !isFinitePositive(vocabRatio) ||
    vocabRatio > 1 ||
    pauseMs > 60000 ||
    avgWords > 500 ||
    (turnCount != null && (!Number.isFinite(turnCount) || turnCount < 0 || turnCount > 10000))
  ) {
    res.status(400).json({ error: "One or more signal values are out of the expected range" });
    return;
  }

  try {
    const { total: fluencyScore, breakdown } = computeFluencyScore(pauseMs, avgWords, vocabRatio, turnCount);

    // Find the right session_summary row to attach the score to.
    // Priority: explicit session_id (passed by browser, captured from `ready` message)
    //   → look it up, with a brief retry in case the WS-close handler is still INSERTing.
    // Fallback: "most recent" — used only for clients that pre-date this version.
    let summaryRowId: number | null = null;
    let lookupSource: "session_id" | "most_recent" | "none" = "none";
    if (sanitizedSessionId) {
      for (let attempt = 0; attempt < 6; attempt++) {
        summaryRowId = await getSessionSummaryIdBySessionId(userId, sanitizedSessionId);
        if (summaryRowId != null) {
          lookupSource = "session_id";
          break;
        }
        // The server's WS-close handler INSERTs early but might still be in flight.
        // Wait up to ~1.2s total (6 × 200ms) for it.
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    if (summaryRowId == null) {
      summaryRowId = await getMostRecentSessionId(userId);
      if (summaryRowId != null) lookupSource = "most_recent";
    }

    if (summaryRowId != null) {
      await saveSessionFluency(summaryRowId, fluencyScore, breakdown);
    }

    logger.info({ userId, summaryRowId, lookupSource, sanitizedSessionId, fluencyScore, breakdown, pauseMs, avgWords, vocabRatio, turnCount }, "Fluency score computed");
    res.json({
      fluency_score: fluencyScore,
      breakdown: {
        pace: breakdown.paceScore,
        sentence_length: breakdown.sentenceScore,
        vocabulary: breakdown.vocabScore,
      },
    });
  } catch (err) {
    logger.error({ err }, "Failed to save fluency score");
    res.status(500).json({ error: "Failed to save fluency score" });
  }
});

router.get("/sessions/fluency/distribution", async (req, res) => {
  const adminHeader = req.headers["x-admin-secret"] as string | undefined;
  if (!isAdminRequest(req.headers.authorization, adminHeader)) {
    const userId = extractUserId(req.headers.authorization);
    if (!userId) {
      res.status(401).json({ error: "Unauthorized" });
    } else {
      res.status(403).json({ error: "Forbidden" });
    }
    return;
  }

  try {
    const distribution = await getFluencyScoreDistribution();
    logger.info("Fluency score distribution queried by admin");
    res.json({ distribution });
  } catch (err) {
    logger.error({ err }, "Failed to compute fluency distribution");
    res.status(500).json({ error: "Failed to compute distribution" });
  }
});

export default router;
